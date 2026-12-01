import { beforeEach, describe, expect, jest, test } from "@jest/globals";

// The config is provided directly (ConfigLoader is mocked); the real RefNormalizer is used on purpose.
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
    ref: "refs/heads/feature/login",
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
const { default: ConfigLoader } = await import("../src/loader.js");
const { default: run } = await import("../src/index.js");

const CONFIG = {
  "branches-template": [{ "feature/*": "{{ref-name}}-custom" }],
  "distribution-tag": [{ "feature/*": "dev" }],
};

function outputOf(key) {
  const call = core.setOutput.mock.calls.find(([name]) => name === key);
  return call ? call[1] : undefined;
}

describe("replace-symbol with real RefNormalizer", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ConfigLoader.mockImplementation(() => ({ load: jest.fn().mockReturnValue(CONFIG) }));
  });

  function setInputs(replaceSymbol) {
    core.getInput.mockImplementation((name) => {
      const map = {
        ref: "refs/heads/feature/login",
        "replace-symbol": replaceSymbol,
        "short-sha": "7",
        "dry-run": "false",
        "show-report": "false",
        debug: "false",
        "extra-tags": "",
        "merge-tags": "false",
      };
      return map[name];
    });
  }

  test("replace-symbol '_' selects the branch template and dist-tag", async () => {
    setInputs("_");

    await run();

    expect(outputOf("ref-name")).toBe("feature_login");
    expect(outputOf("result")).toBe("feature_login-custom");
    expect(outputOf("dist-tag")).toBe("dev");
    expect(core.setFailed).not.toHaveBeenCalled();
  });

  test("default replace-symbol '-' keeps working", async () => {
    setInputs("");

    await run();

    expect(outputOf("ref-name")).toBe("feature-login");
    expect(outputOf("result")).toBe("feature-login-custom");
    expect(outputOf("dist-tag")).toBe("dev");
  });

  test("replace-symbol '$&' is kept literally in the name and in matching", async () => {
    setInputs("$&");

    await run();

    expect(outputOf("ref-name")).toBe("feature$&login");
    expect(outputOf("result")).toBe("feature$&login-custom");
    expect(outputOf("dist-tag")).toBe("dev");
  });
});
