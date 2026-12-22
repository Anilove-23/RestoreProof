import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { checkSonarQualityGate } from "../src/gate.js";
import { createInitialLedger } from "../src/ledger.js";
import { writeRunReportMarkdown } from "../src/report.js";
import { loadRunPlan } from "../src/workflow.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, "..", "..");

describe("B5 SonarQube gate & B6 plans/reporting", () => {
  it("keeps draft blocked (UNAVAILABLE) when Sonar credentials are absent", async () => {
    const res = await checkSonarQualityGate({
      projectKey: "restoreproof",
      organization: "replace-with-sonar-org",
      prNumber: 1,
      expectedCommitSha: "abc123"
    });
    expect(res.status).toBe("UNAVAILABLE");
    expect(res.blocked).toBe(true);
  });

  it("loads pilot.json plan and writes local Markdown report even when remote gate is unavailable", () => {
    const plan = loadRunPlan(path.join(repoRoot, "crew", "plans", "pilot.json"));
    expect(plan.jobs.length).toBe(1);
    expect(plan.jobs[0]?.rows).toBe(1000);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rp-rep-"));
    try {
      const reportPath = path.join(tmpDir, "report.md");
      const ledger = createInitialLedger({
        runId: "rep01",
        pinnedCommit: "ce51e45",
        isTestFixture: true
      });
      const md = writeRunReportMarkdown({ outputPath: reportPath, ledger });
      expect(md).toContain("TEST ONLY");
      expect(md).toContain("UNAVAILABLE");
      expect(fs.existsSync(reportPath)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
