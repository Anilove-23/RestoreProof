import { randomBytes } from "node:crypto";
import { mkdir, readFile, lstat, writeFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import {
  digest,
  manifestAt,
  ownedContainers,
  privateDir,
  run,
  tokenAt,
} from "./lab.js";
import { canonicalSqlRows, readPolicy, safeName } from "./policy.js";
import {
  compareRows,
  parseRows,
  restoreStatus,
  runRestore,
} from "./comparison.js";
export type RestoreExecutor = (
  execute: (args: string[]) => ReturnType<typeof run>,
  database: string,
  archive: string,
) => Promise<number>;
export async function check(
  job: string,
  policy: string,
  attempt: string,
  out: string,
  composeFile: string,
  restoreExecutor: RestoreExecutor = runRestore,
): Promise<Record<string, unknown>> {
  const dir = await privateDir(out);
  const manifest = await manifestAt(dir);
  if (!manifest || manifest.job !== job || manifest.state !== "READY")
    throw new Error("JOB_NOT_READY");
  await tokenAt(dir, manifest);
  if (!safeName(attempt)) throw new Error("UNSAFE_ATTEMPT");
  const attempts = await privateDir(resolve(dir, "attempts"));
  const attemptDir = resolve(attempts, attempt);
  try {
    const st = await lstat(attemptDir);
    if (st.isSymbolicLink() || !st.isDirectory())
      throw new Error("UNSAFE_ATTEMPT");
    throw new Error("ATTEMPT_EXISTS");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  await mkdir(attemptDir, { mode: 0o700 });
  const started = Date.now(),
    evidence = `attempts/${attempt}/result.json`;
  const result: Record<string, unknown> = {
    v: 1,
    job,
    op: "check",
    status: "ERROR",
    evidence,
    attempt,
    restoreOk: false,
  };
  let dumpExit: number | null = null,
    dumpElapsedMs: number | null = null,
    dumpHash: string | null = null,
    restoreExit: number | null = null,
    restoreElapsedMs: number | null = null,
    clientVersion = "unknown";
  try {
    const p = await readPolicy(policy);
    const refPath = resolve(dir, "reference.jsonl"),
      st = await lstat(refPath);
    if (!st.isFile() || st.isSymbolicLink())
      throw new Error("REFERENCE_UNSAFE");
    const reference = await readFile(refPath);
    if (digest(reference) !== manifest.referenceHash)
      throw new Error("REFERENCE_CHANGED");
    const file = composeFile;
    const env = {
      ...process.env,
      RP_JOB: job,
      RP_OWNER_TOKEN: manifest.ownerToken,
      RP_POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
    };
    const ids = await ownedContainers(
      dir,
      manifest.project,
      manifest.ownerToken,
      job,
      file,
      env,
    );
    if (ids.length !== 1) throw new Error("OWNERSHIP_MISMATCH");
    const base = ["exec", "-i", ids[0]!];
    const query =
      "SELECT json_build_array(id,amount_cents,currency,status)::text FROM public.shop_orders ORDER BY id";
    const exportGrant = await run(
      "docker",
      [
        ...base,
        "psql",
        "-X",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "restoreproof_owner",
        "-d",
        "restoreproof",
        "-c",
        "GRANT SELECT ON public.orders_archive, public.orders_recent, public.scratch TO restoreproof_reader",
      ],
      dir,
      env,
    );
    if (exportGrant.code !== 0) throw new Error("EXPORT_GRANT_FAILED");
    const version = await run(
      "docker",
      [...base, "pg_dump", "--version"],
      dir,
      env,
    );
    clientVersion = version.stdout.trim();
    if (version.code !== 0) throw new Error("DUMP_FAILED");
    const source = await run(
      "docker",
      [
        ...base,
        "psql",
        "-X",
        "-q",
        "-t",
        "-A",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "restoreproof_reader",
        "-d",
        "restoreproof",
        "-c",
        query,
      ],
      dir,
      env,
    );
    if (
      source.code !== 0 ||
      digest(canonicalSqlRows(source.stdout)) !== manifest.referenceHash
    )
      throw new Error("SOURCE_CHANGED");
    const archivePath = `/tmp/rp-${attempt}-${randomBytes(6).toString("hex")}.dump`,
      dumpStart = Date.now();
    const dumped = await run(
      "docker",
      [
        ...base,
        "pg_dump",
        "-U",
        "restoreproof_reader",
        "-d",
        "restoreproof",
        "-Fc",
        ...p.names.flatMap((n) => ["--exclude-table-data", n]),
        "-f",
        archivePath,
      ],
      dir,
      env,
    );
    dumpExit = dumped.code;
    dumpElapsedMs = Date.now() - dumpStart;
    const after = await run(
      "docker",
      [
        ...base,
        "psql",
        "-X",
        "-q",
        "-t",
        "-A",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "restoreproof_reader",
        "-d",
        "restoreproof",
        "-c",
        query,
      ],
      dir,
      env,
    );
    if (
      after.code !== 0 ||
      digest(canonicalSqlRows(after.stdout)) !== manifest.referenceHash
    )
      throw new Error("SOURCE_CHANGED");
    if (dumped.code !== 0) throw new Error("DUMP_FAILED");
    const cp = await run(
      "docker",
      ["cp", `${ids[0]}:${archivePath}`, resolve(attemptDir, "backup.dump")],
      dir,
      env,
    );
    if (cp.code !== 0) throw new Error("DUMP_TRANSFER_FAILED");
    dumpHash = digest(await readFile(resolve(attemptDir, "backup.dump")));
    const db = `rp_${randomBytes(10).toString("hex")}`,
      created = await run(
        "docker",
        [
          ...base,
          "psql",
          "-v",
          "ON_ERROR_STOP=1",
          "-U",
          "restoreproof_owner",
          "-d",
          "postgres",
          "-c",
          `CREATE DATABASE ${db} TEMPLATE template0`,
        ],
        dir,
        env,
      );
    if (created.code !== 0) throw new Error("RESTORE_DATABASE_FAILED");
    await writeFile(
      resolve(attemptDir, "restore-target.json"),
      JSON.stringify({ database: db }) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    const restoreStart = Date.now(),
      restoredCode = await restoreExecutor(
        (args) => run("docker", [...base, ...args], dir, env),
        db,
        archivePath,
      );
    restoreExit = restoredCode;
    restoreElapsedMs = Date.now() - restoreStart;
    if (restoredCode !== 0) throw new Error("RESTORE_FAILED");
    result.restoreOk = true;
    const grant = await run(
      "docker",
      [
        ...base,
        "psql",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "restoreproof_owner",
        "-d",
        db,
        "-c",
        "GRANT USAGE ON SCHEMA public TO restoreproof_reader; GRANT SELECT ON public.shop_orders, public.orders_archive, public.orders_recent, public.scratch TO restoreproof_reader",
      ],
      dir,
      env,
    );
    if (grant.code !== 0) throw new Error("RESTORE_GRANT_FAILED");
    const rows = await run(
      "docker",
      [
        ...base,
        "psql",
        "-X",
        "-q",
        "-t",
        "-A",
        "-U",
        "restoreproof_reader",
        "-d",
        db,
        "-c",
        query,
      ],
      dir,
      env,
    );
    if (rows.code !== 0) throw new Error("RESTORE_QUERY_FAILED");
    const scratch = await run(
      "docker",
      [
        ...base,
        "psql",
        "-X",
        "-q",
        "-t",
        "-A",
        "-U",
        "restoreproof_reader",
        "-d",
        db,
        "-c",
        "SELECT count(*) FROM public.scratch",
      ],
      dir,
      env,
    );
    if (scratch.code !== 0 || Number(scratch.stdout.trim()) !== 0)
      throw new Error("SCRATCH_LEAK");
    const expected = parseRows(reference.toString("utf8")),
      actual = parseRows(rows.stdout);
    const comparison = compareRows(expected, actual);
    const { missing, extra, changed } = comparison;
    await writeFile(
      resolve(attemptDir, "restored.jsonl"),
      actual.map((row) => JSON.stringify(row) + "\n").join(""),
      { flag: "wx", mode: 0o600 },
    );
    Object.assign(result, {
      status: restoreStatus(0, comparison),
      restoreOk: true,
      expected: expected.length,
      actual: actual.length,
      missing,
      extra,
      changed,
      referenceHash: manifest.referenceHash,
      policyHash: digest(p.text),
      dumpHash,
    });
  } catch (e) {
    const message = e instanceof Error ? e.message : "";
    const code = /^[A-Z][A-Z0-9_]+$/.test(message) ? message : "CHECK_FAILED";
    Object.assign(result, { code, message: code });
  }
  Object.assign(result, {
    clientVersion,
    dumpExit,
    dumpElapsedMs,
    dumpHash,
    restoreExit,
    restoreElapsedMs,
    elapsedMs: Date.now() - started,
  });
  const tmp = resolve(
    attemptDir,
    `.result-${randomBytes(6).toString("hex")}.tmp`,
  );
  await writeFile(tmp, `${JSON.stringify(result)}\n`, {
    flag: "wx",
    mode: 0o600,
  });
  await rename(tmp, resolve(attemptDir, "result.json"));
  return result;
}
