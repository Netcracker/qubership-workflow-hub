import process from "node:process";
import { afterEach, describe, expect, test } from "@jest/globals";
import { describeError } from "../src/errors.js";
import { parseBooleanInput, parseClientPayload, resolveToken } from "../src/inputs.js";
import { validateClientPayload, validateEventType } from "../src/validation.js";

describe("inputs", () => {
  const originalToken = process.env.GITHUB_TOKEN;

  afterEach(() => {
    if (originalToken === undefined) {
      delete process.env.GITHUB_TOKEN;
    } else {
      process.env.GITHUB_TOKEN = originalToken;
    }
  });

  test("parseBooleanInput accepts true, false and an empty default", () => {
    expect(parseBooleanInput("TRUE", "dry-run")).toBe(true);
    expect(parseBooleanInput(" false ", "dry-run")).toBe(false);
    expect(parseBooleanInput("", "dry-run")).toBe(false);
  });

  test("parseBooleanInput rejects other values without reading them as false", () => {
    expect(() => parseBooleanInput("yes", "dry-run")).toThrow("dry-run must be true or false");
  });

  test("parseClientPayload does not quote invalid input", () => {
    expect(parseClientPayload('{"a":1}')).toEqual({ a: 1 });
    expect(() => parseClientPayload("{secret")).toThrow("the value is not valid JSON");
    expect(() => parseClientPayload("{secret")).not.toThrow(/secret/);
  });

  test("resolveToken prefers the input and falls back to GITHUB_TOKEN", () => {
    process.env.GITHUB_TOKEN = "env-token";
    expect(resolveToken("input-token")).toBe("input-token");
    expect(resolveToken("")).toBe("env-token");
    delete process.env.GITHUB_TOKEN;
    expect(() => resolveToken("")).toThrow("GitHub token is required");
  });
});

describe("validation", () => {
  test("validateEventType counts code points", () => {
    expect(() => validateEventType("😀".repeat(100))).not.toThrow();
    expect(() => validateEventType("a".repeat(101))).toThrow("at most 100");
    expect(() => validateEventType("")).toThrow("must not be empty");
  });

  test("validateClientPayload requires an object with at most 10 properties", () => {
    expect(() => validateClientPayload({})).not.toThrow();
    expect(() => validateClientPayload([])).toThrow("must be a JSON object");
    expect(() => validateClientPayload(null)).toThrow("must be a JSON object");
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, i]));
    expect(() => validateClientPayload(eleven)).toThrow("at most 10");
  });
});

describe("errors", () => {
  test("describeError reports a fixed message by status, never the response text", () => {
    const message = describeError({ status: 422, message: "secret value" });
    expect(message).toContain("(HTTP 422)");
    expect(message).not.toContain("secret");
    expect(describeError({ status: 500 })).toBe("GitHub API request failed (HTTP 500)");
    expect(describeError(new Error("plain"))).toBe("plain");
  });
});
