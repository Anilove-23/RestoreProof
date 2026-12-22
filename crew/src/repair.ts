import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BASE_POLICY_EXACT_REGEX, REPAIRED_POLICY_EXACT_REGEX } from "./agents.js";
import { redactText } from "./contract.js";

export const MAX_REPAIR_ATTEMPTS = 2;
const DEFAULT_TIRION_TIMEOUT_MS = 120_000;
const STRIPPED_ENV_KEYS = [
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "SONAR_TOKEN",
  "DOCKER_HOST",
  "DOCKER_CONTEXT",
  "PGPASSWORD",
  "PGHOST",
  "PGUSER",
  "DATABASE_URL",
  "RP_POSTGRES_PASSWORD"
] as const;

export interface SavedRepairArtifact {
  readonly patchPath: string;
  readonly metadataPath: string;
  readonly candidatePolicyPath: string;
  readonly baseCommit: string;
  readonly sourceDigest: string;
  readonly candidateHash: string;
  readonly attemptsUsed: number;
  readonly tirionCalls: number;
  readonly unifiedDiff: string;
}

export interface RepairValidationResult {
  readonly valid: boolean;
  readonly reason?: string;
  readonly candidateText?: string;
  readonly candidateHash?: string;
  readonly sourceDigest?: string;
  readonly unifiedDiff?: string;
}

export interface RepairInvoker {
  readonly kind: "tirion" | "test_fixture";
  invoke(sandboxDir: string, prompt: string, timeoutMs: number): Promise<{
    readonly exitCode: number | null;
    readonly stderr: string;
    readonly timedOut: boolean;
  }>;
}

export class TirionUnavailableError extends Error {
  readonly code = "TIRION_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "TirionUnavailableError";
  }
}

export function sha256Text(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function buildSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of STRIPPED_ENV_KEYS) {
    delete env[key];
  }
  return env;
}

export function buildMinimalUnifiedDiff(baseText: string, candidateText: string): string {
  const baseLine = baseText.replace(/\r?\n$/, "");
  const candLine = candidateText.replace(/\r?\n$/, "");
  return [
    "--- a/engine/policy.ts",
    "+++ b/engine/policy.ts",
    "@@ -1 +1 @@",
    `-${baseLine}`,
    `+${candLine}`,
    ""
  ].join("\n");
}

/**
 * Statically validates a disposable repair workspace and candidate policy.ts without executing any code.
 * Refuses new files, deleted files, symlinks, weakened exclusions, extra syntax/comments, or no-ops.
 */
export function validateRepairSandbox(
  sandboxDir: string,
  basePolicyText: string
): RepairValidationResult {
  if (!BASE_POLICY_EXACT_REGEX.test(basePolicyText)) {
    return {
      valid: false,
      reason: "Base policy does not match expected excludedData boundary"
    };
  }

  let entries: string[];
  try {
    entries = fs.readdirSync(sandboxDir).sort();
  } catch (err) {
    return {
      valid: false,
      reason: `Failed to read sandbox directory: ${err instanceof Error ? err.message : String(err)}`
    };
  }

  const allowedFiles = new Set(["context.json", "policy.ts"]);
  for (const name of entries) {
    if (!allowedFiles.has(name)) {
      return {
        valid: false,
        reason: `Unexpected file created inside repair sandbox: ${name}`
      };
    }
    const full = path.join(sandboxDir, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) {
      return {
        valid: false,
        reason: `Symlink forbidden inside repair sandbox: ${name}`
      };
    }
    if (!stat.isFile()) {
      return {
        valid: false,
        reason: `Non-regular entry forbidden inside repair sandbox: ${name}`
      };
    }
  }

  if (!entries.includes("policy.ts")) {
    return {
      valid: false,
      reason: "policy.ts was deleted from repair sandbox"
    };
  }

  const candidatePath = path.join(sandboxDir, "policy.ts");
  const candidateText = fs.readFileSync(candidatePath, "utf8");
  const sourceDigest = sha256Text(basePolicyText);
  const candidateHash = sha256Text(candidateText);

  if (candidateHash === sourceDigest || candidateText.trim() === basePolicyText.trim()) {
    return {
      valid: false,
      reason: "No-op repair: candidate policy.ts is identical to base policy"
    };
  }

  if (!REPAIRED_POLICY_EXACT_REGEX.test(candidateText)) {
    return {
      valid: false,
      reason:
        'Candidate policy.ts rejected: must equal `export const excludedData = ["public.scratch"];` with no extra code, comments, or weakened exclusions'
    };
  }

  // Normalize trailing newline cleanly for consistent hashing and patch generation.
  const normalizedCandidate = candidateText.replace(/\r?\n$/, "");
  const unifiedDiff = buildMinimalUnifiedDiff(basePolicyText, normalizedCandidate);
  return {
    valid: true,
    candidateText,
    candidateHash,
    sourceDigest,
    unifiedDiff
  };
}

/**
 * Checks whether the `tirion` CLI binary is available on PATH.
 */
export function locateTirionBinary(): string | null {
  const lookupCmd = process.platform === "win32" ? "where" : "which";
  const res = spawnSync(lookupCmd, ["tirion"], {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
    shell: false
  });
  if (res.status !== 0 || !res.stdout) return null;
  const first = res.stdout.split(/\r?\n/)[0]?.trim();
  return first && first.length > 0 ? first : null;
}

/**
 * Creates a real headless Tirion invoker (`tirion --prompt`) with stripped credentials and timeout.
 * Throws TirionUnavailableError honestly if `tirion` is not installed.
 */
export function createRealTirionInvoker(): RepairInvoker {
  const binary = locateTirionBinary();
  if (!binary) {
    throw new TirionUnavailableError(
      "tirion binary not found on PATH. Install Tirion CLI and run /config vortex before executing live B3 repair."
    );
  }

  return {
    kind: "tirion",
    invoke(sandboxDir: string, prompt: string, timeoutMs: number) {
      const isWinCmd = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(binary);
      const cmd = isWinCmd ? (process.env.ComSpec ?? "cmd.exe") : binary;
      const args = isWinCmd
        ? ["/d", "/s", "/c", binary, "--prompt", prompt]
        : ["--prompt", prompt];

      return new Promise((resolve) => {
        const child = spawn(cmd, args, {
          cwd: sandboxDir,
          env: buildSanitizedEnv(),
          shell: false,
          windowsHide: true,
          detached: process.platform !== "win32",
          stdio: ["ignore", "ignore", "pipe"]
        });

        const stderrChunks: Buffer[] = [];
        let timedOut = false;
        let settled = false;

        const timer = setTimeout(() => {
          timedOut = true;
          if (process.platform === "win32" && child.pid !== undefined) {
            spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
              shell: false,
              windowsHide: true,
              stdio: "ignore"
            }).unref();
          } else if (child.pid !== undefined) {
            try {
              process.kill(-child.pid, "SIGKILL");
            } catch {
              child.kill("SIGKILL");
            }
          } else {
            child.kill("SIGKILL");
          }
        }, timeoutMs);

        child.stderr.on("data", (chunk: Buffer) => {
          if (stderrChunks.reduce((acc, b) => acc + b.length, 0) < 64 * 1024) {
            stderrChunks.push(chunk);
          }
        });

        child.on("error", (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ exitCode: 1, stderr: redactText(err.message), timedOut: false });
        });

        child.on("close", (exitCode) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({
            exitCode,
            stderr: redactText(Buffer.concat(stderrChunks).toString("utf8")),
            timedOut
          });
        });
      });
    }
  };
}

export interface RunBoundedRepairParams {
  readonly basePolicyText: string;
  readonly baseCommit: string;
  readonly artifactDir: string;
  readonly context: Record<string, unknown>;
  readonly prompt: string;
  readonly invoker: RepairInvoker;
  readonly maxAttempts?: number;
  readonly timeoutMs?: number;
  readonly sandboxParentDir?: string;
}

export type BoundedRepairOutcome =
  | { readonly status: "ACCEPTED"; readonly artifact: SavedRepairArtifact }
  | {
      readonly status: "NEEDS_REVIEW";
      readonly reason: string;
      readonly attemptsUsed: number;
      readonly tirionCalls: number;
    };

/**
 * Runs up to `maxAttempts` (default 2) bounded repair attempts in fresh disposable directories.
 * Persists accepted patch, candidate policy, and metadata strictly outside the disposable directory.
 */
export async function runBoundedRepair(
  params: RunBoundedRepairParams
): Promise<BoundedRepairOutcome> {
  const maxAttempts = Math.min(params.maxAttempts ?? MAX_REPAIR_ATTEMPTS, MAX_REPAIR_ATTEMPTS);
  const timeoutMs = params.timeoutMs ?? DEFAULT_TIRION_TIMEOUT_MS;
  const sandboxParent = params.sandboxParentDir ?? os.tmpdir();
  fs.mkdirSync(sandboxParent, { recursive: true });

  let tirionCalls = 0;
  let lastReason = "Repair failed validation";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const sandboxDir = fs.mkdtempSync(path.join(sandboxParent, "rp-repair-"));
    try {
      const policyCopyPath = path.join(sandboxDir, "policy.ts");
      const contextPath = path.join(sandboxDir, "context.json");
      fs.writeFileSync(policyCopyPath, params.basePolicyText, "utf8");
      fs.writeFileSync(contextPath, `${JSON.stringify(params.context, null, 2)}\n`, "utf8");

      const promptWithFeedback =
        attempt === 1
          ? params.prompt
          : `${params.prompt}\nPrevious attempt failed validation: ${lastReason}`;

      tirionCalls += 1;
      const run = await params.invoker.invoke(sandboxDir, promptWithFeedback, timeoutMs);
      if (run.timedOut) {
        lastReason = `Repair invocation timed out after ${timeoutMs}ms`;
        continue;
      }
      if (run.exitCode !== 0) {
        lastReason = `Repair invocation exited with code ${String(run.exitCode)}: ${run.stderr.trim()}`;
        continue;
      }

      const validation = validateRepairSandbox(sandboxDir, params.basePolicyText);
      if (!validation.valid || !validation.candidateText || !validation.candidateHash || !validation.sourceDigest || !validation.unifiedDiff) {
        lastReason = validation.reason ?? "Static policy validation failed";
        continue;
      }

      // Persist accepted artifacts strictly outside the disposable sandbox directory.
      fs.mkdirSync(params.artifactDir, { recursive: true });
      const patchPath = path.join(params.artifactDir, "policy.patch");
      const candidatePolicyPath = path.join(params.artifactDir, "candidate-policy.ts");
      const metadataPath = path.join(params.artifactDir, "patch-metadata.json");

      fs.writeFileSync(patchPath, validation.unifiedDiff, "utf8");
      fs.writeFileSync(candidatePolicyPath, validation.candidateText, "utf8");

      const artifact: SavedRepairArtifact = {
        patchPath,
        metadataPath,
        candidatePolicyPath,
        baseCommit: params.baseCommit,
        sourceDigest: validation.sourceDigest,
        candidateHash: validation.candidateHash,
        attemptsUsed: attempt,
        tirionCalls,
        unifiedDiff: validation.unifiedDiff
      };
      fs.writeFileSync(
        metadataPath,
        `${JSON.stringify(
          {
            baseCommit: artifact.baseCommit,
            sourceDigest: artifact.sourceDigest,
            candidateHash: artifact.candidateHash,
            attemptsUsed: artifact.attemptsUsed,
            tirionCalls: artifact.tirionCalls,
            invokerKind: params.invoker.kind,
            savedAtUtc: new Date().toISOString()
          },
          null,
          2
        )}\n`,
        "utf8"
      );

      return { status: "ACCEPTED", artifact };
    } finally {
      fs.rmSync(sandboxDir, { recursive: true, force: true });
    }
  }

  fs.mkdirSync(params.artifactDir, { recursive: true });
  const reviewPath = path.join(params.artifactDir, "NEEDS_REVIEW.json");
  fs.writeFileSync(
    reviewPath,
    `${JSON.stringify(
      {
        status: "NEEDS_REVIEW",
        reason: redactText(lastReason),
        attemptsUsed: maxAttempts,
        tirionCalls,
        recordedAtUtc: new Date().toISOString()
      },
      null,
      2
    )}\n`,
    "utf8"
  );

  return {
    status: "NEEDS_REVIEW",
    reason: lastReason,
    attemptsUsed: maxAttempts,
    tirionCalls
  };
}
