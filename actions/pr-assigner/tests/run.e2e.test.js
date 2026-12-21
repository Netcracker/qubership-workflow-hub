import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";

// The real event file and the real stages; only core, the logger, the summary and gh are replaced.
const inputs = {};
const events = [];
const getInput = jest.fn(name => inputs[name] ?? "");
const setOutput = jest.fn((name, value) => events.push(["output", name, value]));
const log = ["info", "warn", "dim", "fail", "success"].reduce((all, level) => ({ ...all, [level]: jest.fn(text => events.push([level, text])) }), {});
const writeSummary = jest.fn(async report => { events.push(["summary", report.result]); });
const gh = {
  getStateCommand: jest.fn(() => ({ assignees: [], reviewRequests: 0 })),
  addAssigneesCommand: jest.fn(() => events.push(["gh", "assign"])),
  addReviewersCommand: jest.fn(() => events.push(["gh", "review"])),
};

jest.unstable_mockModule("@actions/core", () => ({ getInput, setOutput }));
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: log }));
jest.unstable_mockModule("../src/summary.js", () => ({ writeSummary }));
const GhCommand = jest.fn(() => gh);
jest.unstable_mockModule("../src/command.js", () => ({ default: GhCommand }));

const { run } = await import("../src/run.js");
const { GhClient } = await import("../src/gh-client.js");

let dir;
const writeEvent = payload => {
  const file = path.join(dir, "event.json");
  fs.writeFileSync(file, JSON.stringify(payload));
  process.env.GITHUB_EVENT_PATH = file;
};

const temp = () => new Error("HTTP 503: Service Unavailable (https://api.github.com/graphql)");
const empty = { assignees: [], reviewRequests: 0, requested: [], reviewed: [] };

describe("run on a real event file", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    events.length = 0;
    for (const key of Object.keys(inputs)) delete inputs[key];
    Object.assign(inputs, { assignees: "alice", shuffle: "1", "self-assign": "false", "dry-run": "false", "skip-drafts": "false", "skip-bots": "false", "request-review": "false" });
    gh.getStateCommand.mockReturnValue({ assignees: [], reviewRequests: 0 });
    gh.addAssigneesCommand.mockImplementation(() => events.push(["gh", "assign"]));
    gh.addReviewersCommand.mockImplementation(() => events.push(["gh", "review"]));
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pr-assigner-"));
  });

  afterEach(() => {
    delete process.env.GITHUB_EVENT_PATH;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("one assignment from the event file, end to end", async () => {
    writeEvent({ action: "opened", pull_request: { number: 17, draft: false, user: { login: "dave", type: "User" } } });
    await run();
    expect(gh.getStateCommand).toHaveBeenCalledWith(17);
    expect(gh.addAssigneesCommand).toHaveBeenCalledWith(17, ["alice"]);
    expect(setOutput).toHaveBeenCalledWith("assignees", "alice");
    expect(setOutput).toHaveBeenCalledWith("assigned", "true");
    expect(log.success).toHaveBeenCalledWith(expect.stringContaining("Assigned 1 user(s) to PR #17"));
    expect(log.fail).not.toHaveBeenCalled();
  });

  test("a draft is skipped from the event file without any gh call", async () => {
    writeEvent({ pull_request: { number: 3, draft: true, user: { login: "dave" } } });
    inputs["skip-drafts"] = "true";
    await run();
    expect(gh.getStateCommand).not.toHaveBeenCalled();
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining("draft"));
  });

  test("no event file: the usual message, nothing else happens", async () => {
    process.env.GITHUB_EVENT_PATH = path.join(dir, "missing.json");
    await run();
    expect(log.fail).toHaveBeenCalledWith("❗️ No pull request found in the context.");
    expect(gh.getStateCommand).not.toHaveBeenCalled();
    expect(setOutput).not.toHaveBeenCalled();
  });

  test("the assignment done, the review request failed: the outputs come before the failure, no success line", async () => {
    writeEvent({ pull_request: { number: 9, user: { login: "dave" } } });
    inputs["request-review"] = "true";
    gh.addReviewersCommand.mockImplementation(() => { events.push(["gh", "review"]); throw new Error("not a collaborator"); });
    await run();
    const names = events.map(([kind, a]) => `${kind}:${a}`);
    const outputAt = names.indexOf("output:assigned");
    const failAt = names.findIndex(entry => entry.startsWith("fail:"));
    expect(names.indexOf("gh:assign")).toBeLessThan(names.indexOf("gh:review"));
    expect(names.indexOf("gh:review")).toBeLessThan(outputAt);
    expect(outputAt).toBeLessThan(names.indexOf("summary:assigned alice, but the review request failed"));
    expect(names.indexOf("summary:assigned alice, but the review request failed")).toBeLessThan(failAt);
    expect(setOutput).toHaveBeenCalledWith("assigned", "true");
    expect(setOutput).toHaveBeenCalledWith("reviewers", "");
    expect(log.success).not.toHaveBeenCalled();
  });

  test("a dry run makes no write call", async () => {
    writeEvent({ pull_request: { number: 5, user: { login: "dave" } } });
    inputs["dry-run"] = "true";
    inputs["request-review"] = "true";
    await run();
    expect(gh.addAssigneesCommand).not.toHaveBeenCalled();
    expect(gh.addReviewersCommand).not.toHaveBeenCalled();
    expect(log.success).toHaveBeenCalledWith(expect.stringContaining("Dry run"));
  });

  describe("timeouts and retries", () => {
    let sleeps;
    beforeEach(() => {
      sleeps = [];
      writeEvent({ pull_request: { number: 11, user: { login: "dave" } } });
      gh.getStateCommand.mockReturnValue(empty);
    });
    const runFast = () => run({ sleep: async ms => { sleeps.push(ms); } });

    test("the timeout of gh is 60 s by default and the given number of seconds otherwise", async () => {
      await runFast();
      expect(GhCommand).toHaveBeenLastCalledWith({ timeoutMs: 60000 });
      inputs["gh-timeout"] = "5";
      await runFast();
      expect(GhCommand).toHaveBeenLastCalledWith({ timeoutMs: 5000 });
    });

    test("a temporary failure of the first read is retried with the pauses, then the run goes on", async () => {
      inputs.retries = "2";
      gh.getStateCommand.mockReset();
      gh.getStateCommand.mockImplementationOnce(() => { throw temp(); }).mockImplementationOnce(() => { throw temp(); }).mockReturnValue(empty);
      await runFast();
      expect(sleeps).toEqual([1000, 2000]);
      expect(gh.addAssigneesCommand).toHaveBeenCalledWith(11, ["alice"]);
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("attempt 1 of 3"));
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("a write that timed out and was applied is not written twice", async () => {
      inputs.retries = "1";
      let writes = 0;
      gh.addAssigneesCommand.mockImplementation(() => { writes += 1; throw Object.assign(new Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT" }); });
      gh.getStateCommand.mockReturnValueOnce(empty).mockReturnValueOnce({ ...empty, assignees: ["alice"] });
      await runFast();
      expect(writes).toBe(1);
      expect(log.fail).not.toHaveBeenCalled();
      expect(setOutput).toHaveBeenCalledWith("assigned", "true");
    });

    test("a write that timed out and was not applied is written again, once", async () => {
      inputs.retries = "1";
      let writes = 0;
      gh.addAssigneesCommand.mockImplementation(() => { writes += 1; if (writes === 1) throw temp(); });
      await runFast();
      expect(writes).toBe(2);
      expect(sleeps).toEqual([1000]);
      expect(log.fail).not.toHaveBeenCalled();
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("Assigned 1 user(s) to PR #11"));
    });

    test("the number of gh calls never goes over the bound, with every call failing", async () => {
      for (const retries of [0, 1, 2, 3]) {
        jest.clearAllMocks();
        inputs.retries = String(retries);
        gh.getStateCommand.mockReset();
        gh.getStateCommand.mockImplementation(() => { throw temp(); });
        await runFast();
        const calls = gh.getStateCommand.mock.calls.length + gh.addAssigneesCommand.mock.calls.length + gh.addReviewersCommand.mock.calls.length;
        expect(calls).toBeLessThanOrEqual(GhClient.maxCalls(retries));
        expect(log.fail).toHaveBeenCalled();
      }
    });
  });
});
