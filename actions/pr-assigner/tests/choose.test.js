import { describe, expect, jest, test } from "@jest/globals";
import { chooseUsers, skipReason } from "../src/choose.js";

const src = (entries, extra = {}) => ({ name: "configuration file", label: "configuration file: x", entries, ghValues: true, ...extra });
const choose = (entries, options = {}) =>
  chooseUsers({ source: src(entries, options.source), author: "author", selfAssign: false, inputCount: undefined, needReviewers: false, ...options.args });
const levels = result => result.logs.map(([level]) => level);

describe("skipReason", () => {
  test.each([["org/team", "a team, not a user"], ["a@b.c", "an e-mail address"], ["alice", null], ["@me", null], ["@copilot", null]])("%p", (user, reason) => {
    expect(skipReason(user)).toBe(reason);
  });
});

describe("chooseUsers", () => {
  test("normalizes, drops duplicates and keeps the order with a random source of 0.99 (no swaps)", () => {
    const result = choose(["alice, @bob", "ALICE", "carol"], { args: { inputCount: 5, random: () => 0.99 } });
    expect(result.assignees).toEqual(["alice", "bob", "carol"]);
    expect(result.candidates).toEqual(["alice", "bob", "carol"]);
  });

  test("the draw uses the given random source, not Math.random", () => {
    const spy = jest.spyOn(Math, "random");
    const result = choose(["alice", "bob", "carol"], { args: { inputCount: 3, random: () => 0 } });
    expect(result.assignees).toEqual(["bob", "carol", "alice"]);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test("Math.random is the default source", () => {
    const spy = jest.spyOn(Math, "random").mockReturnValue(0);
    expect(choose(["alice", "bob", "carol"], { args: { inputCount: 3 } }).assignees).toEqual(["bob", "carol", "alice"]);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  test("count: the input wins over the source, the source over 1", () => {
    expect(choose(["a", "b", "c"], { args: { inputCount: 2, random: () => 0.99 }, source: { count: 3 } }).assignees).toHaveLength(2);
    expect(choose(["a", "b", "c"], { args: { random: () => 0.99 }, source: { count: 3 } }).assignees).toHaveLength(3);
    expect(choose(["a", "b", "c"], { args: { random: () => 0.99 } }).assignees).toHaveLength(1);
  });

  test("warns when fewer users are available than requested", () => {
    const result = choose(["alice"], { args: { inputCount: 3 } });
    expect(result.logs).toContainEqual(["warn", "⚠️ Requested 3 assignees, but only 1 available. Using 1."]);
  });

  test("skipped entries come with their reasons, and a warning", () => {
    const result = choose(["alice", "org/team", "a@b.c", '"x"']);
    expect(result.skippedEntries).toEqual([
      { value: '"x"', reason: "contains a double quote" },
      { value: "org/team", reason: "a team, not a user" },
      { value: "a@b.c", reason: "an e-mail address" },
    ]);
    expect(result.logs.find(([level]) => level === "warn")[1]).toContain("Skipped entries");
    expect(result.assignees).toEqual(["alice"]);
  });

  test("@me and @copilot keep their @ for the input and the configuration, not for CODEOWNERS", () => {
    expect(choose(["@me", "@copilot"], { args: { inputCount: 2, random: () => 0.99 } }).assignees).toEqual(["@me", "@copilot"]);
    expect(choose(["@me"], { source: { ghValues: false } }).assignees).toEqual(["me"]);
  });

  test("fails with the usual summary and message", () => {
    expect(choose([" ", ""]).failure).toEqual({ summary: "failed: no assignees in the source", message: "No assignees found in the configuration file." });
    expect(choose(["org/team"]).failure).toEqual({ summary: "failed: every entry was skipped", message: "No assignees left in the configuration file: every entry was skipped." });
  });

  test("an unknown author fails after the entries are checked", () => {
    expect(choose(["alice"], { args: { author: undefined } }).failure).toEqual({
      summary: "failed: the author of the pull request is unknown",
      message: "Can't read the author of the pull request.",
    });
  });

  test("self-assign false excludes the author; as the only candidate nobody is chosen", () => {
    const result = choose(["alice", "Author"]);
    expect(result.excluded).toBe("author");
    expect(result.assignees).toEqual(["alice"]);
    expect(result.candidates).toEqual(["alice"]);
    const only = choose(["Author"]);
    expect(only.nobody).toBe(true);
    expect(only.candidates).toEqual([]);
  });

  test("self-assign true takes the author alone", () => {
    const result = choose(["alice", "Author"], { args: { selfAssign: true } });
    expect(result.assignees).toEqual(["Author"]);
    expect(result.candidates).toEqual(["Author"]);
    expect(result.excluded).toBe("");
  });

  test("the reviewers: the same users, never the author or @me", () => {
    const result = choose(["alice", "@me", "@copilot"], { args: { needReviewers: true, inputCount: 3, random: () => 0.99 } });
    expect(result.reviewers).toEqual(["alice", "@copilot"]);
    expect(choose(["alice"], { args: { needReviewers: false } }).reviewers).toEqual([]);
  });

  test("the author alone gives no reviewers and a note", () => {
    const result = choose(["Author"], { args: { selfAssign: true, needReviewers: true } });
    expect(result.reviewers).toEqual([]);
    expect(result.logs.some(([level, text]) => level === "info" && text.includes("cannot review"))).toBe(true);
  });

  test("the log lines come in the order of the original action", () => {
    const result = choose(["alice", "org/team"], { args: { inputCount: 2 } });
    expect(levels(result)).toEqual(["dim", "dim", "dim", "warn", "dim", "warn", "dim"]);
    expect(result.logs[0][1]).toBe("Count for shuffle: 2");
    expect(result.logs.at(-1)[1]).toBe("Final assignees to assign: alice");
  });

  test("has no side effects on the source", () => {
    const entries = ["alice, bob", "carol"];
    choose(entries, { args: { inputCount: 3, random: () => 0 } });
    expect(entries).toEqual(["alice, bob", "carol"]);
  });
});
