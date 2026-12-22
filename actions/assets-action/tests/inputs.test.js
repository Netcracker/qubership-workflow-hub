import { describe, expect, test } from "@jest/globals";
import { parseGhTimeout, resolveToken } from "../src/inputs.js";

describe("parseGhTimeout", () => {
  test.each([[undefined, 600], [null, 600], ["", 600], ["   ", 600]])("%p is the default, 600 s", (value, expected) => {
    expect(parseGhTimeout(value)).toBe(expected);
  });

  test.each([["5", 5], ["3600", 3600], [" 90 ", 90], ["600", 600]])("%p is %p seconds", (value, expected) => {
    expect(parseGhTimeout(value)).toBe(expected);
  });

  test.each(["4", "3601", "0", "-1", "1.5", "10abc", "1e2", "abc", "0x10", "+5"])("%p is rejected", value => {
    expect(parseGhTimeout(value)).toBeNull();
  });
});

describe("resolveToken", () => {
  test.each([
    [{ GITHUB_TOKEN: "a" }, "a"],
    [{ GH_TOKEN: "b" }, "b"],
    [{ GITHUB_TOKEN: "a", GH_TOKEN: "b" }, "a"],
    [{ GITHUB_TOKEN: "   ", GH_TOKEN: "b" }, "b"],
    [{ GITHUB_TOKEN: "", GH_TOKEN: "b" }, "b"],
    [{ GITHUB_TOKEN: " a " }, "a"],
  ])("%j gives %p", (env, expected) => {
    expect(resolveToken(env)).toBe(expected);
  });

  test.each([[{}], [{ GITHUB_TOKEN: "  ", GH_TOKEN: "" }]])("%j gives no token", env => {
    expect(resolveToken(env)).toBeNull();
  });
});
