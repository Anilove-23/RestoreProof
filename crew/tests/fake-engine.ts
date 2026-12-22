import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function sha256(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function getArg(args: readonly string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

function writeEvidence(outDir: string, relPath: string, payload: unknown): void {
  const root = path.resolve(outDir);
  const full = path.resolve(root, relPath);
  const rel = path.relative(root, full);
  if (rel.length === 0 || rel === "." || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error(`[TEST ONLY] fake-engine refused write outside outDir: ${relPath}`);
  }
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const op = args[0] ?? "";
  const job = getArg(args, "--job") ?? "unknown";
  const outDir = getArg(args, "--out") ?? process.cwd();
  const attempt = getArg(args, "--attempt") ?? "attempt-0";
  const policyPath = getArg(args, "--policy");
  const rowsRaw = Number(getArg(args, "--rows") ?? "1000");
  const seedRaw = Number(getArg(args, "--seed") ?? "42");
  const rows = Number.isSafeInteger(rowsRaw) && rowsRaw > 0 ? rowsRaw : 1000;
  const seed = Number.isSafeInteger(seedRaw) ? seedRaw : 42;
  const scenario = process.env.RP_FAKE_SCENARIO ?? "normal";

  process.stderr.write(`[TEST ONLY] fake-engine op=${op} job=${job} scenario=${scenario}\n`);

  if (scenario === "timeout") {
    await new Promise((resolve) => setTimeout(resolve, 10_000));
    process.exit(143);
  }

  if (scenario === "flood-stdout") {
    process.stdout.write("x".repeat(200_000));
    process.exit(0);
  }

  if (scenario === "malformed-json") {
    process.stdout.write("{invalid-json-output\n");
    process.exit(0);
  }

  if (scenario === "multi-json") {
    const obj = {
      v: 1,
      job,
      op,
      status: op === "check" ? "MATCH" : op === "cleanup" ? "CLEANED" : "READY",
      evidence: `${op === "check" ? attempt : op}/result.json`,
      referenceHash: sha256(`ref:${job}:${seed}:${rows}`)
    };
    process.stdout.write(`${JSON.stringify(obj)}\n${JSON.stringify(obj)}\n`);
    process.exit(0);
  }

  if (scenario === "unknown-exit") {
    process.stdout.write(
      `${JSON.stringify({ v: 1, job, op, status: "READY", evidence: "prepare/result.json", referenceHash: sha256("x") })}\n`
    );
    process.exit(42);
  }

  let refHash = sha256(`ref:${job}:${seed}:${rows}`);
  if (op === "check") {
    const prepFile = path.resolve(outDir, "prepare", "result.json");
    if (fs.existsSync(prepFile)) {
      try {
        const prepObj = JSON.parse(fs.readFileSync(prepFile, "utf8")) as { referenceHash?: string };
        if (typeof prepObj.referenceHash === "string") {
          refHash = prepObj.referenceHash;
        }
      } catch {
        // Ignore and use derived fallback.
      }
    }
  }

  if (scenario === "error") {
    const rel = `${attempt}/result.json`;
    const errPayload = {
      v: 1,
      job,
      op: op || "check",
      status: "ERROR",
      evidence: rel,
      ...(op === "check" ? { attempt } : {}),
      code: "RESTORE_FAILED",
      message: "[TEST ONLY] Simulated pg_restore exit code 1",
      elapsedMs: 12
    };
    writeEvidence(outDir, rel, errPayload);
    process.stdout.write(`${JSON.stringify(errPayload)}\n`);
    process.exit(20);
  }

  if (op === "prepare") {
    const rel = scenario === "path-traversal" ? "../../escape.json" : "prepare/result.json";
    const outJob = scenario === "wrong-job" ? `${job}-wrong` : job;
    const payload = {
      v: 1,
      job: outJob,
      op: "prepare",
      status: "READY",
      evidence: rel,
      referenceHash: refHash,
      elapsedMs: 15
    };
    if (scenario !== "path-traversal") {
      writeEvidence(outDir, rel, payload);
    }
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    process.exit(0);
  }

  if (op === "cleanup") {
    const rel = "cleanup/result.json";
    const payload = {
      v: 1,
      job: scenario === "wrong-job" ? `${job}-wrong` : job,
      op: "cleanup",
      status: "CLEANED",
      evidence: rel,
      elapsedMs: 8
    };
    writeEvidence(outDir, rel, payload);
    process.stdout.write(`${JSON.stringify(payload)}\n`);
    process.exit(0);
  }

  if (op === "check") {
    if (scenario === "mutate-policy" && policyPath && fs.existsSync(policyPath)) {
      fs.appendFileSync(policyPath, "// mutated by test\n", "utf8");
    }

    const policyText = policyPath && fs.existsSync(policyPath)
      ? fs.readFileSync(policyPath, "utf8")
      : "";
    const hasOrdersRecent = policyText.includes("public.orders_recent");
    const hasScratch = policyText.includes("public.scratch");
    const rel = scenario === "path-traversal" ? "../escape.json" : `${attempt}/result.json`;
    const outJob = scenario === "wrong-job" ? `${job}-wrong` : job;
    const outAttempt = scenario === "wrong-attempt" ? `${attempt}-wrong` : attempt;
    const outRefHash = scenario === "stale-hash" ? sha256("stale-ref") : refHash;

    if (!hasScratch) {
      const errPayload = {
        v: 1,
        job: outJob,
        op: "check",
        status: "ERROR",
        evidence: rel,
        attempt: outAttempt,
        code: "POLICY_INVALID",
        message: "[TEST ONLY] public.scratch exclusion missing",
        elapsedMs: 10
      };
      if (scenario !== "path-traversal") {
        writeEvidence(outDir, rel, errPayload);
      }
      process.stdout.write(`${JSON.stringify(errPayload)}\n`);
      process.exit(20);
    }

    if (hasOrdersRecent) {
      const missingIds =
        scenario === "unsorted-ids"
          ? [1000, 998, 999]
          : scenario === "inconsistent-counts"
            ? []
            : [998, 999, 1000];
      const mismatchPayload = {
        v: 1,
        job: outJob,
        op: "check",
        status: "MISMATCH",
        evidence: rel,
        attempt: outAttempt,
        restoreOk: true,
        expected: rows,
        actual: rows - 3,
        missing: missingIds,
        extra: [],
        changed: [],
        referenceHash: outRefHash,
        policyHash: sha256(policyText),
        dumpHash: sha256(`dump:mismatch:${policyText}`),
        elapsedMs: 25
      };
      if (scenario !== "path-traversal") {
        writeEvidence(outDir, rel, mismatchPayload);
      }
      process.stdout.write(`${JSON.stringify(mismatchPayload)}\n`);
      process.exit(scenario === "bad-exit-mismatch" ? 0 : 10);
    }

    const matchPayload = {
      v: 1,
      job: outJob,
      op: "check",
      status: "MATCH",
      evidence: rel,
      attempt: outAttempt,
      restoreOk: true,
      expected: rows,
      actual: rows,
      missing: [],
      extra: [],
      changed: [],
      referenceHash: outRefHash,
      policyHash: sha256(policyText),
      dumpHash: sha256(`dump:match:${policyText}`),
      elapsedMs: 22
    };
    if (scenario !== "path-traversal") {
      writeEvidence(outDir, rel, matchPayload);
    }
    process.stdout.write(`${JSON.stringify(matchPayload)}\n`);
    process.exit(0);
  }

  process.stderr.write(`[TEST ONLY] unknown op=${op}\n`);
  process.stdout.write(
    `${JSON.stringify({ v: 1, job, op: op || "prepare", status: "ERROR", evidence: "unknown/error.json", code: "UNKNOWN_OP", message: `Unknown op ${op}` })}\n`
  );
  process.exit(20);
}

main().catch((err) => {
  process.stderr.write(`[TEST ONLY] fake-engine fatal: ${String(err)}\n`);
  process.exit(20);
});
