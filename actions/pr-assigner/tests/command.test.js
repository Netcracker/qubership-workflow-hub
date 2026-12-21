import { Buffer } from "node:buffer";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockExecFileSync = jest.fn();
const mockExecSync = jest.fn();

jest.unstable_mockModule("node:child_process", () => ({
  execFileSync: mockExecFileSync,
  execSync: mockExecSync,
}));

const { default: GhCommand } = await import("../src/command.js");

const OPTIONS = { timeout: 60000, killSignal: "SIGKILL" };
const json = value => Buffer.from(JSON.stringify(value));

describe("GhCommand", () => {
  let cmd;

  beforeEach(() => {
    jest.clearAllMocks();
    mockExecFileSync.mockReset();
    cmd = new GhCommand();
  });

  describe("the timeout", () => {
    test("every call has the default timeout of 60 s and a kill signal", () => {
      mockExecFileSync.mockReturnValue(json({}));
      cmd.getStateCommand(1);
      cmd.addAssigneesCommand(1, ["a"]);
      cmd.addReviewersCommand(1, ["a"]);
      for (const call of mockExecFileSync.mock.calls) expect(call[2]).toEqual(OPTIONS);
    });

    test("the timeout is the given number of milliseconds", () => {
      mockExecFileSync.mockReturnValue(json({}));
      new GhCommand({ timeoutMs: 5000 }).getStateCommand(1);
      expect(mockExecFileSync.mock.calls[0][2]).toEqual({ timeout: 5000, killSignal: "SIGKILL" });
    });

    test("the error of a killed call is passed on as it is", () => {
      const error = Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT", signal: "SIGKILL" });
      mockExecFileSync.mockImplementation(() => { throw error; });
      expect(() => cmd.getStateCommand(1)).toThrow(error);
      expect(() => cmd.addAssigneesCommand(1, ["a"])).toThrow(error);
    });
  });

  describe("getStateCommand", () => {
    test("reads the assignees and the review requests in one call", () => {
      mockExecFileSync.mockReturnValue(json({
        assignees: [{ login: "alice" }, { login: "bob" }],
        reviewRequests: [{ __typename: "User", login: "carol" }, { __typename: "Team", name: "Team", slug: "team" }, { __typename: "Bot", login: "copilot" }],
      }));
      expect(cmd.getStateCommand(42)).toEqual({
        assignees: ["alice", "bob"], reviewRequests: 3, requested: ["carol", "team", "copilot"], reviewed: [],
      });
      expect(mockExecFileSync).toHaveBeenCalledTimes(1);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "view", "42", "--json", "assignees,reviewRequests"], OPTIONS);
    });

    test("with reviews it also asks for them and returns their authors", () => {
      mockExecFileSync.mockReturnValue(json({
        assignees: [], reviewRequests: [],
        reviews: [{ author: { login: "alice" }, state: "APPROVED" }, { author: null, state: "COMMENTED" }],
      }));
      expect(cmd.getStateCommand(1, { withReviews: true }).reviewed).toEqual(["alice"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "view", "1", "--json", "assignees,reviewRequests,reviews"], OPTIONS);
    });

    test("reviews are not asked for and not read by default", () => {
      mockExecFileSync.mockReturnValue(json({ assignees: [], reviewRequests: [], reviews: "garbage" }));
      expect(cmd.getStateCommand(1).reviewed).toEqual([]);
    });

    test("empty lists and missing keys", () => {
      mockExecFileSync.mockReturnValue(Buffer.from("{}"));
      expect(cmd.getStateCommand(1)).toEqual({ assignees: [], reviewRequests: 0, requested: [], reviewed: [] });
    });

    test("output that is not JSON throws", () => {
      mockExecFileSync.mockReturnValue(Buffer.from("not json"));
      expect(() => cmd.getStateCommand(1)).toThrow(SyntaxError);
    });

    test.each([
      ["a payload that is not an object", "[]"],
      ["null", "null"],
      ["assignees that is a string", '{"assignees":"alice"}'],
      ["an assignee without a login", '{"assignees":[{"name":"a"}]}'],
      ["an assignee that is a string", '{"assignees":["alice"]}'],
      ["reviewRequests that is a number", '{"reviewRequests":3}'],
      ["a request with neither login nor slug", '{"reviewRequests":[{"name":"x"}]}'],
    ])("%s: Unexpected response of gh pr view", (_name, output) => {
      mockExecFileSync.mockReturnValue(Buffer.from(output));
      expect(() => cmd.getStateCommand(1)).toThrow("Unexpected response of gh pr view");
    });

    test.each([
      ["reviews that is a string", '{"reviews":"x"}'],
      ["a review whose author has no login", '{"reviews":[{"author":{}}]}'],
      ["a review that is a string", '{"reviews":["x"]}'],
    ])("with reviews, %s: Unexpected response of gh pr view", (_name, output) => {
      mockExecFileSync.mockReturnValue(Buffer.from(output));
      expect(() => cmd.getStateCommand(1, { withReviews: true })).toThrow("Unexpected response of gh pr view");
    });

    test.each([[0], [-3], [1.5], [NaN], [undefined], [null], ["abc"], ["$(id)"], ["1; id"]])("rejects the pull request number %p without running gh", value => {
      expect(() => cmd.getStateCommand(value)).toThrow("positive integer");
      expect(mockExecFileSync).not.toHaveBeenCalled();
    });
  });

  describe("addAssigneesCommand", () => {
    test("passes every login as its own --add-assignee argument", () => {
      mockExecFileSync.mockReturnValue(undefined);
      cmd.addAssigneesCommand(10, ["alice", "bob"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "edit", "10", "--add-assignee=alice", "--add-assignee=bob"], OPTIONS);
    });

    test("accepts a numeric string as the pull request number", () => {
      cmd.addAssigneesCommand("7", ["charlie"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "edit", "7", "--add-assignee=charlie"], OPTIONS);
    });

    test("never starts a shell, so shell metacharacters stay one argument", () => {
      cmd.addAssigneesCommand(1, ["a; rm -rf /", "$(id)"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "edit", "1", "--add-assignee=a; rm -rf /", "--add-assignee=$(id)"], OPTIONS);
      expect(mockExecSync).not.toHaveBeenCalled();
    });
  });

  describe("addReviewersCommand", () => {
    test("passes every login as its own --add-reviewer argument, no shell", () => {
      cmd.addReviewersCommand(10, ["alice", "@copilot"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "edit", "10", "--add-reviewer=alice", "--add-reviewer=@copilot"], OPTIONS);
      expect(mockExecSync).not.toHaveBeenCalled();
    });

    test("rejects a bad pull request number without running gh", () => {
      expect(() => cmd.addReviewersCommand(0, ["a"])).toThrow("positive integer");
      expect(mockExecFileSync).not.toHaveBeenCalled();
    });
  });
});
