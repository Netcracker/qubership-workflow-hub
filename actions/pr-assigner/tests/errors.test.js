import { Buffer } from "node:buffer";
import { describe, expect, test } from "@jest/globals";
import { classifyError, MAX_WAIT_SECONDS, redact, shortReason } from "../src/errors.js";

const err = (message, props = {}) => Object.assign(new Error(message), props);

describe("classifyError", () => {
  test.each([
    ["the process killed by the timeout", err("spawnSync gh ETIMEDOUT", { code: "ETIMEDOUT" }), "temporary"],
    ["HTTP 500", err("Command failed: gh pr edit 1\nHTTP 500: Internal Server Error (https://api.github.com/graphql)"), "temporary"],
    ["HTTP 502", err("Command failed: gh pr edit 1\nHTTP 502: Bad Gateway (https://api.github.com/graphql)"), "temporary"],
    ["HTTP 503 with the gh prefix", err("Command failed\ngh: HTTP 503: Service Unavailable"), "temporary"],
    ["HTTP 504", err("x", { stderr: Buffer.from("HTTP 504: Gateway Timeout") }), "temporary"],
    ["connection reset", err("Post \"https://api.github.com/graphql\": read tcp: connection reset by peer"), "temporary"],
    ["i/o timeout", err("dial tcp 140.82.112.5:443: i/o timeout"), "temporary"],
    ["TLS handshake timeout", err("net/http: TLS handshake timeout"), "temporary"],
    ["unexpected EOF", err("Post https://api.github.com/graphql: unexpected EOF"), "temporary"],
    ["error connecting", err("error connecting to api.github.com"), "temporary"],
    ["HTTP 429", err("HTTP 429: Too Many Requests"), "rate-limit"],
    ["a secondary rate limit", err("HTTP 403: You have exceeded a secondary rate limit"), "rate-limit"],
    ["HTTP 401", err("HTTP 401: Bad credentials"), "never"],
    ["HTTP 403 without a rate limit", err("HTTP 403: Resource not accessible by integration"), "never"],
    ["HTTP 404", err("HTTP 404: Not Found"), "never"],
    ["HTTP 422", err("HTTP 422: Validation Failed"), "never"],
    ["an unknown user", err("GraphQL: Could not resolve to a User with the login of 'nobody'."), "never"],
    ["gh not installed", err("spawnSync gh ENOENT", { code: "ENOENT" }), "never"],
    ["a plain error", err("denied"), "unknown"],
  ])("%s", (_name, error, kind) => {
    expect(classifyError(error).kind).toBe(kind);
  });

  test.each([
    ["503 in other text", err("build 503 failed for repo-503")],
    ["a bare EOF", err("read EOF in the file")],
    ["HTTP 502 in the middle of a line", err("the proxy said HTTP 502 earlier")],
    ["HTTP 5000", err("HTTP 5000: weird")],
    ["a timeout word in other text", err("the request timeout setting is 30")],
  ])("does not match %s", (_name, error) => {
    expect(classifyError(error).kind).toBe("unknown");
  });

  test("the stated wait is read from the simple numeric forms", () => {
    expect(classifyError(err("HTTP 429\nRetry-After: 3")).waitSeconds).toBe(3);
    expect(classifyError(err("HTTP 403 rate limit, try again in 7 seconds")).waitSeconds).toBe(7);
    expect(classifyError(err("HTTP 429")).waitSeconds).toBeUndefined();
  });

  test("a stated wait over the limit is too long, one within it is not", () => {
    expect(classifyError(err(`HTTP 429\nRetry-After: ${MAX_WAIT_SECONDS + 1}`)).tooLong).toBe(true);
    expect(classifyError(err(`HTTP 429\nRetry-After: ${MAX_WAIT_SECONDS}`)).tooLong).toBe(false);
    expect(classifyError(err("HTTP 429")).tooLong).toBe(false);
  });
});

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

describe("shortReason", () => {
  test("names the class and the first line, cut and redacted", () => {
    const long = `HTTP 502: ${"x".repeat(500)}`;
    const reason = shortReason(err(`${long}\nsecond line ghp_abcdefghijklmnopqrstuvwxyz0123456789`));
    expect(reason.startsWith("temporary: HTTP 502: ")).toBe(true);
    expect(reason.length).toBeLessThanOrEqual("temporary: ".length + 201);
    expect(reason).not.toContain("second line");
  });

  test("never contains a token", () => {
    expect(shortReason(err("HTTP 401 ghp_abcdefghijklmnopqrstuvwxyz0123456789"))).not.toContain("ghp_");
  });
});
