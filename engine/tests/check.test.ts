import { describe, expect, it } from "vitest";
import { canonicalSqlRows, parsePolicy, safeName } from "../src/policy.js";
describe("A2 policy and SQL canonicalization", () => {
  it("accepts only the two literal policy forms", () => {
    expect(
      parsePolicy(
        'export const excludedData = ["public.orders_recent", "public.scratch"];',
      ),
    ).toEqual(["public.orders_recent", "public.scratch"]);
    expect(
      parsePolicy('export const excludedData = ["public.scratch"];'),
    ).toEqual(["public.scratch"]);
    expect(() =>
      parsePolicy(
        'export const excludedData = ["public.scratch"]; process.exit(0)',
      ),
    ).toThrow("INVALID_POLICY");
    expect(() =>
      parsePolicy('export const excludedData = ["public.orders_archive"];'),
    ).toThrow("INVALID_POLICY");
  });
  it("JSON parses and serializes each SQL tuple and rejects unsafe attempt names", () => {
    expect(
      canonicalSqlRows('[1,100,"USD","paid"]\n[2,200,"USD","paid"]\n'),
    ).toBe('[1,100,"USD","paid"]\n[2,200,"USD","paid"]\n');
    expect(safeName("attempt_01")).toBe(true);
    expect(safeName("../x")).toBe(false);
  });
});
