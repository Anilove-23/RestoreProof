import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { check } from "../src/check.js";
import {
  cleanup,
  manifestAt,
  ownedContainers,
  prepare,
  run,
  tokenAt,
} from "../src/lab.js";
import { runRestore } from "../src/comparison.js";
import { setTimeout as delay } from "node:timers/promises";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const compose = resolve(root, "compose.yaml");
const policy = resolve(root, "policy.ts");
const out = await mkdtemp(resolve(tmpdir(), "restoreproof-a4-"));
const suffix = `${Date.now()}-${process.pid}`;
const first = `fault-a-${suffix}`;
const other = `fault-b-${suffix}`;
const attempt = (name: string) => `fault-${name}-${suffix}`;
const require = (ok: unknown, message: string): void => {
  if (!ok) throw new Error(message);
};
const prepared = new Set<string>();

async function containerFor(job: string): Promise<string> {
  const dir = resolve(out, job);
  const manifest = await manifestAt(dir);
  if (!manifest || manifest.job !== job)
    throw new Error("Missing test job manifest");
  await tokenAt(dir, manifest);
  const ids = await ownedContainers(
    dir,
    manifest.project,
    manifest.ownerToken,
    job,
    compose,
    process.env,
  );
  if (ids.length !== 1) throw new Error("Missing owned test container");
  return ids[0]!;
}

async function targetOf(job: string, id: string): Promise<string> {
  const text = await readFile(
    resolve(out, job, "attempts", id, "restore-target.json"),
    "utf8",
  );
  const { database } = JSON.parse(text) as { database: string };
  return database;
}

try {
  prepared.add(first);
  await prepare(first, 42, 1000, resolve(out, first), compose);
  prepared.add(other);
  await prepare(other, 43, 1000, resolve(out, other), compose);
  const refPath = resolve(out, first, "reference.jsonl");
  const reference = await readFile(refPath);
  await writeFile(refPath, Buffer.concat([reference, Buffer.from("\n")]));
  const refFailure = await check(
    first,
    policy,
    attempt("reference"),
    resolve(out, first),
    compose,
  );
  require(refFailure.status === "ERROR" &&
    refFailure.code ===
      "REFERENCE_CHANGED", "private reference corruption was not recorded as ERROR");
  await writeFile(refPath, reference);

  const sourceFailure = await check(
    other,
    policy,
    attempt("source-before"),
    resolve(out, other),
    compose,
  );
  require(sourceFailure.status !==
    "ERROR", "fresh source baseline check failed");
  // Change only the disposable source data; the frozen private reference is untouched.
  const container = await containerFor(other);
  const changed = await run(
    "docker",
    [
      "exec",
      container,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "restoreproof_owner",
      "-d",
      "restoreproof",
      "-c",
      "UPDATE public.orders_archive SET amount_cents=amount_cents+1 WHERE id=1",
    ],
    out,
  );
  require(changed.code === 0, "could not alter disposable source row");
  const sourceError = await check(
    other,
    policy,
    attempt("source-changed"),
    resolve(out, other),
    compose,
  );
  require(sourceError.status === "ERROR" &&
    sourceError.code ===
      "SOURCE_CHANGED", "source mutation was not recorded as SOURCE_CHANGED");
  const reverted = await run(
    "docker",
    [
      "exec",
      container,
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "restoreproof_owner",
      "-d",
      "restoreproof",
      "-c",
      "UPDATE public.orders_archive SET amount_cents=amount_cents-1 WHERE id=1",
    ],
    out,
  );
  require(reverted.code === 0, "Could not restore the disposable source row");

  const failed = await check(
    first,
    policy,
    attempt("truncated"),
    resolve(out, first),
    compose,
    async (executor, database, archive) => {
      const copy = `${archive}.fault-copy`;
      require((await executor(["cp", archive, copy])).code ===
        0, "Could not copy the fault archive");
      require((await executor(["truncate", "--size=128", copy])).code ===
        0, "Could not truncate the fault archive");
      return runRestore(executor, database, copy);
    },
  );
  require(failed.status === "ERROR" &&
    failed.code === "RESTORE_FAILED" &&
    failed.restoreOk === false &&
    typeof failed.restoreExit === "number" &&
    failed.restoreExit !==
      0, "truncated archive failure not retained as ERROR");
  let terminated = false;
  const interrupted = await check(
    first,
    policy,
    attempt("interrupted"),
    resolve(out, first),
    compose,
    async (executor, database, archive) => {
      if (!/^rp_[a-f0-9]{20}$/.test(database))
        throw new Error("Invalid disposable restore target");
      const psql = [
        "psql",
        "-XAt",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "restoreproof_owner",
      ];
      const query = (sql: string) =>
        executor([...psql, "-d", "postgres", "-c", sql]);
      const waitFor = async (sql: string) => {
        for (let i = 0; i < 40; i++) {
          const result = await query(sql);
          if (result.code === 0 && result.stdout.trim()) return;
          await delay(100);
        }
        throw new Error("Timed out waiting for restore fixture");
      };
      const here = `datname = '${database}'`;
      const holder = executor([
        ...psql,
        "-d",
        `dbname=${database} application_name=rp_a4_lock`,
        "-c",
        "BEGIN; LOCK TABLE pg_catalog.pg_namespace IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(25); COMMIT",
      ]);
      let pendingRestore: Promise<number> | undefined;
      try {
        await waitFor(
          `SELECT 1 FROM pg_stat_activity WHERE ${here} AND application_name='rp_a4_lock' AND wait_event='PgSleep'`,
        );
        pendingRestore = runRestore(executor, database, archive);
        await waitFor(
          `SELECT 1 FROM pg_stat_activity WHERE ${here} AND application_name='pg_restore' AND wait_event_type='Lock'`,
        );
        const stopped = await query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE ${here} AND application_name='pg_restore' AND wait_event_type='Lock'`,
        );
        terminated = stopped.code === 0 && stopped.stdout.trim() === "t";
        require(terminated, "Could not terminate the active restore backend");
        return await pendingRestore;
      } finally {
        await query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE ${here} AND application_name='rp_a4_lock'`,
        );
        await holder;
        if (pendingRestore) await pendingRestore;
      }
    },
  );
  require(terminated &&
    interrupted.code === "RESTORE_FAILED" &&
    interrupted.status === "ERROR" &&
    interrupted.restoreOk ===
      false, "real restore interruption was not recorded as ERROR");
  const retry = await check(
    first,
    policy,
    attempt("retry"),
    resolve(out, first),
    compose,
  );
  require(retry.status === "MISMATCH" &&
    (await targetOf(first, String(interrupted.attempt))) !==
      (await targetOf(
        first,
        String(retry.attempt),
      )), "fresh retry failed or reused target");
  const evidence = await readFile(
    resolve(out, first, "attempts", String(failed.attempt), "result.json"),
    "utf8",
  );
  require(evidence.includes('"status":"ERROR"'), "fault evidence missing");
  await cleanup(first, resolve(out, first), compose);
  await cleanup(first, resolve(out, first), compose);
  const otherManifest = await readFile(
    resolve(out, other, "manifest.json"),
    "utf8",
  );
  require(otherManifest.includes(other) &&
    (await containerFor(other)) === container, "cleanup damaged other job");
  require((await readFile(
    resolve(out, first, "attempts", String(failed.attempt), "result.json"),
    "utf8",
  )) === evidence, "cleanup changed retained evidence");
  await writeFile(
    resolve(out, "summary.json"),
    JSON.stringify(
      {
        terminated,
        refFailure,
        sourceError,
        failed,
        interrupted,
        retry,
        interruptedTarget: await targetOf(first, String(interrupted.attempt)),
        retryTarget: await targetOf(first, String(retry.attempt)),
      },
      null,
      2,
    ) + "\n",
  );
  process.stdout.write(`A4 REAL FAULT ACCEPTANCE PASS evidence=${out}\n`);
} catch (error) {
  process.stderr.write(`A4 FAULT ACCEPTANCE FAILED evidence=${out}\n`);
  throw error;
} finally {
  for (const job of prepared) {
    await cleanup(job, resolve(out, job), compose);
  }
}
