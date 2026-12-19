# RestoreProof

**Your backup says it succeeded. Can you actually get yesterday’s orders back?**

RestoreProof verifies whether an isolated synthetic shop can still read all of its paid orders after restoring a PostgreSQL backup. When an export rule silently excludes a table (`public.orders_recent`), the backup and restore both succeed, yet paid orders disappear from the shop's view. RestoreProof detects the loss against a frozen source reference, proposes and validates a tightly bounded repair to the export policy, proves the fix on a fresh restore, supports crash-safe checkpoint recovery, and enforces SonarQube quality gates before human review.

## Repository Structure & Ownership

This repository contains two independent TypeScript/Node.js packages (`No root npm workspace`; each package maintains its own `package.json`, `package-lock.json`, and `tsconfig.json`):

- `engine/` *(Owned by Person 1 — `feature/engine`)*: PostgreSQL synthetic shop fixture, Docker Compose setup, backup/restore verifier, `engine/policy.ts`, tests, and `engine/README.md`.
- `crew/` *(Owned by Person 2 — `feature/crew`)*: Omega multi-agent orchestration, bounded Tirion repair runner, checkpoint/resume ledger, SonarQube gate check, CLI (`doctor`, `start`, `resume`), and tests.
- `contracts/` *(Maintained by Person 2 with Person 1 approval)*: Shared Interface v1 specifications and labeled JSON examples.
- `.github/`, `README.md`, `LICENSE`, `.gitignore`, `sonar-project.properties` *(Owned by Person 2)*.

## Prerequisites

- **Node.js**: `22.18+` (with `npm`, `tsx`, `vitest`, `typescript`)
- **Docker**: Running Docker Engine / Docker Desktop (required by `engine/` for PostgreSQL)
- **Git**: Configured with repository access
- **Credentials / Services** *(configured via environment variables or `.env`, never committed)*:
  - LLM provider API key for `@future-agi/omega-*`
  - Tirion CLI (`tirion`) configured with `/config vortex`
  - GitHub token (`GITHUB_TOKEN`) for draft PR creation (B5)
  - SonarQube Cloud (`SONAR_TOKEN`, `SONAR_ORG`, `SONAR_PROJECT_KEY`)

## Setup & Verification (`crew/`)

```bash
cd crew
npm ci
npm run typecheck
npm test
```

## Operator Commands (`crew/`)

```bash
npm --prefix crew run cli -- doctor
npm --prefix crew run cli -- start --run pilot01 --plan crew/plans/pilot.json
npm --prefix crew run cli -- resume --run pilot01
npm --prefix crew run cli -- start --run night01 --plan crew/plans/night.json
```

## Shared Interface v1

The `crew/` orchestrator invokes `engine/` strictly as a child process from the repository root using an argument array and absolute paths:

- `npm --silent --prefix engine run cli -- prepare --job J --seed 42 --rows 1000 --out DIR`
- `npm --silent --prefix engine run cli -- check --job J --policy FILE --attempt A --out DIR`
- `npm --silent --prefix engine run cli -- cleanup --job J --out DIR`

Exit semantics:
- `0`: `READY`, `MATCH`, or `CLEANED`
- `10`: `MISMATCH` after a valid restore (`restoreOk: true`)
- `20`: `ERROR` with `code` and `message` (never repaired automatically)

See [contracts/v1/README.md](contracts/v1/README.md) for full contract details.

## AI Tooling Disclosure

This project is built using **Tirion** as the primary builder alongside **Codex** (planning, spec verification, diff review, and test auditing).
