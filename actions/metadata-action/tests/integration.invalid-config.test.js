import { afterAll, beforeAll, beforeEach, describe, expect, jest, test } from "@jest/globals";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Real ConfigLoader, RefNormalizer and Report are used on purpose:
// only the GitHub-facing modules are mocked.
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
const { default: run } = await import("../src/index.js");

describe("missing ref (real RefNormalizer)", () => {
  const originalRef = github.context.ref;

  beforeEach(() => {
    jest.clearAllMocks();
    github.context.ref = "";
    core.getInput.mockImplementation((name) => ({ ref: "", "short-sha": "7", "show-report": "true" })[name]);
  });

  afterAll(() => {
    github.context.ref = originalRef;
  });

  test("fails once in run() before the normalizer, with no outputs and no summary", async () => {
    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    expect(core.setFailed.mock.calls[0][0]).toContain("Ref is undefined");
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.summary.write).not.toHaveBeenCalled();
  });
});

describe("invalid configuration file (real ConfigLoader)", () => {
  let tmpDir;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "metadata-action-config-"));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function useConfigPath(configPath) {
    core.getInput.mockImplementation((name) => {
      const map = {
        ref: "refs/heads/main",
        "configuration-path": configPath,
        "short-sha": "7",
        "dry-run": "false",
        "show-report": "true",
        debug: "false",
        "extra-tags": "",
        "merge-tags": "false",
      };
      return map[name];
    });
  }

  function writeConfig(name, content) {
    const file = path.join(tmpDir, name);
    fs.writeFileSync(file, content, "utf8");
    return file;
  }

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test("missing file is valid: defaults are used and outputs are set", async () => {
    useConfigPath(path.join(tmpDir, "does-not-exist.yml"));

    await run();

    expect(core.setFailed).not.toHaveBeenCalled();
    expect(core.setOutput).toHaveBeenCalledWith("dist-tag", "latest");
    expect(core.setOutput.mock.calls.some(([key]) => key === "result")).toBe(true);
    expect(core.summary.write).toHaveBeenCalledTimes(1);
  });

  test("broken YAML fails once, sets no outputs and writes no summary", async () => {
    const file = writeConfig("broken.yml", "branches-template: [unclosed\n  - : :");
    useConfigPath(file);

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    const message = core.setFailed.mock.calls[0][0];
    expect(message).toContain(file);
    expect(message).toContain("Error parsing YAML");
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.summary.write).not.toHaveBeenCalled();
  });

  test("schema violation fails once, sets no outputs and writes no summary", async () => {
    const file = writeConfig("schema-violation.yml", 'branches-template: "not-a-list"\n');
    useConfigPath(file);

    await run();

    expect(core.setFailed).toHaveBeenCalledTimes(1);
    const message = core.setFailed.mock.calls[0][0];
    expect(message).toContain(file);
    expect(message).toContain("is invalid");
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.summary.write).not.toHaveBeenCalled();
  });
});
