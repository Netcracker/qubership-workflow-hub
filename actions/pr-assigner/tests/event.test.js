import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

const readFileSync = jest.fn();
jest.unstable_mockModule("node:fs", () => ({ default: { readFileSync }, readFileSync }));

const { readPullRequest } = await import("../src/event.js");

const failWith = (code, message = "failure") => () => {
  throw Object.assign(new Error(message), { code });
};

describe("readPullRequest", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    readFileSync.mockReset();
    process.env.GITHUB_EVENT_PATH = "/tmp/event.json";
  });

  afterEach(() => { delete process.env.GITHUB_EVENT_PATH; });

  test("returns the pull request of a normal event, reading the named file", () => {
    const pullRequest = { number: 7, draft: false, user: { login: "alice", type: "User" } };
    readFileSync.mockReturnValue(JSON.stringify({ action: "opened", pull_request: pullRequest }));
    expect(readPullRequest()).toEqual(pullRequest);
    expect(readFileSync).toHaveBeenCalledWith("/tmp/event.json", "utf8");
  });

  test("no variable: no pull request, nothing is read", () => {
    delete process.env.GITHUB_EVENT_PATH;
    expect(readPullRequest()).toBeNull();
    expect(readFileSync).not.toHaveBeenCalled();
  });

  test("an empty variable: no pull request", () => {
    process.env.GITHUB_EVENT_PATH = "";
    expect(readPullRequest()).toBeNull();
  });

  test("a missing file (ENOENT) is no pull request, not a read error", () => {
    readFileSync.mockImplementation(failWith("ENOENT"));
    expect(readPullRequest()).toBeNull();
  });

  test.each(["EACCES", "EISDIR", undefined])("another read error (%p) is reported with its reason", code => {
    readFileSync.mockImplementation(failWith(code, "no access"));
    expect(() => readPullRequest()).toThrow("Can't read the event payload: no access");
  });

  test("invalid JSON is reported", () => {
    readFileSync.mockReturnValue("{ not json");
    expect(() => readPullRequest()).toThrow(/^Can't read the event payload: /);
  });

  test.each([
    ["an event without pull_request", {}],
    ["a null payload", null],
    ["an array payload", []],
    ["a string payload", "text"],
    ["a number payload", 5],
    ["a string pull_request", { pull_request: "invalid" }],
    ["a null pull_request", { pull_request: null }],
    ["an array pull_request", { pull_request: [] }],
    ["a number pull_request", { pull_request: 42 }],
  ])("%s gives no pull request", (_name, payload) => {
    readFileSync.mockReturnValue(JSON.stringify(payload));
    expect(readPullRequest()).toBeNull();
  });
});
