import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type CheckStatus = "PASS" | "WARN" | "FAIL" | "BLOCKED";

export interface DoctorCheckResult {
  readonly id: string;
  readonly label: string;
  readonly status: CheckStatus;
  readonly detail: string;
}

export interface DoctorReport {
  readonly ok: boolean;
  readonly timestampUtc: string;
  readonly repoRoot: string;
  readonly checks: readonly DoctorCheckResult[];
}

function parseSemver(version: string): { major: number; minor: number; patch: number } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3])
  };
}

function isAtLeastNode2218(version: string): boolean {
  const parsed = parseSemver(version);
  if (!parsed) return false;
  if (parsed.major > 22) return true;
  if (parsed.major < 22) return false;
  return parsed.minor >= 18;
}

function runSyncCheck(command: string, args: readonly string[], timeoutMs = 8000): {
  ok: boolean;
  stdout: string;
  stderr: string;
} {
  const res = spawnSync(command, args, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    shell: false
  });
  return {
    ok: res.status === 0 && !res.error,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim()
  };
}

function hasEnv(name: string): boolean {
  const val = process.env[name];
  return typeof val === "string" && val.trim().length > 0;
}

function parseSonarProperties(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    out[key] = val;
  }
  return out;
}

export async function runDoctor(repoRoot: string): Promise<DoctorReport> {
  const rootAbs = path.resolve(repoRoot);
  const checks: DoctorCheckResult[] = [];

  // 1. Node.js version >= 22.18.0
  const nodeVer = process.versions.node;
  checks.push({
    id: "node_version",
    label: "Node.js >= 22.18.0",
    status: isAtLeastNode2218(nodeVer) ? "PASS" : "FAIL",
    detail: isAtLeastNode2218(nodeVer)
      ? `v${nodeVer}`
      : `v${nodeVer} detected; upgrade to Node.js 22.18+ (required by spec and @future-agi/omega-*)`
  });

  // 2. Installed packages & Omega SDK import check
  try {
    const pkgPath = path.join(rootAbs, "crew", "package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const sdkMod = await import("@future-agi/omega-sdk");
    const coreMod = await import("@future-agi/omega-core");
    const memoryMod = await import("@future-agi/omega-memory");
    const sdkOk = typeof sdkMod.createOmega === "function" && typeof sdkMod.agent === "function";
    const cpOk = typeof coreMod.createWorkflowCheckpointer === "function";
    const memOk = typeof memoryMod.createTenantScopedMemoryStore === "function";
    const depsSummary = Object.entries(pkg.dependencies ?? {})
      .map(([k, v]) => `${k}@${v}`)
      .join(", ");
    checks.push({
      id: "omega_packages",
      label: "Pinned Omega SDK & types",
      status: sdkOk && cpOk && memOk ? "PASS" : "FAIL",
      detail: sdkOk && cpOk && memOk ? `Loaded (${depsSummary})` : "Missing expected Omega exports"
    });
  } catch (err) {
    checks.push({
      id: "omega_packages",
      label: "Pinned Omega SDK & types",
      status: "FAIL",
      detail: err instanceof Error ? err.message : String(err)
    });
  }

  // 3. Docker CLI & daemon
  const dockerVer = runSyncCheck("docker", ["--version"]);
  if (!dockerVer.ok) {
    checks.push({
      id: "docker",
      label: "Docker Engine",
      status: "BLOCKED",
      detail: "docker CLI not available"
    });
  } else {
    const dockerInfo = runSyncCheck("docker", ["info", "--format", "{{.ServerVersion}}"]);
    checks.push({
      id: "docker",
      label: "Docker Engine",
      status: dockerInfo.ok ? "PASS" : "BLOCKED",
      detail: dockerInfo.ok
        ? `${dockerVer.stdout} (daemon ${dockerInfo.stdout})`
        : `${dockerVer.stdout} installed, but Docker daemon is not running`
    });
  }

  // 4. Authorized directories
  const crewDirOk = fs.existsSync(path.join(rootAbs, "crew", "package.json"));
  const contractsOk = fs.existsSync(path.join(rootAbs, "contracts", "v1", "README.md"));
  const enginePresent = fs.existsSync(path.join(rootAbs, "engine", "package.json"));
  let rpWritable = false;
  try {
    const rpTestDir = path.join(rootAbs, ".rp");
    fs.mkdirSync(rpTestDir, { recursive: true });
    const probe = path.join(rpTestDir, ".doctor-write-probe");
    fs.writeFileSync(probe, "ok", "utf8");
    fs.unlinkSync(probe);
    rpWritable = true;
  } catch {
    rpWritable = false;
  }
  checks.push({
    id: "directories",
    label: "Authorized directories & engine handoff",
    status: crewDirOk && contractsOk && rpWritable ? (enginePresent ? "PASS" : "WARN") : "FAIL",
    detail: `crew=${crewDirOk}, contracts=${contractsOk}, .rp_writable=${rpWritable}, engine_present=${enginePresent}`
  });

  // 5. Credentials (presence only, never print values)
  const llmVars = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY"];
  const setLlmVars = llmVars.filter(hasEnv);
  const envFileExists = fs.existsSync(path.join(rootAbs, ".env"));
  const hasSonarToken = hasEnv("SONAR_TOKEN");
  const hasGithubToken = hasEnv("GITHUB_TOKEN") || hasEnv("GH_TOKEN");
  checks.push({
    id: "credentials",
    label: "Credential presence (values redacted)",
    status: setLlmVars.length > 0 && hasSonarToken && hasGithubToken ? "PASS" : "BLOCKED",
    detail: `env_file=${envFileExists}, llm_keys=[${setLlmVars.join(",") || "NONE"}], SONAR_TOKEN=${hasSonarToken ? "SET" : "MISSING"}, GITHUB_TOKEN=${hasGithubToken ? "SET" : "MISSING"}`
  });

  // 6. Model availability
  checks.push({
    id: "model",
    label: "Omega model availability",
    status: setLlmVars.length > 0 ? "PASS" : "BLOCKED",
    detail:
      setLlmVars.length > 0
        ? `Provider key configured (${setLlmVars.join(", ")})`
        : "No LLM API key configured; live model call blocked"
  });

  // 7. Tirion CLI & permissions
  const lookupCmd = process.platform === "win32" ? "where" : "which";
  const tirionLoc = runSyncCheck(lookupCmd, ["tirion"]);
  if (!tirionLoc.ok) {
    checks.push({
      id: "tirion",
      label: "Tirion CLI & permissions",
      status: "BLOCKED",
      detail: "tirion binary not found on PATH (install and configure /config vortex)"
    });
  } else {
    const tirionVer = runSyncCheck("tirion", ["--version"]);
    checks.push({
      id: "tirion",
      label: "Tirion CLI & permissions",
      status: tirionVer.ok ? "PASS" : "WARN",
      detail: tirionVer.ok ? `${tirionLoc.stdout} (${tirionVer.stdout})` : tirionLoc.stdout
    });
  }

  // 8. Disk free space
  try {
    const stats = fs.statfsSync(rootAbs);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    const freeGiB = freeBytes / (1024 ** 3);
    checks.push({
      id: "disk",
      label: "Disk space (>= 2 GiB free)",
      status: freeGiB >= 2 ? "PASS" : "FAIL",
      detail: `${freeGiB.toFixed(2)} GiB available`
    });
  } catch (err) {
    checks.push({
      id: "disk",
      label: "Disk space",
      status: "WARN",
      detail: err instanceof Error ? err.message : String(err)
    });
  }

  // 9. SonarQube Cloud config & connectivity
  const sonarProps = parseSonarProperties(path.join(rootAbs, "sonar-project.properties"));
  const org = process.env.SONAR_ORG ?? sonarProps["sonar.organization"] ?? "";
  const projectKey = process.env.SONAR_PROJECT_KEY ?? sonarProps["sonar.projectKey"] ?? "";
  const isPlaceholder = org === "" || org.includes("replace-with-sonar-org");
  if (!hasSonarToken || isPlaceholder) {
    checks.push({
      id: "sonar",
      label: "SonarQube Cloud access",
      status: "BLOCKED",
      detail: `projectKey=${projectKey || "MISSING"}, org=${isPlaceholder ? "UNCONFIGURED" : org}, SONAR_TOKEN=${hasSonarToken ? "SET" : "MISSING"}`
    });
  } else {
    try {
      const token = process.env.SONAR_TOKEN ?? "";
      const auth = Buffer.from(`${token}:`).toString("base64");
      const resp = await fetch("https://sonarcloud.io/api/authentication/validate", {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(8000)
      });
      const data = (await resp.json()) as { valid?: boolean };
      checks.push({
        id: "sonar",
        label: "SonarQube Cloud access",
        status: resp.ok && data.valid === true ? "PASS" : "FAIL",
        detail: `org=${org}, projectKey=${projectKey}, auth_valid=${String(data.valid === true)}`
      });
    } catch (err) {
      checks.push({
        id: "sonar",
        label: "SonarQube Cloud access",
        status: "BLOCKED",
        detail: `SonarCloud check failed: ${err instanceof Error ? err.message : String(err)}`
      });
    }
  }

  const ok = checks.every((c) => c.status === "PASS" || c.status === "WARN");
  return {
    ok,
    timestampUtc: new Date().toISOString(),
    repoRoot: rootAbs,
    checks
  };
}
