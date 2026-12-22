export type Envelope = {
  v: 1;
  job: string;
  op: "prepare" | "cleanup" | "check";
  status: "READY" | "CLEANED" | "MATCH" | "MISMATCH" | "ERROR";
  evidence: string;
  referenceHash?: string;
  code?: string;
  message?: string;
};

export const SAFE_JOB = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;
export const SHA256 = /^[a-f0-9]{64}$/;
export const IMAGE =
  "postgres:16.13@sha256:5d143123fdf80462d1778cd4f24b9f7ca13c87174bca19141fb194c5a1ebca59";

export function canonicalRows(seed: number, rows: number): string {
  const lines: string[] = [];
  for (let id = 1; id <= rows; id++) {
    const amount = 1000 + ((seed * 7919 + id * 104729) % 900000);
    lines.push(JSON.stringify([id, amount, "USD", "paid"]));
  }
  return `${lines.join("\n")}\n`;
}

export function assertInputs(job: string, seed: number, rows: number): void {
  if (!SAFE_JOB.test(job)) throw new Error("UNSAFE_JOB");
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 2147483647)
    throw new Error("INVALID_SEED");
  if (!Number.isSafeInteger(rows) || rows < 4 || rows > 1000000)
    throw new Error("INVALID_ROWS");
}
