import { describe, expect, it } from "vitest";
import { cn } from "../src/index";

describe("cn", () => {
  it("joins strings, arrays and objects and skips empty values", () => {
    expect(cn("a", false, null, undefined, "", ["b", ["c"]], { d: true, e: false })).toBe(
      "a b c d"
    );
  });
});
