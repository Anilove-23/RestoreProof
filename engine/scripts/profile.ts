import { createHash } from "node:crypto";
import { readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { statfs } from "node:fs/promises";
import {
  manifestAt,
  ownedContainers,
  privateDir,
  tokenAt,
} from "../src/lab.js";

const root = resolve(process.cwd());
const cli = resolve(root, "node_modules/tsx/dist/cli.mjs");
const engineCli = resolve(root, "src/cli.ts");
const basePolicy = resolve(root, "policy.ts");
const controlPolicy = resolve(root, "tests/fixtures/control-policy.ts");
const args = process.argv.slice(2);
function option(name: string): string {
  const i = args.indexOf(name);
  if (i < 0 || !args[i + 1] || args.indexOf(name, i + 1) >= 0)
    throw new Error(`Missing/duplicate ${name}`);
  return args[i + 1]!;
}
const out = resolve(option("--out"));
if (!isAbsolute(option("--out")) || args.length !== 2)
  throw new Error("Use only --out with an absolute private output directory");
await privateDir(out);
const initial = await readdir(out);
if (initial.length) throw new Error("Profile output directory must be empty");
const digest = (b: Buffer | string) =>
  createHash("sha256").update(b).digest("hex");
const basePolicyHash = digest(await readFile(basePolicy));
const controlPolicyHash = digest(await readFile(controlPolicy));
const sizes = [1000, 10000];
if (process.env.RP_PROFILE_THIRD_SIZE === "100000") sizes.push(100000);
const records: any[] = [];
let currentContainer: string | undefined;
let peakContainerBytes = 0;
let peakPrivateBytes = 0;
let sampling = false;
let sampledJobDir: string | undefined;
async function sample(): Promise<void> {
  while (sampling) {
    try {
      if (currentContainer) {
        const r = await run("docker", [
          "exec",
          currentContainer,
          "du",
          "-sb",
          "/var/lib/postgresql/data",
        ]);
        if (r.code === 0)
          peakContainerBytes = Math.max(
            peakContainerBytes,
            Number(r.stdout.split(/\s+/)[0]) || 0,
          );
      }
      if (sampledJobDir)
        peakPrivateBytes = Math.max(
          peakPrivateBytes,
          await directoryBytes(sampledJobDir),
        );
    } catch {
      /* the operation record captures command failures; sampling is best effort */
    }
    await delay(500);
  }
}
async function directoryBytes(path: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const p = resolve(path, entry.name);
    if (entry.isDirectory()) total += await directoryBytes(p);
    else if (entry.isFile()) total += (await stat(p)).size;
  }
  return total;
}
function run(
  command: string,
  argv: string[],
): Promise<{ code: number; stdout: string }> {
  return new Promise((ok, fail) => {
    const child = spawn(command, argv, {
      cwd: root,
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (x) => {
      stdout += x;
    });
    child.once("error", fail);
    child.once("close", (code) => ok({ code: code ?? 255, stdout }));
  });
}
async function invoke(argv: string[]) {
  const start = Date.now();
  const r = await run(process.execPath, [cli, engineCli, ...argv]);
  let envelope: any;
  try {
    envelope = JSON.parse(r.stdout);
  } catch {
    throw new Error(`CLI emitted invalid JSON (exit ${r.code})`);
  }
  return { exit: r.code, ms: Date.now() - start, envelope };
}
try {
  let serial = 0;
  for (const rows of sizes)
    for (let cycle = 0; cycle < 5; cycle++) {
      const job = `profile-${Date.now().toString(36)}-${serial++}`;
      const jobOut = resolve(out, job);
      const seed = 73001 + serial * 7919;
      const record: any = {
        job,
        seed,
        rows,
        syntheticControl:
          "scratch-only synthetic control; not production policy",
        startUtc: new Date().toISOString(),
      };
      records.push(record);
      peakContainerBytes = 0;
      peakPrivateBytes = 0;
      sampling = true;
      const sampler = sample();
      try {
        const prepared = await invoke([
          "prepare",
          "--job",
          job,
          "--seed",
          String(seed),
          "--rows",
          String(rows),
          "--out",
          jobOut,
        ]);
        record.prepare = {
          exit: prepared.exit,
          wallMs: prepared.ms,
          status: prepared.envelope.status,
          referenceHash: prepared.envelope.referenceHash,
        };
        if (prepared.exit !== 0 || prepared.envelope.status !== "READY")
          throw new Error("prepare did not return READY");
        const reference = await readFile(resolve(jobOut, "reference.jsonl"));
        if (
          digest(reference) !== prepared.envelope.referenceHash ||
          reference.toString("utf8").trimEnd().split("\n").length !== rows
        )
          throw new Error("reference count/hash invariant failed");
        const manifest = await manifestAt(jobOut);
        if (!manifest || manifest.job !== job)
          throw new Error("benchmark manifest mismatch");
        await tokenAt(jobOut, manifest);
        const owned = await ownedContainers(
          jobOut,
          manifest.project,
          manifest.ownerToken,
          job,
          resolve(root, "compose.yaml"),
          process.env,
        );
        if (owned.length !== 1)
          throw new Error("expected exactly one owned container");
        currentContainer = owned[0];
        sampledJobDir = jobOut;
        const base = await invoke([
          "check",
          "--job",
          job,
          "--policy",
          basePolicy,
          "--attempt",
          "base",
          "--out",
          jobOut,
        ]);
        record.base = {
          exit: base.exit,
          wallMs: base.ms,
          status: base.envelope.status,
          expected: base.envelope.expected,
          actual: base.envelope.actual,
          missing: base.envelope.missing,
          extra: base.envelope.extra,
          changed: base.envelope.changed,
          dumpHash: base.envelope.dumpHash,
          referenceHash: base.envelope.referenceHash,
        };
        if (
          base.exit !== 10 ||
          base.envelope.status !== "MISMATCH" ||
          base.envelope.expected !== rows ||
          base.envelope.actual !== rows - 3 ||
          JSON.stringify(base.envelope.missing) !==
            JSON.stringify([rows - 2, rows - 1, rows]) ||
          base.envelope.extra.length ||
          base.envelope.changed.length ||
          !/^[a-f0-9]{64}$/.test(base.envelope.dumpHash)
        )
          throw new Error("base mismatch invariant failed");
        const control = await invoke([
          "check",
          "--job",
          job,
          "--policy",
          controlPolicy,
          "--attempt",
          "control",
          "--out",
          jobOut,
        ]);
        record.control = {
          exit: control.exit,
          wallMs: control.ms,
          status: control.envelope.status,
          expected: control.envelope.expected,
          actual: control.envelope.actual,
          missing: control.envelope.missing,
          extra: control.envelope.extra,
          changed: control.envelope.changed,
          dumpHash: control.envelope.dumpHash,
          referenceHash: control.envelope.referenceHash,
        };
        if (
          control.exit !== 0 ||
          control.envelope.status !== "MATCH" ||
          control.envelope.expected !== rows ||
          control.envelope.actual !== rows ||
          control.envelope.missing.length ||
          control.envelope.extra.length ||
          control.envelope.changed.length ||
          !/^[a-f0-9]{64}$/.test(control.envelope.dumpHash)
        )
          throw new Error("synthetic control match invariant failed");
        if (
          base.envelope.referenceHash !== prepared.envelope.referenceHash ||
          control.envelope.referenceHash !== prepared.envelope.referenceHash ||
          base.envelope.policyHash !== basePolicyHash ||
          control.envelope.policyHash !== controlPolicyHash ||
          base.envelope.restoreOk !== true ||
          control.envelope.restoreOk !== true
        )
          throw new Error("reference, policy or restore invariant failed");
        const storageSample = await run("docker", [
          "exec",
          currentContainer!,
          "du",
          "-sb",
          "/var/lib/postgresql/data",
          "/tmp",
        ]);
        if (storageSample.code !== 0)
          throw new Error("benchmark disk measurement failed");
        const databaseAndArchiveBytes = storageSample.stdout
          .trim()
          .split(/\r?\n/)
          .reduce((sum, line) => sum + Number(line.split(/\s+/)[0]), 0);
        peakContainerBytes = Math.max(
          peakContainerBytes,
          databaseAndArchiveBytes,
        );
        peakPrivateBytes = Math.max(
          peakPrivateBytes,
          await directoryBytes(jobOut),
        );
        record.hashesValidated = true;
        // Keep result JSON and hashes, but discard only this runner's validated dumps.
        for (const attempt of ["base", "control"]) {
          const dump = resolve(jobOut, "attempts", attempt, "backup.dump");
          const actualHash = digest(await readFile(dump));
          if (
            actualHash !==
            (attempt === "base"
              ? base.envelope.dumpHash
              : control.envelope.dumpHash)
          )
            throw new Error("dump hash changed before retention cleanup");
          record[attempt].dumpRemoved = true;
          await rm(dump);
        }
      } catch (error) {
        record.failure =
          error instanceof Error ? error.message : "unknown failure";
      } finally {
        const cleanupStart = Date.now();
        try {
          const clean = await invoke([
            "cleanup",
            "--job",
            job,
            "--out",
            jobOut,
          ]);
          record.cleanup = {
            exit: clean.exit,
            wallMs: Date.now() - cleanupStart,
            status: clean.envelope.status,
          };
          if (clean.exit !== 0 || clean.envelope.status !== "CLEANED")
            record.failure ??= "cleanup failed";
        } catch (error) {
          record.cleanup = { exit: 255, wallMs: Date.now() - cleanupStart };
          record.failure ??= String(error);
        }
        currentContainer = undefined;
        sampledJobDir = undefined;
        sampling = false;
        await sampler;
        record.peakOwnedPostgresBytes = peakContainerBytes;
        record.peakPrivateBytes = peakPrivateBytes;
        record.hostFreeBytesAfterCleanup =
          (await statfs(out)).bavail * (await statfs(out)).bsize;
        record.retainedPrivateBytes = await directoryBytes(jobOut).catch(
          () => 0,
        );
        record.endUtc = new Date().toISOString();
      }
    }
} finally {
  sampling = false;
}
const successful = records.filter((r) => !r.failure && r.cleanup?.exit === 0);
const measuredBySize = sizes.flatMap((rows) => {
  const cycles = successful.filter((cycle) => cycle.rows === rows);
  if (!cycles.length) return [];
  const times = cycles
    .map(
      (r) =>
        r.prepare.wallMs + r.base.wallMs + r.control.wallMs + r.cleanup.wallMs,
    )
    .sort((a, b) => a - b);
  return [
    {
      rows,
      completedCycles: cycles.length,
      minimumCycleMs: times[0]!,
      medianCycleMs: times[Math.floor(times.length / 2)]!,
      maxRetainedPrivateBytes: Math.max(
        ...cycles.map((cycle) => cycle.retainedPrivateBytes),
      ),
    },
  ];
});
const targetMs = 7 * 60 * 60 * 1000;
const retentionBudgetBytes = 8 * 1024 ** 3;
const queue = [];
let minimumEstimatedMs = 0;
let medianEstimatedMs = 0;
let estimatedRetainedBytes = 0;
if (
  measuredBySize.length === sizes.length &&
  successful.length === records.length
) {
  while (minimumEstimatedMs < targetMs && queue.length < 10000) {
    const index: number = queue.length;
    const cost = measuredBySize[index % measuredBySize.length]!;
    if (
      estimatedRetainedBytes + cost.maxRetainedPrivateBytes >
      retentionBudgetBytes
    )
      break;
    const rows = cost.rows;
    queue.push({
      job: `h3-${String(index + 1).padStart(5, "0")}`,
      seed: 910001 + index * 104729,
      rows,
      policies: ["base", "accepted-candidate"],
      expected: {
        base: {
          status: "MISMATCH",
          expected: rows,
          actual: rows - 3,
          missing: [rows - 2, rows - 1, rows],
          extra: [],
          changed: [],
        },
        candidate: {
          status: "MATCH",
          expected: rows,
          actual: rows,
          missing: [],
          extra: [],
          changed: [],
        },
      },
      measuredCost: {
        medianCycleMs: cost.medianCycleMs,
        minimumCycleMs: cost.minimumCycleMs,
        basis: "local synthetic control",
      },
      concurrency: 1,
      maxRetainedPrivateBytes: cost.maxRetainedPrivateBytes,
    });
    minimumEstimatedMs += cost.minimumCycleMs;
    medianEstimatedMs += cost.medianCycleMs;
    estimatedRetainedBytes += cost.maxRetainedPrivateBytes;
  }
  await writeFile(
    resolve(out, "h3-queue.jsonl"),
    `${queue.map((item) => JSON.stringify(item)).join("\n")}\n`,
    { mode: 0o600, flag: "wx" },
  );
}
const planning = {
  sizes,
  cyclesPerSize: 5,
  maxRows: Math.max(...sizes),
  control: "unchanged scratch-only synthetic control",
  concurrency: 1,
  measuredBySize,
  jobs: queue.length,
  targetMs,
  minimumEstimatedMs,
  medianEstimatedMs,
  estimatedRetainedBytes,
  retentionBudgetBytes,
  targetMet: minimumEstimatedMs >= targetMs,
};
const report = { version: 1, actualMeasurements: records, planning };
await writeFile(
  resolve(out, "profile-report.json"),
  `${JSON.stringify(report, null, 2)}\n`,
  { mode: 0o600, flag: "wx" },
);
if (records.some((r) => r.failure) || !planning.targetMet) process.exitCode = 1;
process.stdout.write(
  `PROFILE ${JSON.stringify({ output: out, cycles: records.length, failures: records.filter((r) => r.failure).length, plannedJobs: queue.length, targetMet: planning.targetMet })}\n`,
);
