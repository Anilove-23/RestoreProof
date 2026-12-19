import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createOmega, agent, tool } from "@future-agi/omega-sdk";
import { createWorkflowCheckpointer, FileWorkflowRunStore } from "@future-agi/omega-core";
import { createTenantScopedMemoryStore } from "@future-agi/omega-memory";
import { readEnvFile, runDoctor } from "../src/doctor.js";

const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, "..", "..");

describe("B0 Omega SDK types & Doctor smoke checks", () => {
  it("resolves pinned @future-agi/omega-* exports", () => {
    expect(typeof createOmega).toBe("function");
    expect(typeof agent).toBe("function");
    expect(typeof tool).toBe("function");
    expect(typeof createWorkflowCheckpointer).toBe("function");
    expect(typeof FileWorkflowRunStore).toBe("function");
    expect(typeof createTenantScopedMemoryStore).toBe("function");
  });

  it("doctor runs cleanly without exposing secret values", async () => {
    const report = await runDoctor(repoRoot);
    expect(report.checks.length).toBeGreaterThanOrEqual(8);
    expect(report.checks.find((c) => c.id === "omega_packages")?.status).toBe("PASS");
    expect(report.checks.find((c) => c.id === "directories")?.status).not.toBe("FAIL");
  });

  it("readEnvFile parses quoted and unquoted values with inline comments", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "rp-env-"));
    try {
      const envPath = path.join(tmpDir, ".env");
      fs.writeFileSync(
        envPath,
        [
          "# comment",
          'SONAR_TOKEN="tok-quoted" # inline comment',
          "GITHUB_TOKEN=tok-plain # trailing comment",
          "export OPENAI_API_KEY='tok-single'",
          "EMPTY_KEY="
        ].join("\n"),
        "utf8"
      );
      const parsed = readEnvFile(envPath);
      expect(parsed.SONAR_TOKEN).toBe("tok-quoted");
      expect(parsed.GITHUB_TOKEN).toBe("tok-plain");
      expect(parsed.OPENAI_API_KEY).toBe("tok-single");
      expect(parsed.EMPTY_KEY).toBeUndefined();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
