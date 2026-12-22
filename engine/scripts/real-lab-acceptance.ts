import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawn } from "node:child_process";

function invoke(args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((ok, fail) => {
    const p = spawn(process.execPath, [resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs"), resolve(process.cwd(), "src/cli.ts"), ...args], { cwd: process.cwd(), shell: false, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    p.stdout.setEncoding("utf8").on("data", s => { stdout += s; });
    p.once("error", fail);
    p.once("close", code => ok({ code: code ?? 255, stdout }));
  });
}
const out = await mkdtemp(resolve(tmpdir(), "restoreproof-operator-"));
const job = `accept-${Date.now()}`;
try {
  const first = await invoke(["prepare", "--job", job, "--seed", "42", "--rows", "1000", "--out", out]);
  if (first.code !== 0) throw new Error(`prepare failed (${first.code})`);
  const ready = JSON.parse(first.stdout);
  if (ready.status !== "READY" || !/^[a-f0-9]{64}$/.test(ready.referenceHash)) throw new Error("invalid READY envelope");
  const reference = await readFile(resolve(out, "reference.jsonl"), "utf8");
  const lines = reference.trimEnd().split("\n");
  if (lines.length !== 1000 || JSON.parse(lines[996])[0] !== 997 || JSON.parse(lines[997])[0] !== 998 || JSON.parse(lines[998])[0] !== 999 || JSON.parse(lines[999])[0] !== 1000) throw new Error("reference rows/recent IDs invalid");
  const repeat = await invoke(["prepare", "--job", job, "--seed", "42", "--rows", "1000", "--out", out]);
  if (repeat.code !== 0 || JSON.parse(repeat.stdout).referenceHash !== ready.referenceHash) throw new Error("idempotent prepare failed");
  const changed = await invoke(["prepare", "--job", job, "--seed", "43", "--rows", "1000", "--out", out]);
  if (changed.code !== 20 || JSON.parse(changed.stdout).code !== "JOB_INPUTS_CHANGED") throw new Error("changed-input rejection failed");
  const manifestPath = resolve(out, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.ownerToken = "0".repeat(64);
  await writeFile(manifestPath, JSON.stringify(manifest));
  const ownership = await invoke(["cleanup", "--job", job, "--out", out]);
  if (ownership.code !== 20) throw new Error("ownership rejection failed");
  manifest.ownerToken = await readFile(resolve(out, "owner.token"), "utf8");
  await writeFile(manifestPath, JSON.stringify(manifest));
  const clean = await invoke(["cleanup", "--job", job, "--out", out]);
  if (clean.code !== 0 || JSON.parse(clean.stdout).status !== "CLEANED") throw new Error("cleanup failed");
  process.stdout.write(`REAL LAB ACCEPTANCE PASS evidence=${out}\n`);
} catch (error) {
  process.stderr.write(`ACCEPTANCE FAILED evidence=${out}\n`);
  throw error;
}
