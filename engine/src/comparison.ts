export type Comparison = {
  expected: number;
  actual: number;
  missing: number[];
  extra: number[];
  changed: number[];
};

export function compareRows(
  expected: unknown[][],
  actual: unknown[][],
): Comparison {
  const e = new Map(
    expected.map((row) => [row[0] as number, JSON.stringify(row)]),
  );
  const a = new Map(
    actual.map((row) => [row[0] as number, JSON.stringify(row)]),
  );
  if (e.size !== expected.length || a.size !== actual.length)
    throw new Error("DUPLICATE_ORDER_ID");
  return {
    expected: expected.length,
    actual: actual.length,
    missing: [...e.keys()].filter((id) => !a.has(id)).sort((x, y) => x - y),
    extra: [...a.keys()].filter((id) => !e.has(id)).sort((x, y) => x - y),
    changed: [...e.keys()]
      .filter((id) => a.has(id) && e.get(id) !== a.get(id))
      .sort((x, y) => x - y),
  };
}

export function parseRows(text: string): unknown[][] {
  return text.trim()
    ? text
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as unknown[])
    : [];
}

export function restoreStatus(
  exit: number,
  comparison?: Comparison,
): "ERROR" | "MATCH" | "MISMATCH" {
  if (exit !== 0) return "ERROR";
  if (!comparison) throw new Error("COMPARISON_REQUIRED");
  return comparison.missing.length ||
    comparison.extra.length ||
    comparison.changed.length
    ? "MISMATCH"
    : "MATCH";
}

export async function runRestore(
  run: (args: string[]) => Promise<{ code: number }>,
  database: string,
  archive: string,
): Promise<number> {
  const result = await run([
    "pg_restore",
    "--exit-on-error",
    "--no-owner",
    "--no-privileges",
    "-U",
    "restoreproof_owner",
    "-d",
    database,
    archive,
  ]);
  return result.code;
}
