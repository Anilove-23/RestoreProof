import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  isSafeIdentifier,
  isSha256Hex,
  redactText,
  validateEngineOutcome,
  type EngineOp,
  type ValidatedEngineOutcome
} from "./contract.js";

export interface EngineTargetOverride {
  readonly command: string;
  readonly baseArgs: readonly string[];
  readonly allowFakeEngine: boolean;
  readonly env?: Readonly<Record<string, string>>;
}

export interface EngineRunnerOptions {
  readonly repoRoot: string;
  readonly timeoutMs?: number;
  readonly maxOutputBytes?: number;
  readonly targetOverride?: EngineTargetOverride;
}

export interface PrepareRequest {
  readonly job: string;
  readonly seed: number;
  readonly rows: number;
  readonly outDir: string;
}

export interface CheckRequest {
  readonly job: string;
  readonly policyFile: string;
  readonly attempt: string;
  readonly outDir: string;
  readonly expectedReferenceHash: string;
}

export interface CleanupRequest {
  readonly job: string;
  readonly outDir: string;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const KILL_GRACE_MS = 2_000;
const FAKE_ENV_KEYS = ["RP_ENGINE_MODE", "RESTOREPROOF_FAKE_ENGINE", "RP_FAKE_SCENARIO"] as const;

export class FakeEngineRefusedError extends Error {
  readonly code = "FAKE_ENGINE_REFUSED";
  constructor(message: string) {
    super(message);
    this.name = "FakeEngineRefusedError";
  }
}

function isPathInsideOrEqual(rootDir: string, candidate: string): boolean {
  const normRoot = process.platform === "win32" ? rootDir.toLowerCase() : rootDir;
  const normCand = process.platform === "win32" ? candidate.toLowerCase() : candidate;
  const rel = path.relative(normRoot, normCand);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function tryRealpath(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * Ensures the production runner never executes fake test binaries or test-override env vars.
 */
export function assertRealEngineTarget(
  repoRoot: string,
  targetOverride?: EngineTargetOverride
): void {
  if (targetOverride?.allowFakeEngine) {
    return;
  }

  const crewTestsDir = path.resolve(repoRoot, "crew", "tests");
  const realCrewTestsDir = tryRealpath(crewTestsDir);

  if (targetOverride) {
    const tokens = [targetOverride.command, ...targetOverride.baseArgs];
    for (const token of tokens) {
      const normalized = token.replaceAll("\\", "/").toLowerCase();
      if (normalized.includes("fake-engine") || normalized.includes("/crew/tests/")) {
        throw new FakeEngineRefusedError(
          "Refusing to execute fake engine target in production runner"
        );
      }
      if (token.length > 0 && !token.startsWith("-")) {
        const resolved = path.resolve(repoRoot, token);
        const realResolved = tryRealpath(resolved);
        if (
          isPathInsideOrEqual(crewTestsDir, resolved) ||
          isPathInsideOrEqual(realCrewTestsDir, realResolved)
        ) {
          throw new FakeEngineRefusedError(
            "Refusing to execute target inside crew/tests in production runner"
          );
        }
      }
    }
  }

  for (const key of FAKE_ENV_KEYS) {
    const val = process.env[key];
    if (val !== undefined && val.trim().length > 0) {
      throw new FakeEngineRefusedError(
        `Refusing real engine run while test environment override ${key} is set`
      );
    }
  }
}

function resolveNpmCommand(cliArgs: readonly string[]): { command: string; prefixArgs: string[] } {
  const npmExecPath = process.env.npm_execpath;
  if (
    npmExecPath &&
    /\.(?:c|m)?js$/i.test(npmExecPath) &&
    fs.existsSync(npmExecPath)
  ) {
    return { command: process.execPath, prefixArgs: [npmExecPath] };
  }

  const bundledNpmCli = path.resolve(
    path.dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js"
  );
  if (fs.existsSync(bundledNpmCli)) {
    return { command: process.execPath, prefixArgs: [bundledNpmCli] };
  }

  if (process.platform === "win32") {
    // Reject cmd.exe metacharacters before falling back to cmd.exe /d /s /c npm.cmd
    for (const arg of cliArgs) {
      if (/[&|<>^%!"\r\n]/.test(arg)) {
        throw new Error(`Refusing unsafe cmd.exe argument characters in fallback npm invocation: ${arg}`);
      }
    }
    return { command: process.env.ComSpec ?? "cmd.exe", prefixArgs: ["/d", "/s", "/c", "npm.cmd"] };
  }
  return { command: "npm", prefixArgs: [] };
}

function requireAbsolutePath(inputPath: string, label: string): string {
  if (!path.isAbsolute(inputPath)) {
    throw new Error(`${label} must be an absolute path, got: ${inputPath}`);
  }
  return path.resolve(inputPath);
}

function sha256File(filePath: string): string {
  const data = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(data).digest("hex");
}

function killProcessTree(pid: number | undefined, directKill: () => void): void {
  if (pid === undefined) {
    directKill();
    return;
  }
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
      shell: false,
      windowsHide: true,
      stdio: "ignore"
    });
    killer.on("error", () => directKill());
    killer.unref();
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    directKill();
  }
}

export class EngineRunner {
  private readonly repoRoot: string;
  private readonly timeoutMs: number;
  private readonly maxOutputBytes: number;
  private readonly targetOverride: EngineTargetOverride | undefined;

  constructor(options: EngineRunnerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.targetOverride = options.targetOverride;
    assertRealEngineTarget(this.repoRoot, this.targetOverride);
  }

  async prepare(req: PrepareRequest): Promise<ValidatedEngineOutcome> {
    if (!isSafeIdentifier(req.job)) {
      throw new Error(`Invalid job identifier: ${req.job}`);
    }
    if (!Number.isSafeInteger(req.seed)) {
      throw new Error(`seed must be a safe integer, got: ${String(req.seed)}`);
    }
    if (!Number.isSafeInteger(req.rows) || req.rows <= 0) {
      throw new Error(`rows must be a positive safe integer, got: ${String(req.rows)}`);
    }
    const outDirAbs = requireAbsolutePath(req.outDir, "outDir");
    fs.mkdirSync(outDirAbs, { recursive: true });
    return this.execute(
      "prepare",
      req.job,
      outDirAbs,
      [
        "prepare",
        "--job",
        req.job,
        "--seed",
        String(req.seed),
        "--rows",
        String(req.rows),
        "--out",
        outDirAbs
      ]
    );
  }

  async check(req: CheckRequest): Promise<ValidatedEngineOutcome> {
    if (!isSafeIdentifier(req.job)) {
      throw new Error(`Invalid job identifier: ${req.job}`);
    }
    if (!isSafeIdentifier(req.attempt)) {
      throw new Error(`Invalid attempt identifier: ${req.attempt}`);
    }
    if (!isSha256Hex(req.expectedReferenceHash)) {
      throw new Error("expectedReferenceHash must be a 64-character lowercase SHA-256 hex digest");
    }
    const outDirAbs = requireAbsolutePath(req.outDir, "outDir");
    const policyAbs = requireAbsolutePath(req.policyFile, "policyFile");
    let isPolicyFile = false;
    let policyRealPath = policyAbs;
    try {
      const stat = fs.lstatSync(policyAbs);
      if (stat.isSymbolicLink()) {
        return this.syntheticError(
          "check",
          req.job,
          outDirAbs,
          "POLICY_SYMLINK",
          `policy file must not be a symlink: ${policyAbs}`,
          req.attempt,
          req.expectedReferenceHash
        );
      }
      isPolicyFile = stat.isFile();
      if (isPolicyFile) {
        // engine/src/policy.ts checks `realpath(path) === path`, so pass canonical casing.
        policyRealPath = fs.realpathSync(policyAbs);
      }
    } catch {
      isPolicyFile = false;
    }
    if (!isPolicyFile) {
      return this.syntheticError(
        "check",
        req.job,
        outDirAbs,
        "POLICY_MISSING",
        `policy file not found: ${policyAbs}`,
        req.attempt,
        req.expectedReferenceHash
      );
    }

    const policyHashBefore = sha256File(policyRealPath);
    fs.mkdirSync(outDirAbs, { recursive: true });

    const outcome = await this.execute(
      "check",
      req.job,
      outDirAbs,
      [
        "check",
        "--job",
        req.job,
        "--policy",
        policyRealPath,
        "--attempt",
        req.attempt,
        "--out",
        outDirAbs
      ],
      req.attempt,
      req.expectedReferenceHash
    );

    // Spec invariant: a check may never alter the original policy file.
    let policyMutated = false;
    try {
      const policyHashAfter = sha256File(policyRealPath);
      policyMutated = policyHashAfter !== policyHashBefore;
    } catch {
      policyMutated = true;
    }
    if (policyMutated) {
      return this.syntheticError(
        "check",
        req.job,
        outDirAbs,
        "POLICY_MUTATED",
        "engine check modified or deleted the original policy file",
        req.attempt,
        req.expectedReferenceHash,
        outcome.stderrRedacted
      );
    }

    return outcome;
  }

  async cleanup(req: CleanupRequest): Promise<ValidatedEngineOutcome> {
    if (!isSafeIdentifier(req.job)) {
      throw new Error(`Invalid job identifier: ${req.job}`);
    }
    const outDirAbs = requireAbsolutePath(req.outDir, "outDir");
    fs.mkdirSync(outDirAbs, { recursive: true });
    return this.execute(
      "cleanup",
      req.job,
      outDirAbs,
      ["cleanup", "--job", req.job, "--out", outDirAbs]
    );
  }

  private syntheticError(
    op: EngineOp,
    job: string,
    outDirAbs: string,
    code: string,
    message: string,
    attempt?: string,
    expectedReferenceHash?: string,
    stderr = ""
  ): ValidatedEngineOutcome {
    return validateEngineOutcome({
      op,
      job,
      ...(attempt !== undefined ? { attempt } : {}),
      ...(expectedReferenceHash !== undefined ? { expectedReferenceHash } : {}),
      outDirAbs,
      exitCode: 20,
      signal: null,
      stdout: JSON.stringify({
        v: 1,
        job,
        op,
        status: "ERROR",
        evidence: `${attempt ?? op}/error.json`,
        ...(op === "check" && attempt !== undefined ? { attempt } : {}),
        code,
        message: redactText(message)
      }),
      stderr
    });
  }

  private async execute(
    op: EngineOp,
    job: string,
    outDirAbs: string,
    cliArgs: readonly string[],
    attempt?: string,
    expectedReferenceHash?: string
  ): Promise<ValidatedEngineOutcome> {
    assertRealEngineTarget(this.repoRoot, this.targetOverride);

    let command: string;
    let args: string[];

    if (this.targetOverride) {
      command = this.targetOverride.command;
      args = [...this.targetOverride.baseArgs, ...cliArgs];
    } else {
      const engineDir = path.resolve(this.repoRoot, "engine");
      if (!fs.existsSync(path.join(engineDir, "package.json"))) {
        return this.syntheticError(
          op,
          job,
          outDirAbs,
          "ENGINE_MISSING",
          `engine/package.json not found at ${engineDir}`,
          attempt,
          expectedReferenceHash
        );
      }
      let npmResolved: { command: string; prefixArgs: string[] };
      try {
        npmResolved = resolveNpmCommand(cliArgs);
      } catch (err) {
        return this.syntheticError(
          op,
          job,
          outDirAbs,
          "UNSAFE_ARGUMENT",
          err instanceof Error ? err.message : String(err),
          attempt,
          expectedReferenceHash
        );
      }
      command = npmResolved.command;
      args = [
        ...npmResolved.prefixArgs,
        "--silent",
        "--prefix",
        "engine",
        "run",
        "cli",
        "--",
        ...cliArgs
      ];
    }

    const childEnv =
      this.targetOverride?.allowFakeEngine && this.targetOverride.env
        ? { ...process.env, ...this.targetOverride.env }
        : process.env;

    return new Promise<ValidatedEngineOutcome>((resolve) => {
      const child = spawn(command, args, {
        cwd: this.repoRoot,
        env: childEnv,
        shell: false,
        windowsHide: true,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"]
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let outputExceeded = false;
      let timedOut = false;
      let settled = false;
      let graceTimer: NodeJS.Timeout | undefined;

      const finish = (outcome: ValidatedEngineOutcome): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        resolve(outcome);
      };

      const terminateAndSettle = (reason: "timeout" | "overflow"): void => {
        if (reason === "timeout") {
          timedOut = true;
        } else {
          outputExceeded = true;
        }
        killProcessTree(child.pid, () => child.kill("SIGKILL"));
        if (!graceTimer) {
          graceTimer = setTimeout(() => {
            if (outputExceeded) {
              finish(
                this.syntheticError(
                  op,
                  job,
                  outDirAbs,
                  "OUTPUT_LIMIT_EXCEEDED",
                  `engine ${op} exceeded maximum output buffer (${this.maxOutputBytes} bytes)`,
                  attempt,
                  expectedReferenceHash,
                  Buffer.concat(stderrChunks).toString("utf8")
                )
              );
              return;
            }
            finish(
              validateEngineOutcome({
                op,
                job,
                ...(attempt !== undefined ? { attempt } : {}),
                ...(expectedReferenceHash !== undefined ? { expectedReferenceHash } : {}),
                outDirAbs,
                exitCode: null,
                signal: "SIGKILL",
                timedOut: true,
                stdout: Buffer.concat(stdoutChunks).toString("utf8"),
                stderr: Buffer.concat(stderrChunks).toString("utf8")
              })
            );
          }, KILL_GRACE_MS);
        }
      };

      const timer = setTimeout(() => terminateAndSettle("timeout"), this.timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        if (outputExceeded) return;
        stdoutBytes += chunk.length;
        if (stdoutBytes > this.maxOutputBytes) {
          terminateAndSettle("overflow");
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.stderr.on("data", (chunk: Buffer) => {
        if (outputExceeded) return;
        stderrBytes += chunk.length;
        if (stderrBytes > this.maxOutputBytes) {
          terminateAndSettle("overflow");
          return;
        }
        stderrChunks.push(chunk);
      });

      child.on("error", (err) => {
        finish(
          this.syntheticError(
            op,
            job,
            outDirAbs,
            "SPAWN_FAILED",
            err.message,
            attempt,
            expectedReferenceHash,
            Buffer.concat(stderrChunks).toString("utf8")
          )
        );
      });

      child.on("close", (exitCode, signal) => {
        if (outputExceeded) {
          finish(
            this.syntheticError(
              op,
              job,
              outDirAbs,
              "OUTPUT_LIMIT_EXCEEDED",
              `engine ${op} exceeded maximum output buffer (${this.maxOutputBytes} bytes)`,
              attempt,
              expectedReferenceHash,
              Buffer.concat(stderrChunks).toString("utf8")
            )
          );
          return;
        }
        finish(
          validateEngineOutcome({
            op,
            job,
            ...(attempt !== undefined ? { attempt } : {}),
            ...(expectedReferenceHash !== undefined ? { expectedReferenceHash } : {}),
            outDirAbs,
            exitCode,
            signal,
            timedOut,
            stdout: Buffer.concat(stdoutChunks).toString("utf8"),
            stderr: Buffer.concat(stderrChunks).toString("utf8")
          })
        );
      });
    });
  }
}

/**
 * Production engine runner factory. Permanently locks out fake test executables.
 */
export function createProductionEngineRunner(
  repoRoot: string,
  timeoutMs?: number
): EngineRunner {
  return new EngineRunner({
    repoRoot,
    ...(timeoutMs !== undefined ? { timeoutMs } : {})
  });
}
