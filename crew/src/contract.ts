import path from "node:path";

export const CONTRACT_VERSION = 1 as const;
export const SAFE_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;

export type EngineOp = "prepare" | "check" | "cleanup";

export interface ReadyResult {
  readonly v: 1;
  readonly job: string;
  readonly op: "prepare";
  readonly status: "READY";
  readonly evidence: string;
  readonly referenceHash: string;
  readonly elapsedMs?: number;
}

export interface CheckMatchResult {
  readonly v: 1;
  readonly job: string;
  readonly op: "check";
  readonly status: "MATCH";
  readonly evidence: string;
  readonly attempt: string;
  readonly restoreOk: true;
  readonly expected: number;
  readonly actual: number;
  readonly missing: readonly number[];
  readonly extra: readonly number[];
  readonly changed: readonly number[];
  readonly referenceHash: string;
  readonly policyHash: string;
  readonly dumpHash: string;
  readonly elapsedMs?: number;
}

export interface CheckMismatchResult {
  readonly v: 1;
  readonly job: string;
  readonly op: "check";
  readonly status: "MISMATCH";
  readonly evidence: string;
  readonly attempt: string;
  readonly restoreOk: true;
  readonly expected: number;
  readonly actual: number;
  readonly missing: readonly number[];
  readonly extra: readonly number[];
  readonly changed: readonly number[];
  readonly referenceHash: string;
  readonly policyHash: string;
  readonly dumpHash: string;
  readonly elapsedMs?: number;
}

export interface CleanedResult {
  readonly v: 1;
  readonly job: string;
  readonly op: "cleanup";
  readonly status: "CLEANED";
  readonly evidence: string;
  readonly elapsedMs?: number;
}

export interface ErrorResult {
  readonly v: 1;
  readonly job: string;
  readonly op: EngineOp;
  readonly status: "ERROR";
  readonly evidence: string;
  readonly attempt?: string;
  readonly code: string;
  readonly message: string;
  readonly elapsedMs?: number;
}

export type EngineResult =
  | ReadyResult
  | CheckMatchResult
  | CheckMismatchResult
  | CleanedResult
  | ErrorResult;

export interface ValidatedEngineOutcome {
  readonly ok: boolean;
  readonly result: EngineResult;
  readonly resolvedEvidencePath?: string;
  readonly rawExitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderrRedacted: string;
}

export function isSafeIdentifier(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_REGEX.test(value);
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_REGEX.test(value);
}

/**
 * Verifies that an ID array contains finite non-negative integers sorted strictly ascending.
 */
export function isSortedNumericIds(value: unknown): value is number[] {
  if (!Array.isArray(value)) {
    return false;
  }
  let prev = -1;
  for (const item of value) {
    if (typeof item !== "number" || !Number.isSafeInteger(item) || item < 0) {
      return false;
    }
    if (item <= prev) {
      return false;
    }
    prev = item;
  }
  return true;
}

/**
 * Resolves a relative evidence path strictly under `outDirAbs`, rejecting traversal or absolute paths.
 */
export function resolveEvidencePath(outDirAbs: string, relativeEvidencePath: unknown): string {
  if (typeof relativeEvidencePath !== "string" || relativeEvidencePath.trim().length === 0) {
    throw new Error("evidence must be a non-empty relative path");
  }
  if (path.isAbsolute(relativeEvidencePath) || /^[a-zA-Z]:/.test(relativeEvidencePath)) {
    throw new Error(`evidence path must be relative, received: ${relativeEvidencePath}`);
  }
  const normalizedOutDir = path.resolve(outDirAbs);
  const candidate = path.resolve(normalizedOutDir, relativeEvidencePath);
  const rel = path.relative(normalizedOutDir, candidate);
  if (rel.length === 0 || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`evidence path escapes output directory: ${relativeEvidencePath}`);
  }
  return candidate;
}

/**
 * Redacts common credential patterns before persisting or printing diagnostics.
 */
export function redactText(text: string): string {
  return text
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/g, "$1***:***@")
    .replace(/\b(ghp|gho|ghu|ghs|ghr|sqp|squ)_[A-Za-z0-9_]{8,}\b/g, "$1_***")
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,})\b/g, "***REDACTED***")
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1***")
    .replace(/((?:SONAR|GITHUB|GH|OPENAI|ANTHROPIC|GEMINI|API)_[A-Z0-9_]*=)[^\s"']+/g, "$1***");
}

/**
 * Parses stdout as exactly one UTF-8 JSON object. Rejects empty output, non-objects, or multiple payloads.
 */
export function parseSingleJsonObject(stdout: string): Record<string, unknown> {
  const trimmed = stdout.trim();
  if (trimmed.length === 0) {
    throw new Error("engine stdout was empty");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`engine stdout was not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("engine stdout must be a single JSON object");
  }
  return parsed as Record<string, unknown>;
}

function makeSyntheticError(
  op: EngineOp,
  job: string,
  code: string,
  message: string,
  attempt?: string
): ErrorResult {
  const base: ErrorResult = {
    v: 1,
    job,
    op,
    status: "ERROR",
    evidence: `${attempt ?? op}/error.json`,
    code,
    message: redactText(message)
  };
  return attempt !== undefined ? { ...base, attempt } : base;
}

function validateCheckFields(
  obj: Record<string, unknown>,
  expectedRefHash?: string
): { valid: true; data: Omit<CheckMatchResult, "status"> } | { valid: false; reason: string } {
  if (obj.restoreOk !== true) {
    return { valid: false, reason: "check result requires restoreOk === true" };
  }
  if (typeof obj.expected !== "number" || !Number.isSafeInteger(obj.expected) || obj.expected < 0) {
    return { valid: false, reason: "expected must be a non-negative integer" };
  }
  if (typeof obj.actual !== "number" || !Number.isSafeInteger(obj.actual) || obj.actual < 0) {
    return { valid: false, reason: "actual must be a non-negative integer" };
  }
  if (!isSortedNumericIds(obj.missing)) {
    return { valid: false, reason: "missing must be a sorted ascending integer array" };
  }
  if (!isSortedNumericIds(obj.extra)) {
    return { valid: false, reason: "extra must be a sorted ascending integer array" };
  }
  if (!isSortedNumericIds(obj.changed)) {
    return { valid: false, reason: "changed must be a sorted ascending integer array" };
  }
  if (!isSha256Hex(obj.referenceHash) || !isSha256Hex(obj.policyHash) || !isSha256Hex(obj.dumpHash)) {
    return { valid: false, reason: "referenceHash, policyHash, and dumpHash must be 64-char sha256 hex" };
  }
  if (expectedRefHash !== undefined && obj.referenceHash !== expectedRefHash) {
    return { valid: false, reason: "referenceHash does not match frozen prepare referenceHash" };
  }
  if (typeof obj.attempt !== "string" || !isSafeIdentifier(obj.attempt)) {
    return { valid: false, reason: "attempt must be a valid identifier" };
  }

  const base = {
    v: 1 as const,
    job: obj.job as string,
    op: "check" as const,
    evidence: obj.evidence as string,
    attempt: obj.attempt,
    restoreOk: true as const,
    expected: obj.expected,
    actual: obj.actual,
    missing: obj.missing,
    extra: obj.extra,
    changed: obj.changed,
    referenceHash: obj.referenceHash,
    policyHash: obj.policyHash,
    dumpHash: obj.dumpHash,
    ...(typeof obj.elapsedMs === "number" ? { elapsedMs: obj.elapsedMs } : {})
  };
  return { valid: true, data: base };
}

export interface ValidateEngineParams {
  readonly op: EngineOp;
  readonly job: string;
  readonly attempt?: string;
  readonly expectedReferenceHash?: string;
  readonly outDirAbs: string;
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly timedOut?: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Validates raw process exit state and stdout JSON against Shared Interface v1.
 * Any malformed output, signal, timeout, path escape, hash mismatch, or unknown exit
 * is normalized to an ERROR outcome so callers never attempt to repair an invalid result.
 */
export function validateEngineOutcome(params: ValidateEngineParams): ValidatedEngineOutcome {
  const stderrRedacted = redactText(params.stderr);
  const fail = (code: string, message: string): ValidatedEngineOutcome => ({
    ok: false,
    result: makeSyntheticError(params.op, params.job, code, message, params.attempt),
    rawExitCode: params.exitCode,
    signal: params.signal,
    stderrRedacted
  });

  if (params.timedOut) {
    return fail("TIMEOUT", `engine ${params.op} exceeded execution timeout`);
  }
  if (params.signal !== null) {
    return fail("SIGNAL", `engine ${params.op} terminated by signal ${params.signal}`);
  }
  if (params.exitCode !== 0 && params.exitCode !== 10 && params.exitCode !== 20) {
    return fail("UNKNOWN_EXIT", `engine ${params.op} exited with unsupported code ${String(params.exitCode)}`);
  }

  let obj: Record<string, unknown>;
  try {
    obj = parseSingleJsonObject(params.stdout);
  } catch (err) {
    return fail("MALFORMED_OUTPUT", err instanceof Error ? err.message : String(err));
  }

  if (obj.v !== CONTRACT_VERSION) {
    return fail("CONTRACT_VIOLATION", `expected v=1, got ${String(obj.v)}`);
  }
  if (obj.job !== params.job) {
    return fail("JOB_MISMATCH", `expected job=${params.job}, got ${String(obj.job)}`);
  }
  if (obj.op !== params.op) {
    return fail("OP_MISMATCH", `expected op=${params.op}, got ${String(obj.op)}`);
  }
  if (params.attempt !== undefined && obj.attempt !== params.attempt) {
    return fail("ATTEMPT_MISMATCH", `expected attempt=${params.attempt}, got ${String(obj.attempt)}`);
  }

  let resolvedEvidencePath: string;
  try {
    resolvedEvidencePath = resolveEvidencePath(params.outDirAbs, obj.evidence);
  } catch (err) {
    return fail("EVIDENCE_PATH_INVALID", err instanceof Error ? err.message : String(err));
  }

  const elapsedPart = typeof obj.elapsedMs === "number" && Number.isFinite(obj.elapsedMs)
    ? { elapsedMs: obj.elapsedMs }
    : {};

  if (params.exitCode === 20 || obj.status === "ERROR") {
    if (params.exitCode !== 20) {
      return fail("EXIT_STATUS_MISMATCH", `status=ERROR requires exit code 20, got ${String(params.exitCode)}`);
    }
    if (obj.status !== "ERROR") {
      return fail("EXIT_STATUS_MISMATCH", `exit code 20 requires status=ERROR, got ${String(obj.status)}`);
    }
    if (typeof obj.code !== "string" || obj.code.trim().length === 0 || typeof obj.message !== "string") {
      return fail("CONTRACT_VIOLATION", "ERROR result requires non-empty code and string message");
    }
    const errResult: ErrorResult = {
      v: 1,
      job: params.job,
      op: params.op,
      status: "ERROR",
      evidence: obj.evidence as string,
      code: obj.code,
      message: redactText(obj.message),
      ...(typeof obj.attempt === "string" ? { attempt: obj.attempt } : {}),
      ...elapsedPart
    };
    return {
      ok: false,
      result: errResult,
      resolvedEvidencePath,
      rawExitCode: params.exitCode,
      signal: params.signal,
      stderrRedacted
    };
  }

  if (params.op === "prepare") {
    if (params.exitCode !== 0 || obj.status !== "READY") {
      return fail("EXIT_STATUS_MISMATCH", `prepare requires exit 0 and status READY, got exit=${String(params.exitCode)} status=${String(obj.status)}`);
    }
    if (!isSha256Hex(obj.referenceHash)) {
      return fail("CONTRACT_VIOLATION", "READY requires 64-char hex referenceHash");
    }
    return {
      ok: true,
      result: {
        v: 1,
        job: params.job,
        op: "prepare",
        status: "READY",
        evidence: obj.evidence as string,
        referenceHash: obj.referenceHash,
        ...elapsedPart
      },
      resolvedEvidencePath,
      rawExitCode: params.exitCode,
      signal: params.signal,
      stderrRedacted
    };
  }

  if (params.op === "cleanup") {
    if (params.exitCode !== 0 || obj.status !== "CLEANED") {
      return fail("EXIT_STATUS_MISMATCH", `cleanup requires exit 0 and status CLEANED, got exit=${String(params.exitCode)} status=${String(obj.status)}`);
    }
    return {
      ok: true,
      result: {
        v: 1,
        job: params.job,
        op: "cleanup",
        status: "CLEANED",
        evidence: obj.evidence as string,
        ...elapsedPart
      },
      resolvedEvidencePath,
      rawExitCode: params.exitCode,
      signal: params.signal,
      stderrRedacted
    };
  }

  // params.op === "check"
  const checkValidated = validateCheckFields(obj, params.expectedReferenceHash);
  if (!checkValidated.valid) {
    return fail("CONTRACT_VIOLATION", checkValidated.reason);
  }
  const { data } = checkValidated;
  const hasDiffs = data.missing.length > 0 || data.extra.length > 0 || data.changed.length > 0;

  if (params.exitCode === 0) {
    if (obj.status !== "MATCH") {
      return fail("EXIT_STATUS_MISMATCH", `exit 0 on check requires status MATCH, got ${String(obj.status)}`);
    }
    if (data.expected !== data.actual || hasDiffs) {
      return fail("CONTRACT_VIOLATION", "MATCH requires expected === actual and empty missing/extra/changed");
    }
    return {
      ok: true,
      result: { ...data, status: "MATCH" },
      resolvedEvidencePath,
      rawExitCode: params.exitCode,
      signal: params.signal,
      stderrRedacted
    };
  }

  // params.exitCode === 10
  if (obj.status !== "MISMATCH") {
    return fail("EXIT_STATUS_MISMATCH", `exit 10 on check requires status MISMATCH, got ${String(obj.status)}`);
  }
  if (data.expected === data.actual && !hasDiffs) {
    return fail("CONTRACT_VIOLATION", "MISMATCH requires count difference or non-empty missing/extra/changed");
  }
  return {
    ok: true,
    result: { ...data, status: "MISMATCH" },
    resolvedEvidencePath,
    rawExitCode: params.exitCode,
    signal: params.signal,
    stderrRedacted
  };
}
