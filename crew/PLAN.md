# RestoreProof — Person 2 Implementation Plan (`crew/`)

**Owner**: Person 2 (Omega, Tirion, SonarQube, Contracts, Release & Submission)  
**Branch**: `feature/crew`  
**Owned Paths**: `crew/`, `contracts/`, `.github/`, `README.md`, `LICENSE`, `.gitignore`, `sonar-project.properties`  
**Forbidden Paths**: `engine/` (owned by Person 1 on `feature/engine`). Never modify `engine/` files or alter `contracts/` without Person 1 approval.

---

## 1. Shared Architecture & Contract Summary

- **No root npm workspace**: `crew/` and `engine/` each have independent `package.json`, `package-lock.json`, and `tsconfig.json`.
- **Runtime target**: Node.js `22.18+`, TypeScript, `tsx`, `npm`, `vitest`.
- **Process Boundary (`contracts/v1/README.md`)**:
  - Invoked from repo root via child process argument array (no shell interpolation):
    - `npm --silent --prefix engine run cli -- prepare --job J --seed 42 --rows 1000 --out DIR`
    - `npm --silent --prefix engine run cli -- check --job J --policy FILE --attempt A --out DIR`
    - `npm --silent --prefix engine run cli -- cleanup --job J --out DIR`
  - Absolute paths for `DIR` and `FILE`.
  - Exactly one UTF-8 JSON object on `stdout`; redacted diagnostics on `stderr`.
  - Exit `0` = `READY | MATCH | CLEANED`, Exit `10` = `MISMATCH` (`restoreOk: true`), Exit `20` = `ERROR` (never repair an `ERROR`).
  - `evidence` must resolve strictly under `DIR`. Validate `v === 1`, `job`, `attempt`, SHA-256 hex hashes, and sorted numeric ID arrays.
- **Exact Repair Boundary**:
  - Base `engine/policy.ts`: `export const excludedData = ["public.orders_recent", "public.scratch"];`
  - Only permitted repair: remove `"public.orders_recent"`, preserve `"public.scratch"`. Never execute candidate TypeScript.

---

## 2. Phase Map (B0–B6): Acceptance Tests, Commands & Evidence

| Phase | Scope | Acceptance Criteria & Tests | Working Commands | Required Evidence |
| ----- | ----- | --------------------------- | ---------------- | ----------------- |
| **B0** | Repo setup, `contracts/v1`, `crew/` scaffold, pinned `@future-agi/omega-*`, SDK/model/Tirion/Sonar smoke checks | - Public MIT repo, `.gitignore`, `README.md`, `sonar-project.properties`, `.github/workflows/ci.yml`<br>- `contracts/v1/` examples labeled TEST ONLY<br>- `crew/` has pinned `package.json`, `package-lock.json`, `tsconfig.json`<br>- Installed Omega types inspected<br>- Smoke test for Omega SDK/model, Tirion headless edit in throwaway dir, and Sonar connectivity (or recorded `BLOCKED` if credentials/CLI absent) | `npm --prefix crew ci`<br>`npm --prefix crew run typecheck`<br>`npm --prefix crew run doctor` | Git commit hash, `crew/package-lock.json`, `contracts/v1/examples/*.json`, `doctor` check log / `BLOCKED` notes |
| **B1** | Fake engine executable & v1 child-process boundary validator | - `crew/tests/fake-engine.ts` emits `READY`, `MISMATCH` (exit 10), `MATCH`, `ERROR` (exit 20), `CLEANED`, plus malformed JSON, timeout, wrong-job, wrong-attempt, path-traversal, unknown-exit<br>- Fake logs marked `TEST ONLY`<br>- Production engine runner refuses fake executable (`crew/tests/` or fake env override)<br>- Vitest suite passes | `npm --prefix crew test` | Vitest output, `crew/tests/fake-engine.ts`, `crew/src/engine-runner.ts`, `crew/src/contract.ts` |
| **B2** | Two real Omega agents (`Investigator` + `RepairCoordinator`) | - Investigator accepts validated mismatch + reference summary + policy, returns `{diagnosis, affectedTable, evidenceIds, action: "REPAIR" \| "ESCALATE"}` with no DB creds/arbitrary shell<br>- Deterministic guard permits only `public.orders_recent` exclusion defect; escalates others<br>- Clean baseline routes directly to reporting; `ERROR` or unexplained loss routes to `NEEDS_REVIEW`<br>- Model cannot declare success | `npm --prefix crew test`<br>`npm --prefix crew run smoke:b2` (test data before H1; real job after A3/H1) | Original mismatch evidence, real Omega model trace IDs, proposed diff & SHA-256 digest |
| **B3** | Restricted headless Tirion repair & static diff validator | - Disposable dir contains only copy of `engine/policy.ts` + sanitized context (no DB access, no `GITHUB_TOKEN`, no Docker socket)<br>- Invokes `tirion --prompt` with timeout<br>- Static AST/diff check rejects new files, symlinks, weakened exclusions (`public.scratch` removed), changed checks, or no-op; never executes generated code<br>- Max 2 attempts per defect, else `NEEDS_REVIEW`<br>- Saves patch, base commit, source digest, candidate hash outside disposable dir | `npm --prefix crew test`<br>`npm --prefix crew run smoke:b3` | Saved `.patch` file, base commit SHA, source digest, candidate `policyHash`, static validator test results |
| **B4** | Crash-safe Omega workflow, checkpointing & kill/resume | - Sequential Omega workflow supersteps: `prepare -> baseline -> diagnosis -> patch -> verification -> gate -> report -> cleanup`<br>- Awaited checkpoint handler + atomic private state under `.rp/`<br>- Ledger keyed by `(run, job, step, inputHashes)`; single worker lock per run<br>- Real `SIGKILL`/kill during `verification`, restart via `resume --run <id>` using SDK resume API on same graph<br>- Reuses valid saved patch, zero second Tirion call, new attempt ID for interrupted restore, no duplicate PR, fresh `MATCH` | `npm --prefix crew run cli -- start --run crash01 --plan crew/plans/pilot.json`<br>(kill during verification)<br>`npm --prefix crew run cli -- resume --run crash01` | Both PIDs, checkpoint ledger snapshots, identical patch SHA-256 before/after kill, single Tirion call count, fresh restore `MATCH` JSON |
| **B5** | Enforceable SonarQube quality gate & draft PR binding | - Early PR analysis tested against `main`<br>- After local `MATCH`, apply only reviewed policy diff on branch from pinned base, open one draft PR<br>- Bind SonarQube analysis to project, PR, and candidate commit SHA<br>- Failed gate feeds findings to Tirion within budget/scope and re-verifies; pending/stale/unavailable gate keeps draft blocked (no auto-merge)<br>- Separate unmodified `main` gate verified | `npm --prefix crew run cli -- gate --run <id>` (or integrated in `start`/`resume`) | SonarQube project/PR/commit link, quality gate status, unmodified `main` gate link |
| **B6** | Operator CLI (`doctor`, `start`, `resume`), Night run & Markdown reports | - `doctor` checks Node `22.18+`, packages, Docker, dirs, credential presence (no secret values), model, Tirion permissions, disk, Sonar<br>- `pilot` runs one 1,000-order job<br>- `night` runs Person 1's measured queue unattended (6h+ target), reusing validated patch on identical defects, enforcing disk/time/spend caps, rejecting reused run IDs<br>- Emits `runs/<run>/events.jsonl` and local `runs/<run>/report.md` | `npm --prefix crew run cli -- doctor`<br>`npm --prefix crew run cli -- start --run pilot01 --plan crew/plans/pilot.json`<br>`npm --prefix crew run cli -- resume --run pilot01`<br>`npm --prefix crew run cli -- start --run night01 --plan crew/plans/night.json` | `doctor` output, `runs/pilot01/report.md`, `runs/night01/events.jsonl`, `runs/night01/report.md` |

---

## 3. Handoff Schedule & Protocol

- **H0 (Dec 18, first hour)**: Person 2 creates public repo, adds license, `.gitignore`, `README.md`, `contracts/v1/`, invites Person 1, and shares H0.
- **H1 (Dec 18, pilot)**: Person 1 supplies `engine/` commit, setup command, real mismatch JSON, and passing control. Person 2 supplies genuine Tirion patch + Omega checkpoint trace.
- **H2 (Dec 19)**: Person 2 runs `crew/` against actual `engine/` on a clean integration branch; Person 1 verifies order evidence; both approve v1 compatibility; Person 2 links real candidate SonarQube analysis or marks `BLOCKED`.
- **H3 (Dec 20–22)**: Person 1 supplies measured timings, disk usage, and reproducible job list. Person 2 demonstrates kill/resume and launches 6-hour unattended run on Dec 21 (Dec 22 reserve).
- **Blocked dependency rule**: Send owner the commit, failing command, sanitized output, and expected result; mark live test `BLOCKED` in `crew/TASKS.md`; continue independent unit/contract tests.

---

## 4. Manual Service Setup & Credentials Checklist (Do Not Commit Secrets)

Observed local environment baseline on `2026-12-19`:
- **Node.js**: `v22.14.0` installed (spec requires **`22.18+`** — upgrade Node.js to `>=22.18.0`).
- **npm**: `11.7.0` (OK).
- **Docker**: `29.7.2` (installed; verify daemon running via `docker info`).
- **Git**: `2.50.1` (configured with user name/email; no remote origin configured yet).
- **Tirion CLI (`tirion`)**: Not found on `PATH` (nor in WSL Ubuntu).
- **GitHub CLI (`gh`)**: Not found on `PATH`.
- **Provider / Sonar environment variables**: None set (`SONAR_TOKEN`, `GITHUB_TOKEN`, LLM API keys absent).

Manual actions required by the human operator:
1. **Upgrade Node.js** to `22.18+` LTS on Windows (and ensure `node -v` reflects `>=22.18.0`).
2. **GitHub Public Repository**:
   - Create a fresh public repository on GitHub.
   - Add remote `origin`, push `main` and `feature/crew`, and invite Person 1 as collaborator.
   - Configure GitHub Actions repository secrets (`SONAR_TOKEN`) if running CI scans.
3. **Hackathon Registration**: Register both Person 1 and Person 2 individually on the event portal.
4. **Install & Configure Tirion CLI**:
   - Install `tirion` CLI, authenticate, and run `/config vortex`.
   - Configure narrow permissions (restrict to workspace / disposable repair directory; do not grant blanket shell access).
5. **SonarQube Cloud Project**:
   - Create the public SonarQube Cloud project for the repository.
   - Update `sonar-project.properties` (`sonar.organization`, `sonar.projectKey`).
   - Export `SONAR_TOKEN`, `SONAR_ORG`, and `SONAR_PROJECT_KEY` in local `.env` (never commit `.env`).
6. **LLM & GitHub Tokens**:
   - Export the LLM API key required by `@future-agi/omega-*` in `.env`.
   - Export `GITHUB_TOKEN` (scoped for draft PR creation on the repo) in `.env` or install/auth `gh`.

---

## 5. Draft H0 Message to Person 1

> **Subject**: RestoreProof H0 — Repo, Ownership & Shared Interface v1 Ready
>
> Hey Person 1,
>
> I have initialized the RestoreProof repository structure and shared v1 contracts:
> - **Repo URL**: `<INSERT_PUBLIC_GITHUB_REPO_URL>` (you have been invited as collaborator)
> - **Branches**: `main` (shared baseline), `feature/crew` (my branch), please use `feature/engine` for your work.
> - **Contracts**: `contracts/v1/README.md` and `contracts/v1/examples/*.json` (all labeled TEST ONLY) lock the v1 child-process CLI and JSON schemas (`prepare`, `check`, `cleanup`; exits `0`, `10`, `20`).
> - **Boundaries**:
>   - You own `engine/` (including `engine/policy.ts`, Docker Compose, PostgreSQL fixture, verifier, `engine/package.json` + `package-lock.json`, tests, `engine/README.md`).
>   - I own `crew/`, `contracts/`, `.github/`, root `README.md`, `LICENSE`, `.gitignore`, `sonar-project.properties`.
>   - No root npm workspace; keep guides outside Git; never modify the other owner's files.
> - **Next**: Please confirm v1 contract compatibility and share your `engine/` commit, setup command, real `MISMATCH` JSON, and passing control for **H1**. Also remember to register individually on the event portal and keep Node.js at `22.18+`.

---

## 6. Bounded Tirion Prompt for B0–B1

```text
Build B0–B1 for RestoreProof inside Person 2's owned paths only (`crew/`, `contracts/`, `.github/`, `README.md`, `LICENSE`, `.gitignore`, `sonar-project.properties`).

Rules:
- Never create or modify anything under `engine/`.
- Do not create a root `package.json` or root npm workspace.
- Pin exact package versions in `crew/package.json` and commit `crew/package-lock.json`.
- Install `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, `typescript`, `tsx`, `vitest`, and `@types/node`; inspect installed `.d.ts` types before writing Omega wrappers.
- Keep all v1 contract examples in `contracts/v1/examples/` clearly labeled as TEST ONLY.

Deliverables:
1. Verify/complete B0 repo files (`LICENSE`, `.gitignore`, `README.md`, `sonar-project.properties`, `.github/workflows/ci.yml`, `contracts/v1/`).
2. Scaffold `crew/` (`package.json`, `package-lock.json`, `tsconfig.json`, `src/`, `tests/`).
3. Implement `crew/src/contract.ts` (strict Shared Interface v1 schema & path-safety validator: `v=1`, `job`, `attempt`, relative `evidence` resolved strictly under `DIR`, 64-char SHA-256 hex hashes, sorted numeric ID arrays, exit 0/10/20 semantics).
4. Implement `crew/src/engine-runner.ts` (spawns `engine/` from repo root using argument array and absolute paths, honors exit 10 as valid `MISMATCH`, treats malformed stdout/signal/unknown exit/path escape as `ERROR`, and strictly REFUSES fake executables such as `crew/tests/` in real run mode).
5. Implement `crew/tests/fake-engine.ts` emitting v1 `READY`, `MISMATCH`, `MATCH`, `ERROR`, `CLEANED` (with `TEST ONLY` stderr markers) plus malformed JSON, timeout, and wrong-job test cases, and full Vitest tests in `crew/tests/`.
6. Implement initial `crew/src/cli.ts` supporting `doctor` (checks Node 22.18+, packages, Docker, authorized dirs, credential presence without printing values, model availability, Tirion CLI/permissions, disk, and Sonar access) and prove SDK, model, restricted headless Tirion edit, and Sonar connectivity individually—reporting unavailable services honestly as BLOCKED.

Do not create fake live results, publish a PR without configured authorization, or start B2.
```
