import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  isSafeIdentifier,
  redactText,
  validateEngineOutcome,
  type EngineOp,
  type ValidatedEngineOutcome
} from "./contract.js";

export interface EngineTargetOverride {
  readonly command: string;
  readonly baseArgs: readonly string[];
  readonly allowFakeEngine: boolean;
}

export interface EngineRunnerOptions {
  readonly repoRoot: string;
  readonly timeoutMs?: number;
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
  readonly expectedReferenceHash?: string;
}

export interface CleanupRequest {
  readonly job: string;
  readonly outDir: string;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const FAKE_ENV_KEYS = ["RP_ENGINE_MODE", "RESTOREPROOF_FAKE_ENGINE", "RP_FAKE_SCENARIO"] as const;

export class FakeEngineRefusedError extends Error {
  readonly code = "FAKE_ENGINE_REFUSED";
  constructor(message: string) {
    super(message);
    this.name = "FakeEngineRefusedError";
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
  if (targetOverride) {
    const joined = [targetOverride.command, ...targetOverride.baseArgs].join(" ").toLowerCase();
    if (joined.includes("fake-engine") || joined.includes(crewTestsDir.toLowerCase())) {
      throw new FakeEngineRefusedError(
        "Refusing to execute fake engine target in production runner"
      );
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

function resolveNpmCommand(): { command: string; prefixArgs: string[] } {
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
  return { command: process.platform === "win32" ? "npm.cmd" : "npm", prefixArgs: [] };
}

function requireAbsolutePath(inputPath: string, label: string): string {
  if (!path.isAbsolute(inputPath)) {
    throw new Error(`${label} must be an absolute path, got: ${inputPath}`);
  }
  return path.resolve(inputPath);
}

export class EngineRunner {
  private readonly repoRoot: string;
  private readonly timeoutMs: number;
  private readonly targetOverride: EngineTargetOverride | undefined;

  constructor(options: EngineRunnerOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.targetOverride = options.targetOverride;
    assertRealEngineTarget(this.repoRoot, this.targetOverride);
  }

  async prepare(req: PrepareRequest): Promise<ValidatedEngineOutcome> {
    if (!isSafeIdentifier(req.job)) {
      throw new Error(`Invalid job identifier: ${req.job}`);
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
    const outDirAbs = requireAbsolutePath(req.outDir, "outDir");
    const policyAbs = requireAbsolutePath(req.policyFile, "policyFile");
    fs.mkdirSync(outDirAbs, { recursive: true });
    return this.execute(
      "check",
      req.job,
      outDirAbs,
      [
        "check",
        "--job",
        req.job,
        "--policy",
        policyAbs,
        "--attempt",
        req.attempt,
        "--out",
        outDirAbs
      ],
      req.attempt,
      req.expectedReferenceHash
    );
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
            ...(attempt !== undefined ? { attempt } : {}),
            code: "ENGINE_MISSING",
            message: `engine/package.json not found at ${engineDir}`
          }),
          stderr: ""
        });
      }
      const npmResolved = resolveNpmCommand();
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

    return new Promise<ValidatedEngineOutcome>((resolve) => {
      const child = spawn(command, args, {
        cwd: this.repoRoot,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timedOut = false;
      let settled = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, this.timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(
          validateEngineOutcome({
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
              ...(attempt !== undefined ? { attempt } : {}),
              code: "SPAWN_FAILED",
              message: redactText(err.message)
            }),
            stderr: Buffer.concat(stderrChunks).toString("utf8")
          })
        );
      });

      child.on("close", (exitCode, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(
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
