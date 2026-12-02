import { beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.unstable_mockModule("@actions/core", () => ({
  getInput: jest.fn().mockReturnValue(""),
  setOutput: jest.fn(),
  setFailed: jest.fn(),
  info: jest.fn(),
  warning: jest.fn(),
  notice: jest.fn(),
  summary: { addRaw: jest.fn(), addTable: jest.fn(), write: jest.fn() },
}));
jest.unstable_mockModule("@actions/github", () => ({
  context: {
    eventName: "push",
    ref: "refs/heads/main",
    sha: "abc1234",
    runNumber: 1,
    runId: 1,
    actor: "test",
    workflow: "test",
    payload: {},
    repo: { owner: "o", repo: "r" },
  },
}));
jest.unstable_mockModule("@qubership/action-logger", () => ({
  default: {
    dim: jest.fn(),
    warn: jest.fn(),
    info: jest.fn(),
    error: jest.fn(),
    success: jest.fn(),
    group: jest.fn(),
    endGroup: jest.fn(),
    setDebug: jest.fn(),
    debugJSON: jest.fn(),
    notice: jest.fn(),
  },
}));
jest.unstable_mockModule("../src/loader.js", () => ({
  default: jest.fn().mockImplementation(() => ({ load: jest.fn().mockReturnValue(null) })),
}));
jest.unstable_mockModule("../src/extractor.js", () => ({
  default: jest.fn().mockImplementation(() => ({
    extract: jest.fn().mockReturnValue({
      rawName: "main", normalizedName: "main", isTag: false, isBranch: true, type: "branch",
    }),
  })),
}));
jest.unstable_mockModule("../src/report.js", () => ({
  default: jest.fn().mockImplementation(() => ({ writeSummary: jest.fn().mockResolvedValue(true) })),
}));

const {
  __testables: {
    generateSnapshotVersionParts,
    extractSemverParts,
    matchesPattern,
    findTemplate,
    fillTemplate,
    normalizeExtraTags,
    truncateTag,
    truncateTags,
    renderTemplate,
    splitTags,
    _patternCache,
    _PATTERN_CACHE_MAX,
  },
} = await import("../src/index.js");
const { default: log } = await import("@qubership/action-logger");

describe("index.js helper functions", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    _patternCache.clear();
  });

  test("generateSnapshotVersionParts returns stable date/time/timestamp", () => {
    const parts = generateSnapshotVersionParts();

    expect(parts.date).toMatch(/^\d{8}$/);
    expect(parts.time).toMatch(/^\d{6}$/);
    expect(parts.timestamp).toBe(`${parts.date}${parts.time}`);
  });

  test("extractSemverParts parses semver and strips v-prefix", () => {
    expect(extractSemverParts("v1.2.3")).toEqual({ major: "1", minor: "2", patch: "3" });
    expect(extractSemverParts("1.2.3-rc.1+build.9")).toEqual({ major: "1", minor: "2", patch: "3" });
  });

  test("extractSemverParts logs and returns empty parts for invalid input", () => {
    const parts = extractSemverParts("not-a-version");

    expect(parts).toEqual({ major: "", minor: "", patch: "" });
    expect(log.dim).toHaveBeenCalledWith(expect.stringContaining("not-a-version"));
  });

  test("matchesPattern supports wildcards and replaces '/' with '-'", () => {
    expect(matchesPattern("feature-awesome", "feature/*")).toBe(true);
    expect(matchesPattern("release-v1.2.3", "release/v1.2.*")).toBe(true);
    expect(matchesPattern("release-v1.3.0", "release/v1.2.*")).toBe(false);
  });

  test("matchesPattern normalizes '/' with the given replace symbol", () => {
    expect(matchesPattern("feature_login", "feature/*", "_")).toBe(true);
    expect(matchesPattern("feature-login", "feature/*", "_")).toBe(false);
    expect(matchesPattern("release_v1.2.3", "release/v1.2.*", "_")).toBe(true);
  });

  test("matchesPattern keeps existing rules working for each separator", () => {
    expect(matchesPattern("feature-login", "feature-*")).toBe(true);
    expect(matchesPattern("feature_login", "feature_*", "_")).toBe(true);
  });

  test("matchesPattern treats the replace symbol as a literal", () => {
    expect(matchesPattern("feature.login", "feature/*", ".")).toBe(true);
    expect(matchesPattern("featureXlogin", "feature/*", ".")).toBe(false);
    expect(matchesPattern("feature$&login", "feature/*", "$&")).toBe(true);
    expect(matchesPattern("featureXlogin", "feature/*", "$&")).toBe(false);
  });

  test("matchesPattern cache distinguishes the same pattern with different symbols", () => {
    _patternCache.clear();

    expect(matchesPattern("feature-login", "feature/*", "-")).toBe(true);
    expect(matchesPattern("feature-login", "feature/*", "_")).toBe(false);
    expect(matchesPattern("feature_login", "feature/*", "_")).toBe(true);
    expect(matchesPattern("feature_login", "feature/*", "-")).toBe(false);
  });

  test("matchesPattern uses bounded cache", () => {
    for (let i = 0; i < _PATTERN_CACHE_MAX + 10; i += 1) {
      matchesPattern(`ref-${i}`, `pattern-${i}*`);
    }

    expect(_patternCache.size).toBeLessThanOrEqual(_PATTERN_CACHE_MAX);
  });

  test("findTemplate skips invalid entries and picks first match", () => {
    const templates = [null, {}, { "feature/*": "feature-template" }, { "feature/other": "unused" }];

    const result = findTemplate("feature-xyz", templates);

    expect(result).toBe("feature-template");
  });

  test("findTemplate matches rules using the replace symbol", () => {
    const templates = [{ "feature/*": "feature-template" }];

    expect(findTemplate("feature_login", templates, "_")).toBe("feature-template");
    expect(findTemplate("feature_login", templates)).toBeNull();
  });

  test("fillTemplate applies length modifier and warns on missing keys", () => {
    const result = fillTemplate("{{ref-name}}-{{short-sha:4}}-{{missing}}", { "ref-name": "main", "short-sha": "8c3c6b6" }, true);

    expect(result).toBe("main-8c3c-{{missing}}");
  });

  test("fillTemplate does not substitute Object.prototype members", () => {
    const result = fillTemplate("{{constructor}}-{{toString}}-{{ref-name}}", { "ref-name": "main" }, true);

    expect(result).toBe("{{constructor}}-{{toString}}-main");
  });

  test("renderTemplate tracks unknown placeholders by occurrence in the template", () => {
    const { text, unknown, keptEnds } = renderTemplate("{{ref-name}}-{{missing}}, {{other:4}}", { "ref-name": "main" });

    expect(text).toBe("main-{{missing}}, {{other:4}}");
    expect(unknown).toEqual(["missing", "other:4"]);
    expect([...keptEnds]).toEqual(["main-{{missing}}".length, text.length]);
  });

  test("renderTemplate does not treat placeholder-like text inside a value as unknown", () => {
    const { text, unknown, keptEnds } = renderTemplate("{{ref-name}}", { "ref-name": "{{missing}}" });

    expect(text).toBe("{{missing}}");
    expect(unknown).toEqual([]);
    expect(keptEnds.size).toBe(0);
  });

  test("splitTags reports kept placeholder ends relative to each tag", () => {
    const { text, keptEnds } = renderTemplate("a-{{missing}} , b-, hello}}, x{{one}}y{{two}}", {});

    expect(splitTags(text, keptEnds)).toEqual([
      { value: "a-{{missing}}", keptEnds: ["a-{{missing}}".length] },
      { value: "b-", keptEnds: [] },
      { value: "hello}}", keptEnds: [] },
      { value: "x{{one}}y{{two}}", keptEnds: ["x{{one}}".length, "x{{one}}y{{two}}".length] },
    ]);
  });

  test("truncateTag protects the closing braces of a kept placeholder that fits into the limit", () => {
    const tag = "main-{{missing}}";
    const end = tag.length;

    expect(truncateTag(tag, 128, [end])).toBe(tag);
    expect(truncateTag(tag, 128)).toBe("main-{{missing");
    expect(truncateTag("hello}}", 128)).toBe("hello");
    expect(truncateTag(tag, 10, [end])).toBe("main-{{mis");
  });

  test("truncateTag protects a placeholder that ends exactly at the length limit", () => {
    const tag = "main-{{missing}}-extra";

    expect(truncateTag(tag, "main-{{missing}}".length, ["main-{{missing}}".length])).toBe("main-{{missing}}");
    expect(truncateTag(tag, "main-{{missing}}".length - 1, ["main-{{missing}}".length])).toBe("main-{{missing");
  });

  test("truncateTag strips ordinary trailing characters after a protected placeholder", () => {
    expect(truncateTag("{{a}}--", 128, ["{{a}}".length])).toBe("{{a}}");
    expect(truncateTag("x{{a}}-b-", 128, ["x{{a}}".length])).toBe("x{{a}}-b");
  });

  test("truncateTags drops tags that become empty and truncates the rest", () => {
    expect(truncateTags(["---", "hello", "___", "a".repeat(10)], 4, "Tag")).toEqual(["hell", "aaaa"]);
    expect(truncateTags(["---", "___"], 128, "Tag")).toEqual([]);
  });

  test.each([
    { template: "{{short-sha:10}}", values: { "short-sha": "8c3c6b6" }, expected: "8c3c6b6" },
    { template: "{{value:2}}-{{value:5}}", values: { value: "abc" }, expected: "ab-abc" },
  ])("fillTemplate length modifier slices the value and never pads: $template", ({ template, values, expected }) => {
    expect(fillTemplate(template, values)).toBe(expected);
  });

  test("fillTemplate ignores length modifier for non-number patterns", () => {
    const result = fillTemplate("{{short-sha:abc}}", { "short-sha": "8c3c6b6" });

    expect(result).toBe("{{short-sha:abc}}");
  });

  test("fillTemplate ignores negative/zero length modifiers (regex should not match)", () => {
    const result = fillTemplate("{{short-sha:0}}-{{short-sha:-1}}", { "short-sha": "8c3c6b6" });

    expect(result).toBe("-{{short-sha:-1}}");
  });

  test("normalizeExtraTags trims and filters tags", () => {
    expect(normalizeExtraTags(" beta , , rc , ")).toEqual(["beta", "rc"]);
    expect(normalizeExtraTags("")).toEqual([]);
    expect(normalizeExtraTags(null)).toEqual([]);
  });
});
