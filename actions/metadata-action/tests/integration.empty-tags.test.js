import { beforeEach, describe, expect, jest, test } from "@jest/globals";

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
jest.unstable_mockModule("../src/loader.js", () => ({
  default: jest.fn(),
}));

const core = await import("@actions/core");
const { default: log } = await import("@qubership/action-logger");
const { default: ConfigLoader } = await import("../src/loader.js");
const { default: run } = await import("../src/run.js");

function resultOutput() {
  const call = core.setOutput.mock.calls.find(([name]) => name === "result");
  return call ? call[1] : undefined;
}

describe("empty tags, placeholders and short-sha warning", () => {
  let inputs;

  beforeEach(() => {
    jest.clearAllMocks();
    inputs = {
      ref: "refs/heads/main",
      "short-sha": "7",
      "dry-run": "false",
      "show-report": "false",
      debug: "false",
      "extra-tags": "",
      "merge-tags": "true",
    };
    core.getInput.mockImplementation((name) => inputs[name]);
    ConfigLoader.mockImplementation(() => ({ load: jest.fn().mockReturnValue(null) }));
  });

  function useTemplate(template) {
    ConfigLoader.mockImplementation(() => ({
      load: jest.fn().mockReturnValue({ "default-template": template, "default-tag": "latest" }),
    }));
  }

  test("drops empty rendered and extra tags", async () => {
    useTemplate("---, hello");
    inputs["extra-tags"] = "___";

    await run();

    expect(resultOutput()).toBe("hello");
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  test("all rendered tags filtered out: extra tag is the only item", async () => {
    useTemplate("---");
    inputs["extra-tags"] = "hello";

    await run();

    expect(resultOutput()).toBe("hello");
  });

  test("both lists empty gives an empty result", async () => {
    useTemplate("---");
    inputs["extra-tags"] = "___";

    await run();

    expect(resultOutput()).toBe("");
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  test("extra tags are not added when merge-tags is false", async () => {
    useTemplate("---, hello");
    inputs["extra-tags"] = "beta";
    inputs["merge-tags"] = "false";

    await run();

    expect(resultOutput()).toBe("hello");
  });

  test("prototype members are kept as unknown placeholders", async () => {
    useTemplate("{{constructor}}-{{ref-name}}");

    await run();

    expect(resultOutput()).toBe("{{constructor}}-main");
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("constructor"));
  });

  test("unknown placeholder at the end keeps its closing braces by default", async () => {
    useTemplate("{{missing}}");

    await run();

    expect(resultOutput()).toBe("{{missing}}");
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Unknown template placeholders"));
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  test("unknown placeholder at the end of a multi-tag template keeps its braces, ordinary text is stripped", async () => {
    useTemplate("{{ref-name}}-{{missing}}, hello}}");

    await run();

    expect(resultOutput()).toBe("main-{{missing}}, hello");
  });

  test("tag-max-length stays a hard limit for a kept placeholder", async () => {
    useTemplate("main-{{missing}}");
    inputs["tag-max-length"] = "10";

    await run();

    expect(resultOutput()).toBe("main-{{mis");
  });

  test("a kept placeholder that ends exactly at tag-max-length keeps its braces", async () => {
    useTemplate("main-{{missing}}-extra");
    inputs["tag-max-length"] = String("main-{{missing}}".length);

    await run();

    expect(resultOutput()).toBe("main-{{missing}}");
  });

  test("failure is reported once through setFailed without an extra error annotation", async () => {
    useTemplate("{{missing}}");
    inputs["fail-on-unknown-placeholder"] = "true";

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    expect(log.error).not.toHaveBeenCalled();
  });

  test("strict mode fails once with all unknown placeholders and writes no outputs or summary", async () => {
    useTemplate("{{ref-name}}-{{missing}}, {{other}}");
    inputs["fail-on-unknown-placeholder"] = "true";
    inputs["show-report"] = "true";

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    const message = core.setFailed.mock.calls[0][0];
    expect(message).toContain("missing");
    expect(message).toContain("other");
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.summary.write).not.toHaveBeenCalled();
  });

  test("strict mode detects an unknown placeholder that truncation would remove", async () => {
    useTemplate("main-{{missing}}");
    inputs["fail-on-unknown-placeholder"] = "true";
    inputs["tag-max-length"] = "6";

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    expect(core.setOutput).not.toHaveBeenCalled();
  });

  test("strict mode does not fail when all placeholders are known", async () => {
    useTemplate("{{ref-name}}-{{short-sha}}");
    inputs["fail-on-unknown-placeholder"] = "true";

    await run();

    expect(core.setFailed).not.toHaveBeenCalled();
    expect(resultOutput()).toBe("main-8c3c6b6");
  });

  test.each(["True", "YES", "1", "on"])("boolean inputs accept %p like 'true' (report and extra-tags)", async (value) => {
    useTemplate("{{ref-name}}");
    inputs["show-report"] = value;
    inputs["merge-tags"] = value;
    inputs["extra-tags"] = "beta";

    await run();

    expect(resultOutput()).toBe("main, beta");
    expect(core.summary.write).toHaveBeenCalledTimes(1);
  });

  test("an unknown boolean value keeps an input off", async () => {
    useTemplate("{{ref-name}}");
    inputs["show-report"] = "enabled";
    inputs["merge-tags"] = "enabled";
    inputs["extra-tags"] = "beta";

    await run();

    expect(resultOutput()).toBe("main");
    expect(core.summary.write).not.toHaveBeenCalled();
  });

  test("invalid short-sha warning contains the original input and falls back to 7", async () => {
    inputs["short-sha"] = "abc";

    await run();

    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Invalid short-sha value: abc"));
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("fallback to 7"));
    expect(core.setOutput).toHaveBeenCalledWith("short-sha", "8c3c6b6");
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});
