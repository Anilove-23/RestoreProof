import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "./doctor.js";
import { assertRealEngineTarget, createProductionEngineRunner } from "./engine-runner.js";
import { checkSonarQualityGate } from "./gate.js";
import { executeRestoreProofRun, loadRunPlan, resolveGitHeadCommit } from "./workflow.js";

function resolveRepoRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  return path.resolve(path.dirname(thisFile), "..", "..");
}

function getFlagValue(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function printHelp(): void {
  process.stdout.write(
    [
      "RestoreProof crew CLI",
      "",
      "Commands:",
      "  doctor                                          Check runtime, packages, Docker, credentials, Tirion, disk, Sonar",
      "  start --run <id> --plan <path> [--state-dir D]  Start a new run (refuses reused run IDs and fake engines)",
      "  resume --run <id> [--plan <path>] [--state-dir] Resume an interrupted run from its Omega checkpoint & ledger",
      "  gate --commit <sha> [--pr <num>]                Check SonarQube Cloud quality gate bound to commit/PR",
      ""
    ].join("\n")
  );
}

async function main(): Promise<void> {
  const repoRoot = resolveRepoRoot();
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    process.exitCode = 0;
    return;
  }

  // Real CLI always refuses fake engine overrides.
  assertRealEngineTarget(repoRoot);

  const stateRoot = path.resolve(
    getFlagValue(argv, "--state-dir") ??
      process.env.RP_STATE_DIR ??
      path.join(repoRoot, ".rp")
  );

  if (command === "doctor") {
    const report = await runDoctor(repoRoot);
    if (argv.includes("--json")) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`RestoreProof Doctor (${report.timestampUtc})\n`);
      process.stdout.write(`Repo root: ${report.repoRoot}\n\n`);
      for (const check of report.checks) {
        process.stdout.write(`[${check.status}] ${check.label}: ${check.detail}\n`);
      }
      process.stdout.write(`\nOverall: ${report.ok ? "READY" : "INCOMPLETE / BLOCKED"}\n`);
    }
    process.exitCode = report.ok ? 0 : 1;
    return;
  }

  if (command === "start" || command === "resume") {
    const runId = getFlagValue(argv, "--run");
    const planFlag = getFlagValue(argv, "--plan");
    if (!runId) {
      process.stderr.write(`Missing required --run <id> for '${command}'\n`);
      process.exitCode = 2;
      return;
    }
    if (command === "start" && !planFlag) {
      process.stderr.write("Missing required --plan <path> for 'start'\n");
      process.exitCode = 2;
      return;
    }

    const planPath = planFlag ?? path.join(stateRoot, "runs", runId, "plan.json");
    if (!fs.existsSync(planPath)) {
      process.stderr.write(`Plan file not found: ${planPath}\n`);
      process.exitCode = 2;
      return;
    }
    const plan = loadRunPlan(planPath);
    if (command === "start") {
      const savedPlanPath = path.join(stateRoot, "runs", runId, "plan.json");
      fs.mkdirSync(path.dirname(savedPlanPath), { recursive: true });
      fs.writeFileSync(savedPlanPath, `${JSON.stringify(plan, null, 2)}\n`, "utf8");
    }

    const engineRunner = createProductionEngineRunner(repoRoot);
    const prFlag = getFlagValue(argv, "--pr");
    const prNumber = prFlag ? Number(prFlag) : null;
    const summary = await executeRestoreProofRun(
      {
        repoRoot,
        stateRoot,
        runId,
        plan,
        engineRunner,
        prNumber: prNumber !== null && Number.isSafeInteger(prNumber) ? prNumber : null,
        isTestFixture: false
      },
      command
    );

    process.stdout.write(
      `${JSON.stringify(
        {
          runId: summary.runId,
          checkpoints: summary.ledger.checkpointCount,
          tirionCalls: summary.ledger.totalTirionCalls,
          modelCalls: summary.ledger.totalModelCalls,
          reportPath: summary.reportPath,
          eventsPath: summary.eventsPath,
          gateStatus: summary.gateResult?.status ?? summary.ledger.lastGateStatus ?? "UNAVAILABLE",
          ...(summary.stoppedReason ? { stoppedReason: summary.stoppedReason } : {})
        },
        null,
        2
      )}\n`
    );
    const hasErrors = Object.values(summary.ledger.jobs).some(
      (j) => j.status === "ERROR" || j.status === "BLOCKED"
    );
    process.exitCode = hasErrors ? 1 : 0;
    return;
  }

  if (command === "gate") {
    const commitSha = getFlagValue(argv, "--commit") ?? resolveGitHeadCommit(repoRoot);
    const prFlag = getFlagValue(argv, "--pr");
    const prNumber = prFlag ? Number(prFlag) : null;
    const result = await checkSonarQualityGate({
      projectKey: process.env.SONAR_PROJECT_KEY ?? "restoreproof",
      organization: process.env.SONAR_ORG ?? "",
      prNumber: prNumber !== null && Number.isSafeInteger(prNumber) ? prNumber : null,
      expectedCommitSha: commitSha,
      ...(process.env.SONAR_TOKEN ? { sonarToken: process.env.SONAR_TOKEN } : {})
    });
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.blocked ? 1 : 0;
    return;
  }

  process.stderr.write(`Unknown command: ${command}\n`);
  printHelp();
  process.exitCode = 2;
}

main().catch((err) => {
  process.stderr.write(`CLI error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
