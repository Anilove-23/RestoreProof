import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactText } from "./contract.js";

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
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/.exec(version.trim());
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
  const isWinCmd = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(command);
  if (isWinCmd && [command, ...args].some((part) => /[&|<>^%!"\r\n]/.test(part))) {
    return {
      ok: false,
      stdout: "",
      stderr: "Refusing unsafe cmd.exe argument characters"
    };
  }
  const actualCmd = isWinCmd ? (process.env.ComSpec ?? "cmd.exe") : command;
  const actualArgs = isWinCmd ? ["/d", "/s", "/c", command, ...args] : [...args];
  const res = spawnSync(actualCmd, actualArgs, {
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    shell: false
  });
  return {
    ok: res.status === 0 && !res.error,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? (res.error ? res.error.message : "")).trim()
  };
}

/**
 * Reads key=value entries from a `.env` file without mutating process.env or logging values.
 */
export function readEnvFile(filePath: string): Record<string, string> {
  if (!fs.existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const withoutExport = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf("=");
    if (eq === -1) continue;
    const key = withoutExport.slice(0, eq).trim();
    const rawVal = withoutExport.slice(eq + 1).trim();
    let val: string;
    if (rawVal.startsWith('"') || rawVal.startsWith("'")) {
      const quote = rawVal[0]!;
      const closeIdx = rawVal.indexOf(quote, 1);
      if (closeIdx !== -1) {
        val = rawVal.slice(1, closeIdx);
      } else {
        val = rawVal;
      }
    } else {
      // Strip inline comment on unquoted values (whitespace followed by '#')
      const commentIdx = rawVal.search(/\s+#/);
      val = commentIdx !== -1 ? rawVal.slice(0, commentIdx).trim() : rawVal;
    }
    if (key.length > 0 && val.length > 0) {
      out[key] = val;
    }
  }
  return out;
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

function getEffectiveEnv(name: string, envFile: Record<string, string>): string | undefined {
  const procVal = process.env[name];
  if (typeof procVal === "string" && procVal.trim().length > 0) {
    return procVal.trim();
  }
  const fileVal = envFile[name];
  if (typeof fileVal === "string" && fileVal.trim().length > 0) {
    return fileVal.trim();
  }
  return undefined;
}

export async function runDoctor(repoRoot: string): Promise<DoctorReport> {
  const rootAbs = path.resolve(repoRoot);
  const envFilePath = path.join(rootAbs, ".env");
  const envFileExists = fs.existsSync(envFilePath);
  const envFile = readEnvFile(envFilePath);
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
    const reason = redactText(dockerInfo.stderr || "daemon unreachable").split(/\r?\n/)[0] ?? "daemon unreachable";
    checks.push({
      id: "docker",
      label: "Docker Engine",
      status: dockerInfo.ok ? "PASS" : "BLOCKED",
      detail: dockerInfo.ok
        ? `${dockerVer.stdout} (daemon ${dockerInfo.stdout})`
        : `${dockerVer.stdout} installed, but docker info failed: ${reason}`
    });
  }

  // 4. Authorized directories (read-only check; never creates .rp as a side effect)
  const crewDirOk = fs.existsSync(path.join(rootAbs, "crew", "package.json"));
  const contractsOk = fs.existsSync(path.join(rootAbs, "contracts", "v1", "README.md"));
  const enginePresent = fs.existsSync(path.join(rootAbs, "engine", "package.json"));
  const rpDir = path.join(rootAbs, ".rp");
  let rpWritable = false;
  try {
    const probeTarget = fs.existsSync(rpDir) ? rpDir : rootAbs;
    fs.accessSync(probeTarget, fs.constants.W_OK);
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
  const setLlmVars = llmVars.filter((k) => getEffectiveEnv(k, envFile) !== undefined);
  const sonarToken = getEffectiveEnv("SONAR_TOKEN", envFile);
  const githubToken = getEffectiveEnv("GITHUB_TOKEN", envFile);
  const ghToken = getEffectiveEnv("GH_TOKEN", envFile);
  const ghLabel = githubToken ? "GITHUB_TOKEN=SET" : ghToken ? "GH_TOKEN=SET" : "GITHUB_TOKEN=MISSING";
  checks.push({
    id: "credentials",
    label: "Credential presence (values redacted)",
    status: setLlmVars.length > 0 && sonarToken !== undefined && (githubToken !== undefined || ghToken !== undefined)
      ? "PASS"
      : "BLOCKED",
    detail: `env_file=${envFileExists}, llm_keys=[${setLlmVars.join(",") || "NONE"}], SONAR_TOKEN=${sonarToken ? "SET" : "MISSING"}, ${ghLabel}`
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
    const firstBin = tirionLoc.stdout.split(/\r?\n/)[0]?.trim() || "tirion";
    const tirionVer = runSyncCheck(firstBin, ["--version"]);
    checks.push({
      id: "tirion",
      label: "Tirion CLI & permissions",
      status: tirionVer.ok ? "PASS" : "BLOCKED",
      detail: tirionVer.ok
        ? `${firstBin} (${tirionVer.stdout})`
        : `${firstBin} found, but --version failed: ${redactText(tirionVer.stderr || "unknown error")}`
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
      status: "BLOCKED",
      detail: err instanceof Error ? err.message : String(err)
    });
  }

  // 9. SonarQube Cloud config & connectivity
  const sonarProps = parseSonarProperties(path.join(rootAbs, "sonar-project.properties"));
  const org = getEffectiveEnv("SONAR_ORG", envFile) ?? sonarProps["sonar.organization"] ?? "";
  const projectKey = getEffectiveEnv("SONAR_PROJECT_KEY", envFile) ?? sonarProps["sonar.projectKey"] ?? "";
  const isOrgPlaceholder = org === "" || org.includes("replace-with-sonar-org");
  const isKeyPlaceholder = projectKey === "" || projectKey.includes("replace-with-");
  if (!sonarToken || isOrgPlaceholder || isKeyPlaceholder) {
    checks.push({
      id: "sonar",
      label: "SonarQube Cloud access",
      status: "BLOCKED",
      detail: `projectKey=${isKeyPlaceholder ? "UNCONFIGURED" : projectKey}, org=${isOrgPlaceholder ? "UNCONFIGURED" : org}, SONAR_TOKEN=${sonarToken ? "SET" : "MISSING"}`
    });
  } else {
    try {
      const auth = Buffer.from(`${sonarToken}:`).toString("base64");
      const authResp = await fetch("https://sonarcloud.io/api/authentication/validate", {
        headers: { Authorization: `Basic ${auth}` },
        signal: AbortSignal.timeout(8000)
      });
      const authBody = await authResp.text();
      let authValid = false;
      try {
        authValid = (JSON.parse(authBody) as { valid?: boolean }).valid === true;
      } catch {
        checks.push({
          id: "sonar",
          label: "SonarQube Cloud access",
          status: "FAIL",
          detail: `Unexpected non-JSON auth response (HTTP ${authResp.status})`
        });
        authValid = false;
      }
      if (checks[checks.length - 1]?.id !== "sonar") {
        if (!authResp.ok || !authValid) {
          checks.push({
            id: "sonar",
            label: "SonarQube Cloud access",
            status: "FAIL",
            detail: `org=${org}, projectKey=${projectKey}, auth_valid=false (HTTP ${authResp.status})`
          });
        } else {
          const projUrl = `https://sonarcloud.io/api/components/show?component=${encodeURIComponent(projectKey)}`;
          const projResp = await fetch(projUrl, {
            headers: { Authorization: `Basic ${auth}` },
            signal: AbortSignal.timeout(8000)
          });
          checks.push({
            id: "sonar",
            label: "SonarQube Cloud access",
            status: projResp.ok ? "PASS" : "FAIL",
            detail: `org=${org}, projectKey=${projectKey}, auth_valid=true, project_visible=${String(projResp.ok)} (HTTP ${projResp.status}; write access verified during scan)`
          });
        }
      }
    } catch (err) {
      checks.push({
        id: "sonar",
        label: "SonarQube Cloud access",
        status: "BLOCKED",
        detail: `SonarCloud check failed: ${redactText(err instanceof Error ? err.message : String(err))}`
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
