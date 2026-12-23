import { describe, expect, jest, test } from "@jest/globals";
import { parseGhTimeout, parseNumber, resolveToken } from "../src/inputs.js";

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

describe("parseNumber", () => {
  const read = (name, value) => {
    const warn = jest.fn();
    return { result: parseNumber(name, value, warn), warn };
  };

  test.each([["retries", 3], ["retry-delay-ms", 1000], ["factor", 1], ["compression-level", 9]])("%s: empty or missing is the default %p, with no warning", (name, fallback) => {
    for (const value of [undefined, null, "", "   "]) {
      const { result, warn } = read(name, value);
      expect(result).toBe(fallback);
      expect(warn).not.toHaveBeenCalled();
    }
  });

  test.each([["retries"], ["retry-delay-ms"], ["factor"], ["compression-level"]])("%s: 0 is a value", name => {
    const { result, warn } = read(name, "0");
    expect(result).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  test.each([["retries", "5", 5], ["retries", " 12 ", 12], ["retry-delay-ms", "250", 250], ["factor", "1.5", 1.5], ["factor", ".5", 0.5], ["compression-level", "9", 9], ["compression-level", "1", 1]])(
    "%s %p is %p", (name, value, expected) => {
      expect(read(name, value).result).toBe(expected);
    });

  test.each([["retries", "-1", 3], ["retries", "1.5", 3], ["retries", "abc", 3], ["retries", "3x", 3], ["retry-delay-ms", "1e3", 1000], ["factor", "-2", 1], ["factor", "Infinity", 1], ["factor", "1e2", 1], ["compression-level", "10", 9], ["compression-level", "-1", 9]])(
    "%s %p gives a warning and the default %p", (name, value, expected) => {
      const { result, warn } = read(name, value);
      expect(result).toBe(expected);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`Input "${name}" must be`));
    });
});
