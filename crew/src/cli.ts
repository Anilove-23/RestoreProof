import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "./doctor.js";
import { assertRealEngineTarget } from "./engine-runner.js";

function resolveRepoRoot(): string {
  const thisFile = fileURLToPath(import.meta.url);
  // crew/src/cli.ts -> repoRoot is ../..
  return path.resolve(path.dirname(thisFile), "..", "..");
}

function printHelp(): void {
  process.stdout.write(
    [
      "RestoreProof crew CLI",
      "",
      "Commands:",
      "  doctor                              Check runtime, packages, Docker, credentials, Tirion, disk, Sonar",
      "  start --run <id> --plan <path>      Start a workflow run (available in B4/B6)",
      "  resume --run <id>                   Resume an interrupted workflow run (available in B4/B6)",
      ""
    ].join("\n")
  );
}

async function main(): Promise<void> {
  const repoRoot = resolveRepoRoot();
  const [command] = process.argv.slice(2);

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    process.exitCode = 0;
    return;
  }

  // Real CLI always refuses fake engine overrides
  assertRealEngineTarget(repoRoot);

  if (command === "doctor") {
    const report = await runDoctor(repoRoot);
    const jsonFlag = process.argv.includes("--json");
    if (jsonFlag) {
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
    process.stderr.write(
      `Command '${command}' is scheduled for B4/B6 after B0-B3 completion and H1 engine integration.\n`
    );
    process.exitCode = 2;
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
