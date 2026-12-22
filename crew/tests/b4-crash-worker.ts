/**
 * TEST-ONLY worker script used by b4-crash-resume.test.ts to simulate a real
 * mid-verification SIGKILL and subsequent Omega checkpoint resume across two PIDs.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { EngineRunner } from "../src/engine-runner.js";
import { executeRestoreProofRun } from "../src/workflow.js";
import type { DiagnosisRunner } from "../src/agents.js";
import type { RepairInvoker } from "../src/repair.js";

const require = createRequire(import.meta.url);
const tsxCliPath = require.resolve("tsx/cli");
const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, "..", "..");
const fakeEnginePath = path.join(thisDir, "fake-engine.ts");

async function main(): Promise<void> {
  const mode = (process.argv[2] as "start" | "resume") ?? "start";
  const runId = process.argv[3]!;
  const stateRoot = process.argv[4]!;
  const basePolicyPath = process.argv[5]!;
  const crashAtStep = process.env.RP_TEST_CRASH_AT;

  const engineRunner = new EngineRunner({
    repoRoot,
    timeoutMs: 10_000,
    targetOverride: {
      command: process.execPath,
      baseArgs: [tsxCliPath, fakeEnginePath],
      allowFakeEngine: true
    }
  });

  const diagnosisRunner: DiagnosisRunner = {
    async investigate(input) {
      return {
        diagnosis: "[TEST ONLY] public.orders_recent is excluded in policy.ts",
        affectedTable: "public.orders_recent",
        evidenceIds: [...input.mismatch.missing],
        action: "REPAIR",
        provider: "test_fixture",
        traceId: `test-trace-${process.pid}`,
        isTestFixture: true
      };
    },
    async coordinate() {
      return {
        scopedRequest: "[TEST ONLY] Remove public.orders_recent, keep public.scratch.",
        provider: "test_fixture",
        traceId: `test-coord-${process.pid}`
      };
    }
  };

  const repairInvoker: RepairInvoker = {
    kind: "test_fixture",
    async invoke(sandboxDir) {
      fs.writeFileSync(
        path.join(sandboxDir, "policy.ts"),
        'export const excludedData = ["public.scratch"];\n',
        "utf8"
      );
      return { exitCode: 0, stderr: "[TEST ONLY] mock tirion edit", timedOut: false };
    }
  };

  const summary = await executeRestoreProofRun(
    {
      repoRoot,
      stateRoot,
      runId,
      plan: {
        jobs: [{ job: "crash-j01", seed: 42, rows: 1000 }]
      },
      engineRunner,
      diagnosisRunner,
      repairInvoker,
      basePolicyPath,
      pinnedCommit: "pinned-test-commit-sha",
      isTestFixture: true,
      onBeforeStep: async (step) => {
        if (crashAtStep && step === crashAtStep) {
          process.stdout.write(`READY_FOR_KILL:${step}:${process.pid}\n`);
          // Wait until parent sends SIGKILL.
          await new Promise((resolve) => setTimeout(resolve, 15_000));
        }
      }
    },
    mode
  );

  process.stdout.write(
    `COMPLETED:${JSON.stringify({
      runId: summary.runId,
      pid: process.pid,
      tirionCalls: summary.ledger.totalTirionCalls,
      modelCalls: summary.ledger.totalModelCalls,
      patchHash: summary.ledger.savedPatch?.candidateHash,
      checkpoints: summary.ledger.checkpointCount,
      lastCandidateAttempt: summary.ledger.jobs["crash-j01"]?.lastCandidateAttempt,
      jobStatus: summary.ledger.jobs["crash-j01"]?.status,
      workerPids: summary.ledger.workerPids
    })}\n`
  );
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
