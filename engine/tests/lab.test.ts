import { describe, expect, it } from "vitest";
import { buildSeedSql } from "../src/lab.js";
import { assertInputs, canonicalRows, IMAGE, SAFE_JOB } from "../src/model.js";

describe("A0/A1 deterministic fixture", () => {
  it("uses the required pinned PostgreSQL image", () => {
    expect(IMAGE).toBe(
      "postgres:16.13@sha256:5d143123fdf80462d1778cd4f24b9f7ca13c87174bca19141fb194c5a1ebca59",
    );
  });
  it("rejects unsafe job names and undersized or invalid datasets", () => {
    expect(SAFE_JOB.test("pilot_01")).toBe(true);
    expect(SAFE_JOB.test("../escape")).toBe(false);
    expect(() => assertInputs("pilot", 42, 3)).toThrow("INVALID_ROWS");
    expect(() => assertInputs("pilot", -1, 4)).toThrow("INVALID_SEED");
  });
  it("produces stable canonical rows with three recent paid IDs", () => {
    const first = canonicalRows(42, 4);
    expect(first).toBe(canonicalRows(42, 4));
    expect(
      first
        .trim()
        .split("\n")
        .map((x) => JSON.parse(x)[0]),
    ).toEqual([1, 2, 3, 4]);
    const sql = buildSeedSql(42, 4);
    expect(sql).toContain("generate_series(1, 1)");
    expect(sql).toContain("generate_series(2, 4)");
    expect(sql).toContain("ALTER ROLE restoreproof_writer NOLOGIN");
    expect(sql).toContain("REVOKE ALL");
    expect(sql).toContain("restoreproof-fixture-marker");
  });
  it("keeps amounts deterministic and seed-dependent", () => {
    expect(canonicalRows(42, 10)).toBe(canonicalRows(42, 10));
    expect(canonicalRows(42, 10)).not.toBe(canonicalRows(43, 10));
  });
});
