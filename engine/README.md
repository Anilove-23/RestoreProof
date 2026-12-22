# RestoreProof engine

This package owns the isolated synthetic PostgreSQL source and frozen reference, and performs a fresh real dump/restore check for each policy attempt. Candidate files are parsed as strict data; they are never executed.

## Requirements

- Node.js 22.18.0 or newer and npm 11.6.2 (the provided runtime is Node 22.18.0).
- Docker Engine or Docker Desktop with the Compose plugin and enough host disk for the disposable database.
- The pinned image `postgres:16.13@sha256:5d143123fdf80462d1778cd4f24b9f7ca13c87174bca19141fb194c5a1ebca59`. The Compose service publishes no ports, uses `network_mode: none`, and mounts no host paths or Docker socket.

Install and run pure tests from the repository root:

```text
npm --prefix engine ci
npm --prefix engine test
npm --prefix engine run typecheck
```

Run the CLI from either Windows PowerShell or Linux. npm selects the local TypeScript runner; quote the absolute output path as appropriate for the shell:

```text
npm --silent --prefix engine run cli -- prepare --job pilot01 --seed 42 --rows 1000 --out C:\absolute\private\pilot01
npm --silent --prefix engine run cli -- cleanup --job pilot01 --out C:\absolute\private\pilot01
```

On Linux replace the output path with e.g. `/absolute/private/pilot01`. Job names match `[A-Za-z0-9][A-Za-z0-9_-]{0,47}`. Rows must be 4–1,000,000. The output directory must be absolute and must not itself be a symlink. Keep it private and untracked (normally under `.rp/`).

Check the base export policy and the labeled scratch-only test control using separate attempts on the same job:

```powershell
$out = 'C:\absolute\private\pilot01'
$base = (Resolve-Path engine/policy.ts).Path
$control = (Resolve-Path engine/tests/fixtures/control-policy.ts).Path
npm --silent --prefix engine run cli -- check --job pilot01 --policy $base --attempt base --out $out
npm --silent --prefix engine run cli -- check --job pilot01 --policy $control --attempt control --out $out
```

The CLI writes one UTF-8 JSON object to stdout and redacted diagnostics to stderr. Exit 0 covers READY, MATCH and CLEANED. Exit 10 is a valid restored MISMATCH. Exit 20 is ERROR. In the 1,000-row pilot, the base restore succeeds with IDs 998?1000 missing. The scratch-only control restores all 1,000 rows with the same reference hash.

Each check makes a fresh dump and restores into an empty database. It refuses reuse of an attempt ID. The attempt directory contains its result, custom-format dump and, after a successful query, canonical restored rows. The CLI reads the policy as a strict allowlisted literal and verifies the live source before and after the dump. The policy and the original backup remain available when a fresh control succeeds.

Prepare persists a private ownership token, manifest and canonical reference. A PENDING manifest becomes READY after the real frozen-source query is checked. Repeating identical inputs verifies the owned container, source digest and saved reference. Cleanup inspects exact ownership labels and removes the validated job container while retaining private evidence.

## Operator-run real lab acceptance

Do not run Docker from a sandbox. An operator with an approved local Docker context runs, from the repository root:

```text
npm --prefix engine ci
npm --prefix engine test
npm --prefix engine run typecheck
npm --prefix engine run acceptance
```

`acceptance` starts the pinned disposable service and verifies prepare, the 1,000-row fixture/reference (including recent IDs 998–1000), idempotence, changed-input refusal, ownership rejection and cleanup. It retains evidence in the printed private directory for inspection. The CLI does not accept a caller-selected Compose file. Confirm Docker disk limits and host free space before running. No port is published, and the service has no external network.

## A1 fixture model

The fixture has `public.orders_archive`, `public.orders_recent`, `public.shop_orders` (`UNION ALL`) and `public.scratch`. For N rows, IDs 1 through N−3 are archived, the final three IDs are recent, all orders are paid, and the scratch table contains one harmless marker. Amounts are a deterministic function of seed and ID. The trusted read-only role reads ordered view rows, encoded as UTF-8 JSON lines `[id,amount_cents,currency,status]`. The writer role is disabled after seeding. The private reference is saved once and its digest is checked when prepare is repeated.

## A4 fault suite

Run `npm --prefix engine run fault` for the comparison tests and `npm --prefix engine run faults` for the real PostgreSQL fault harness. The harness creates disposable jobs and prints its evidence directory. It checks altered references and source data, a truncated copy of an archive, interruption of a blocked restore backend, a successful retry on a distinct database and cleanup isolation. The normal CLI arguments stay the same.

## A5 operator workload profile

Run outside a sandbox with the approved local Docker context, from the repository root. Supply a new, empty, private absolute output directory (the runner refuses a non-empty directory):

```text
npm --prefix engine run profile -- --out C:\absolute\private\rp-profile-20261221
```

On Linux use an absolute path such as `/absolute/private/rp-profile-20261221`. The runner uses the local Node/tsx CLI, invokes one uniquely seeded job at a time, and performs five complete prepare/base-mismatch/scratch-only synthetic-control-match/cleanup cycles at each of 1,000 and 10,000 rows. Set `RP_PROFILE_THIRD_SIZE=100000` to add five 100,000-row cycles only when capacity has been checked. It does not sleep to pad work. Each base and control attempt uses the same unchanged policy files for every job. The scratch-only control is synthetic and is not a production policy.

`profile-report.json` contains per-operation wall times and exits, counts, differences, hashes, failures, sampled PostgreSQL and private evidence bytes, and host free bytes after cleanup. The profile validates dump hashes before deleting its own benchmark dumps. It retains reference rows, restored rows and result evidence. The original pilot archives are outside the profile directory.

`h3-queue.jsonl` proposes distinct jobs for a seven-hour window using the minimum observed full-cycle time at each size and the per-size retained evidence estimate. It includes measured median costs separately. The plan targets an 8 GiB evidence budget and one active job at a time. For the integrated run, use the actual accepted candidate from Person 2 and pin the integrated commit. The local control supplied the timing baseline. The queue is planning data and the integrated run supplies unattended qualification evidence.

See TASKS.md for observed runs and the H1 evidence location. Tirion was the primary coding agent. Codex coordinated the implementation, made verification-driven corrections and ran independent tests.
