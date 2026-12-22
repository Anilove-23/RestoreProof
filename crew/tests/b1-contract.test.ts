import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  redactText,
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

function makeFakeRunner(
  options: { timeoutMs?: number; maxOutputBytes?: number; scenario?: string } = {}
): EngineRunner {
  return new EngineRunner({
    repoRoot,
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
    targetOverride: {
      command: process.execPath,
      baseArgs: [tsxCliPath, fakeEnginePath],
      allowFakeEngine: true,
      ...(options.scenario !== undefined ? { env: { RP_FAKE_SCENARIO: options.scenario } } : {})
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

describe("Shared Interface v1 contract examples & invariants", () => {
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

  it("rejects traversal, backslash traversal, absolute paths, and allows ..result.json inside outDir", () => {
    const tmpOut = makeTempDir("rp-ev-");
    expect(() => resolveEvidencePath(tmpOut, "../secret.json")).toThrow();
    expect(() => resolveEvidencePath(tmpOut, "..\\secret.json")).toThrow();
    expect(() => resolveEvidencePath(tmpOut, "base/../../secret.json")).toThrow();
    expect(() => resolveEvidencePath(tmpOut, path.join(tmpOut, "ok.json"))).toThrow();
    expect(() => resolveEvidencePath(tmpOut, "/etc/passwd")).toThrow();
    expect(() => resolveEvidencePath(tmpOut, "C:foo/bar.json")).toThrow();
    expect(resolveEvidencePath(tmpOut, "base/result.json")).toBe(
      path.resolve(tmpOut, "base/result.json")
    );
    // Legitimate filename starting with two dots inside outDir must not be falsely rejected.
    expect(resolveEvidencePath(tmpOut, "..result.json")).toBe(
      path.resolve(tmpOut, "..result.json")
    );
    // Reject paths whose existing parent segment is a regular file, not a directory.
    const fileAsParent = path.join(tmpOut, "not-a-dir");
    fs.writeFileSync(fileAsParent, "x", "utf8");
    expect(() => resolveEvidencePath(tmpOut, "not-a-dir/result.json")).toThrow(/not a directory/);
  });

  it("rejects symlinks (including dangling symlinks) inside outDir that escape outDir (when OS permits symlinks)", () => {
    const tmpOut = makeTempDir("rp-sym-in-");
    const outsideDir = makeTempDir("rp-sym-out-");
    const outsideFile = path.join(outsideDir, "secret.json");
    fs.writeFileSync(outsideFile, "{}", "utf8");
    const linkPath = path.join(tmpOut, "escape-link.json");
    const danglingPath = path.join(tmpOut, "dangling-link.json");
    try {
      fs.symlinkSync(outsideFile, linkPath, "file");
      fs.symlinkSync(path.join(outsideDir, "does-not-exist.json"), danglingPath, "file");
    } catch {
      // Unprivileged Windows accounts may disallow file symlinks without Developer Mode.
      return;
    }
    expect(() => resolveEvidencePath(tmpOut, "escape-link.json")).toThrow(/symlink/);
    expect(() => resolveEvidencePath(tmpOut, "dangling-link.json")).toThrow(/symlink/);
  });

  it("rejects overlapping IDs, inconsistent counts, negative elapsedMs, and invalid job/attempt", () => {
    const tmpOut = makeTempDir("rp-inv-");
    const hash = "a".repeat(64);
    const makePayload = (overrides: Record<string, unknown>) =>
      JSON.stringify({
        v: 1,
        job: "j01",
        op: "check",
        status: "MISMATCH",
        evidence: "att1/result.json",
        attempt: "att1",
        restoreOk: true,
        expected: 10,
        actual: 9,
        missing: [10],
        extra: [],
        changed: [],
        referenceHash: hash,
        policyHash: hash,
        dumpHash: hash,
        elapsedMs: 12,
        ...overrides
      });

    // Overlapping missing & changed
    const overlap = validateEngineOutcome({
      op: "check",
      job: "j01",
      attempt: "att1",
      expectedReferenceHash: hash,
      outDirAbs: tmpOut,
      exitCode: 10,
      signal: null,
      stdout: makePayload({ changed: [10] }),
      stderr: ""
    });
    expect(overlap.ok).toBe(false);
    expect(overlap.result.status).toBe("ERROR");

    // Inconsistent count: expected 10 - missing 0 + extra 0 !== actual 9
    const badCount = validateEngineOutcome({
      op: "check",
      job: "j01",
      attempt: "att1",
      expectedReferenceHash: hash,
      outDirAbs: tmpOut,
      exitCode: 10,
      signal: null,
      stdout: makePayload({ missing: [] }),
      stderr: ""
    });
    expect(badCount.ok).toBe(false);

    // Negative elapsedMs
    const negElapsed = validateEngineOutcome({
      op: "check",
      job: "j01",
      attempt: "att1",
      expectedReferenceHash: hash,
      outDirAbs: tmpOut,
      exitCode: 10,
      signal: null,
      stdout: makePayload({ elapsedMs: -5 }),
      stderr: ""
    });
    expect(negElapsed.ok).toBe(false);

    // Invalid job/attempt produces safe synthetic evidence path
    const badJob = validateEngineOutcome({
      op: "check",
      job: "../evil",
      attempt: "../att",
      expectedReferenceHash: hash,
      outDirAbs: tmpOut,
      exitCode: 0,
      signal: null,
      stdout: "{}",
      stderr: ""
    });
    expect(badJob.ok).toBe(false);
    expect(badJob.result.evidence).not.toContain("..");
  });

  it("redacts Authorization Basic, URL query secrets, and JSON secret fields without over-redacting prose", () => {
    const raw =
      'Basic checks passed. Authorization: Basic dXNlcjpwYXNz postgres://u:p@db/x?password=pw123&token=tok99 {"apiKey":"my-secret-value"}';
    const clean = redactText(raw);
    expect(clean).toContain("Basic checks passed.");
    expect(clean).not.toContain("dXNlcjpwYXNz");
    expect(clean).not.toContain("u:p@");
    expect(clean).not.toContain("pw123");
    expect(clean).not.toContain("tok99");
    expect(clean).not.toContain("my-secret-value");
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

  it("handles ERROR (exit 20), malformed/multi JSON, timeout, overflow, policy mutation, wrong-job/attempt, traversal, bad/unknown exit, stale hash, unsorted/inconsistent counts", async () => {
    const outDir = makeTempDir("rp-b1-errors-");
    const runner = makeFakeRunner({ timeoutMs: 5000 });
    const prep = await runner.prepare({ job: "j02", seed: 42, rows: 1000, outDir });
    const refHash = prep.result.status === "READY" ? prep.result.referenceHash : "";

    const cases: Array<{
      scenario: string;
      expectedCode: string;
      timeoutMs?: number;
      maxOutputBytes?: number;
    }> = [
      { scenario: "error", expectedCode: "RESTORE_FAILED" },
      { scenario: "malformed-json", expectedCode: "MALFORMED_OUTPUT" },
      { scenario: "multi-json", expectedCode: "MALFORMED_OUTPUT" },
      { scenario: "timeout", expectedCode: "TIMEOUT", timeoutMs: 250 },
      { scenario: "flood-stdout", expectedCode: "OUTPUT_LIMIT_EXCEEDED", maxOutputBytes: 4096 },
      { scenario: "mutate-policy", expectedCode: "POLICY_MUTATED" },
      { scenario: "wrong-job", expectedCode: "JOB_MISMATCH" },
      { scenario: "wrong-attempt", expectedCode: "ATTEMPT_MISMATCH" },
      { scenario: "path-traversal", expectedCode: "EVIDENCE_PATH_INVALID" },
      { scenario: "bad-exit-mismatch", expectedCode: "EXIT_STATUS_MISMATCH" },
      { scenario: "unknown-exit", expectedCode: "UNKNOWN_EXIT" },
      { scenario: "stale-hash", expectedCode: "CONTRACT_VIOLATION" },
      { scenario: "unsorted-ids", expectedCode: "CONTRACT_VIOLATION" },
      { scenario: "inconsistent-counts", expectedCode: "CONTRACT_VIOLATION" }
    ];

    for (const tc of cases) {
      const policy = path.join(outDir, `policy-${tc.scenario}.ts`);
      fs.writeFileSync(
        policy,
        'export const excludedData = ["public.orders_recent", "public.scratch"];\n',
        "utf8"
      );
      const r = makeFakeRunner({
        timeoutMs: tc.timeoutMs ?? 5000,
        ...(tc.maxOutputBytes !== undefined ? { maxOutputBytes: tc.maxOutputBytes } : {}),
        scenario: tc.scenario
      });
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

  it("refuses fake executables, renamed crew/tests paths (forward slashes), fake env overrides, and invalid prepare args", async () => {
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

    expect(() =>
      new EngineRunner({
        repoRoot,
        targetOverride: {
          command: process.execPath,
          baseArgs: [tsxCliPath, "crew/tests/renamed-mock.ts"],
          allowFakeEngine: false
        }
      })
    ).toThrow(FakeEngineRefusedError);

    process.env.RP_ENGINE_MODE = "fake";
    expect(() => createProductionEngineRunner(repoRoot)).toThrow(FakeEngineRefusedError);
    delete process.env.RP_ENGINE_MODE;

    const r = makeFakeRunner();
    const outDir = makeTempDir("rp-bad-prep-");
    await expect(r.prepare({ job: "j03", seed: 1.5, rows: 1000, outDir })).rejects.toThrow(/seed/);
    await expect(r.prepare({ job: "j03", seed: 42, rows: 0, outDir })).rejects.toThrow(/rows/);
  });
});
