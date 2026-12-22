import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ToolRegistry,
  type AgentWorkflow,
  type AgentWorkflowCheckpoint,
  type JsonObject
} from "@future-agi/omega-core";
import { tool } from "@future-agi/omega-sdk";
import {
  createLiveOmegaDiagnosisRunner,
  evaluateRepairGuard,
  type DiagnosisRunner,
  type InvestigatorDiagnosis
} from "./agents.js";
import {
  type CheckMatchResult,
  type CheckMismatchResult,
  type ErrorResult,
  isSafeIdentifier,
  redactText
} from "./contract.js";
import type { EngineRunner } from "./engine-runner.js";
import { checkSonarQualityGate, type QualityGateResult } from "./gate.js";
import {
  acquireRunLock,
  appendEventJsonl,
  createInitialLedger,
  hashInput,
  ledgerKey,
  loadAndValidateLedger,
  RunStateError,
  saveLedger,
  writeJsonAtomic,
  type JobRunRecord,
  type RunLedger,
  type WorkflowStepName
} from "./ledger.js";
import {
  createRealTirionInvoker,
  runBoundedRepair,
  sha256Text,
  type RepairInvoker
} from "./repair.js";
import { writeRunReportMarkdown } from "./report.js";

export interface PlanJob {
  readonly job: string;
  readonly seed: number;
  readonly rows: number;
}

export interface RunPlan {
  readonly jobs: readonly PlanJob[];
  readonly maxDurationMinutes?: number;
  readonly minFreeDiskGiB?: number;
  readonly maxModelCalls?: number;
  readonly maxTirionCalls?: number;
  readonly queueSource?: string;
}

export interface WorkflowRunOptions {
  readonly repoRoot: string;
  readonly stateRoot: string;
  readonly runId: string;
  readonly plan: RunPlan;
  readonly engineRunner: EngineRunner;
  readonly diagnosisRunner?: DiagnosisRunner;
  readonly repairInvoker?: RepairInvoker;
  readonly basePolicyPath?: string;
  readonly pinnedCommit?: string;
  readonly prNumber?: number | null;
  readonly sonarProjectKey?: string;
  readonly sonarOrganization?: string;
  readonly sonarToken?: string;
  readonly isTestFixture?: boolean;
  readonly onBeforeStep?: (step: WorkflowStepName, job: string) => Promise<void> | void;
}

export interface WorkflowExecutionSummary {
  readonly runId: string;
  readonly ledger: RunLedger;
  readonly reportPath: string;
  readonly eventsPath: string;
  readonly ledgerPath: string;
  readonly gateResult?: QualityGateResult;
  readonly stoppedReason?: string;
}

export function resolveGitHeadCommit(repoRoot: string): string {
  const res = spawnSync("git", ["rev-parse", "--verify", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    windowsHide: true,
    shell: false
  });
  if (res.status !== 0 || !res.stdout) {
    return "unknown";
  }
  return res.stdout.trim();
}

export function loadRunPlan(planPath: string): RunPlan {
  const abs = path.resolve(planPath);
  const raw = fs.readFileSync(abs, "utf8");
  if (abs.endsWith(".jsonl")) {
    const jobs: PlanJob[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const item = JSON.parse(trimmed) as Partial<PlanJob>;
      if (!item.job || !isSafeIdentifier(item.job) || typeof item.seed !== "number" || typeof item.rows !== "number") {
        throw new Error(`Invalid JSONL queue entry: ${trimmed}`);
      }
      jobs.push({ job: item.job, seed: item.seed, rows: item.rows });
    }
    if (jobs.length === 0) {
      throw new Error(`Plan JSONL file contains no jobs: ${abs}`);
    }
    return { jobs, queueSource: abs };
  }

  const parsed = JSON.parse(raw) as Partial<RunPlan> & { queueFile?: string };
  if (parsed.queueFile) {
    const queuePath = path.resolve(path.dirname(abs), parsed.queueFile);
    const loaded = loadRunPlan(queuePath);
    return {
      ...loaded,
      ...(parsed.maxDurationMinutes !== undefined ? { maxDurationMinutes: parsed.maxDurationMinutes } : {}),
      ...(parsed.minFreeDiskGiB !== undefined ? { minFreeDiskGiB: parsed.minFreeDiskGiB } : {}),
      ...(parsed.maxModelCalls !== undefined ? { maxModelCalls: parsed.maxModelCalls } : {}),
      ...(parsed.maxTirionCalls !== undefined ? { maxTirionCalls: parsed.maxTirionCalls } : {})
    };
  }
  if (!Array.isArray(parsed.jobs) || parsed.jobs.length === 0) {
    throw new Error(`Plan JSON must specify a non-empty 'jobs' array or 'queueFile': ${abs}`);
  }
  for (const j of parsed.jobs) {
    if (!j || !isSafeIdentifier(j.job) || !Number.isSafeInteger(j.seed) || !Number.isSafeInteger(j.rows) || j.rows < 4) {
      throw new Error(`Invalid job entry in plan ${abs}`);
    }
  }
  return parsed as RunPlan;
}

function freeDiskGiB(targetPath: string): number | null {
  try {
    fs.mkdirSync(targetPath, { recursive: true });
    const stats = fs.statfsSync(targetPath);
    return (Number(stats.bavail) * Number(stats.bsize)) / (1024 ** 3);
  } catch {
    return null;
  }
}

function readSonarProps(repoRoot: string): { org: string; projectKey: string } {
  const file = path.join(repoRoot, "sonar-project.properties");
  if (!fs.existsSync(file)) return { org: "", projectKey: "" };
  let org = "";
  let projectKey = "";
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const t = line.trim();
    if (t.startsWith("sonar.organization=")) org = t.slice("sonar.organization=".length).trim();
    if (t.startsWith("sonar.projectKey=")) projectKey = t.slice("sonar.projectKey=".length).trim();
  }
  return { org, projectKey };
}

/**
 * Builds the sequential 8-step Omega AgentWorkflow graph required by B4:
 * prepare -> baseline -> diagnosis -> patch -> verification -> gate -> report -> cleanup
 */
export function buildRestoreProofWorkflowGraph(jobId: string): AgentWorkflow {
  const steps: WorkflowStepName[] = [
    "prepare",
    "baseline",
    "diagnosis",
    "patch",
    "verification",
    "gate",
    "report",
    "cleanup"
  ];
  const nodes = steps.map((step) => ({
    id: step,
    kind: "tool" as const,
    label: step,
    config: {
      tool: `rp_${step}`,
      arguments: { job: jobId }
    }
  }));
  const edges = steps.slice(0, -1).map((step, i) => ({
    id: `edge_${step}_${steps[i + 1]!}`,
    source: step,
    target: steps[i + 1]!,
    kind: "next" as const
  }));
  return {
    id: "restoreproof-job-v1",
    name: "RestoreProof Verification & Repair Workflow",
    version: "1.0.0",
    entryNodeIds: ["prepare"],
    outputNodeId: "cleanup",
    nodes,
    edges
  };
}

interface JobStepContext {
  referenceHash?: string;
  baselineResult?: CheckMatchResult | CheckMismatchResult | ErrorResult;
  diagnosis?: InvestigatorDiagnosis;
  guardDecision?: "ROUTE_REPORT" | "NEEDS_REVIEW" | "ESCALATE" | "PERMIT_REPAIR";
  repairPrompt?: string;
  skipRepair?: boolean;
  gateResult?: QualityGateResult;
}

function getRunPaths(stateRoot: string, repoRoot: string, runId: string) {
  const runStateDir = path.resolve(stateRoot, "runs", runId);
  const runOutputDir = path.resolve(repoRoot, "runs", runId);
  return {
    runStateDir,
    ledgerPath: path.join(runStateDir, "ledger.json"),
    checkpointsDir: path.join(runStateDir, "checkpoints"),
    artifactsDir: path.join(runStateDir, "artifacts"),
    jobsDir: path.join(runStateDir, "jobs"),
    eventsPath: path.join(runOutputDir, "events.jsonl"),
    reportPath: path.join(runOutputDir, "report.md")
  };
}

async function executeSingleJob(params: {
  readonly opts: WorkflowRunOptions;
  readonly planJob: PlanJob;
  readonly basePolicyPath: string;
  readonly basePolicyText: string;
  readonly basePolicyHash: string;
  readonly paths: ReturnType<typeof getRunPaths>;
  readonly getLedger: () => RunLedger;
  readonly setLedger: (next: RunLedger) => void;
  readonly isResume: boolean;
}): Promise<{ gateResult?: QualityGateResult; stopRunReason?: string }> {
  const { opts, planJob, basePolicyPath, basePolicyText, basePolicyHash, paths, getLedger, setLedger, isResume } = params;
  const jobOutDir = path.join(paths.jobsDir, planJob.job);
  const jobCheckpointPath = path.join(paths.checkpointsDir, `${planJob.job}.checkpoint.json`);
  const workflow = buildRestoreProofWorkflowGraph(planJob.job);
  const stepCtx: JobStepContext = {};
  let latestGate: QualityGateResult | undefined;

  const existingJob = getLedger().jobs[planJob.job];
  const initJob: JobRunRecord = existingJob ?? {
    job: planJob.job,
    seed: planJob.seed,
    rows: planJob.rows,
    status: "PENDING",
    candidateAttemptCount: 0
  };
  if (!existingJob) {
    setLedger(
      saveLedger(paths.ledgerPath, {
        ...getLedger(),
        jobs: { ...getLedger().jobs, [planJob.job]: initJob }
      })
    );
  }

  const updateJob = (patch: Partial<JobRunRecord>): void => {
    const curr = getLedger();
    const prev = curr.jobs[planJob.job] ?? initJob;
    setLedger(
      saveLedger(paths.ledgerPath, {
        ...curr,
        jobs: { ...curr.jobs, [planJob.job]: { ...prev, ...patch } }
      })
    );
  };

  const recordStep = (
    step: WorkflowStepName,
    inputHash: string,
    status: "COMPLETED" | "FAILED" | "NEEDS_REVIEW",
    summary: string,
    attempt?: string,
    outputHash?: string
  ): void => {
    const curr = getLedger();
    const key = ledgerKey(opts.runId, planJob.job, step, inputHash);
    setLedger(
      saveLedger(paths.ledgerPath, {
        ...curr,
        entries: {
          ...curr.entries,
          [key]: {
            runId: opts.runId,
            job: planJob.job,
            step,
            inputHash,
            status,
            ...(attempt !== undefined ? { attempt } : {}),
            ...(outputHash !== undefined ? { outputHash } : {}),
            completedAtUtc: new Date().toISOString(),
            summary: redactText(summary)
          }
        }
      })
    );
    appendEventJsonl(paths.eventsPath, {
      runId: opts.runId,
      job: planJob.job,
      step,
      status,
      ...(attempt !== undefined ? { attempt } : {}),
      ...(outputHash !== undefined ? { outputHash } : {}),
      summary: redactText(summary)
    });
  };

  const findCompletedEntry = (step: WorkflowStepName, inputHash: string) => {
    return getLedger().entries[ledgerKey(opts.runId, planJob.job, step, inputHash)];
  };

  const makeStepTool = (step: WorkflowStepName, fn: () => Promise<JsonObject>) =>
    tool({
      name: `rp_${step}`,
      description: `RestoreProof workflow step: ${step}`,
      inputSchema: {
        type: "object",
        properties: { job: { type: "string" } },
        required: ["job"]
      },
      execute: async () => {
        if (opts.onBeforeStep) {
          await opts.onBeforeStep(step, planJob.job);
        }
        return fn();
      }
    });

  const registry = new ToolRegistry();

  registry.register(
    makeStepTool("prepare", async () => {
      const inpHash = hashInput({ op: "prepare", job: planJob.job, seed: planJob.seed, rows: planJob.rows });
      const cached = findCompletedEntry("prepare", inpHash);
      const jobRec = getLedger().jobs[planJob.job];
      if (cached?.status === "COMPLETED" && jobRec?.referenceHash) {
        stepCtx.referenceHash = jobRec.referenceHash;
        return { skipped: true, status: "READY", referenceHash: jobRec.referenceHash };
      }
      const res = await opts.engineRunner.prepare({
        job: planJob.job,
        seed: planJob.seed,
        rows: planJob.rows,
        outDir: jobOutDir
      });
      if (!res.ok || res.result.status !== "READY") {
        const err = res.result.status === "ERROR" ? res.result : undefined;
        updateJob({ status: "ERROR", errorCode: err?.code ?? "PREPARE_FAILED", errorMessage: err?.message ?? "prepare failed" });
        recordStep("prepare", inpHash, "FAILED", `prepare failed: ${err?.code ?? "UNKNOWN"}`);
        return { status: "ERROR", code: err?.code ?? "PREPARE_FAILED" };
      }
      stepCtx.referenceHash = res.result.referenceHash;
      updateJob({ referenceHash: res.result.referenceHash });
      recordStep("prepare", inpHash, "COMPLETED", "READY", undefined, res.result.referenceHash);
      return { status: "READY", referenceHash: res.result.referenceHash };
    })
  );

  registry.register(
    makeStepTool("baseline", async () => {
      const refHash = stepCtx.referenceHash ?? getLedger().jobs[planJob.job]?.referenceHash;
      if (!refHash) {
        return { status: "SKIPPED", reason: "missing referenceHash" };
      }
      stepCtx.referenceHash = refHash;
      const inpHash = hashInput({ op: "baseline", job: planJob.job, refHash, basePolicyHash });
      const cached = findCompletedEntry("baseline", inpHash);
      const jobRec = getLedger().jobs[planJob.job];
      if (cached?.status === "COMPLETED" && jobRec?.baselineStatus) {
        if (jobRec.baselineStatus === "MATCH") {
          stepCtx.skipRepair = true;
          stepCtx.guardDecision = "ROUTE_REPORT";
        } else if (jobRec.baselineStatus === "MISMATCH") {
          stepCtx.baselineResult = {
            v: 1,
            job: planJob.job,
            op: "check",
            status: "MISMATCH",
            evidence: `attempts/${jobRec.baselineAttempt ?? "base"}/result.json`,
            attempt: jobRec.baselineAttempt ?? "base",
            restoreOk: true,
            expected: jobRec.expected ?? planJob.rows,
            actual: jobRec.actual ?? planJob.rows - (jobRec.missingIds?.length ?? 0),
            missing: jobRec.missingIds ?? [],
            extra: [],
            changed: [],
            referenceHash: refHash,
            policyHash: basePolicyHash,
            dumpHash: cached.outputHash ?? "0".repeat(64)
          };
        }
        return { skipped: true, status: jobRec.baselineStatus };
      }

      const attemptId = `base`;
      const res = await opts.engineRunner.check({
        job: planJob.job,
        policyFile: basePolicyPath,
        attempt: attemptId,
        outDir: jobOutDir,
        expectedReferenceHash: refHash
      });

      if (res.result.status === "MATCH") {
        stepCtx.baselineResult = res.result;
        stepCtx.skipRepair = true;
        stepCtx.guardDecision = "ROUTE_REPORT";
        updateJob({
          status: "MATCH",
          baselineStatus: "MATCH",
          baselineAttempt: attemptId,
          expected: res.result.expected,
          actual: res.result.actual,
          missingIds: []
        });
        recordStep("baseline", inpHash, "COMPLETED", "clean baseline MATCH", attemptId, res.result.dumpHash);
        return { status: "MATCH" };
      }

      if (res.result.status === "MISMATCH") {
        stepCtx.baselineResult = res.result;
        updateJob({
          status: "MISMATCH",
          baselineStatus: "MISMATCH",
          baselineAttempt: attemptId,
          expected: res.result.expected,
          actual: res.result.actual,
          missingIds: res.result.missing,
          ...(res.result.elapsedMs !== undefined ? { elapsedMs: res.result.elapsedMs } : {})
        });
        recordStep("baseline", inpHash, "COMPLETED", `restored MISMATCH missing=${res.result.missing.join(",")}`, attemptId, res.result.dumpHash);
        return { status: "MISMATCH", missingCount: res.result.missing.length };
      }

      const errCode = res.result.status === "ERROR" ? res.result.code : "UNEXPECTED_STATUS";
      const errMsg = res.result.status === "ERROR" ? res.result.message : `unexpected baseline status ${res.result.status}`;
      if (res.result.status === "ERROR") {
        stepCtx.baselineResult = res.result;
      }
      stepCtx.skipRepair = true;
      stepCtx.guardDecision = "NEEDS_REVIEW";
      updateJob({ status: "NEEDS_REVIEW", baselineStatus: "ERROR", errorCode: errCode, errorMessage: errMsg });
      recordStep("baseline", inpHash, "NEEDS_REVIEW", `baseline ERROR ${errCode}: ${errMsg}`, attemptId);
      return { status: "ERROR", code: errCode };
    })
  );

  registry.register(
    makeStepTool("diagnosis", async () => {
      const existingPatch = getLedger().savedPatch;
      if (stepCtx.skipRepair || !stepCtx.baselineResult || stepCtx.baselineResult.status !== "MISMATCH") {
        return { status: "SKIPPED", reason: stepCtx.guardDecision ?? "no mismatch" };
      }
      // Reuse saved validated patch across identical defects (and on resume) — skip repeat model calls!
      if (existingPatch && existingPatch.sourceDigest === basePolicyHash) {
        stepCtx.guardDecision = "PERMIT_REPAIR";
        return { status: "REUSED_SAVED_PATCH", candidateHash: existingPatch.candidateHash };
      }

      const inpHash = hashInput({
        op: "diagnosis",
        job: planJob.job,
        refHash: stepCtx.referenceHash,
        policyHash: basePolicyHash,
        missing: stepCtx.baselineResult.missing
      });
      const cached = findCompletedEntry("diagnosis", inpHash);
      if (cached?.status === "COMPLETED") {
        stepCtx.guardDecision = "PERMIT_REPAIR";
        return { skipped: true, status: "COMPLETED" };
      }

      const maxModelCalls = opts.plan.maxModelCalls;
      if (maxModelCalls !== undefined && getLedger().totalModelCalls >= maxModelCalls) {
        stepCtx.skipRepair = true;
        stepCtx.guardDecision = "NEEDS_REVIEW";
        updateJob({ status: "BLOCKED", errorCode: "MODEL_CAP_REACHED", errorMessage: `maxModelCalls (${maxModelCalls}) reached` });
        recordStep("diagnosis", inpHash, "FAILED", "model call cap reached");
        return { status: "BLOCKED", reason: "MODEL_CAP_REACHED" };
      }

      const diagRunner = opts.diagnosisRunner ?? createLiveOmegaDiagnosisRunner();
      const invInput = {
        job: planJob.job,
        mismatch: stepCtx.baselineResult,
        referenceSummary: {
          expectedRows: stepCtx.baselineResult.expected,
          referenceHash: stepCtx.baselineResult.referenceHash
        },
        basePolicyText
      };

      const diagnosis = await diagRunner.investigate(invInput);
      stepCtx.diagnosis = diagnosis;
      setLedger(saveLedger(paths.ledgerPath, { ...getLedger(), totalModelCalls: getLedger().totalModelCalls + 1 }));

      const guard = evaluateRepairGuard({
        baseline: stepCtx.baselineResult,
        basePolicyText,
        diagnosis
      });
      stepCtx.guardDecision = guard.decision;

      if (guard.decision !== "PERMIT_REPAIR") {
        stepCtx.skipRepair = true;
        updateJob({
          status: "NEEDS_REVIEW",
          ...(diagnosis.traceId ? { diagnosisTraceId: diagnosis.traceId } : {}),
          errorCode: guard.decision,
          errorMessage: guard.reason
        });
        recordStep("diagnosis", inpHash, "NEEDS_REVIEW", guard.reason);
        return { status: guard.decision, reason: guard.reason };
      }

      // Second Omega agent (Repair Coordinator) consumes the diagnosis under the guard.
      const coord = await diagRunner.coordinate(invInput, diagnosis);
      setLedger(saveLedger(paths.ledgerPath, { ...getLedger(), totalModelCalls: getLedger().totalModelCalls + 1 }));
      stepCtx.repairPrompt = `${guard.repairPrompt}\nCoordinator note: ${coord.scopedRequest}`;

      updateJob({ ...(diagnosis.traceId ? { diagnosisTraceId: diagnosis.traceId } : {}) });
      recordStep("diagnosis", inpHash, "COMPLETED", `approved repair for ${guard.affectedTable}`, undefined, hashInput(diagnosis));
      return { status: "PERMIT_REPAIR", affectedTable: guard.affectedTable };
    })
  );

  registry.register(
    makeStepTool("patch", async () => {
      if (stepCtx.skipRepair || stepCtx.guardDecision !== "PERMIT_REPAIR") {
        return { status: "SKIPPED", reason: stepCtx.guardDecision ?? "not approved" };
      }
      const existingPatch = getLedger().savedPatch;
      if (existingPatch && existingPatch.sourceDigest === basePolicyHash) {
        updateJob({ patchHash: existingPatch.candidateHash });
        appendEventJsonl(paths.eventsPath, {
          runId: opts.runId,
          job: planJob.job,
          step: "patch",
          status: "REUSED",
          patchHash: existingPatch.candidateHash,
          tirionCallsTotal: getLedger().totalTirionCalls
        });
        return { status: "REUSED", candidateHash: existingPatch.candidateHash, tirionCalls: 0 };
      }

      const maxTirion = opts.plan.maxTirionCalls;
      if (maxTirion !== undefined && getLedger().totalTirionCalls >= maxTirion) {
        stepCtx.skipRepair = true;
        updateJob({ status: "BLOCKED", errorCode: "TIRION_CAP_REACHED", errorMessage: `maxTirionCalls (${maxTirion}) reached` });
        return { status: "BLOCKED", reason: "TIRION_CAP_REACHED" };
      }

      const invoker = opts.repairInvoker ?? createRealTirionInvoker();
      const baseCommit = getLedger().pinnedCommit;
      const inpHash = hashInput({ op: "patch", baseCommit, basePolicyHash });

      const outcome = await runBoundedRepair({
        basePolicyText,
        baseCommit,
        artifactDir: paths.artifactsDir,
        context: {
          job: planJob.job,
          missing: stepCtx.baselineResult?.status === "MISMATCH" ? stepCtx.baselineResult.missing : [],
          expected: stepCtx.baselineResult?.status === "MISMATCH" ? stepCtx.baselineResult.expected : planJob.rows,
          referenceHash: stepCtx.referenceHash
        },
        prompt: stepCtx.repairPrompt ?? 'Remove "public.orders_recent" and preserve "public.scratch" in policy.ts.',
        invoker,
        sandboxParentDir: path.join(paths.runStateDir, "tmp")
      });

      const newTirionTotal =
        getLedger().totalTirionCalls +
        (outcome.status === "ACCEPTED" ? outcome.artifact.tirionCalls : outcome.tirionCalls);
      if (outcome.status !== "ACCEPTED") {
        stepCtx.skipRepair = true;
        setLedger(saveLedger(paths.ledgerPath, { ...getLedger(), totalTirionCalls: newTirionTotal }));
        updateJob({ status: "NEEDS_REVIEW", errorCode: "REPAIR_FAILED", errorMessage: outcome.reason });
        recordStep("patch", inpHash, "NEEDS_REVIEW", outcome.reason);
        return { status: "NEEDS_REVIEW", reason: outcome.reason };
      }

      setLedger(
        saveLedger(paths.ledgerPath, {
          ...getLedger(),
          totalTirionCalls: newTirionTotal,
          savedPatch: {
            patchPath: outcome.artifact.patchPath,
            candidatePolicyPath: outcome.artifact.candidatePolicyPath,
            metadataPath: outcome.artifact.metadataPath,
            sourceDigest: outcome.artifact.sourceDigest,
            candidateHash: outcome.artifact.candidateHash,
            baseCommit: outcome.artifact.baseCommit,
            tirionCalls: outcome.artifact.tirionCalls
          }
        })
      );
      updateJob({ patchHash: outcome.artifact.candidateHash });
      recordStep(
        "patch",
        inpHash,
        "COMPLETED",
        `accepted patch ${outcome.artifact.candidateHash.slice(0, 12)} (tirionCalls=${outcome.artifact.tirionCalls})`,
        undefined,
        outcome.artifact.candidateHash
      );
      return {
        status: "ACCEPTED",
        candidateHash: outcome.artifact.candidateHash,
        tirionCalls: outcome.artifact.tirionCalls
      };
    })
  );

  registry.register(
    makeStepTool("verification", async () => {
      const savedPatch = getLedger().savedPatch;
      const refHash = stepCtx.referenceHash ?? getLedger().jobs[planJob.job]?.referenceHash;
      if (stepCtx.skipRepair || !savedPatch || !refHash) {
        return { status: "SKIPPED", reason: stepCtx.skipRepair ? "skipRepair" : "no saved patch" };
      }

      const jobRec = getLedger().jobs[planJob.job] ?? initJob;
      // Always allocate a FRESH attempt ID on every verification run (including post-crash resume).
      const nextCount = jobRec.candidateAttemptCount + 1;
      const attemptId = `cand-a${nextCount}`;
      updateJob({ candidateAttemptCount: nextCount, lastCandidateAttempt: attemptId });

      const inpHash = hashInput({
        op: "verification",
        job: planJob.job,
        refHash,
        candidateHash: savedPatch.candidateHash,
        attemptId
      });

      const res = await opts.engineRunner.check({
        job: planJob.job,
        policyFile: savedPatch.candidatePolicyPath,
        attempt: attemptId,
        outDir: jobOutDir,
        expectedReferenceHash: refHash
      });

      if (res.ok && res.result.status === "MATCH") {
        updateJob({
          status: "MATCH",
          lastCandidateStatus: "MATCH",
          actual: res.result.actual,
          expected: res.result.expected,
          missingIds: [],
          patchHash: savedPatch.candidateHash,
          ...(res.result.elapsedMs !== undefined ? { elapsedMs: res.result.elapsedMs } : {})
        });
        recordStep("verification", inpHash, "COMPLETED", `fresh restore MATCH (${attemptId})`, attemptId, res.result.dumpHash);
        return { status: "MATCH", attempt: attemptId, candidateHash: savedPatch.candidateHash };
      }

      const status = res.result.status;
      const detail = res.result.status === "ERROR" ? `${res.result.code}: ${res.result.message}` : `status=${status}`;
      updateJob({
        status: "NEEDS_REVIEW",
        lastCandidateStatus: status,
        errorCode: res.result.status === "ERROR" ? res.result.code : "VERIFY_MISMATCH",
        errorMessage: detail
      });
      recordStep("verification", inpHash, "NEEDS_REVIEW", `verification ${detail}`, attemptId);
      return { status: "NEEDS_REVIEW", attempt: attemptId, detail };
    })
  );

  registry.register(
    makeStepTool("gate", async () => {
      const savedPatch = getLedger().savedPatch;
      if (!savedPatch) {
        return { status: "SKIPPED", reason: "no saved patch" };
      }
      const sonarProps = readSonarProps(opts.repoRoot);
      const resolvedSonarToken = opts.sonarToken ?? process.env.SONAR_TOKEN;
      const gate = await checkSonarQualityGate({
        projectKey: opts.sonarProjectKey ?? process.env.SONAR_PROJECT_KEY ?? sonarProps.projectKey ?? "restoreproof",
        organization: opts.sonarOrganization ?? process.env.SONAR_ORG ?? sonarProps.org ?? "",
        prNumber: opts.prNumber ?? getLedger().prRecord?.prNumber ?? null,
        expectedCommitSha: getLedger().pinnedCommit,
        ...(resolvedSonarToken ? { sonarToken: resolvedSonarToken } : {})
      });
      latestGate = gate;
      stepCtx.gateResult = gate;
      setLedger(
        saveLedger(paths.ledgerPath, {
          ...getLedger(),
          lastGateStatus: gate.status,
          lastGateLink: gate.analysisLink
        })
      );
      recordStep("gate", hashInput({ op: "gate", commit: getLedger().pinnedCommit, patch: savedPatch.candidateHash }), "COMPLETED", `gate=${gate.status} blocked=${String(gate.blocked)}`);
      return { status: gate.status, blocked: gate.blocked };
    })
  );

  registry.register(
    makeStepTool("report", async () => {
      writeRunReportMarkdown({
        outputPath: paths.reportPath,
        ledger: getLedger(),
        ...(stepCtx.gateResult ? { gateResult: stepCtx.gateResult } : {})
      });
      recordStep("report", hashInput({ op: "report", job: planJob.job, updatedAt: getLedger().updatedAtUtc }), "COMPLETED", "report updated");
      return { status: "WRITTEN", reportPath: paths.reportPath };
    })
  );

  registry.register(
    makeStepTool("cleanup", async () => {
      const inpHash = hashInput({ op: "cleanup", job: planJob.job });
      const res = await opts.engineRunner.cleanup({ job: planJob.job, outDir: jobOutDir });
      if (res.ok && res.result.status === "CLEANED") {
        recordStep("cleanup", inpHash, "COMPLETED", "CLEANED");
        return { status: "CLEANED" };
      }
      recordStep("cleanup", inpHash, "FAILED", `cleanup error: ${res.result.status}`);
      return { status: "ERROR" };
    })
  );

  const runtime = new OmegaRuntime({ tools: registry });
  const runner = new AgentWorkflowRunner({
    runtime,
    durability: "sync",
    journal: false,
    onCheckpoint: async (checkpoint: AgentWorkflowCheckpoint) => {
      writeJsonAtomic(jobCheckpointPath, checkpoint);
      const curr = getLedger();
      setLedger(
        saveLedger(paths.ledgerPath, {
          ...curr,
          checkpointCount: curr.checkpointCount + 1
        })
      );
    }
  });

  const runInput = {
    input: { job: planJob.job, seed: planJob.seed, rows: planJob.rows }
  };

  let output;
  if (isResume && fs.existsSync(jobCheckpointPath)) {
    const savedCheckpoint = JSON.parse(fs.readFileSync(jobCheckpointPath, "utf8")) as AgentWorkflowCheckpoint;
    if (savedCheckpoint.phase === "after_superstep" || savedCheckpoint.phase === "waiting" || savedCheckpoint.phase === "failed") {
      output = await runner.resume(workflow, runInput, { checkpoint: savedCheckpoint });
    } else {
      output = await runner.run(workflow, runInput);
    }
  } else {
    output = await runner.run(workflow, runInput);
  }

  if (output.status === "failed") {
    updateJob({ status: "ERROR", errorCode: "WORKFLOW_FAILED", errorMessage: "Omega workflow step failed" });
  }

  return latestGate ? { gateResult: latestGate } : {};
}

/**
 * Starts a new RestoreProof run (refuses reused run IDs) or resumes an interrupted run.
 */
export async function executeRestoreProofRun(
  opts: WorkflowRunOptions,
  mode: "start" | "resume"
): Promise<WorkflowExecutionSummary> {
  if (!isSafeIdentifier(opts.runId)) {
    throw new RunStateError("INVALID_RUN_ID", `Invalid run identifier: ${opts.runId}`);
  }
  const paths = getRunPaths(opts.stateRoot, opts.repoRoot, opts.runId);
  const pinnedCommit = opts.pinnedCommit ?? resolveGitHeadCommit(opts.repoRoot);
  const basePolicyPath = path.resolve(opts.basePolicyPath ?? path.join(opts.repoRoot, "engine", "policy.ts"));
  if (!fs.existsSync(basePolicyPath)) {
    throw new RunStateError("BASE_POLICY_MISSING", `Base policy not found: ${basePolicyPath}`);
  }
  const basePolicyText = fs.readFileSync(basePolicyPath, "utf8");
  const basePolicyHash = sha256Text(basePolicyText);

  if (mode === "start" && fs.existsSync(paths.ledgerPath)) {
    throw new RunStateError(
      "RUN_ID_EXISTS",
      `Run ID '${opts.runId}' already exists. Use a new run ID for 'start', or use 'resume --run ${opts.runId}'.`
    );
  }

  const lock = acquireRunLock(paths.runStateDir, opts.runId);
  const startMs = Date.now();

  try {
    let ledger: RunLedger;
    if (mode === "resume") {
      ledger = loadAndValidateLedger(paths.ledgerPath, opts.runId, pinnedCommit);
      const pids = ledger.workerPids.includes(process.pid)
        ? ledger.workerPids
        : [...ledger.workerPids, process.pid];
      ledger = saveLedger(paths.ledgerPath, { ...ledger, workerPids: pids });
      appendEventJsonl(paths.eventsPath, {
        runId: opts.runId,
        event: "worker_resumed",
        pinnedCommit,
        savedPatchHash: ledger.savedPatch?.candidateHash ?? null,
        totalTirionCalls: ledger.totalTirionCalls
      });
    } else {
      ledger = createInitialLedger({
        runId: opts.runId,
        pinnedCommit,
        isTestFixture: opts.isTestFixture ?? false
      });
      ledger = saveLedger(paths.ledgerPath, ledger);
      appendEventJsonl(paths.eventsPath, {
        runId: opts.runId,
        event: "worker_started",
        pinnedCommit,
        jobCount: opts.plan.jobs.length
      });
    }

    let lastGate: QualityGateResult | undefined;
    let stoppedReason: string | undefined;

    for (const planJob of opts.plan.jobs) {
      // Skip jobs that already reached a terminal MATCH/NEEDS_REVIEW state when resuming.
      const existing = ledger.jobs[planJob.job];
      if (mode === "resume" && existing && (existing.status === "MATCH" || existing.status === "NEEDS_REVIEW")) {
        continue;
      }

      // Enforce time limit.
      if (opts.plan.maxDurationMinutes !== undefined) {
        const elapsedMin = (Date.now() - startMs) / 60_000;
        if (elapsedMin >= opts.plan.maxDurationMinutes) {
          stoppedReason = `TIME_LIMIT_REACHED (${opts.plan.maxDurationMinutes}m)`;
          break;
        }
      }

      // Enforce free disk space limit.
      if (opts.plan.minFreeDiskGiB !== undefined) {
        const free = freeDiskGiB(opts.stateRoot);
        if (free !== null && free < opts.plan.minFreeDiskGiB) {
          stoppedReason = `DISK_LIMIT_REACHED (${free.toFixed(2)} GiB < ${opts.plan.minFreeDiskGiB} GiB)`;
          break;
        }
      }

      const jobOut = await executeSingleJob({
        opts,
        planJob,
        basePolicyPath,
        basePolicyText,
        basePolicyHash,
        paths,
        getLedger: () => ledger,
        setLedger: (next) => {
          ledger = next;
        },
        isResume: mode === "resume" && Boolean(existing && existing.status !== "MATCH")
      });
      if (jobOut.gateResult) lastGate = jobOut.gateResult;
      if (jobOut.stopRunReason) {
        stoppedReason = jobOut.stopRunReason;
        break;
      }
    }

    writeRunReportMarkdown({
      outputPath: paths.reportPath,
      ledger,
      ...(lastGate ? { gateResult: lastGate } : {})
    });

    appendEventJsonl(paths.eventsPath, {
      runId: opts.runId,
      event: "worker_finished",
      ...(stoppedReason ? { stoppedReason } : {}),
      totalTirionCalls: ledger.totalTirionCalls,
      totalModelCalls: ledger.totalModelCalls,
      checkpointCount: ledger.checkpointCount
    });

    return {
      runId: opts.runId,
      ledger,
      reportPath: paths.reportPath,
      eventsPath: paths.eventsPath,
      ledgerPath: paths.ledgerPath,
      ...(lastGate ? { gateResult: lastGate } : {}),
      ...(stoppedReason ? { stoppedReason } : {})
    };
  } finally {
    lock.release();
  }
}
