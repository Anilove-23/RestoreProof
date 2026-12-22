import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createLiveOmegaDiagnosisRunner,
  evaluateRepairGuard,
  ModelUnavailableError,
  parseInvestigatorDiagnosis
} from "../src/agents.js";
import { validateEngineOutcome } from "../src/contract.js";
import {
  createRealTirionInvoker,
  runBoundedRepair,
  TirionUnavailableError,
  validateRepairSandbox,
  type RepairInvoker
} from "../src/repair.js";

const BASE_POLICY = 'export const excludedData = ["public.orders_recent", "public.scratch"];\n';
const FIXED_POLICY = 'export const excludedData = ["public.scratch"];\n';
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d && fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("Real Person 1 A0-A5 response envelopes vs crew v1 validator", () => {
  it("validates Person 1 READY, MISMATCH, MATCH, and ERROR shapes", () => {
    const outDir = makeTempDir("rp-p1-env-");
    const refHash = "35e0cd4a5ed958b91a45c67c9ed4f85214370f11d9a5b04b5fa9971fd56e856a";

    const ready = validateEngineOutcome({
      op: "prepare",
      job: "pilot-a0a1-final",
      outDirAbs: outDir,
      exitCode: 0,
      signal: null,
      stdout: JSON.stringify({
        v: 1,
        job: "pilot-a0a1-final",
        op: "prepare",
        status: "READY",
        evidence: "reference.jsonl",
        referenceHash: refHash
      }),
      stderr: ""
    });
    expect(ready.ok).toBe(true);
    expect(ready.result.status).toBe("READY");

    const mismatch = validateEngineOutcome({
      op: "check",
      job: "pilot-a0a1-final",
      attempt: "base",
      expectedReferenceHash: refHash,
      outDirAbs: outDir,
      exitCode: 10,
      signal: null,
      stdout: JSON.stringify({
        v: 1,
        job: "pilot-a0a1-final",
        op: "check",
        status: "MISMATCH",
        evidence: "attempts/base/result.json",
        attempt: "base",
        restoreOk: true,
        expected: 1000,
        actual: 997,
        missing: [998, 999, 1000],
        extra: [],
        changed: [],
        referenceHash: refHash,
        policyHash: "d89cabb07469c673f5fa6422f595338bc32ebcec9d72aedc703ff9f2ed04e05f",
        dumpHash: "9817eeedcc471ecbe1cb233e94e2ecc0ddfa5c331a0e2f6a1cd6942982b5ce14",
        clientVersion: "pg_dump (PostgreSQL) 16.13",
        dumpExit: 0,
        restoreExit: 0,
        elapsedMs: 2566
      }),
      stderr: ""
    });
    expect(mismatch.ok).toBe(true);
    expect(mismatch.result.status).toBe("MISMATCH");

    // Top-level engine/src/cli.ts error omits `attempt` — preserve its real code instead of ATTEMPT_MISMATCH.
    const topErr = validateEngineOutcome({
      op: "check",
      job: "pilot-a0a1-final",
      attempt: "base",
      outDirAbs: outDir,
      exitCode: 20,
      signal: null,
      stdout: JSON.stringify({
        v: 1,
        job: "pilot-a0a1-final",
        op: "check",
        status: "ERROR",
        evidence: "error.json",
        code: "POLICY_SYMLINK",
        message: "POLICY_SYMLINK"
      }),
      stderr: "POLICY_SYMLINK\n"
    });
    expect(topErr.ok).toBe(false);
    expect(topErr.result.status).toBe("ERROR");
    if (topErr.result.status === "ERROR") {
      expect(topErr.result.code).toBe("POLICY_SYMLINK");
    }
  });
});

describe("B2 Omega diagnosis parser & deterministic repair guard", () => {
  const hash = "a".repeat(64);
  const mismatch = {
    v: 1 as const,
    job: "j01",
    op: "check" as const,
    status: "MISMATCH" as const,
    evidence: "attempts/base/result.json",
    attempt: "base",
    restoreOk: true as const,
    expected: 1000,
    actual: 997,
    missing: [998, 999, 1000],
    extra: [],
    changed: [],
    referenceHash: hash,
    policyHash: hash,
    dumpHash: hash
  };

  it("routes clean MATCH to report and ERROR to NEEDS_REVIEW", () => {
    expect(
      evaluateRepairGuard({
        baseline: { ...mismatch, status: "MATCH", actual: 1000, missing: [] },
        basePolicyText: BASE_POLICY
      }).decision
    ).toBe("ROUTE_REPORT");

    expect(
      evaluateRepairGuard({
        baseline: {
          v: 1,
          job: "j01",
          op: "check",
          status: "ERROR",
          evidence: "error.json",
          code: "RESTORE_FAILED",
          message: "pg_restore failed"
        },
        basePolicyText: BASE_POLICY
      }).decision
    ).toBe("NEEDS_REVIEW");
  });

  it("permits repair only for public.orders_recent exclusion defect and escalates all others", () => {
    const validDiag = parseInvestigatorDiagnosis(
      JSON.stringify({
        diagnosis: "public.orders_recent is excluded in policy.ts",
        affectedTable: "public.orders_recent",
        evidenceIds: [1000, 998, 999],
        action: "REPAIR"
      }),
      { provider: "test_fixture", isTestFixture: true }
    );
    expect(validDiag.evidenceIds).toEqual([998, 999, 1000]);

    const approved = evaluateRepairGuard({
      baseline: mismatch,
      basePolicyText: BASE_POLICY,
      diagnosis: validDiag
    });
    expect(approved.decision).toBe("PERMIT_REPAIR");

    expect(
      evaluateRepairGuard({
        baseline: mismatch,
        basePolicyText: BASE_POLICY,
        diagnosis: { ...validDiag, affectedTable: "public.orders_archive" }
      }).decision
    ).toBe("ESCALATE");

    expect(
      evaluateRepairGuard({
        baseline: mismatch,
        basePolicyText: BASE_POLICY,
        diagnosis: { ...validDiag, action: "ESCALATE" }
      }).decision
    ).toBe("ESCALATE");

    expect(
      evaluateRepairGuard({
        baseline: { ...mismatch, changed: [1] },
        basePolicyText: BASE_POLICY,
        diagnosis: validDiag
      }).decision
    ).toBe("ESCALATE");

    expect(
      evaluateRepairGuard({
        baseline: mismatch,
        basePolicyText: 'export const excludedData = ["public.other"];',
        diagnosis: validDiag
      }).decision
    ).toBe("ESCALATE");
  });

  it("refuses live Omega call honestly when no LLM API key is set", () => {
    const saved = {
      OPENAI_API_KEY: process.env.OPENAI_API_KEY,
      ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
      GEMINI_API_KEY: process.env.GEMINI_API_KEY,
      GOOGLE_API_KEY: process.env.GOOGLE_API_KEY
    };
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    try {
      expect(() => createLiveOmegaDiagnosisRunner()).toThrow(ModelUnavailableError);
    } finally {
      Object.entries(saved).forEach(([k, v]) => {
        if (v !== undefined) process.env[k] = v;
      });
    }
  });
});

describe("B3 restricted repair sandbox & static policy validator", () => {
  it("accepts exact scratch-preserving edit and saves patch outside disposable dir", async () => {
    const artifactDir = makeTempDir("rp-b3-art-");
    const sandboxParent = makeTempDir("rp-b3-sb-");
    const invoker: RepairInvoker = {
      kind: "test_fixture",
      async invoke(sandboxDir) {
        fs.writeFileSync(path.join(sandboxDir, "policy.ts"), FIXED_POLICY, "utf8");
        return { exitCode: 0, stderr: "", timedOut: false };
      }
    };
    const outcome = await runBoundedRepair({
      basePolicyText: BASE_POLICY,
      baseCommit: "ce51e45",
      artifactDir,
      context: { missing: [998, 999, 1000] },
      prompt: "remove public.orders_recent",
      invoker,
      sandboxParentDir: sandboxParent
    });
    expect(outcome.status).toBe("ACCEPTED");
    if (outcome.status === "ACCEPTED") {
      expect(outcome.artifact.tirionCalls).toBe(1);
      expect(fs.existsSync(outcome.artifact.patchPath)).toBe(true);
      expect(fs.existsSync(outcome.artifact.candidatePolicyPath)).toBe(true);
      expect(fs.readFileSync(outcome.artifact.patchPath, "utf8")).toContain('-export const excludedData = ["public.orders_recent", "public.scratch"];');
      expect(fs.readFileSync(outcome.artifact.patchPath, "utf8")).toContain('+export const excludedData = ["public.scratch"];');
    }
  });

  it("rejects no-op, weakened exclusion, extra files, comments, and writes NEEDS_REVIEW after 2 attempts", async () => {
    const sandbox = makeTempDir("rp-b3-val-");
    fs.writeFileSync(path.join(sandbox, "context.json"), "{}\n", "utf8");

    // No-op
    fs.writeFileSync(path.join(sandbox, "policy.ts"), BASE_POLICY, "utf8");
    expect(validateRepairSandbox(sandbox, BASE_POLICY).valid).toBe(false);

    // Weakened exclusion (removed public.scratch)
    fs.writeFileSync(path.join(sandbox, "policy.ts"), "export const excludedData = [];\n", "utf8");
    expect(validateRepairSandbox(sandbox, BASE_POLICY).valid).toBe(false);

    // Extra comment / code
    fs.writeFileSync(path.join(sandbox, "policy.ts"), `${FIXED_POLICY}// extra comment\n`, "utf8");
    expect(validateRepairSandbox(sandbox, BASE_POLICY).valid).toBe(false);

    // Extra file created
    fs.writeFileSync(path.join(sandbox, "policy.ts"), FIXED_POLICY, "utf8");
    fs.writeFileSync(path.join(sandbox, "evil.sh"), "echo hi\n", "utf8");
    expect(validateRepairSandbox(sandbox, BASE_POLICY).valid).toBe(false);

    // Max 2 attempts -> NEEDS_REVIEW
    const artifactDir = makeTempDir("rp-b3-nr-");
    let calls = 0;
    const badInvoker: RepairInvoker = {
      kind: "test_fixture",
      async invoke(sb) {
        calls += 1;
        fs.writeFileSync(path.join(sb, "policy.ts"), "export const excludedData = [];\n", "utf8");
        return { exitCode: 0, stderr: "", timedOut: false };
      }
    };
    const res = await runBoundedRepair({
      basePolicyText: BASE_POLICY,
      baseCommit: "ce51e45",
      artifactDir,
      context: {},
      prompt: "bad edit",
      invoker: badInvoker
    });
    expect(res.status).toBe("NEEDS_REVIEW");
    expect(calls).toBe(2);
    expect(fs.existsSync(path.join(artifactDir, "NEEDS_REVIEW.json"))).toBe(true);
  });

  it("refuses live Tirion repair honestly if tirion binary is absent", () => {
    const savedPath = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(() => createRealTirionInvoker()).toThrow(TirionUnavailableError);
    } finally {
      process.env.PATH = savedPath;
    }
  });
});
