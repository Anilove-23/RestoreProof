import fs from "node:fs";
import path from "node:path";
import type { QualityGateResult } from "./gate.js";
import type { RunLedger } from "./ledger.js";

export interface ReportParams {
  readonly outputPath: string;
  readonly ledger: RunLedger;
  readonly gateResult?: QualityGateResult;
}

/**
 * Generates the local Markdown morning/run report (always written even when remote Sonar gate is blocked).
 */
export function writeRunReportMarkdown(params: ReportParams): string {
  const { ledger, gateResult } = params;
  const jobs = Object.values(ledger.jobs).sort((a, b) => a.job.localeCompare(b.job));
  const matched = jobs.filter((j) => j.status === "MATCH").length;
  const needsReview = jobs.filter((j) => j.status === "NEEDS_REVIEW").length;
  const errors = jobs.filter((j) => j.status === "ERROR" || j.status === "BLOCKED").length;
  const modeLabel = ledger.isTestFixture ? "TEST ONLY (fixture/mock run — not live qualification)" : "LIVE";

  const lines: string[] = [
    `# RestoreProof Run Report — \`${ledger.runId}\``,
    "",
    `- **Mode**: ${modeLabel}`,
    `- **Pinned commit**: \`${ledger.pinnedCommit}\``,
    `- **Started (UTC)**: ${ledger.createdAtUtc}`,
    `- **Updated (UTC)**: ${ledger.updatedAtUtc}`,
    `- **Worker PIDs observed**: ${ledger.workerPids.join(", ")}`,
    `- **Checkpoints saved**: ${ledger.checkpointCount}`,
    `- **Total Tirion invocations**: ${ledger.totalTirionCalls}`,
    `- **Total Omega model calls**: ${ledger.totalModelCalls}`,
    `- **Jobs summary**: ${jobs.length} total (${matched} MATCH, ${needsReview} NEEDS_REVIEW, ${errors} ERROR/BLOCKED)`,
    ""
  ];

  if (ledger.savedPatch) {
    lines.push(
      "## Saved Repair Patch",
      "",
      `- **Patch file**: \`${ledger.savedPatch.patchPath}\``,
      `- **Source policy SHA-256**: \`${ledger.savedPatch.sourceDigest}\``,
      `- **Candidate policy SHA-256**: \`${ledger.savedPatch.candidateHash}\``,
      `- **Base commit**: \`${ledger.savedPatch.baseCommit}\``,
      ""
    );
  }

  lines.push("## Quality Gate & Review", "");
  if (gateResult) {
    lines.push(
      `- **SonarQube status**: \`${gateResult.status}\` (blocked: \`${String(gateResult.blocked)}\`)`,
      `- **Project / PR / Commit**: \`${gateResult.projectKey}\` / ${gateResult.prNumber ?? "none"} / \`${gateResult.commitSha}\``,
      `- **Analysis link**: ${gateResult.analysisLink ?? "unavailable"}`,
      `- **Detail**: ${gateResult.detail}`
    );
    if (gateResult.findings.length > 0) {
      lines.push("- **Findings**:");
      for (const f of gateResult.findings) {
        lines.push(`  - ${f}`);
      }
    }
  } else {
    lines.push(
      `- **SonarQube status**: \`${ledger.lastGateStatus ?? "UNAVAILABLE"}\``,
      `- **Analysis link**: ${ledger.lastGateLink ?? "unavailable"}`
    );
  }
  if (ledger.prRecord) {
    lines.push(
      `- **Draft PR**: ${ledger.prRecord.prUrl ?? `branch ${ledger.prRecord.branch} (PR not opened)`}`
    );
  }
  lines.push(
    "- **Next human decision**: Review the saved `policy.patch`, verify SonarQube gate passes for the exact candidate commit, and merge manually (auto-merge is disabled).",
    ""
  );

  lines.push(
    "## Job Results",
    "",
    "| Job | Rows | Seed | Baseline | Missing IDs | Candidate Attempt | Final Status | Time (ms) | Notes |",
    "| --- | ---: | ---: | -------- | ----------- | ----------------- | ------------ | --------: | ----- |"
  );

  for (const job of jobs) {
    const missingStr = job.missingIds && job.missingIds.length > 0 ? job.missingIds.join(",") : "—";
    const notes = job.errorCode ? `${job.errorCode}: ${job.errorMessage ?? ""}` : job.patchHash ? `patch=${job.patchHash.slice(0, 12)}` : "—";
    lines.push(
      `| \`${job.job}\` | ${job.rows} | ${job.seed} | ${job.baselineStatus ?? "—"} | ${missingStr} | ${job.lastCandidateAttempt ?? "—"} | **${job.status}** | ${job.elapsedMs ?? "—"} | ${notes} |`
    );
  }
  lines.push("");

  const markdown = lines.join("\n");
  fs.mkdirSync(path.dirname(params.outputPath), { recursive: true });
  fs.writeFileSync(params.outputPath, markdown, "utf8");
  return markdown;
}
