import { readFile, lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";

const dirArg = process.argv[2];
if (!dirArg || !resolve(dirArg)) throw new Error("usage: npm run ownership -- ABSOLUTE_JOB_DIR");
const dir = await realpath(dirArg);
for (const name of ["manifest.json", "owner.token", "reference.jsonl"]) {
  const stat = await lstat(resolve(dir, name));
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`invalid evidence file: ${name}`);
}
const manifest = JSON.parse(await readFile(resolve(dir, "manifest.json"), "utf8")) as { job: string; ownerToken: string; referenceHash: string; project: string };
const token = await readFile(resolve(dir, "owner.token"), "utf8");
if (manifest.ownerToken !== token || !/^rp-[a-z0-9_-]+$/.test(manifest.project) || !/^[a-f0-9]{64}$/.test(manifest.referenceHash)) throw new Error("ownership manifest mismatch");
process.stdout.write(`${JSON.stringify({ status: "OWNED", job: manifest.job, project: manifest.project, referenceHash: manifest.referenceHash })}\n`);
