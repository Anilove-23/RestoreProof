# RestoreProof engine checkpoint

## 2026-12-21 initial session

Read the complete Person 1 specification. Created the phase map and first Tirion prompt in PLAN.md. Initial workspace contained only the DOCX. No implementation or database run has been performed. No commit, live evidence path or handoff is available.

| Preflight command | Observed result | Consequence |
| --- | --- | --- |
| git status --short --branch and git remote -v | Both reported "not a git repository". Git 2.48.1.windows.1 is installed. | No current branch or remote. Local planning can proceed pending H0. |
| node --version and npm.cmd --version | v22.14.0 and 11.6.2 | Select Node 22.18+ before building. |
| docker --version and docker compose version | Docker CLI 29.8.1 and Compose v5.5.1 | Client tools present. |
| docker info and docker system df | dockerDesktopLinuxEngine named pipe missing | Lab and Docker usage checks BLOCKED until daemon responds. |
| Get-PSDrive C and Docker Desktop disk inspection | C: had 88,165,965,824 bytes free. Docker data VHDX file length was 17,686,331,392 bytes. Configured disk limit unverified. | Recheck host free space and verify Docker storage limit and available space before the lab run. |
| Get-Command tirion and npm.cmd list --global --depth=0 | No Tirion executable on PATH or global npm listing | First implementation prompt prepared for manual Tirion use. No Tirion invocation recorded. |
| Get-Command tsc,tsx,vitest,psql,pg_dump,pg_restore | None on PATH. No engine package installed. | Install package-local dev tools during A0. Verify PostgreSQL clients inside the pinned image. |

## Acceptance ledger

Record actual command, exit, verdict and evidence path after each run. BLOCKED means a prerequisite prevents execution. PENDING means a later phase has not started. Only observed checks can become PASS or FAIL.

| Test | Status | Acceptance criterion |
| --- | --- | --- |
| A0-01 | PASS | Live prepare exit 0, one READY, relative `reference.jsonl`, matching PostgreSQL 16.13 clients. Inspect reported network `none` and no port bindings. |
| A0-02 | PASS | Repeated pilot prepare exit 0 with identical reference bytes and hash. Seed 43 exited 20 with JOB_INPUTS_CHANGED. |
| A0-03 | PASS | Unsafe job and ownership mismatch exited 20. CLI rejects custom Compose paths. Cleanup of the minimum-size job exited 0 twice, retained evidence, and left the pilot and unrelated containers running. |
| A1-01 | PASS | Live SQL counted 1,000 paid, 997 archived, recent IDs 998–1000 and one scratch marker. Independent operator script checked unique ordered IDs and SHA-256. |
| A1-02 | PASS | N=3 exited 20. N=4 with seed 2147483647 exited 0. Frozen writer login failed and login/INSERT/UPDATE/DELETE privilege probes returned false. |
| A2-01 | PASS | Both approved variants passed pure tests; invalid names, duplicate entries, ordering and extra statements were rejected. The CLI rejects symlink policy paths using lstat and realpath. |
| A2-02 | PASS | Base dump and restore exited 0. CLI exited 10 with MISMATCH, expected 1000, actual 997 and missing [998,999,1000]. Extra and changed were empty. See pilot `attempts/base/result.json`, `backup.dump` and `restored.jsonl`. |
| A3-01 | PASS | Fresh control export and restore exited 0, CLI MATCH with 1,000 expected and actual and empty differences. Both attempts used the same reference. Base policy and dump SHA-256 were unchanged. See `attempts/control/result.json`. |
| A4-01 | PASS | Vitest verified amount change with equal counts and ID replacement causing both missing and extra. |
| A4-02 | PASS | Live harness recorded REFERENCE_CHANGED, SOURCE_CHANGED and RESTORE_FAILED with pg_restore exit 1 for a truncated copy. No business verdict followed a failed restore. |
| A4-03 | PASS | Live harness terminated an observed blocked pg_restore backend. Restore exited 1 and yielded ERROR. Retry used a distinct database and restored successfully. Cleanup twice preserved evidence and left the second job live. |
| A5-01 | PASS | Five full cycles each at 1,000, 10,000 and 100,000 rows, zero failures. Independent verifier checked all retained tuples, reference and archive hashes, cleanup, capacity and all 1,903 queued jobs. |

## 2026-12-21 environment recovery

| Check | Status | Evidence |
| --- | --- | --- |
| Node runtime | PASS | Installed Node 22.18.0 under [private operator storage] with npm. With `node_modules\node\bin` first on the process PATH, `node --version` returned v22.18.0 and `npm.cmd --version` returned 11.6.2. System runtime and persistent PATH were left in place. |
| Docker Desktop | PASS | User enabled the Windows virtualization prerequisite. Verified Docker server 29.8.1 on Linux and Compose v5.5.1. Host C: had 83,372,503,040 bytes free. Docker's internal data filesystem reported 1006.9 GiB total and 951.0 GiB available. The host free space is the tighter bound. |
| PostgreSQL image and SQL preflight | PASS | Pulled `postgres:16.13` at `sha256:5d143123fdf80462d1778cd4f24b9f7ca13c87174bca19141fb194c5a1ebca59`. Verified postgres, psql, pg_dump and pg_restore all report 16.13. A disposable container answered the server-version SQL query and inspect confirmed network mode `none` and port bindings `{}`. It was removed on stop. The existing MongoDB and Redis containers were still running. This is toolchain preflight only. |
| Tirion CLI | PASS | Official CLI-only Windows installer exited 0. `tirion --version` returned 0.5.0.983+a793bae22837 and `tirion doctor` verified the Windows shell sandbox could launch. |
| Tirion model provider | BLOCKED | `tirion doctor` reported the OpenAI provider is unconfigured. A read-only headless smoke prompt exited 1 with `no provider is configured`, zero model steps and zero tool calls. The owner must connect a provider using `tirion auth login`. No coding turn has been executed. |
| Git handoff | PENDING | Workspace is still outside Git. No Person 2 clone or remote was available. This does not prevent local lab work after the required tools are ready. |

## Initial resume instructions

1. Put [private operator storage] first on the process PATH. Verify Tirion installation with `tirion --version` and `tirion doctor`. Confirm provider setup, then run the first prompt from PLAN.md headlessly with the v1 specification. Record the genuine invocation privately.
2. Review Tirion's diff for ownership and v1 compatibility. Run A0 and A1 locally. Capture JSON, exits, SQL counts, hashes and scoped resource evidence under the private job directory. Update this ledger before A2.
3. When H0 arrives, use a separate clone on feature/engine. Preserve these files there and keep the guide outside Git. Record Person 2's handoff and any agreed contract decisions.

## 2026-12-21 authenticated build session

- The user authenticated profile with model `gpt-6-luna`. The first headless build failed before reaching the model because the existing browser-download and shell-spillover cache directories belonged to Administrators. Moved those two workspace-specific caches intact into a sibling backup so Tirion could recreate them for the current user. No project or authentication files were changed.
- The rerun of the read-only provider probe exited 0 and returned READY in session `[private session ID omitted]`. This was a Tirion response, separate from engine READY evidence.
- Launched headless A0–A1 with the full specification, Workspace access and no subagents. Private logs are under [private operator storage].
- Tirion session `[private session ID omitted]` made the first A0–A1 edits and stopped at an npm permission request. The operator ran `npm.cmd --prefix engine install --no-audit --no-fund` successfully and generated the lockfile. Started an A0–A1 correction turn, session `[private session ID omitted]`, with private logs under [private operator storage].
- Tirion's correction edited the lab, CLI and tests. Its wrapper exited 1 after replaying an invocation with a nonexistent Vitest config. The operator verified the actual package scripts independently. `npm.cmd --prefix engine run typecheck` and `npm.cmd --prefix engine test` exited 0, with four tests passed.
- Live iterations exposed a malformed SQL separator and raw PostgreSQL JSON whitespace. Tirion corrected the SQL separator. Codex normalized rows, used the trusted reader login and persisted the actual canonical query result. The final clean pilot reference SHA-256 is `35e0cd4a5ed958b91a45c67c9ed4f85214370f11d9a5b04b5fa9971fd56e856a`.
- Operator-private evidence under [private operator storage]: final pilot `pilot-a0a1-final/operator.jsonl` and `reference.jsonl`; SQL and recovery `pilot-review-01/operator-sql.txt` and `operator.jsonl`; minimum dataset and cleanup `pilot-review-min-01/operator.jsonl`; ownership test `tamper-af35fe1149c94f1baed2efe238e80538`. Keep the final pilot for A2–A3.
- A2 draft Tirion session `[private session ID omitted]` returned 0, but operator typecheck returned 2 with TS1005 in the generated lab file. No live A2 verdict was accepted. Started a targeted correction turn with logs under [private operator storage].
- A2 correction session `[private session ID omitted]` returned 0 after separating the parser and checker into their own files and repairing compilation. Operator fixes enforce post-dump digest checks, read-only export, exact-container execution, duplicate ID rejection and safe error codes. Typecheck and six Vitest tests passed. Actual CLI base result has policy SHA-256 `d89cabb07469c673f5fa6422f595338bc32ebcec9d72aedc703ff9f2ed04e05f`, dump SHA-256 `9817eeedcc471ecbe1cb233e94e2ecc0ddfa5c331a0e2f6a1cd6942982b5ce14` and elapsed 2566 ms. A3 Tirion logs started under [private operator storage].
- A3 Tirion session `[private session ID omitted]` exited 0 and added the labeled fixture, test and README usage. Operator typecheck and seven Vitest tests passed. Control restore exit 0 and engine elapsed 2485 ms. The pilot's private `operator.jsonl` contains the actual command envelopes and exits; the invalid duplicate, reversed and symlinked-parent policies each exited 20 with attempt-specific evidence.
- Prepared H1 immediately after A3. Local transfer commit `d3b67df8d0d910fd52a62ee1c55f552ff0c3986a` is on `feature/engine` in a standalone snapshot. Verified the bundle with `git bundle verify`. Handoff report, sanitized results and bundle are under [private operator storage]. Repository access and Person 2 integration remain pending. Nothing was pushed or sent externally.
- A4 headless build started. Logs are under [private operator storage].
- H1 bundle was successfully cloned with `core.autocrlf=false`. It preserved the policy bytes, and clean npm ci, typecheck and seven tests passed.
- A4 Tirion session `[private session ID omitted]` added verifier helpers and unit tests but exited 1 on an npm PowerShell invocation blocked by AuthorizationManager. Follow-up `[private session ID omitted]` returned 0 and added the live harness. Codex completed its real restore interruption test, fresh-target verification and owned cleanup. Operator typecheck and 13 Vitest tests passed, then `npm.cmd --prefix engine run faults` exited 0. Durable private evidence is at [private operator storage]. Both fault labs were cleaned. The H1 pilot is still live.
- A5 Tirion logs started under [private operator storage]. Before benchmarking, host C: had 82,894,561,280 bytes free and Docker data filesystem reported 950.4 GiB available.
- A5 Tirion session `[private session ID omitted]` authored the profiler and documentation. Its wrapper exited 1 when PowerShell blocked the npm script shim. Codex verified via npm.cmd, corrected per-size queue costing and hash checks, and ran all real cycles. Further verification-driven edits normalized fixture SQL arithmetic for 100,000 rows, kept credentials separate from ownership labels, preserved successful restore status on subsequent errors and trimmed unused test stubs. The final unit suite has 11 passing tests. Operator-run live acceptance and fault suites both exited 0 on recheck. Final fault evidence is at [private operator storage].

## A5 measurements and current handoff

Measured over five complete prepare/base check/control check/cleanup cycles at each size. Sampled PostgreSQL bytes include the data directory and in-container temporary archives. Private bytes cover the job directory at peak sampling. Times below are medians of complete CLI cycles.

| Rows | Full-cycle median | Sampled peak PostgreSQL bytes | Sampled peak private bytes | Host free bytes after that size |
| --- | --- | --- | --- | --- |
| 1,000 | 12.185 s | 80,728,828 | 101,012 | 82,876,317,696 |
| 10,000 | 12.406 s | 83,644,128 | 940,411 | 82,871,906,304 |
| 100,000 | 15.332 s | 121,711,567 | 9,581,358 | 82,829,393,920 |

The real profile exited 0. Private report and queue are under [private operator storage]. The queue projects 7.00 hours from the per-size measured minima and about 5.44 GiB of retained evidence on the observed workload. These are plans for the integrated run. All benchmark and fault containers are cleaned. The original pilot remains available with both archives intact.

Person 1 A0–A5 is complete locally. On H0 access, import the local engine branch into a separate clone and use the H1 evidence for H2 integration. H2 requires the actual Person 2 candidate, Omega and exact-candidate Sonar analysis. H3 uses the measured queue in a pinned, unattended integrated run and a separate crash demonstration. No live integration, qualification or external delivery was attempted without the shared repository.
