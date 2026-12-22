# RestoreProof engine plan

Person 1 owns the PostgreSQL evidence, engine package and tracked base policy on `feature/engine`. Start locally until Person 2 supplies the repository and v1 examples. Move only the engine work into a separate clone. Keep both guides outside Git. Person 2 owns crew, contracts, root files, CI, Omega, Tirion review-branch integration, Sonar and submission. Both owners must agree on contract changes before Person 2 records them.

## Execution contract

Use Node 22.18+, TypeScript, tsx, npm and Vitest with a package-local lockfile and tsconfig. Run these commands from the repository root. Substitute safe unique job and attempt IDs and absolute paths. DIR is a job-specific private directory under untracked .rp/. Only one job runs at a time.

```text
npm --silent --prefix engine run cli -- prepare --job J --seed 42 --rows 1000 --out DIR
npm --silent --prefix engine run cli -- check --job J --policy FILE --attempt A --out DIR
npm --silent --prefix engine run cli -- cleanup --job J --out DIR
```

Emit exactly one UTF-8 JSON object on stdout. Send redacted diagnostics to stderr. Persist evidence under DIR and return a relative evidence path. Every envelope carries v=1, job, op, status and evidence. READY includes referenceHash. READY, MATCH and CLEANED exit 0. MISMATCH exits 10 only after a successful restore and valid comparison. ERROR exits 20 with code and message. Malformed results, stale hashes, signals and unknown exits are errors and must never trigger a repair.

Check evidence includes attempt, restoreOk, expected and actual counts, sorted numeric missing/extra/changed ID arrays, referenceHash, policyHash, dumpHash and elapsedMs. Hash actual bytes with SHA-256 and use 64 hex digits. MATCH requires a successful restore, equal counts and empty differences. Check the job, attempt and digests before accepting evidence.

## Phase map

Paths below are within engine/. Private evidence paths are relative to DIR. Test IDs and observed evidence are tracked in TASKS.md.

| Phase | Files | Commands and acceptance evidence |
| --- | --- | --- |
| A0 isolated lab | package.json, package-lock.json, tsconfig.json, compose.yaml, src/cli.ts, src/lab.ts, tests/lab.test.ts, README.md | Probe Compose, daemon, capacity and limits. Run prepare twice with identical inputs, once with changed inputs, then scoped cleanup. Verify project labels, ownership token, isolation and stable source identity against the private manifest. A0-01 through A0-03. |
| A1 frozen shop | sql/fixture.sql, src/lab.ts, src/model.ts, tests/lab.test.ts, README.md | Prepare seed 42 and 1,000 rows. Query the real view using the trusted reader. Verify ordered reference.jsonl, hash, source freeze, paid count, recent IDs and scratch marker. A1-01 and A1-02. |
| A2 real mismatch | policy.ts, src/policy.ts, src/check.ts, tests/check.test.ts | Run check on the base policy with a fresh attempt. Preserve immutable reference bytes; reject unsafe names and symlinks; export with existing reader access plus explicit SELECT on orders_archive, orders_recent and scratch. Use an attempt-specific archive path and restore the archive produced by that attempt. Create the template0 database in its own psql command, without superuser creation, and restore as existing owner. Keep client version, dump status/duration/hash, restore status/duration and atomic A/result.json. Verify restoreOk and exactly three missing IDs. A2-01 and A2-02. |
| A3 control and H1 | tests/fixtures/control-policy.ts, tests/control.test.ts, README.md | Check a new attempt using the labeled scratch-only control. Compare both attempts and original file digests. Deliver real READY, MISMATCH, MATCH, commit, README, policy hash and timings to Person 2. A3-01. |
| A4 fault handling | tests/fault.test.ts, scripts/fault-acceptance.ts, src/comparison.ts | Run Vitest and the real fault harness for comparison errors, corruption, interruptions, digest checks and cleanup isolation. Retain independent attempt evidence and sanitized exit codes. A4-01 through A4-03. |
| A5 capacity and H3 | scripts/profile.ts, README.md | Time five full cycles per feasible size starting at 1,000 and 10,000. Capture per-operation durations, peak disk, failures and post-cleanup free space. Deliver measured costs and a distinct job list (seed, size, expected invariants). A5-01. |

### Implementation constraints

- A0 uses one pinned PostgreSQL image and its matching clients inside a disposable per-job Compose project. Publish no ports, accept no external database URL and mount no Docker socket. Record restricted generated names and ownership token privately, label resources and verify ownership before use or cleanup. Keep private credentials out of evidence. Use separate source and attempt databases and a read-only export role. Recover safely from partial setup.
- A1 creates orders_archive and orders_recent in public, each with integer primary key id and required amount_cents integer, currency text and status text. shop_orders uses UNION ALL. Seed N >= 4 deterministically, with the final three IDs in recent and one harmless scratch marker. Close the writer and deny further application writes. Read all rows ordered by ID, reject duplicate IDs across tables and save immutable UTF-8 JSON lines of [id,amount_cents,currency,status]. Recheck the source digest before and after every export. Return SOURCE_CHANGED on drift.
- A2 accepts only the specified exported literal list in its base form (public.orders_recent then public.scratch) or its repaired form (public.scratch alone). Reject symlinks, extra statements and unknown names. Never run candidate TypeScript. Pass each exclusion as a separate pg_dump argument using an argument array. Use custom format and retain table definitions. Restore each export into a fresh template0 database with pg_restore --exit-on-error --no-owner --no-privileges. Check the restored view using the trusted reader and require empty scratch. A failed dump, restore or scratch check yields ERROR.
- A3 preserves the base policy and defective dump. The control demonstrates feasibility. H2 requires Person 2's real Tirion candidate on a clean integration branch and a fresh restore against the original reference. Both owners approve v1 compatibility.
- A5 bounds retained dumps and caps dataset size or streams comparisons. Keep the pilot at three recent orders. Reuse one repair across varied datasets, including healthy runs. Size the queue from measured throughput.

## Joint acceptance

H0 covers repo access, v1 examples and individual registration. At H1 run the real pilot with Person 2's patch and Omega checkpoint before expanding scope. The joint pilot has a 4–6 hour time box. Escalate infeasibility to both owners for the fallback decision. H2 verifies actual child-process integration and the exact candidate's Sonar analysis or a documented blocker. At H3 the crash demonstration must resume the same run ID and patch hash with one Tirion invocation. Qualification is a separate pinned, six-consecutive-hour unattended run with real work, UTC logs and a morning report. Human review precedes any merge. The source must survive to produce a corrected backup.

Person 1 supplies database evidence, workload measurements and the opening of the three-minute video. Person 2 owns the licensed public repo, main gate, signed-out link checks, sanitized logs, video and feedback form due Dec 23, 2026 at 11:59 PM IST. Both use Tirion as primary builder, disclose Codex and use authorized synthetic data. For blockers record the commit if available, command, sanitized output and expected result.

## First Tirion prompt

> Build A0–A1 in engine/ only, using the v1 contract and lab constraints above. Implement prepare, ownership-scoped cleanup and deterministic seeding in a real local PostgreSQL Compose lab. Add package-local tests, lockfile and reproducible README commands. Prove the 1,000-row reference query including recent IDs, idempotent prepare, refusal of changed inputs and safe cleanup. Return the diff, actual stdout, exit codes, private evidence paths and remaining blockers. Stop before A2.

## Tirion prompts after A0–A1

Run each prompt only after locally verifying the preceding phase. Give Tirion the current PLAN.md, TASKS.md and the relevant prior results. Keep Docker access in the operator shell and run live database acceptance there.

- **A2.** In engine/ implement the exact v1 policy parser, fresh export and restore, and comparison. Preserve immutable reference bytes, reject unsafe names and symlinks, use attempt-specific archives and restore that attempt's archive. Export with the existing reader and explicit SELECT on orders_archive, orders_recent and scratch. Create the fresh template0 database in a standalone command, without creating a superuser, and restore as the existing owner. Record client version and dump/restore durations, exits and digest; write evidence atomically and refuse reused attempts. Exercise parser tests and the real base mismatch. The operator runs typecheck, Vitest and the live pilot outside the sandbox. Supply results and blockers. Stop before A3.
- **A3.** Add a labeled scratch-only test control and verify it through a fresh export and restore against the same frozen source. Prove base policy and original dump preservation. Prepare the sanitized H1 handoff with the setup command, READY, MISMATCH and MATCH objects, commit if available, base policy hash and elapsed timings. Stop before A4.
- **A4.** Exercise changed and swapped IDs, archive truncation, source and reference alteration, restore interruption, separate retry targets and repeated ownership-scoped cleanup. Keep test fixtures distinct from real job evidence and report each test's exit and evidence path. Stop before A5.
- **A5.** Implement and document reproducible workload measurement. Run five complete cycles at each feasible size starting at 1,000 and 10,000. Record individual timings, peak disk, failures, post-cleanup space, dataset limits and bounded dump retention. Generate a distinct job list with seeds, sizes, invariants and measured costs for H3.
