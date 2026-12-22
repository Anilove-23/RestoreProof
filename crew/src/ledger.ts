import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isSafeIdentifier, redactText } from "./contract.js";

export type WorkflowStepName =
  | "prepare"
  | "baseline"
  | "diagnosis"
  | "patch"
  | "verification"
  | "gate"
  | "report"
  | "cleanup";

export interface LedgerEntry {
  readonly runId: string;
  readonly job: string;
  readonly step: WorkflowStepName;
  readonly inputHash: string;
  readonly status: "COMPLETED" | "FAILED" | "NEEDS_REVIEW";
  readonly attempt?: string;
  readonly outputHash?: string;
  readonly completedAtUtc: string;
  readonly summary: string;
}

export interface PersistedPatchInfo {
  readonly patchPath: string;
  readonly candidatePolicyPath: string;
  readonly metadataPath: string;
  readonly sourceDigest: string;
  readonly candidateHash: string;
  readonly baseCommit: string;
  readonly tirionCalls: number;
}

export interface PersistedPrInfo {
  readonly branch: string;
  readonly prNumber: number | null;
  readonly prUrl: string | null;
  readonly commitSha: string;
  readonly createdAtUtc: string;
}

export interface JobRunRecord {
  readonly job: string;
  readonly seed: number;
  readonly rows: number;
  readonly status: "PENDING" | "MATCH" | "MISMATCH" | "NEEDS_REVIEW" | "ERROR" | "BLOCKED";
  readonly referenceHash?: string;
  readonly baselineStatus?: string;
  readonly baselineAttempt?: string;
  readonly missingIds?: readonly number[];
  readonly expected?: number;
  readonly actual?: number;
  readonly candidateAttemptCount: number;
  readonly lastCandidateAttempt?: string;
  readonly lastCandidateStatus?: string;
  readonly patchHash?: string;
  readonly diagnosisTraceId?: string;
  readonly elapsedMs?: number;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface RunLedger {
  readonly version: 1;
  readonly runId: string;
  readonly pinnedCommit: string;
  readonly createdAtUtc: string;
  readonly updatedAtUtc: string;
  readonly isTestFixture: boolean;
  readonly savedPatch?: PersistedPatchInfo;
  readonly prRecord?: PersistedPrInfo;
  readonly totalTirionCalls: number;
  readonly totalModelCalls: number;
  readonly checkpointCount: number;
  readonly workerPids: readonly number[];
  readonly entries: Record<string, LedgerEntry>;
  readonly jobs: Record<string, JobRunRecord>;
  readonly lastGateStatus?: string;
  readonly lastGateLink?: string | null;
}

export class RunStateError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "RunStateError";
    this.code = code;
  }
}

export function ledgerKey(runId: string, job: string, step: WorkflowStepName, inputHash: string): string {
  return `${runId}:${job}:${step}:${inputHash}`;
}

export function hashInput(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
}

/**
 * Atomically writes a JSON file (write temp -> fsync -> rename).
 */
export function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
  );
  const content = `${JSON.stringify(data, null, 2)}\n`;
  const fd = fs.openSync(tmpPath, "w", 0o600);
  try {
    fs.writeFileSync(fd, content, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, filePath);
}

export function appendEventJsonl(eventsPath: string, event: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(eventsPath), { recursive: true });
  const sanitized = redactText(
    JSON.stringify({
      tsUtc: new Date().toISOString(),
      pid: process.pid,
      ...event
    })
  );
  fs.appendFileSync(eventsPath, `${sanitized}\n`, "utf8");
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface RunLockHandle {
  readonly lockPath: string;
  release(): void;
}

/**
 * Acquires a single-worker lock file for a run. Rejects if a live worker owns the lock.
 */
export function acquireRunLock(runStateDir: string, runId: string): RunLockHandle {
  fs.mkdirSync(runStateDir, { recursive: true });
  const lockPath = path.join(runStateDir, "worker.lock");
  if (fs.existsSync(lockPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
      if (typeof existing.pid === "number" && existing.pid !== process.pid && isPidAlive(existing.pid)) {
        throw new RunStateError(
          "RUN_LOCKED",
          `Run '${runId}' is already locked by live worker PID ${existing.pid}`
        );
      }
    } catch (err) {
      if (err instanceof RunStateError) throw err;
      // Stale/corrupted lock file from crashed worker; replace atomically below.
    }
  }
  writeJsonAtomic(lockPath, {
    runId,
    pid: process.pid,
    acquiredAtUtc: new Date().toISOString()
  });

  return {
    lockPath,
    release() {
      try {
        if (fs.existsSync(lockPath)) {
          const current = JSON.parse(fs.readFileSync(lockPath, "utf8")) as { pid?: number };
          if (current.pid === process.pid) {
            fs.unlinkSync(lockPath);
          }
        }
      } catch {
        // Ignore cleanup errors on exit.
      }
    }
  };
}

export function createInitialLedger(params: {
  readonly runId: string;
  readonly pinnedCommit: string;
  readonly isTestFixture: boolean;
}): RunLedger {
  if (!isSafeIdentifier(params.runId)) {
    throw new RunStateError("INVALID_RUN_ID", `Invalid run identifier: ${params.runId}`);
  }
  const now = new Date().toISOString();
  return {
    version: 1,
    runId: params.runId,
    pinnedCommit: params.pinnedCommit,
    createdAtUtc: now,
    updatedAtUtc: now,
    isTestFixture: params.isTestFixture,
    totalTirionCalls: 0,
    totalModelCalls: 0,
    checkpointCount: 0,
    workerPids: [process.pid],
    entries: {},
    jobs: {}
  };
}

export function loadAndValidateLedger(
  ledgerPath: string,
  expectedRunId: string,
  expectedCommit: string
): RunLedger {
  if (!fs.existsSync(ledgerPath)) {
    throw new RunStateError("RUN_NOT_FOUND", `Ledger not found for run '${expectedRunId}': ${ledgerPath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(ledgerPath, "utf8"));
  } catch (err) {
    throw new RunStateError(
      "CORRUPTED_STATE",
      `Ledger JSON is corrupted: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new RunStateError("CORRUPTED_STATE", "Ledger root must be a JSON object");
  }
  const ledger = parsed as Partial<RunLedger>;
  if (
    ledger.version !== 1 ||
    ledger.runId !== expectedRunId ||
    typeof ledger.pinnedCommit !== "string" ||
    !ledger.entries ||
    typeof ledger.entries !== "object" ||
    !ledger.jobs ||
    typeof ledger.jobs !== "object" ||
    !Array.isArray(ledger.workerPids)
  ) {
    throw new RunStateError("CORRUPTED_STATE", `Ledger schema invalid for run '${expectedRunId}'`);
  }
  if (ledger.pinnedCommit !== expectedCommit) {
    throw new RunStateError(
      "COMMIT_MISMATCH",
      `Run '${expectedRunId}' was pinned to commit ${ledger.pinnedCommit}, refusing resume at ${expectedCommit}`
    );
  }
  if (ledger.savedPatch) {
    if (!fs.existsSync(ledger.savedPatch.candidatePolicyPath)) {
      throw new RunStateError(
        "SAVED_PATCH_MISSING",
        `Saved candidate policy missing on disk: ${ledger.savedPatch.candidatePolicyPath}`
      );
    }
    const content = fs.readFileSync(ledger.savedPatch.candidatePolicyPath, "utf8");
    const actualHash = crypto.createHash("sha256").update(content, "utf8").digest("hex");
    if (actualHash !== ledger.savedPatch.candidateHash) {
      throw new RunStateError(
        "SAVED_PATCH_CORRUPTED",
        `Saved candidate policy digest mismatch (expected ${ledger.savedPatch.candidateHash}, got ${actualHash})`
      );
    }
  }
  return ledger as RunLedger;
}

export function saveLedger(ledgerPath: string, ledger: RunLedger): RunLedger {
  const updated: RunLedger = {
    ...ledger,
    updatedAtUtc: new Date().toISOString()
  };
  writeJsonAtomic(ledgerPath, updated);
  return updated;
}
