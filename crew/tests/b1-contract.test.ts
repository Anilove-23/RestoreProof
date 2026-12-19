import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  resolveEvidencePath,
  validateEngineOutcome
} from "../src/contract.js";
import {
  createProductionEngineRunner,
  EngineRunner,
  FakeEngineRefusedError
} from "../src/engine-runner.js";

const require = createRequire(import.meta.url);
const tsxCliPath = require.resolve("tsx/cli");
const thisDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(thisDir, "..", "..");
const fakeEnginePath = path.join(thisDir, "fake-engine.ts");
const examplesDir = path.join(repoRoot, "contracts", "v1", "examples");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeRunner(timeoutMs = 5000): EngineRunner {
  return new EngineRunner({
    repoRoot,
    timeoutMs,
    targetOverride: {
      command: process.execPath,
      baseArgs: [tsxCliPath, fakeEnginePath],
      allowFakeEngine: true
    }
  });
}

afterEach(() => {
  delete process.env.RP_FAKE_SCENARIO;
  delete process.env.RP_ENGINE_MODE;
  delete process.env.RESTOREPROOF_FAKE_ENGINE;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Shared Interface v1 contract examples (TEST ONLY fixtures)", () => {
  it("validates READY, MISMATCH, MATCH, ERROR, and CLEANED contract examples", () => {
    const tmpOut = makeTempDir("rp-examples-");
    const readyJson = fs.readFileSync(path.join(examplesDir, "ready.example.json"), "utf8");
    const mismatchJson = fs.readFileSync(path.join(examplesDir, "mismatch.example.json"), "utf8");
    const matchJson = fs.readFileSync(path.join(examplesDir, "match.example.json"), "utf8");
    const errorJson = fs.readFileSync(path.join(examplesDir, "error.example.json"), "utf8");
    const cleanedJson = fs.readFileSync(path.join(examplesDir, "cleaned.example.json"), "utf8");

    const ready = validateEngineOutcome({
      op: "prepare",
      job: "j01",
      outDirAbs: tmpOut,
      exitCode: 0,
      signal: null,
      stdout: readyJson,
      stderr: ""
    });
    expect(ready.ok).toBe(true);
    expect(ready.result.status).toBe("READY");
    const refHash = ready.result.status === "READY" ? ready.result.referenceHash : "";

    const mismatch = validateEngineOutcome({
      op: "check",
      job: "j01",
      attempt: "base",
      expectedReferenceHash: refHash,
      outDirAbs: tmpOut,
      exitCode: 10,
      signal: null,
      stdout: mismatchJson,
      stderr: ""
    });
    expect(mismatch.ok).toBe(true);
    expect(mismatch.result.status).toBe("MISMATCH");

    const match = validateEngineOutcome({
      op: "check",
      job: "j01",
      attempt: "cand-01",
      expectedReferenceHash: refHash,
      outDirAbs: tmpOut,
      exitCode: 0,
      signal: null,
      stdout: matchJson,
      stderr: ""
    });
    expect(match.ok).toBe(true);
    expect(match.result.status).toBe("MATCH");

    const err = validateEngineOutcome({
      op: "check",
      job: "j01",
      attempt: "err-01",
      outDirAbs: tmpOut,
      exitCode: 20,
      signal: null,
      stdout: errorJson,
      stderr: ""
    });
    expect(err.ok).toBe(false);
    expect(err.result.status).toBe("ERROR");

    const cleaned = validateEngineOutcome({
      op: "cleanup",
      job: "j01",
      outDirAbs: tmpOut,
      exitCode: 0,
      signal: null,
      stdout: cleanedJson,
      stderr: ""
    });
    expect(cleaned.ok).toBe(true);
    expect(cleaned.result.status).toBe("CLEANED");
  });

  it("rejects evidence path traversal and absolute paths", () => {
    const tmpOut = makeTempDir("rp-ev-");
    expect(() => resolveEvidencePath(tmpOut, "../secret.json")).toThrow();
    expect(() => resolveEvidencePath(tmpOut, path.join(tmpOut, "ok.json"))).toThrow();
    expect(resolveEvidencePath(tmpOut, "base/result.json")).toBe(
      path.resolve(tmpOut, "base/result.json")
    );
  });
});

describe("B1 fake engine child-process boundary & error handling", () => {
  it("runs prepare -> MISMATCH (exit 10) -> MATCH (exit 0) -> cleanup with TEST ONLY logs", async () => {
    const runner = makeFakeRunner();
    const outDir = makeTempDir("rp-b1-happy-");
    const basePolicy = path.join(outDir, "base.policy.ts");
    const fixedPolicy = path.join(outDir, "fixed.policy.ts");

    fs.writeFileSync(
      basePolicy,
      'export const excludedData = ["public.orders_recent", "public.scratch"];\n',
      "utf8"
    );
    fs.writeFileSync(
      fixedPolicy,
      'export const excludedData = ["public.scratch"];\n',
      "utf8"
    );

    const prep = await runner.prepare({ job: "j01", seed: 42, rows: 1000, outDir });
    expect(prep.ok).toBe(true);
    expect(prep.result.status).toBe("READY");
    expect(prep.stderrRedacted).toContain("TEST ONLY");
    const refHash = prep.result.status === "READY" ? prep.result.referenceHash : "";

    const baseCheck = await runner.check({
      job: "j01",
      policyFile: basePolicy,
      attempt: "base",
      outDir,
      expectedReferenceHash: refHash
    });
    expect(baseCheck.ok).toBe(true);
    expect(baseCheck.rawExitCode).toBe(10);
    expect(baseCheck.result.status).toBe("MISMATCH");
    if (baseCheck.result.status === "MISMATCH") {
      expect(baseCheck.result.missing).toEqual([998, 999, 1000]);
      expect(baseCheck.result.restoreOk).toBe(true);
    }

    const candCheck = await runner.check({
      job: "j01",
      policyFile: fixedPolicy,
      attempt: "cand-01",
      outDir,
      expectedReferenceHash: refHash
    });
    expect(candCheck.ok).toBe(true);
    expect(candCheck.rawExitCode).toBe(0);
    expect(candCheck.result.status).toBe("MATCH");

    const clean = await runner.cleanup({ job: "j01", outDir });
    expect(clean.ok).toBe(true);
    expect(clean.result.status).toBe("CLEANED");
  });

  it("handles ERROR (exit 20), malformed JSON, multi-JSON, timeout, wrong-job, wrong-attempt, traversal, bad exit, stale hash, unsorted IDs", async () => {
    const outDir = makeTempDir("rp-b1-errors-");
    const policy = path.join(outDir, "policy.ts");
    fs.writeFileSync(
      policy,
      'export const excludedData = ["public.orders_recent", "public.scratch"];\n',
      "utf8"
    );

    const runner = makeFakeRunner(5000);
    const prep = await runner.prepare({ job: "j02", seed: 42, rows: 1000, outDir });
    const refHash = prep.result.status === "READY" ? prep.result.referenceHash : "";

    const cases: Array<{ scenario: string; expectedCode: string; timeoutMs?: number }> = [
      { scenario: "error", expectedCode: "RESTORE_FAILED" },
      { scenario: "malformed-json", expectedCode: "MALFORMED_OUTPUT" },
      { scenario: "multi-json", expectedCode: "MALFORMED_OUTPUT" },
      { scenario: "timeout", expectedCode: "TIMEOUT", timeoutMs: 250 },
      { scenario: "wrong-job", expectedCode: "JOB_MISMATCH" },
      { scenario: "wrong-attempt", expectedCode: "ATTEMPT_MISMATCH" },
      { scenario: "path-traversal", expectedCode: "EVIDENCE_PATH_INVALID" },
      { scenario: "bad-exit-mismatch", expectedCode: "EXIT_STATUS_MISMATCH" },
      { scenario: "unknown-exit", expectedCode: "UNKNOWN_EXIT" },
      { scenario: "stale-hash", expectedCode: "CONTRACT_VIOLATION" },
      { scenario: "unsorted-ids", expectedCode: "CONTRACT_VIOLATION" }
    ];

    for (const tc of cases) {
      process.env.RP_FAKE_SCENARIO = tc.scenario;
      const r = makeFakeRunner(tc.timeoutMs ?? 5000);
      const res = await r.check({
        job: "j02",
        policyFile: policy,
        attempt: `att-${tc.scenario}`,
        outDir,
        expectedReferenceHash: refHash
      });
      expect(res.ok, `scenario=${tc.scenario}`).toBe(false);
      expect(res.result.status, `scenario=${tc.scenario}`).toBe("ERROR");
      if (res.result.status === "ERROR") {
        expect(res.result.code, `scenario=${tc.scenario}`).toBe(tc.expectedCode);
      }
    }
  });

  it("refuses fake executables and fake env overrides in production runner", () => {
    expect(() =>
      new EngineRunner({
        repoRoot,
        targetOverride: {
          command: process.execPath,
          baseArgs: [tsxCliPath, fakeEnginePath],
          allowFakeEngine: false
        }
      })
    ).toThrow(FakeEngineRefusedError);

    process.env.RP_ENGINE_MODE = "fake";
    expect(() => createProductionEngineRunner(repoRoot)).toThrow(FakeEngineRefusedError);
  });
});
