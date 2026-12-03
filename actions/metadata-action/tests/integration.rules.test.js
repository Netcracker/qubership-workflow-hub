import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Real ConfigLoader, RefNormalizer and Report are used on purpose: the configuration files are read from disk.
jest.unstable_mockModule("@actions/core", () => ({
  getInput: jest.fn(),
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
    sha: "8c3c6b66a6af28f66b17eb5190458d04a2a62e34",
    runNumber: 101,
    runId: 12345,
    actor: "test-actor",
    workflow: "test-workflow",
    payload: {},
    repo: { owner: "test-owner", repo: "test-repo" },
  },
}));
jest.unstable_mockModule("@qubership/action-logger", () => ({
  default: {
    group: jest.fn(),
    endGroup: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    success: jest.fn(),
    dim: jest.fn(),
    setDebug: jest.fn(),
    debugJSON: jest.fn(),
    notice: jest.fn(),
  },
}));

const core = await import("@actions/core");
const github = await import("@actions/github");
const { default: log } = await import("@qubership/action-logger");
const { default: run } = await import("../src/run.js");

const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

// The default-template that the workflow of qubership-core-infra passes to the action.
const CORE_INFRA_DEFAULT_TEMPLATE =
  "{{ref-name}}-{{timestamp}}-{{runNumber}}, {{ref-name}}-{{short-sha}}, {{ref-name}}-snapshot";

describe("rules configuration format (real ConfigLoader)", () => {
  let tmpDir;
  let inputs;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-action-rules-"));
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-01-02T03:04:05Z"));
  });

  afterAll(() => {
    jest.useRealTimers();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    jest.clearAllMocks();
    inputs = { "short-sha": "7", "show-report": "false", debug: "false", "merge-tags": "true" };
    github.context.workflow = "test-workflow";
    core.getInput.mockImplementation((name) => inputs[name]);
  });

  function writeConfig(name, content) {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, content, "utf8");
    return file;
  }

  function outputOf(key) {
    const call = core.setOutput.mock.calls.find(([name]) => name === key);
    return call ? call[1] : undefined;
  }

  async function runFixture(file, ref, extraInputs = {}) {
    jest.clearAllMocks();
    Object.assign(inputs, { ref, "configuration-path": path.join(fixtures, file) }, extraInputs);
    await run();
    return { result: outputOf("result"), distTag: outputOf("dist-tag") };
  }

  describe("migration of real configurations keeps the tags", () => {
    test.each([
      { ref: "refs/heads/main", expected: "v..-20260102, latest" },
      { ref: "refs/heads/feature/login", expected: "feature-login-20260102030405, dev" },
      { ref: "refs/heads/bugfix/crash", expected: "bugfix-crash-20260102030405, dev" },
      // the old rule `tag: "stable"` in distribution-tag never matched a tag, so releases got "latest"
      { ref: "refs/tags/v1.2.3", expected: "v1.2.3, latest" },
    ])("qubership-colly: $ref", async ({ ref, expected }) => {
      const before = await runFixture("colly-old.yml", ref);
      const after = await runFixture("colly-rules.yml", ref);

      expect(before.result).toBe(expected);
      expect(after.result).toBe(expected);
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test.each([
      { ref: "refs/heads/main", expected: "latest, main-20260102030405-101, main-8c3c6b6" },
      { ref: "refs/tags/v1.2.3", expected: "v1.2.3" },
      // no rule matches: the default-template of the workflow is used, with the "-snapshot" tag
      {
        ref: "refs/heads/feature/login",
        expected: "feature-login-20260102030405-101, feature-login-8c3c6b6, feature-login-snapshot",
      },
    ])("qubership-core-infra: $ref", async ({ ref, expected }) => {
      const extra = { "default-template": CORE_INFRA_DEFAULT_TEMPLATE };
      const before = await runFixture("core-infra-old.yml", ref, extra);
      const after = await runFixture("core-infra-rules.yml", ref, extra);

      expect(before.result).toBe(expected);
      expect(after.result).toBe(expected);
      expect(core.setFailed).not.toHaveBeenCalled();
    });

    test("the old format keeps its dist-tag output and the new format has an empty one", async () => {
      expect((await runFixture("colly-old.yml", "refs/heads/main")).distTag).toBe("latest");
      expect((await runFixture("colly-rules.yml", "refs/heads/main")).distTag).toBe("");
    });
  });

  describe("quirks of the old format that the migrated rules intentionally do not reproduce", () => {
    // The old format matched the normalized name, treated a ref named "tag" as the special key and let a
    // branch pattern capture a tag in distribution-tag. The migrated rules describe the intended refs only.
    test.each([
      {
        quirk: "a tag literally named like the special key",
        old: "colly-old.yml",
        migrated: "colly-rules.yml",
        ref: "refs/tags/tag",
        before: "v, stable",
        after: "v, latest",
      },
      {
        quirk: "a tag whose name fits a branch pattern of distribution-tag",
        old: "colly-old.yml",
        migrated: "colly-rules.yml",
        ref: "refs/tags/feature/demo",
        before: "v, dev",
        after: "v, latest",
      },
      {
        quirk: "a branch that fits the pattern only after the normalization of '/'",
        old: "colly-old.yml",
        migrated: "colly-rules.yml",
        ref: "refs/heads/feature-demo",
        before: "feature-demo-20260102030405, dev",
        after: "feature-demo-20260102030405-101",
      },
      {
        quirk: "a branch literally named like the special key",
        old: "core-infra-old.yml",
        migrated: "core-infra-rules.yml",
        ref: "refs/heads/tag",
        extra: { "default-template": CORE_INFRA_DEFAULT_TEMPLATE },
        before: "v",
        after: "tag-20260102030405-101, tag-8c3c6b6, tag-snapshot",
      },
    ])("$quirk ($ref)", async ({ old, migrated, ref, extra, before, after }) => {
      expect((await runFixture(old, ref, extra)).result).toBe(before);
      expect((await runFixture(migrated, ref, extra)).result).toBe(after);
    });
  });

  describe("deprecation warning", () => {
    function deprecationWarnings() {
      return log.warn.mock.calls.map(([message]) => message).filter((message) => message.includes("Deprecated"));
    }

    test("the old format gives one warning that names what is used, and keeps working", async () => {
      const { result } = await runFixture("colly-old.yml", "refs/tags/v1.2.3");

      expect(result).toBe("v1.2.3, latest");
      const warnings = deprecationWarnings();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("branches-template, distribution-tag");
      expect(warnings[0]).toContain("future major version");
      expect(warnings[0]).toContain("'rules'");
    });

    test("the default-tag input and the default-tag key of the file are named as well", async () => {
      const config = writeConfig("old-default-tag.yml", 'default-template: "{{ref-name}}"\ndefault-tag: "dev"\n');
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config, "default-tag": "next" });

      await run();

      const warnings = deprecationWarnings();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("default-tag in the configuration file, the default-tag input");
      expect(outputOf("dist-tag")).toBe("next");
    });

    test("the rules format and a call without a configuration file give no deprecation warning", async () => {
      await runFixture("colly-rules.yml", "refs/heads/main");
      expect(deprecationWarnings()).toHaveLength(0);

      inputs["configuration-path"] = path.join(tmpDir, "no-such-file.yml");
      await run();
      expect(deprecationWarnings()).toHaveLength(0);
    });
  });

  describe("selection", () => {
    test("match.name is compared with the original name, replace-symbol affects only {{ref-name}}", async () => {
      const config = writeConfig(
        "name.yml",
        'rules:\n  - match: { type: branch, name: "feature/*" }\n    tags: ["{{ref-name}}", "dev"]\n',
      );
      Object.assign(inputs, { ref: "refs/heads/feature/login", "configuration-path": config, "replace-symbol": "_" });

      await run();

      expect(outputOf("result")).toBe("feature_login, dev");
    });

    test("without a matching rule the default-template is used and the dist-tag output is empty", async () => {
      const config = writeConfig(
        "fallback.yml",
        'rules:\n  - match: { type: tag }\n    tags: ["v1"]\ndefault-template: "{{ref-name}}-fallback"\n',
      );
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });

      await run();

      expect(outputOf("result")).toBe("main-fallback");
      expect(outputOf("dist-tag")).toBe("");
      expect(log.notice).toHaveBeenCalledWith(expect.stringContaining("No rule found for ref"));
    });

    test("extra-tags are appended and default-tag is ignored with a notice", async () => {
      const config = writeConfig(
        "extra.yml",
        'rules:\n  - match: { name: main }\n    tags: ["latest"]\ndefault-tag: "dev"\n',
      );
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config, "extra-tags": "beta, rc" });

      await run();

      expect(outputOf("result")).toBe("latest, beta, rc");
      expect(log.notice).toHaveBeenCalledWith(expect.stringContaining("default-tag is ignored"));
    });
  });

  describe("tags are rendered one by one", () => {
    test("a comma that appears after substitution is an error, not two tags", async () => {
      const config = writeConfig("comma.yml", 'rules:\n  - match: { name: main }\n    tags: ["{{github.workflow}}"]\n');
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });
      github.context.workflow = "a,b";

      await run();

      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setFailed.mock.calls[0][0]).toContain("contains a comma");
      expect(core.setOutput).not.toHaveBeenCalled();
    });

    test("empty and over-long tags are handled like in the old format", async () => {
      const config = writeConfig("empty.yml", 'rules:\n  - match: { name: main }\n    tags: ["---", "keep", "{{ref-name:2}}x"]\n');
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });

      await run();

      expect(outputOf("result")).toBe("keep, max");
    });

    test("an unknown placeholder warns by default and fails in strict mode", async () => {
      const config = writeConfig("unknown.yml", 'rules:\n  - match: { name: main }\n    tags: ["{{missing}}", "ok"]\n');
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });

      await run();
      expect(outputOf("result")).toBe("{{missing}}, ok");
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Unknown template placeholders"));

      jest.clearAllMocks();
      inputs["fail-on-unknown-placeholder"] = "true";
      await run();
      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setOutput).not.toHaveBeenCalled();
    });
  });

  describe("errors", () => {
    test.each([
      { name: "dist-tag", tags: '"{{dist-tag}}"' },
      { name: "alias", tags: '"{{distTag}}"' },
      { name: "length modifier", tags: '"{{dist_tag:3}}"' },
    ])("{{dist-tag}} in a rule is rejected with a migration message ($name)", async ({ tags }) => {
      const config = writeConfig("dist.yml", `rules:\n  - match: { name: main }\n    tags: [${tags}]\n`);
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });

      await run();

      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setFailed.mock.calls[0][0]).toContain("separate item of 'tags'");
      expect(core.setOutput).not.toHaveBeenCalled();
      expect(core.summary.write).not.toHaveBeenCalled();
    });

    test("{{dist-tag}} in the default-template of the file is rejected even if a rule matches", async () => {
      const config = writeConfig(
        "dist-file-default.yml",
        'rules:\n  - match: { name: main }\n    tags: ["picked"]\ndefault-template: "{{ref-name}}-{{dist-tag}}"\n',
      );
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });

      await run();

      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setFailed.mock.calls[0][0]).toContain("default-template");
      expect(core.setOutput).not.toHaveBeenCalled();
    });

    test("the default-template input of the workflow is checked only when it is used as the fallback", async () => {
      const config = writeConfig("dist-input.yml", 'rules:\n  - match: { name: main }\n    tags: ["picked"]\n');
      Object.assign(inputs, { "configuration-path": config, "default-template": "{{ref-name}}, {{dist-tag}}" });

      inputs.ref = "refs/heads/main";
      await run();
      expect(core.setFailed).not.toHaveBeenCalled();
      expect(outputOf("result")).toBe("picked");

      jest.clearAllMocks();
      inputs.ref = "refs/heads/other";
      await run();
      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setFailed.mock.calls[0][0]).toContain("default-template");
      expect(core.setOutput).not.toHaveBeenCalled();
    });

    test.each([
      { name: "rules with branches-template", yaml: 'rules:\n  - match: { name: main }\n    tags: ["a"]\nbranches-template:\n  - main: "b"\n', message: "cannot be combined" },
      { name: "rules with distribution-tag", yaml: 'rules:\n  - match: { name: main }\n    tags: ["a"]\ndistribution-tag:\n  - main: "b"\n', message: "cannot be combined" },
      { name: "an empty match", yaml: 'rules:\n  - match: {}\n    tags: ["a"]\n', message: "is invalid" },
      { name: "an empty tags list", yaml: 'rules:\n  - match: { name: main }\n    tags: []\n', message: "is invalid" },
      { name: "a tag with a comma", yaml: 'rules:\n  - match: { name: main }\n    tags: ["a,b"]\n', message: "is invalid" },
      { name: "an unknown match key", yaml: 'rules:\n  - match: { branch: main }\n    tags: ["a"]\n', message: "is invalid" },
      { name: "a wrong match type", yaml: 'rules:\n  - match: { type: commit }\n    tags: ["a"]\n', message: "is invalid" },
      { name: "a string instead of an array", yaml: 'rules:\n  - match: { name: main }\n    tags: "a, b"\n', message: "is invalid" },
    ])("an invalid configuration fails once without outputs: $name", async ({ yaml, message }) => {
      const config = writeConfig("invalid.yml", yaml);
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config, "show-report": "true" });

      await run();

      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setFailed.mock.calls[0][0]).toContain(message);
      expect(core.setOutput).not.toHaveBeenCalled();
      expect(core.summary.write).not.toHaveBeenCalled();
    });

    test("a dot is allowed in match.name", async () => {
      const config = writeConfig("dot.yml", 'rules:\n  - match: { name: "v1.2.*" }\n    tags: ["matched"]\n');
      Object.assign(inputs, { ref: "refs/tags/v1.2.3", "configuration-path": config });

      await run();

      expect(outputOf("result")).toBe("matched");
    });

    test("match.name accepts any character of a valid Git ref name, such as build metadata", async () => {
      const config = writeConfig(
        "plus.yml",
        'rules:\n  - match: { type: tag, name: "v1.2.3+build.1" }\n    tags: ["exact"]\n  - match: { type: tag, name: "r@1#2" }\n    tags: ["other"]\n',
      );
      Object.assign(inputs, { "configuration-path": config });

      inputs.ref = "refs/tags/v1.2.3+build.1";
      await run();
      expect(outputOf("result")).toBe("exact");

      jest.clearAllMocks();
      inputs.ref = "refs/tags/r@1#2";
      await run();
      expect(outputOf("result")).toBe("other");

      // '+' is literal, not a regular expression quantifier
      jest.clearAllMocks();
      inputs.ref = "refs/tags/v1.2.33build.1";
      await run();
      expect(outputOf("result")).not.toBe("exact");
    });

    test.each([
      { name: "a space", value: "feature x" },
      { name: "a colon", value: "a:b" },
      { name: "a backslash", value: "a\\\\b" },
      { name: "a control character", value: "a\\u007fb" },
      { name: "a tab", value: "a\\tb" },
    ])("match.name rejects characters that a Git ref name cannot contain ($name)", async ({ value }) => {
      const config = writeConfig("bad-name.yml", `rules:\n  - match: { name: "${value}" }\n    tags: ["a"]\n`);
      Object.assign(inputs, { ref: "refs/heads/main", "configuration-path": config });

      await run();

      expect(core.setFailed).toHaveBeenCalledTimes(1);
      expect(core.setFailed.mock.calls[0][0]).toContain("is invalid");
    });
  });
});
