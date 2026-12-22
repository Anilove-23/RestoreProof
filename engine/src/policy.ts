import { lstat, readFile, realpath } from "node:fs/promises";
export type Exclusion = "public.orders_recent" | "public.scratch";
export function parsePolicy(text: string): Exclusion[] {
  const match =
    /^export const excludedData = \[[ \t]*("public\.orders_recent"[ \t]*,[ \t]*)?"public\.scratch"[ \t]*\];[ \t\r\n]*$/.exec(
      text,
    );
  if (!match) throw new Error("INVALID_POLICY");
  return match[1]
    ? ["public.orders_recent", "public.scratch"]
    : ["public.scratch"];
}
export async function readPolicy(
  path: string,
): Promise<{ text: string; names: Exclusion[] }> {
  const absolute = await realpath(path);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || absolute !== path)
    throw new Error("POLICY_SYMLINK");
  const text = await readFile(path, "utf8");
  return { text, names: parsePolicy(text) };
}
export function safeName(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value);
}
export function canonicalSqlRows(stdout: string): string {
  return `${stdout
    .trimEnd()
    .split("\n")
    .map((line) => JSON.stringify(JSON.parse(line)))
    .join("\n")}\n`;
}
