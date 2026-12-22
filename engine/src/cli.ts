import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { assertInputs, SAFE_JOB, type Envelope } from "./model.js";
import { cleanup, prepare, writeErrorEvidence } from "./lab.js";
import { check } from "./check.js";

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") process.stderr.write("OUTPUT_FAILED\n");
});

function args(argv: string[], allowed: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (argv.length % 2 !== 0) throw new Error("INVALID_ARGUMENTS");
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]?.slice(2);
    if (
      !argv[i]?.startsWith("--") ||
      !key ||
      !allowed.includes(key) ||
      argv[i + 1] === undefined ||
      out.has(key)
    )
      throw new Error("INVALID_ARGUMENTS");
    out.set(key, argv[i + 1]!);
  }
  return out;
}
function required(map: Map<string, string>, key: string): string {
  const value = map.get(key);
  if (!value) throw new Error(`MISSING_${key.toUpperCase()}`);
  return value;
}
async function emit(value: Envelope, exit: number): Promise<void> {
  await new Promise<void>((done) =>
    process.stdout.write(`${JSON.stringify(value)}\n`, () => done()),
  );
  process.exitCode = exit;
}
async function main(): Promise<void> {
  const op = process.argv[2];
  if (op !== "prepare" && op !== "cleanup" && op !== "check")
    throw new Error("UNKNOWN_OPERATION");
  const map = args(
    process.argv.slice(3),
    op === "prepare"
      ? ["job", "out", "seed", "rows"]
      : op === "check"
        ? ["job", "out", "policy", "attempt"]
        : ["job", "out"],
  );
  const job = required(map, "job");
  const out = required(map, "out");
  if (!SAFE_JOB.test(job)) throw new Error("UNSAFE_JOB");
  const composeFile = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../compose.yaml",
  );
  if (op === "prepare") {
    const seed = Number(required(map, "seed"));
    const rows = Number(required(map, "rows"));
    assertInputs(job, seed, rows);
    const ready = await prepare(job, seed, rows, resolve(out), composeFile);
    await emit(
      {
        v: 1,
        job,
        op,
        status: "READY",
        evidence: ready.evidence,
        referenceHash: ready.hash,
      },
      0,
    );
  } else if (op === "check") {
    const result = await check(
      job,
      required(map, "policy"),
      required(map, "attempt"),
      resolve(out),
      composeFile,
    );
    await emit(
      result as Envelope,
      result.status === "MISMATCH" ? 10 : result.status === "ERROR" ? 20 : 0,
    );
  } else {
    const evidence = await cleanup(job, resolve(out), composeFile);
    await emit({ v: 1, job, op, status: "CLEANED", evidence }, 0);
  }
}
main().catch(async (error: unknown) => {
  const message = error instanceof Error ? error.message : "UNKNOWN_ERROR";
  const rawJob = process.argv.includes("--job")
    ? process.argv[process.argv.indexOf("--job") + 1]
    : "unknown";
  const job = rawJob && SAFE_JOB.test(rawJob) ? rawJob : "unknown";
  const op =
    process.argv[2] === "cleanup"
      ? "cleanup"
      : process.argv[2] === "check"
        ? "check"
        : "prepare";
  const code = /^[A-Z][A-Z0-9_]*$/.test(message) ? message : "ERROR";
  let evidence = "error.json";
  try {
    const outIndex = process.argv.indexOf("--out");
    if (outIndex >= 0 && process.argv[outIndex + 1])
      await writeErrorEvidence(resolve(process.argv[outIndex + 1]!), {
        v: 1,
        job,
        op,
        status: "ERROR",
        evidence,
        code,
        message: code,
      });
  } catch {
    /* invalid output paths must not escape their requested directory */
  }
  process.stderr.write(`${code}\n`);
  await emit(
    { v: 1, job, op, status: "ERROR", evidence, code, message: code },
    20,
  );
});
