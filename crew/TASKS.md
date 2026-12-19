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

## B2 — Run two real Omega agents (Post B0–B1)

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B2.1 | Implement `Investigator` Omega agent (read-only evidence -> structured diagnosis) | `TODO` | `npm --prefix crew test` | No DB creds or arbitrary shell tools |
| B2.2 | Implement `RepairCoordinator` + deterministic guard (only `public.orders_recent` exclusion) | `TODO` | `npm --prefix crew test` | Routes clean baseline / ERROR / unknown loss deterministically |
| B2.3 | Prove end-to-end B2 workflow on test data (pre-H1) and real A3 job (post-H1) | `TODO` | TBD | Requires H1 engine evidence + LLM key |

---

## B3 — Restrict the repair

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B3.1 | Disposable repair sandbox (`engine/policy.ts` copy + sanitized context only) | `TODO` | `npm --prefix crew test` | Bounded `tirion --prompt` + timeout |
| B3.2 | Static policy diff validator (reject new files, symlinks, weakened `public.scratch`, no-op) | `TODO` | `npm --prefix crew test` | Never execute candidate TS; max 2 attempts -> `NEEDS_REVIEW` |

---

## B4 — Survive a real process kill

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B4.1 | Sequential Omega workflow graph (`prepare..cleanup`) + awaited atomic checkpoints | `TODO` | `npm --prefix crew test` | Uses installed `@future-agi/omega-sdk` resume API |
| B4.2 | Run/job/step/hash ledger + single-worker lock + effect reconciliation | `TODO` | `npm --prefix crew test` | Reuses valid patch; fresh attempt ID on interrupted restore |
| B4.3 | Live SIGKILL during verification & `resume` verification | `TODO` | `start` + kill + `resume` | Assert same patch hash, 1 Tirion call, fresh `MATCH`, both PIDs logged |

---

## B5 — Make the quality check enforceable

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B5.1 | Candidate branch + single draft PR + SonarQube PR/commit binding | `TODO` | `npm --prefix crew run cli -- ...` | Requires `GITHUB_TOKEN`, `SONAR_TOKEN`, real `MATCH` |
| B5.2 | Failed gate loop (within budget) + stale/pending block + separate `main` gate | `TODO` | TBD | No auto-merge |

---

## B6 — Operator commands & qualification run

| ID | Task | Status | Verification Command / Check | Evidence / Notes |
| -- | ---- | ------ | ---------------------------- | ---------------- |
| B6.1 | `start --run <id> --plan <path>` and `resume --run <id>` | `TODO` | `npm --prefix crew run cli -- ...` | Rejects reused run IDs on `start`; enforces disk/time/spend limits |
| B6.2 | `runs/<run>/events.jsonl` and `runs/<run>/report.md` generator | `TODO` | `npm --prefix crew test` | Local report always written even if remote gate fails |
| B6.3 | Pilot run (`pilot01`, 1,000 orders) & 6-hour unattended `night01` run | `TODO` | Unattended run | Pending H1–H3 |

---

## Handoffs (H0–H3)

| Handoff | Status | Notes |
| ------- | ------ | ----- |
| **H0** | `IN_PROGRESS` | Draft ready in `crew/PLAN.md`; blocked on GitHub repo creation & invite |
| **H1** | `TODO` | Waiting on Person 1 `engine/` commit, setup command, real mismatch JSON, passing control |
| **H2** | `TODO` | Integrated `crew/` + `engine/` run + SonarQube candidate link |
| **H3** | `TODO` | Kill/resume demo + 6-hour unattended qualification run |
