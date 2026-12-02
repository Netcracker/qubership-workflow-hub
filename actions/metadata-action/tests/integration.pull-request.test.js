import { beforeEach, describe, expect, jest, test } from "@jest/globals";

// ConfigLoader is mocked with a fixed config; the real RefNormalizer is used on purpose.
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
    eventName: "pull_request",
    ref: "refs/pull/7/merge",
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
const github = await import("@actions/github");
const { default: log } = await import("@qubership/action-logger");
const { default: ConfigLoader } = await import("../src/loader.js");
const { default: run } = await import("../src/run.js");

const CONFIG = {
  "branches-template": [{ "feature/*": "{{ref-name}}-custom" }],
  "distribution-tag": [{ "feature/*": "dev" }],
};

function outputOf(key) {
  const call = core.setOutput.mock.calls.find(([name]) => name === key);
  return call ? call[1] : undefined;
}

describe("pull_request refs (real RefNormalizer)", () => {
  let inputs;

  beforeEach(() => {
    jest.clearAllMocks();
    inputs = { ref: "", "short-sha": "7", "show-report": "false", debug: "false", "merge-tags": "false" };
    core.getInput.mockImplementation((name) => inputs[name]);
    github.context.eventName = "pull_request";
    github.context.payload = { pull_request: { head: { ref: "feature/login" } } };
    ConfigLoader.mockImplementation(() => ({ load: jest.fn().mockReturnValue(CONFIG) }));
  });

  test("the head ref is classified as a branch without a detection warning", async () => {
    await run();

    expect(outputOf("ref-type")).toBe("branch");
    expect(outputOf("ref-name")).toBe("feature-login");
    expect(outputOf("result")).toBe("feature-login-custom");
    expect(outputOf("dist-tag")).toBe("dev");
    expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining("Can't detect type ref"));
    expect(log.info).toHaveBeenCalledWith("Ref: refs/heads/feature/login");
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  test("{{type}} and {{isBranch}} are available for a pull request", async () => {
    ConfigLoader.mockImplementation(() => ({
      load: jest.fn().mockReturnValue({ "default-template": "{{type}}-{{isBranch}}-{{isTag}}" }),
    }));

    await run();

    expect(outputOf("result")).toBe("branch-true-false");
  });

  test("an explicit ref input has priority and may point to a tag", async () => {
    inputs.ref = "refs/tags/v1.2.3";

    await run();

    expect(outputOf("ref-type")).toBe("tag");
    expect(outputOf("ref-name")).toBe("v1.2.3");
  });

  test("a missing head ref fails once and never builds refs/heads/undefined", async () => {
    github.context.payload = { pull_request: { head: {} } };

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    expect(core.setFailed.mock.calls[0][0]).toContain("Ref is undefined");
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining("undefined"));
  });

  test("a branch named like a full ref is still classified as a branch", async () => {
    github.context.payload = { pull_request: { head: { ref: "refs/tags/v1.2.3" } } };

    await run();

    expect(outputOf("ref-type")).toBe("branch");
    expect(outputOf("ref-name")).toBe("refs-tags-v1.2.3");
  });

  test("other events keep using github.context.ref", async () => {
    github.context.eventName = "push";
    github.context.ref = "refs/heads/main";

    await run();

    expect(outputOf("ref-type")).toBe("branch");
    expect(outputOf("ref-name")).toBe("main");
  });
});
