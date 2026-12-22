import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
  lstat,
  realpath,
  rename,
} from "node:fs/promises";
import { dirname, relative, resolve, isAbsolute, sep } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { canonicalRows, IMAGE, SAFE_JOB, SHA256 } from "./model.js";

export type Manifest = {
  version: 1;
  state: "PENDING" | "READY";
  job: string;
  seed: number;
  rows: number;
  ownerToken: string;
  project: string;
  referenceHash: string;
  image: string;
};
export function digest(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function run(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  input?: string,
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      shell: false,
      windowsHide: true,
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    child.stdout!.setEncoding("utf8").on("data", (s: string) => {
      stdout += s;
    });
    child.stderr!.setEncoding("utf8").on("data", () => {
      /* deliberately discard untrusted diagnostics/secrets */
    });
    child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code !== "EPIPE") reject(error);
    });
    child.once("error", reject);
    child.once("close", (code, signal) =>
      signal
        ? reject(new Error("CHILD_FAILED"))
        : resolvePromise({ code: code ?? 255, stdout }),
    );
    if (input !== undefined) child.stdin!.end(input, "utf8");
  });
}
function composeArgs(
  project: string,
  file: string,
  command: string[],
): string[] {
  return ["compose", "-p", project, "-f", file, ...command];
}
async function compose(
  cwd: string,
  project: string,
  file: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const result = await run(
    "docker",
    composeArgs(project, file, args),
    cwd,
    env,
  );
  if (result.code !== 0) throw new Error("LAB_COMMAND_FAILED");
  return result.stdout;
}
function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return (
    rel === "" ||
    (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
  );
}
export async function privateDir(out: string): Promise<string> {
  if (!isAbsolute(out)) throw new Error("OUT_MUST_BE_ABSOLUTE");
  await mkdir(out, { recursive: true, mode: 0o700 });
  const resolved = await realpath(out);
  if (resolved !== resolve(out)) throw new Error("OUT_SYMLINK");
  return resolved;
}
async function atomic(path: string, data: string): Promise<void> {
  const tmp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  await writeFile(tmp, data, { encoding: "utf8", mode: 0o600, flag: "wx" });
  await rename(tmp, path);
}
export async function writeErrorEvidence(
  out: string,
  value: object,
): Promise<void> {
  const dir = await privateDir(out);
  await atomic(resolve(dir, "error.json"), `${JSON.stringify(value)}\n`);
}
function safeProject(job: string, token: string): string {
  return `rp-${job.toLowerCase()}-${token.slice(0, 12)}`;
}
function validateManifest(value: unknown): Manifest {
  if (!value || typeof value !== "object") throw new Error("INVALID_MANIFEST");
  const m = value as Partial<Manifest>;
  const expectedKeys = [
    "version",
    "state",
    "job",
    "seed",
    "rows",
    "ownerToken",
    "project",
    "referenceHash",
    "image",
  ];
  if (
    Object.keys(value).sort().join("|") !== expectedKeys.sort().join("|") ||
    m.version !== 1 ||
    (m.state !== "PENDING" && m.state !== "READY") ||
    typeof m.job !== "string" ||
    !SAFE_JOB.test(m.job) ||
    !Number.isSafeInteger(m.seed) ||
    (m.seed as number) < 0 ||
    (m.seed as number) > 2147483647 ||
    !Number.isSafeInteger(m.rows) ||
    (m.rows as number) < 4 ||
    (m.rows as number) > 1000000 ||
    typeof m.ownerToken !== "string" ||
    !/^[a-f0-9]{64}$/.test(m.ownerToken) ||
    m.project !== safeProject(m.job, m.ownerToken) ||
    !SHA256.test(m.referenceHash ?? "") ||
    m.image !== IMAGE
  )
    throw new Error("INVALID_MANIFEST");
  return m as Manifest;
}
export async function manifestAt(dir: string): Promise<Manifest | null> {
  try {
    const path = resolve(dir, "manifest.json");
    const stat = await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error("INVALID_MANIFEST_FILE");
    return validateManifest(JSON.parse(await readFile(path, "utf8")));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}
export async function tokenAt(dir: string, manifest: Manifest): Promise<void> {
  const path = resolve(dir, "owner.token");
  const stat = await lstat(path);
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    (await readFile(path, "utf8")) !== manifest.ownerToken
  )
    throw new Error("OWNERSHIP_MISMATCH");
}
export async function ownedContainers(
  dir: string,
  project: string,
  token: string,
  job: string,
  file: string,
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const listing = await run(
    "docker",
    ["ps", "-aq", "--filter", `label=com.docker.compose.project=${project}`],
    dir,
    env,
  );
  if (listing.code !== 0) throw new Error("RESOURCE_INSPECT_FAILED");
  const ids = [...new Set(listing.stdout.split(/\s+/).filter(Boolean))];
  if (!ids.length) return [];
  const result = await run("docker", ["inspect", ...ids], dir, env);
  if (result.code !== 0) throw new Error("RESOURCE_INSPECT_FAILED");
  let records: any[];
  try {
    records = JSON.parse(result.stdout);
  } catch {
    throw new Error("RESOURCE_INSPECT_FAILED");
  }
  if (records.length !== ids.length) throw new Error("OWNERSHIP_MISMATCH");
  for (const c of records) {
    const labels = c?.Config?.Labels;
    if (
      typeof c?.Id !== "string" ||
      c?.State?.Running !== true ||
      c?.Config?.Image !== IMAGE ||
      labels?.["io.restoreproof.managed"] !== "true" ||
      labels?.["io.restoreproof.token"] !== token ||
      labels?.["io.restoreproof.job"] !== job ||
      labels?.["com.docker.compose.project"] !== project ||
      labels?.["com.docker.compose.service"] !== "postgres" ||
      c?.HostConfig?.NetworkMode !== "none" ||
      Object.values(c?.NetworkSettings?.Ports ?? {}).some(
        (bindings: unknown) => Array.isArray(bindings) && bindings.length > 0,
      )
    )
      throw new Error("OWNERSHIP_MISMATCH");
  }
  return records.map((c) => c.Id as string);
}
async function freezeAndRead(
  dir: string,
  manifest: Manifest,
  file: string,
  env: NodeJS.ProcessEnv,
  setupNeeded: boolean,
): Promise<string> {
  if (setupNeeded) {
    const exists = await run(
      "docker",
      composeArgs(manifest.project, file, [
        "exec",
        "-T",
        "postgres",
        "psql",
        "-X",
        "-q",
        "-t",
        "-A",
        "-U",
        "restoreproof_owner",
        "-d",
        "postgres",
        "-c",
        "SELECT 1 FROM pg_database WHERE datname='restoreproof'",
      ]),
      dir,
      env,
    );
    if (exists.code !== 0) throw new Error("DATABASE_SETUP_FAILED");
    if (!exists.stdout.trim()) {
      const created = await run(
        "docker",
        composeArgs(manifest.project, file, [
          "exec",
          "-T",
          "postgres",
          "psql",
          "-v",
          "ON_ERROR_STOP=1",
          "-U",
          "restoreproof_owner",
          "-d",
          "postgres",
          "-c",
          "CREATE DATABASE restoreproof",
        ]),
        dir,
        env,
      );
      if (created.code !== 0) throw new Error("DATABASE_SETUP_FAILED");
    }
    const sql = `${await readFile(fixturePath(), "utf8")}\n${buildSeedSql(manifest.seed, manifest.rows)}`;
    const setup = await run(
      "docker",
      composeArgs(manifest.project, file, [
        "exec",
        "-T",
        "postgres",
        "psql",
        "-v",
        "ON_ERROR_STOP=1",
        "-v",
        `reader_password=${env.RP_READER_PASSWORD}`,
        "-v",
        `writer_password=${env.RP_WRITER_PASSWORD}`,
        "-U",
        "restoreproof_owner",
        "-d",
        "restoreproof",
      ]),
      dir,
      env,
      sql,
    );
    if (setup.code !== 0) throw new Error("DATABASE_SETUP_FAILED");
  }
  const query =
    "SELECT json_build_array(id,amount_cents,currency,status)::text FROM public.shop_orders ORDER BY id;";
  const observed = await run(
    "docker",
    composeArgs(manifest.project, file, [
      "exec",
      "-T",
      "postgres",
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
    ]),
    dir,
    env,
  );
  if (observed.code !== 0) throw new Error("REFERENCE_QUERY_FAILED");
  const parsed = observed.stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as unknown[]);
  const canonical = `${parsed.map((row) => JSON.stringify(row)).join("\n")}\n`;
  if (
    parsed.length !== manifest.rows ||
    parsed.some(
      (row, i) => row.length !== 4 || row[0] !== i + 1 || row[3] !== "paid",
    ) ||
    new Set(parsed.map((r) => r[0])).size !== manifest.rows ||
    digest(canonical) !== manifest.referenceHash
  )
    throw new Error("REFERENCE_VALIDATION_FAILED");
  return canonical;
}
export async function prepare(
  job: string,
  seed: number,
  rows: number,
  out: string,
  composeFile: string,
): Promise<{ hash: string; evidence: string }> {
  const dir = await privateDir(out);
  const file = await realpath(composeFile);
  const reference = canonicalRows(seed, rows);
  const hash = digest(reference);
  let manifest = await manifestAt(dir);
  if (manifest) {
    if (
      manifest.job !== job ||
      manifest.seed !== seed ||
      manifest.rows !== rows ||
      manifest.referenceHash !== hash
    )
      throw new Error("JOB_INPUTS_CHANGED");
    await tokenAt(dir, manifest);
  } else {
    const token = randomBytes(32).toString("hex");
    manifest = {
      version: 1,
      state: "PENDING",
      job,
      seed,
      rows,
      ownerToken: token,
      project: safeProject(job, token),
      referenceHash: hash,
      image: IMAGE,
    };
    await writeFile(resolve(dir, "owner.token"), token, {
      mode: 0o600,
      flag: "wx",
    });
    await atomic(
      resolve(dir, "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}\n`,
    );
  }
  const env = {
    ...process.env,
    RP_JOB: job,
    RP_OWNER_TOKEN: manifest.ownerToken,
    RP_POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
    RP_READER_PASSWORD: randomBytes(24).toString("hex"),
    RP_WRITER_PASSWORD: randomBytes(24).toString("hex"),
  };
  const found = await ownedContainers(
    dir,
    manifest.project,
    manifest.ownerToken,
    job,
    file,
    env,
  );
  if (manifest.state === "READY") {
    const saved = await readFile(resolve(dir, "reference.jsonl"), "utf8");
    if (digest(saved) !== hash) throw new Error("REFERENCE_CHANGED");
    if (found.length !== 1) throw new Error("RESOURCE_DRIFT");
    const actual = await freezeAndRead(dir, manifest, file, env, false);
    if (digest(actual) !== hash || actual !== saved)
      throw new Error("SOURCE_CHANGED");
    return { hash, evidence: "reference.jsonl" };
  }
  // Pending state is resumable only after exact ownership validation; remove only enumerated validated IDs.
  if (found.length) {
    const removed = await run("docker", ["rm", "-f", ...found], dir, env);
    if (removed.code !== 0) throw new Error("PARTIAL_CLEANUP_FAILED");
  }
  await compose(
    dir,
    manifest.project,
    file,
    ["up", "-d", "--wait", "--no-recreate"],
    env,
  );
  const after = await ownedContainers(
    dir,
    manifest.project,
    manifest.ownerToken,
    job,
    file,
    env,
  );
  if (after.length !== 1) throw new Error("RESOURCE_VALIDATION_FAILED");
  const actual = await freezeAndRead(dir, manifest, file, env, true);
  if (actual !== reference || digest(actual) !== hash)
    throw new Error("REFERENCE_VALIDATION_FAILED");
  await atomic(resolve(dir, "reference.jsonl"), actual);
  manifest = { ...manifest, state: "READY" };
  await atomic(
    resolve(dir, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
  return { hash, evidence: "reference.jsonl" };
}
export async function cleanup(
  job: string,
  out: string,
  composeFile: string,
): Promise<string> {
  const dir = await privateDir(out);
  const manifest = await manifestAt(dir);
  if (!manifest) {
    await atomic(
      resolve(dir, "cleaned.json"),
      `${JSON.stringify({ v: 1, job, status: "CLEANED" })}\n`,
    );
    return "cleaned.json";
  }
  if (manifest.job !== job) throw new Error("OWNERSHIP_MISMATCH");
  await tokenAt(dir, manifest);
  const file = await realpath(composeFile);
  const env = {
    ...process.env,
    RP_JOB: job,
    RP_OWNER_TOKEN: manifest.ownerToken,
    RP_POSTGRES_PASSWORD: randomBytes(24).toString("hex"),
    RP_READER_PASSWORD: randomBytes(24).toString("hex"),
    RP_WRITER_PASSWORD: randomBytes(24).toString("hex"),
  };
  const ids = await ownedContainers(
    dir,
    manifest.project,
    manifest.ownerToken,
    job,
    file,
    env,
  );
  if (ids.length) {
    const result = await run("docker", ["rm", "-f", ...ids], dir, env);
    if (result.code !== 0) throw new Error("CLEANUP_FAILED");
  }
  await atomic(
    resolve(dir, "cleaned.json"),
    `${JSON.stringify({ v: 1, job, status: "CLEANED", referenceHash: manifest.referenceHash })}\n`,
  );
  return "cleaned.json";
}
export function buildSeedSql(seed: number, rows: number): string {
  return `INSERT INTO public.orders_archive SELECT id, 1000 + ((${seed}::bigint * 7919 + id::bigint * 104729) % 900000), 'USD', 'paid' FROM generate_series(1, ${rows - 3}) AS id;\nINSERT INTO public.orders_recent SELECT id, 1000 + ((${seed}::bigint * 7919 + id::bigint * 104729) % 900000), 'USD', 'paid' FROM generate_series(${rows - 2}, ${rows}) AS id;\nINSERT INTO public.scratch VALUES ('restoreproof-fixture-marker');\nGRANT USAGE ON SCHEMA public TO restoreproof_reader;\nGRANT SELECT ON public.shop_orders TO restoreproof_reader;\nALTER ROLE restoreproof_writer NOLOGIN;\nREVOKE ALL ON public.orders_archive, public.orders_recent, public.scratch FROM restoreproof_writer;\n`;
}
export function evidencePath(dir: string, file: string): string {
  const abs = resolve(dir, file);
  if (!isWithin(resolve(dir), abs)) throw new Error("EVIDENCE_OUTSIDE_JOB");
  return relative(resolve(dir), abs).replaceAll(sep, "/");
}
export function fixturePath(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "../sql/fixture.sql");
}
