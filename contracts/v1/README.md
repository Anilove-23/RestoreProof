# RestoreProof Shared Interface v1

> **NOTICE**: All files under `contracts/v1/examples/` are **TEST-ONLY CONTRACT FIXTURES / EXAMPLES**, NOT live run evidence. Neither team may present contract examples as real integrated run output.

## Child-Process Invocation Boundary

The `crew/` orchestrator invokes `engine/` from the **repository root** as a child process using an argument array (never shell string interpolation) and absolute paths for `--out` and `--policy`:

```text
npm --silent --prefix engine run cli -- prepare --job <J> --seed <SEED> --rows <ROWS> --out <ABS_DIR>
npm --silent --prefix engine run cli -- check --job <J> --policy <ABS_FILE> --attempt <A> --out <ABS_DIR>
npm --silent --prefix engine run cli -- cleanup --job <J> --out <ABS_DIR>
```

### Rules

1. `J` is a unique safe job identifier (`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`).
2. `DIR` (`--out`) is the job's private working directory (under `.rp/`), passed as an absolute path.
3. `FILE` (`--policy`) is the absolute path to the base or candidate policy file. A `check` invocation may never modify the original policy file.
4. `A` (`--attempt`) is a fresh, unique attempt ID per `check` call.
5. **Stdout**: Write **exactly one** UTF-8 JSON object to `stdout`.
6. **Stderr**: Send only redacted diagnostics to `stderr` (never secrets or connection strings).
7. **Evidence Path**: Every result includes `evidence` as a **relative path under `DIR`**. The caller must resolve it strictly inside `DIR` and reject path traversal (`..`), backslash traversal, absolute paths, and symlink escapes (including dangling symlinks).
8. **Hashes**: All SHA-256 hashes (`referenceHash`, `policyHash`, `dumpHash`) must be lowercase 64-character hex strings (`^[a-f0-9]{64}$`).
9. **`check` Consistency Invariants**:
   - `missing`, `extra`, and `changed` must be strictly ascending, pairwise disjoint non-negative integer arrays.
   - Do not truncate `missing` or `extra`; callers verify `expected - missing.length + extra.length === actual`.
   - `elapsedMs`, when provided, must be a finite non-negative number.
   - `check` must never modify or delete the original `--policy` file (callers verify SHA-256 before/after).

## Exit Code & Status Semantics

| Exit Code | `status`   | Valid `op` | Meaning |
| --------- | ---------- | ---------- | ------- |
| `0`       | `READY`    | `prepare`  | Frozen source and reference created; includes `referenceHash`. |
| `0`       | `MATCH`    | `check`    | `restoreOk: true`, `expected === actual`, `missing`, `extra`, `changed` are all empty `[]`. |
| `0`       | `CLEANED`  | `cleanup`  | Job resources removed; evidence retained under `DIR`. |
| `10`      | `MISMATCH` | `check`    | `restoreOk: true`, valid restore completed, but restored orders diverge from reference. |
| `20`      | `ERROR`    | any        | Operational, validation, database, or restore failure (`code` and `message` required). **Never repair an `ERROR`.** |

Any non-JSON stdout, multiple JSON objects, missing/mismatched `job` or `attempt`, stale `referenceHash`, signal termination, or unexpected exit code must be treated by the caller as `ERROR`.

## Exact Repair Boundary

Base policy (`engine/policy.ts`):

```ts
export const excludedData = ["public.orders_recent", "public.scratch"];
```

Permitted repair:
- Remove `"public.orders_recent"` from `excludedData` while preserving `"public.scratch"`.
- Resulting valid policy: `export const excludedData = ["public.scratch"];`.
- Never execute candidate TypeScript during validation; Person 1 parses literals as data, and Person 2 validates the AST/diff statically. Any other defect or unexpected edit goes to human review (`NEEDS_REVIEW` / `ESCALATE`).

## Example Fixtures (TEST ONLY)

- [ready.example.json](examples/ready.example.json)
- [mismatch.example.json](examples/mismatch.example.json)
- [match.example.json](examples/match.example.json)
- [error.example.json](examples/error.example.json)
- [cleaned.example.json](examples/cleaned.example.json)
