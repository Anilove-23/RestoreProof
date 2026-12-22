import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { parsePolicy } from "../src/policy.js";

describe("A3 scratch-only control policy", () => {
  it("accepts the labeled control variant without changing the base policy", async () => {
    const control = await readFile(
      new URL("./fixtures/control-policy.ts", import.meta.url),
      "utf8",
    );
    const base = await readFile(
      new URL("../policy.ts", import.meta.url),
      "utf8",
    );

    expect(parsePolicy(control)).toEqual(["public.scratch"]);
    expect(parsePolicy(base)).toEqual([
      "public.orders_recent",
      "public.scratch",
    ]);
  });
});
