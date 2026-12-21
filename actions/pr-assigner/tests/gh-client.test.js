import { describe, expect, jest, test } from "@jest/globals";
import { GhClient } from "../src/gh-client.js";

const err = (message, props = {}) => Object.assign(new Error(message), props);
const temp = () => err("HTTP 502: Bad Gateway (https://api.github.com/graphql)");
const state = { assignees: [], reviewRequests: 0, requested: [], reviewed: [] };

function make({ retries = 0, reads = [] } = {}) {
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
  const gh = new GhClient({ command, retries, sleep: async ms => { sleeps.push(ms); }, warn: text => warnings.push(text) });
  return { gh, command, sleeps, warnings };
}

describe("GhClient.readState", () => {
  test("a read that works is one call, with no pause", async () => {
    const { gh, command, sleeps } = make();
    expect(await gh.readState(42)).toBe(state);
    expect(command.getStateCommand).toHaveBeenCalledTimes(1);
    expect(command.getStateCommand).toHaveBeenCalledWith(42);
    expect(sleeps).toEqual([]);
  });

  test("withReviews is passed on", async () => {
    const { gh, command } = make();
    await gh.readState(42, { withReviews: true });
    expect(command.getStateCommand).toHaveBeenCalledWith(42, { withReviews: true });
  });

  test("a temporary error is retried with the pauses 1 s, 2 s, 4 s", async () => {
    const { gh, command, sleeps, warnings } = make({ retries: 3, reads: [temp(), temp(), temp(), state] });
    expect(await gh.readState(1)).toBe(state);
    expect(command.getStateCommand).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([1000, 2000, 4000]);
    expect(warnings).toHaveLength(3);
    expect(warnings[0]).toContain("attempt 1 of 4");
  });

  test("the error is thrown after the last attempt", async () => {
    const { gh, command } = make({ retries: 1, reads: [temp(), temp()] });
    await expect(gh.readState(1)).rejects.toThrow("HTTP 502");
    expect(command.getStateCommand).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["a never error", err("HTTP 404: Not Found")],
    ["an unknown error", err("something odd")],
    ["a wrong structure", err("Unexpected response of gh pr view")],
    ["a rate limit with a long wait", err("HTTP 429\nRetry-After: 60")],
  ])("%s is not retried", async (_name, error) => {
    const { gh, command, sleeps } = make({ retries: 3, reads: [error] });
    await expect(gh.readState(1)).rejects.toThrow();
    expect(command.getStateCommand).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([]);
  });

  test("the retry warning holds no token and no more than the first line", async () => {
    const secret = err("HTTP 502: Bad Gateway ghp_abcdefghijklmnopqrstuvwxyz0123456789\nBearer verysecrettoken");
    const { gh, warnings } = make({ retries: 1, reads: [secret, state] });
    await gh.readState(1);
    expect(warnings.join("\n")).not.toMatch(/ghp_|verysecrettoken/);
  });
});

describe("GhClient budget", () => {
  test.each([[0, 5], [1, 14], [2, 27], [3, 44]])("maxCalls(%i) is %i", (retries, expected) => {
    expect(GhClient.maxCalls(retries)).toBe(expected);
  });

  test("calls over the limit throw", () => {
    const { gh } = make({ retries: 0 });
    for (let i = 0; i < GhClient.maxCalls(0); i++) gh.count();
    expect(() => gh.count()).toThrow("over the limit");
  });

  test("writes are counted too, and are not repeated by the client", () => {
    const { gh, command } = make();
    gh.writeAssignees(1, ["a"]);
    gh.writeReviewers(1, ["a"]);
    expect(gh.calls).toBe(2);
    expect(command.addAssigneesCommand).toHaveBeenCalledWith(1, ["a"]);
    expect(command.addReviewersCommand).toHaveBeenCalledWith(1, ["a"]);
  });
});

describe("GhClient.describe", () => {
  test("redacts, and explains a wait that is too long", () => {
    const { gh } = make();
    expect(gh.describe(err("HTTP 429\nRetry-After: 60 ghp_abcdefghijklmnopqrstuvwxyz0123456789"))).toMatch(/ask(s)? to wait 60 s.*not retried/);
    expect(gh.describe(err("HTTP 429\nRetry-After: 60 ghp_abcdefghijklmnopqrstuvwxyz0123456789"))).not.toContain("ghp_");
    expect(gh.describe(err("denied"))).toBe("denied");
  });
});
