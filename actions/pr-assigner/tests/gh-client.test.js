import { describe, expect, jest, test } from "@jest/globals";
import { GhClient } from "../src/gh-client.js";

const err = (message) => new Error(message);
const temp = () => err("HTTP 502: Bad Gateway (https://api.github.com/graphql)");
const state = { assignees: [], reviewRequests: 0 };

function make(reads = []) {
  const sleeps = [];
  const warnings = [];
  const command = {
    getStateCommand: jest.fn(() => {
      const next = reads.length > 0 ? reads.shift() : state;
      if (next instanceof Error) throw next;
      return next;
    }),
    addAssigneesCommand: jest.fn(),
    addReviewersCommand: jest.fn(),
  };
  const gh = new GhClient({ command, sleep: async ms => { sleeps.push(ms); }, warn: text => warnings.push(text) });
  return { gh, command, sleeps, warnings };
}

describe("GhClient.readState", () => {
  test("a read that works is one call, with no pause", async () => {
    const { gh, command, sleeps } = make();
    expect(await gh.readState(42)).toBe(state);
    expect(command.getStateCommand).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  test("a temporary error is repeated twice, with pauses of 1 s and 2 s", async () => {
    const { gh, command, sleeps, warnings } = make([temp(), temp(), state]);
    expect(await gh.readState(1)).toBe(state);
    expect(command.getStateCommand).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1000, 2000]);
    expect(warnings).toHaveLength(2);
  });

  test("the error is thrown after the third attempt", async () => {
    const { gh, command } = make([temp(), temp(), temp(), state]);
    await expect(gh.readState(1)).rejects.toThrow("HTTP 502");
    expect(command.getStateCommand).toHaveBeenCalledTimes(3);
  });

  test("a timeout of the process is temporary", async () => {
    const timeout = Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT" });
    const { gh, command } = make([timeout, state]);
    await gh.readState(1);
    expect(command.getStateCommand).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["a not found error", err("HTTP 404: Not Found")],
    ["an authorization error", err("HTTP 401: Bad credentials")],
    ["an unknown error", err("something odd")],
    ["a wrong structure", err("Unexpected response of gh pr view")],
    ["gh missing", Object.assign(new Error("spawnSync gh ENOENT"), { code: "ENOENT" })],
    ["a rate limit with a long wait", err("HTTP 429\nRetry-After: 60")],
  ])("%s is not repeated", async (_name, error) => {
    const { gh, command, sleeps } = make([error]);
    await expect(gh.readState(1)).rejects.toThrow();
    expect(command.getStateCommand).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  test("the warning holds no token and only the first line", async () => {
    const { gh, warnings } = make([err("HTTP 502 ghp_abcdefghijklmnopqrstuvwxyz0123456789\nBearer verysecrettoken"), state]);
    await gh.readState(1);
    expect(warnings.join("\n")).not.toMatch(/ghp_|verysecrettoken/);
  });
});

describe("GhClient writes", () => {
  test("are passed on once and never repeated", () => {
    const { gh, command } = make();
    command.addAssigneesCommand.mockImplementation(() => { throw temp(); });
    expect(() => gh.addAssigneesCommand(1, ["a"])).toThrow("HTTP 502");
    expect(command.addAssigneesCommand).toHaveBeenCalledTimes(1);
    gh.addReviewersCommand(1, ["a"]);
    expect(command.addReviewersCommand).toHaveBeenCalledWith(1, ["a"]);
  });

  test("describe removes tokens", () => {
    const { gh } = make();
    expect(gh.describe(err("bad ghp_abcdefghijklmnopqrstuvwxyz0123456789"))).toBe("bad ***");
  });
});
