import { describe, expect, jest, test } from "@jest/globals";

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
  context: { eventName: "push", ref: "refs/heads/main", sha: "8c3c6b66a6af28f66b17eb5190458d04a2a62e34", payload: {} },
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
const log = (await import("@qubership/action-logger")).default;

describe("run.js module", () => {
  test("importing the module does not start the action", async () => {
    const { default: run } = await import("../src/run.js");

    expect(typeof run).toBe("function");
    expect(log.group).not.toHaveBeenCalled();
    expect(core.getInput).not.toHaveBeenCalled();
    expect(core.setOutput).not.toHaveBeenCalled();
    expect(core.setFailed).not.toHaveBeenCalled();
  });
});
