import { Buffer } from "node:buffer";
import { beforeEach, describe, expect, jest, test } from "@jest/globals";

const mockExecFileSync = jest.fn();
const mockExecSync = jest.fn();

jest.unstable_mockModule("node:child_process", () => ({
  execFileSync: mockExecFileSync,
  execSync: mockExecSync,
}));

const { default: GhCommand } = await import("../src/command.js");

describe("GhCommand", () => {
  let cmd;

  beforeEach(() => {
    jest.clearAllMocks();
    cmd = new GhCommand();
  });

  describe("getAssigneesCommand", () => {
    test("returns trimmed string of current assignees", () => {
      mockExecFileSync.mockReturnValue(Buffer.from("  user1 user2  \n"));
      const result = cmd.getAssigneesCommand(42);
      expect(result).toBe("user1 user2");
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", [
        "pr", "view", "42", "--json", "assignees", "--jq", '.assignees | map(.login) | join(" ")',
      ]);
    });

    test("returns empty string when no assignees", () => {
      mockExecFileSync.mockReturnValue(Buffer.from(""));
      expect(cmd.getAssigneesCommand(1)).toBe("");
    });

    test.each([["1; id"], ["$(id)"], [0], [-3], [1.5], [NaN], [undefined], [null], ["abc"]])(
      "rejects the pull request number %p without running gh",
      value => {
        expect(() => cmd.getAssigneesCommand(value)).toThrow("positive integer");
        expect(mockExecFileSync).not.toHaveBeenCalled();
      }
    );
  });

  describe("addAssigneesCommand", () => {
    test("passes every login as its own --add-assignee argument", () => {
      mockExecFileSync.mockReturnValue(undefined);
      cmd.addAssigneesCommand(10, ["alice", "bob"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", [
        "pr", "edit", "10", "--add-assignee=alice", "--add-assignee=bob",
      ]);
    });

    test("accepts a numeric string as the pull request number", () => {
      cmd.addAssigneesCommand("7", ["charlie"]);
      expect(mockExecFileSync).toHaveBeenCalledWith("gh", ["pr", "edit", "7", "--add-assignee=charlie"]);
    });

    test("never starts a shell, so shell metacharacters stay one argument", () => {
      const payload = "bob; echo injected && $(id) `id` | cat";
      cmd.addAssigneesCommand(3, [payload]);
      expect(mockExecSync).not.toHaveBeenCalled();
      const [file, args] = mockExecFileSync.mock.calls[0];
      expect(file).toBe("gh");
      expect(args).toEqual(["pr", "edit", "3", `--add-assignee=${payload}`]);
    });

    test("keeps a login that starts with a dash as a value, not an option", () => {
      cmd.addAssigneesCommand(3, ["--repo=evil/other"]);
      const args = mockExecFileSync.mock.calls[0][1];
      expect(args).toEqual(["pr", "edit", "3", "--add-assignee=--repo=evil/other"]);
      expect(args).not.toContain("--repo=evil/other");
    });

    test("rejects a non-integer pull request number without running gh", () => {
      expect(() => cmd.addAssigneesCommand("5; id", ["alice"])).toThrow("positive integer");
      expect(mockExecFileSync).not.toHaveBeenCalled();
    });
  });
});
