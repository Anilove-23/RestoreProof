import { redactText } from "./contract.js";

export type GateStatus = "PASSED" | "FAILED" | "PENDING" | "STALE" | "UNAVAILABLE";

export interface QualityGateResult {
  readonly status: GateStatus;
  readonly blocked: boolean;
  readonly projectKey: string;
  readonly prNumber: number | null;
  readonly commitSha: string;
  readonly analysisLink: string | null;
  readonly findings: readonly string[];
  readonly detail: string;
  readonly checkedAtUtc: string;
}

export interface SonarGateOptions {
  readonly projectKey: string;
  readonly organization: string;
  readonly prNumber: number | null;
  readonly expectedCommitSha: string;
  readonly sonarToken?: string;
}

/**
 * Checks SonarQube Cloud quality gate bound strictly to projectKey, PR number, and candidate commit SHA.
 * Keeps draft PR blocked on FAILED, PENDING, STALE, or UNAVAILABLE. Never auto-merges.
 */
export async function checkSonarQualityGate(options: SonarGateOptions): Promise<QualityGateResult> {
  const checkedAtUtc = new Date().toISOString();
  const baseUrl = "https://sonarcloud.io";
  const dashboardUrl = options.prNumber
    ? `${baseUrl}/dashboard?id=${encodeURIComponent(options.projectKey)}&pullRequest=${encodeURIComponent(String(options.prNumber))}`
    : `${baseUrl}/dashboard?id=${encodeURIComponent(options.projectKey)}`;

  if (
    !options.sonarToken ||
    !options.organization ||
    options.organization.includes("replace-with-sonar-org")
  ) {
    return {
      status: "UNAVAILABLE",
      blocked: true,
      projectKey: options.projectKey,
      prNumber: options.prNumber,
      commitSha: options.expectedCommitSha,
      analysisLink: null,
      findings: [],
      detail: "SONAR_TOKEN or SONAR_ORG not configured; draft remains blocked pending SonarQube analysis",
      checkedAtUtc
    };
  }

  const auth = Buffer.from(`${options.sonarToken}:`).toString("base64");
  const headers = { Authorization: `Basic ${auth}` };
  const prParam = options.prNumber ? `&pullRequest=${encodeURIComponent(String(options.prNumber))}` : "";

  try {
    // 1. Verify analysis revision matches expected candidate commit SHA (reject stale gate).
    const analysesResp = await fetch(
      `${baseUrl}/api/project_analyses/search?project=${encodeURIComponent(options.projectKey)}&ps=1${prParam}`,
      { headers, signal: AbortSignal.timeout(10_000) }
    );
    if (!analysesResp.ok) {
      return {
        status: "UNAVAILABLE",
        blocked: true,
        projectKey: options.projectKey,
        prNumber: options.prNumber,
        commitSha: options.expectedCommitSha,
        analysisLink: dashboardUrl,
        findings: [],
        detail: `SonarCloud analyses endpoint returned HTTP ${analysesResp.status}`,
        checkedAtUtc
      };
    }
    const analysesData = (await analysesResp.json()) as {
      analyses?: Array<{ revision?: string; key?: string }>;
    };
    const latest = analysesData.analyses?.[0];
    if (!latest) {
      return {
        status: "PENDING",
        blocked: true,
        projectKey: options.projectKey,
        prNumber: options.prNumber,
        commitSha: options.expectedCommitSha,
        analysisLink: dashboardUrl,
        findings: [],
        detail: "No SonarQube analysis found yet for candidate PR/commit",
        checkedAtUtc
      };
    }
    if (latest.revision && latest.revision !== options.expectedCommitSha) {
      return {
        status: "STALE",
        blocked: true,
        projectKey: options.projectKey,
        prNumber: options.prNumber,
        commitSha: options.expectedCommitSha,
        analysisLink: dashboardUrl,
        findings: [],
        detail: `Latest Sonar analysis revision (${latest.revision}) does not match candidate commit (${options.expectedCommitSha})`,
        checkedAtUtc
      };
    }

    // 2. Fetch quality gate status.
    const qgResp = await fetch(
      `${baseUrl}/api/qualitygates/project_status?projectKey=${encodeURIComponent(options.projectKey)}${prParam}`,
      { headers, signal: AbortSignal.timeout(10_000) }
    );
    if (!qgResp.ok) {
      return {
        status: "UNAVAILABLE",
        blocked: true,
        projectKey: options.projectKey,
        prNumber: options.prNumber,
        commitSha: options.expectedCommitSha,
        analysisLink: dashboardUrl,
        findings: [],
        detail: `SonarCloud quality gate endpoint returned HTTP ${qgResp.status}`,
        checkedAtUtc
      };
    }
    const qgData = (await qgResp.json()) as {
      projectStatus?: {
        status?: string;
        conditions?: Array<{ status?: string; metricKey?: string; actualValue?: string }>;
      };
    };
    const rawStatus = qgData.projectStatus?.status ?? "NONE";
    if (rawStatus === "OK") {
      return {
        status: "PASSED",
        blocked: false,
        projectKey: options.projectKey,
        prNumber: options.prNumber,
        commitSha: options.expectedCommitSha,
        analysisLink: dashboardUrl,
        findings: [],
        detail: `Quality gate PASSED for ${options.projectKey} at ${options.expectedCommitSha}`,
        checkedAtUtc
      };
    }

    // 3. Collect actual findings for bounded feedback to Tirion.
    const findings: string[] = [];
    for (const cond of qgData.projectStatus?.conditions ?? []) {
      if (cond.status && cond.status !== "OK") {
        findings.push(`${cond.metricKey ?? "metric"}: ${cond.status} (actual=${cond.actualValue ?? "?"})`);
      }
    }
    const issuesResp = await fetch(
      `${baseUrl}/api/issues/search?componentKeys=${encodeURIComponent(options.projectKey)}&resolved=false&ps=10${prParam}`,
      { headers, signal: AbortSignal.timeout(10_000) }
    );
    if (issuesResp.ok) {
      const issuesData = (await issuesResp.json()) as {
        issues?: Array<{ rule?: string; message?: string; severity?: string }>;
      };
      for (const issue of issuesData.issues ?? []) {
        findings.push(
          `[${issue.severity ?? "INFO"}] ${issue.rule ?? "rule"}: ${redactText(issue.message ?? "")}`
        );
      }
    }

    const mappedStatus: GateStatus = rawStatus === "NONE" ? "PENDING" : "FAILED";
    return {
      status: mappedStatus,
      blocked: true,
      projectKey: options.projectKey,
      prNumber: options.prNumber,
      commitSha: options.expectedCommitSha,
      analysisLink: dashboardUrl,
      findings,
      detail: `Quality gate ${mappedStatus} (Sonar status=${rawStatus})`,
      checkedAtUtc
    };
  } catch (err) {
    return {
      status: "UNAVAILABLE",
      blocked: true,
      projectKey: options.projectKey,
      prNumber: options.prNumber,
      commitSha: options.expectedCommitSha,
      analysisLink: dashboardUrl,
      findings: [],
      detail: `SonarCloud request failed: ${redactText(err instanceof Error ? err.message : String(err))}`,
      checkedAtUtc
    };
  }
}
