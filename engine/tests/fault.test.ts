import { describe, expect, it } from "vitest";
import { compareRows, restoreStatus } from "../src/comparison.js";

const rows = [
  [1, 100, "USD", "paid"],
  [2, 200, "USD", "paid"],
];

describe("A4 comparison and restore fault semantics", () => {
  it("reports changed IDs when counts are equal but amount changes", () => {
    const result = compareRows(rows, [[1, 101, "USD", "paid"], rows[1]!]);
    expect(result.expected).toBe(result.actual);
    expect(result.changed).toEqual([1]);
    expect(restoreStatus(0, result)).toBe("MISMATCH");
  });
  it("reports missing and extra IDs after an ID swap", () => {
    const result = compareRows(rows, [[3, 100, "USD", "paid"], rows[1]!]);
    expect(result.missing).toEqual([1]);
    expect(result.extra).toEqual([3]);
  });
  it("keeps restore failure ERROR distinct from any business verdict", () => {
    expect(restoreStatus(1)).toBe("ERROR");
  });
  it("rejects duplicate IDs before comparison", () => {
    expect(() => compareRows(rows, [rows[0]!, rows[0]!])).toThrow(
      "DUPLICATE_ORDER_ID",
    );
  });
});
