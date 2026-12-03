import { beforeEach, describe, expect, jest, test } from "@jest/globals";

jest.unstable_mockModule("@qubership/action-logger", () => ({
  default: { dim: jest.fn(), warn: jest.fn() },
}));

const { assertNoDistTagPlaceholders, findRule } = await import("../src/rules.js");
const { matchesRawName, patternCache } = await import("../src/matcher.js");
const { findPlaceholders } = await import("../src/template.js");

const branch = (rawName) => ({ rawName, type: "branch" });
const tag = (rawName) => ({ rawName, type: "tag" });

describe("findRule", () => {
  beforeEach(() => {
    patternCache.clear();
  });

  const rules = [
    { match: { type: "branch", name: "main" }, tags: ["main"] },
    { match: { type: "branch", name: "feature/*" }, tags: ["feature"] },
    { match: { type: "tag" }, tags: ["tag"] },
    { match: { name: "v1.2.*" }, tags: ["version"] },
  ];

  test("returns the first rule that matches and null otherwise", () => {
    expect(findRule(rules, branch("main")).tags).toEqual(["main"]);
    expect(findRule(rules, branch("feature/login")).tags).toEqual(["feature"]);
    expect(findRule(rules, tag("v1.0.0")).tags).toEqual(["tag"]);
    expect(findRule(rules, branch("other"))).toBeNull();
  });

  test("the order of the rules decides, also for tags", () => {
    const ordered = [{ match: { name: "v*" }, tags: ["first"] }, { match: { type: "tag" }, tags: ["second"] }];

    expect(findRule(ordered, tag("v1.2.3")).tags).toEqual(["first"]);
  });

  test("match.type separates branches from tags with the same name", () => {
    const onlyBranches = [{ match: { type: "branch", name: "release-*" }, tags: ["branch"] }];

    expect(findRule(onlyBranches, branch("release-1"))).not.toBeNull();
    expect(findRule(onlyBranches, tag("release-1"))).toBeNull();
  });

  test("match.name is compared with the original name, not with the normalized one", () => {
    expect(findRule(rules, { rawName: "feature/login", normalizedName: "feature_login", type: "branch" })).not.toBeNull();
    expect(findRule([{ match: { name: "feature_*" } , tags: ["x"] }], { rawName: "feature/login", normalizedName: "feature_login", type: "branch" })).toBeNull();
  });

  test("a dot in match.name is literal", () => {
    expect(findRule(rules, tag("v1.2.3"))).not.toBeNull();
    expect(matchesRawName("v1x2x3", "v1.2.*")).toBe(false);
  });

  test("refs of unknown type only match rules without match.type", () => {
    expect(findRule(rules, { rawName: "v1.2.3", type: "unknown" }).tags).toEqual(["version"]);
    expect(findRule(rules, { rawName: "main", type: "unknown" })).toBeNull();
  });

  test("a rule without any condition never matches and invalid input is ignored", () => {
    expect(findRule([{ match: {}, tags: ["all"] }], branch("main"))).toBeNull();
    expect(findRule([{ tags: ["all"] }, null], branch("main"))).toBeNull();
    expect(findRule(undefined, branch("main"))).toBeNull();
  });
});

describe("assertNoDistTagPlaceholders", () => {
  test("accepts rules and a default template without dist-tag", () => {
    expect(() =>
      assertNoDistTagPlaceholders([{ match: { type: "tag" }, tags: ["v{{major}}", "latest"] }], "{{ref-name}}"),
    ).not.toThrow();
  });

  test.each(["{{dist-tag}}", "{{ dist-tag }}", "{{dist_tag}}", "{{distTag}}", "{{dist-tag:3}}"])(
    "rejects %s in the tags of a rule",
    (placeholder) => {
      const rules = [{ match: { type: "tag" }, tags: ["ok", `v-${placeholder}`] }];

      expect(() => assertNoDistTagPlaceholders(rules, "{{ref-name}}")).toThrow(/rules\[0\]\.tags/);
      expect(() => assertNoDistTagPlaceholders(rules, "{{ref-name}}")).toThrow(/separate item of 'tags'/);
    },
  );

  test("rejects it in the fallback default template and lists every finding", () => {
    const rules = [{ match: { type: "tag" }, tags: ["{{dist-tag}}"] }];

    expect(() => assertNoDistTagPlaceholders(rules, "{{ref-name}}-{{distTag:2}}")).toThrow(
      /rules\[0\]\.tags.*default-template/,
    );
  });
});

describe("findPlaceholders", () => {
  test("returns the placeholders with the requested keys as written", () => {
    expect(findPlaceholders("{{a}}-{{ b:3 }}-{{c}}", ["b", "c"])).toEqual(["{{ b:3 }}", "{{c}}"]);
  });
});
