import { describe, expect, test } from "@jest/globals";
import { redact } from "../src/errors.js";

describe("redact", () => {
  test.each([
    ["a classic token", "token ghp_abcdefghijklmnopqrstuvwxyz0123456789 end"],
    ["an installation token", "ghs_abcdefghijklmnopqrstuvwxyz0123456789"],
    ["a fine-grained token", "github_pat_11ABCDEFG0abcdefghijklmnopqrstuvwxyz_0123456789"],
  ])("%s", (_name, text) => {
    expect(redact(text, {})).not.toMatch(/ghp_|ghs_|github_pat_/);
    expect(redact(text, {})).toContain("***");
  });

  test("a Bearer header", () => {
    expect(redact("Authorization: Bearer abc.def.ghi", {})).toBe("Authorization: Bearer ***");
  });

  test("the values of GH_TOKEN and GITHUB_TOKEN", () => {
    const env = { GH_TOKEN: "secret-one-1234", GITHUB_TOKEN: "secret-two-5678" };
    expect(redact("a secret-one-1234 b secret-two-5678 c secret-one-1234", env)).toBe("a *** b *** c ***");
  });

  test("a short or missing value is not replaced, plain text is kept", () => {
    expect(redact("abc plain text", { GH_TOKEN: "abc" })).toBe("abc plain text");
    expect(redact(undefined, {})).toBe("");
  });
});
