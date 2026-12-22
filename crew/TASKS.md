# RestoreProof — Person 2 Task Tracker (`crew/`)

Status legend: `PASS` | `FAIL` | `BLOCKED` | `IN_PROGRESS` | `TODO`

---

## B0 — Remove setup risks in the first hour

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B0.1 | Initialize Git repo (`main`, `feature/crew`), MIT `LICENSE`, `README.md`, `.gitignore`, `.env.example` | `PASS` | `git status` | Created locally on `2026-12-19`; `.rp/`, `.env`, dumps, guides ignored |
| B0.2 | Create `sonar-project.properties` and `.github/workflows/ci.yml` | `PASS` | File inspection | Placeholder `sonar.organization` pending SonarQube Cloud project creation |
| B0.3 | Create `contracts/v1/README.md` and labeled TEST-ONLY v1 examples | `PASS` | `npm --prefix crew test` | `ready`, `mismatch`, `match`, `error`, `cleaned` examples with 64-char SHA-256 digests |
| B0.4 | Scaffold `crew/` (`package.json`, `package-lock.json`, `tsconfig.json`) and pin `@future-agi/omega-*` | `PASS` | `npm --prefix crew run typecheck` | Pinned `@future-agi/omega-core@1.5.0`, `omega-sdk@1.5.0`, `omega-memory@1.5.0`, `tsx@4.23.16`, `typescript@5.9.3`, `vitest@5.1.2`, `@types/node@22.20.8`; `crew/package-lock.json` generated; `typecheck` exit 0 |
| B0.5 | Create `crew/PLAN.md` and `crew/TASKS.md` with B0–B6 mapping, H0 draft, Tirion prompt | `PASS` | File inspection | Completed |
| B0.6 | Verify Node.js `22.18+` runtime | `FAIL` | `npm --prefix crew run cli -- doctor` | `v22.14.0` detected; requires manual upgrade to `22.18+` (`doctor` exit 1) |
| B0.7 | Create public GitHub repo, push `main`/`feature/crew`, invite Person 1, send H0 | `BLOCKED` | `git remote -v` | No remote origin configured; requires human GitHub repo creation & invite |
| B0.8 | Verify real Omega model call | `BLOCKED` | `npm --prefix crew run cli -- doctor` | No LLM API key configured in environment/`.env` |
| B0.9 | Verify Tirion CLI + `/config vortex` + headless edit in throwaway dir | `BLOCKED` | `npm --prefix crew run cli -- doctor` | `tirion` CLI not found on PATH or WSL |
| B0.10 | Verify SonarQube Cloud project & `SONAR_TOKEN` connectivity | `BLOCKED` | `npm --prefix crew run cli -- doctor` | `SONAR_TOKEN` / `SONAR_ORG` unconfigured (`org=UNCONFIGURED`) |
| B0.11 | Verify Docker daemon & disk space (>= 2 GiB free) | `BLOCKED` | `npm --prefix crew run cli -- doctor` | Docker 29.7.2 installed but daemon not running; disk free space `1.18 GiB` (< 2 GiB threshold) |

---

## B1 — Define the handoff before the engine arrives

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B1.1 | Implement strict v1 contract validator (`crew/src/contract.ts`) | `PASS` | `npm --prefix crew test` | Validates `v=1`, `job`, `attempt`, relative `evidence` inside `DIR`, SHA-256 hex, sorted IDs, redaction |
| B1.2 | Implement child-process engine runner (`crew/src/engine-runner.ts`) | `PASS` | `npm --prefix crew test` | Argument array (`shell: false`), repo-root cwd, absolute paths, honors exit 10, refuses fake engine in real mode |
| B1.3 | Implement `crew/tests/fake-engine.ts` (`TEST ONLY` logs) + failure modes | `PASS` | `npm --prefix crew test` | `READY`, `MISMATCH`, `MATCH`, `ERROR`, `CLEANED`, malformed/multi JSON, timeout, wrong-job/attempt, traversal, bad/unknown exit, stale hash, unsorted IDs |
| B1.4 | Implement `doctor` command in `crew/src/cli.ts` | `PASS` | `npm --prefix crew run cli -- doctor` | Executed cleanly; accurately reported `PASS`, `WARN`, `FAIL`, and `BLOCKED` without exposing secrets |
| B1.5 | Run full `crew/` typecheck and Vitest suite | `PASS` | `npm --prefix crew run typecheck && npm --prefix crew test` | `tsc --noEmit` exit 0; Vitest 2 test files / 10 tests passed (post-audit hardening) |
| B1.6 | Audit & harden CI YAML, `.gitignore`, `sonar-project.properties`, `contract.ts`, `engine-runner.ts`, `doctor.ts`, `cli.ts`, `fake-engine.ts` | `PASS` | `npm --prefix crew test` | Fixed job-level `secrets` CI bug, removed global `*.sql` ignore, added `.gitattributes`, Windows `.cmd` & process-tree timeout kills, output cap, policy immutability hash check, symlink/backslash/disjointness/count invariants, redaction, `.env` parsing in `doctor` |

---

## B2 — Run two real Omega agents

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B2.1 | Implement `Investigator` & `RepairCoordinator` Omega agents (`crew/src/agents.ts`) | `PASS` | `npm --prefix crew test` | Built on `@future-agi/omega-sdk` (`agent`, `createOmega`); no DB creds or shell tools; strict JSON parser |
| B2.2 | Implement deterministic guard (`evaluateRepairGuard`) | `PASS` | `npm --prefix crew test` | Permits only `public.orders_recent` exclusion defect; routes `MATCH` to report, `ERROR` / unknown delta to `NEEDS_REVIEW` / `ESCALATE` |
| B2.3 | Prove live Omega model call on real A3/H1 job | `BLOCKED` | `npm --prefix crew run cli -- doctor` | Blocked on host: no LLM API key configured (`OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` / `GOOGLE_API_KEY` absent) and Node `v22.14.0` < `22.18.0` |

---

## B3 — Restrict the repair

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B3.1 | Disposable repair sandbox + credential stripping + headless `tirion --prompt` runner (`crew/src/repair.ts`) | `PASS` | `npm --prefix crew test` | Strips `GITHUB_TOKEN`, `SONAR_TOKEN`, `DOCKER_HOST`, PG vars; timeout + process-tree kill; saves patch/metadata outside sandbox |
| B3.2 | Static policy diff validator (no code exec, no new files/symlinks/comments/weakened `public.scratch`, max 2 attempts) | `PASS` | `npm --prefix crew test` | All rejection cases verified; writes `NEEDS_REVIEW.json` after 2 failed attempts |
| B3.3 | Execute live Tirion headless repair on real `engine/policy.ts` | `BLOCKED` | `npm --prefix crew run cli -- doctor` | `tirion` binary not installed on host PATH |

---

## B4 — Survive a real process kill

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B4.1 | Sequential 8-step Omega `AgentWorkflowRunner` graph (`prepare..cleanup`) + `durability: "sync"` atomic checkpoints (`crew/src/workflow.ts`) | `PASS` | `npm --prefix crew test` | Saves `AgentWorkflowCheckpoint` atomically; resumes via `runner.resume()` with `graphFingerprint` check |
| B4.2 | Atomic ledger keyed by `(runId, job, step, inputHash)`, single-worker PID lock, corruption/commit guards (`crew/src/ledger.ts`) | `PASS` | `npm --prefix crew test` | Rejects reused run ID, mismatched `pinnedCommit`, corrupted JSON, tampered saved patch SHA-256 |
| B4.3 | Multi-process `SIGKILL` during `verification` & resume (TEST-ONLY engine/fixtures) | `PASS` | `npm --prefix crew test` | Verified 2 PIDs, identical `patchHash`, `totalTirionCalls === 1`, fresh `cand-a1`, multi-job patch reuse (`b4-crash-resume.test.ts`) |
| B4.4 | Live crash/resume demo with real PostgreSQL `engine/` + real Tirion | `BLOCKED` | Operator run | Blocked on Docker daemon, Node `22.18+`, `tirion`, and LLM API key |

---

## B5 — Make the quality check enforceable

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B5.1 | SonarQube Cloud PR/commit-bound gate checker (`crew/src/gate.ts`) | `PASS` | `npm --prefix crew test` | Blocks on `FAILED`, `PENDING`, `STALE`, `UNAVAILABLE`; returns findings for bounded repair; no auto-merge |
| B5.2 | Live candidate draft PR + SonarQube Cloud scan + unmodified `main` gate | `BLOCKED` | `npm --prefix crew run cli -- gate` | Blocked on GitHub remote, `GITHUB_TOKEN`, SonarQube project (`org=UNCONFIGURED`), and `SONAR_TOKEN` |

---

## B6 — Operator commands & qualification run

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B6.1 | `doctor`, `start --run <id> --plan <path>`, `resume --run <id>`, `gate` (`crew/src/cli.ts`) + `--state-dir` support | `PASS` | `npm --prefix crew run cli -- doctor` | Supports JSON & JSONL queues (`crew/plans/pilot.json`, `crew/plans/night.json`); enforces time/disk/model/Tirion caps |
| B6.2 | `runs/<run>/events.jsonl` and local `runs/<run>/report.md` (`crew/src/report.ts`) | `PASS` | `npm --prefix crew test` | Always writes local report even when remote gate is unavailable; clearly labels `TEST ONLY` runs |
| B6.3 | Live 1,000-row pilot (`pilot01`) & 6-hour unattended run (`workload-1903.jsonl`) | `BLOCKED` | Unattended run | Blocked on Docker daemon, Node `22.18+`, `tirion`, LLM key, and Sonar/GitHub config. Use `--state-dir D:\RestoreProof\.rp` (`D:` has `131.28 GiB` free vs `C:` `0.21 GiB`). |

---

## Handoffs (H0–H3)

| Handoff | Status | Notes |
| ------- | ------ | ----- |
| **H0** | `BLOCKED` | Ready in `crew/PLAN.md`; needs public GitHub repo creation, remote push, and Person 1 invite |
| **H1** | `PARTIAL` | Person 1 delivered verified bundle `c7dfe239` (imported byte-identical at `ce51e45` on `integration/person1-engine`; `npm ci`, `typecheck`, `11/11` tests PASS). Live Docker acceptance/pilot on Person 2 host blocked on Docker daemon + Node `22.18+` + `tirion` + LLM key. |
| **H2** | `BLOCKED` | Requires real Tirion patch, real Omega trace IDs, live PostgreSQL `MATCH`, and candidate SonarQube link |
| **H3** | `BLOCKED` | Person 1 delivered `workload-1903.jsonl` (1,903 jobs, ~7h projection, 5.44 GiB retained). Live 6-hour unattended run remains to execute after host blockers are cleared. |
