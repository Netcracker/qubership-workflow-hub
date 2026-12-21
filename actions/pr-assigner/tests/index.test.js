import { afterEach, beforeEach, describe, expect, jest, test } from "@jest/globals";
import path from "node:path";

const getInput = jest.fn();
const setOutput = jest.fn();
const existsSync = jest.fn();
const readFileSync = jest.fn();
const load = jest.fn();
const getState = jest.fn();
const addReviewers = jest.fn();
const addAssignees = jest.fn();
const log = { info: jest.fn(), warn: jest.fn(), dim: jest.fn(), fail: jest.fn(), success: jest.fn() };
const context = { payload: {} };
let inputs;

const writeSummary = jest.fn();
jest.unstable_mockModule("@actions/core", () => ({ getInput, setOutput }));
jest.unstable_mockModule("../src/summary.js", () => ({ writeSummary }));
const readPullRequest = jest.fn(() => context.payload?.pull_request ?? null);
jest.unstable_mockModule("../src/event.js", () => ({ readPullRequest }));
jest.unstable_mockModule("@qubership/action-logger", () => ({ default: log }));
jest.unstable_mockModule("node:fs", () => ({ default: { existsSync, readFileSync } }));
jest.unstable_mockModule("../src/loader.js", () => ({
  default: jest.fn().mockImplementation(() => ({ load })),
}));
jest.unstable_mockModule("../src/command.js", () => ({
  default: jest.fn().mockImplementation(() => ({
    getStateCommand: getState,
    addReviewersCommand: addReviewers,
    addAssigneesCommand: addAssignees,
  })),
}));

async function executeAction() {
  const { run } = await import("../src/run.js");
  await run();
}

describe("PR assignment", () => {
  beforeEach(() => {
    jest.resetModules();
    jest.resetAllMocks();
    context.payload = { pull_request: { number: 42, user: { login: "author" } } };
    readPullRequest.mockImplementation(() => context.payload?.pull_request ?? null);
    inputs = { shuffle: "1", "self-assign": "false", "dry-run": "false", "skip-drafts": "false", "skip-bots": "false", "request-review": "false" };
    getInput.mockImplementation(name => inputs[name] || "");
    existsSync.mockImplementation(file => file === ".github/pr-assigner-config.yml");
    load.mockReturnValue({ assignees: ["alice"] });
    getState.mockReturnValue({ assignees: [], reviewRequests: 0 });
  });

  afterEach(() => jest.restoreAllMocks());

  test("assigns a user from the configuration", async () => {
    await executeAction();
    expect(load).toHaveBeenCalledWith(".github/pr-assigner-config.yml", { optional: false });
    expect(getState).toHaveBeenCalledWith(42);
    expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
    expect(log.fail).not.toHaveBeenCalled();
  });

  test.each([
    { content: "# comment\n* @alice @bob\n/src @carol", expected: ["alice", "bob"] },
    { content: "/src @dave @eve", expected: ["dave", "eve"] },
  ])("assigns users parsed from CODEOWNERS $content", async ({ content, expected }) => {
    existsSync.mockImplementation(file => file === path.join(".github", "CODEOWNERS") || file.endsWith(path.join(".github", "CODEOWNERS")));
    readFileSync.mockReturnValue(content.replaceAll("\\n", "\n"));
    inputs.shuffle = "2";

    await executeAction();

    expect(load).not.toHaveBeenCalled();
    expect(addAssignees).toHaveBeenCalledWith(42, expect.arrayContaining(expected));
    expect(addAssignees.mock.calls[0][1]).toHaveLength(expected.length);
    expect(log.fail).not.toHaveBeenCalled();
  });

  test("reports missing CODEOWNERS without attempting assignment", async () => {
    existsSync.mockReturnValue(false);
    await executeAction();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Can't find CODEOWNERS"));
    expect(addAssignees).not.toHaveBeenCalled();
  });

  test("reports missing PR context", async () => {
    context.payload = {};
    await executeAction();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No pull request"));
    expect(addAssignees).not.toHaveBeenCalled();
  });

  test("filters blank users and rejects an empty candidate list", async () => {
    load.mockReturnValue({ assignees: ["", " "] });
    await executeAction();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees"));
    expect(addAssignees).not.toHaveBeenCalled();
  });

  test("caps the requested count to available users", async () => {
    inputs.shuffle = "5";
    await executeAction();
    expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
    expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("only 1 available"));
  });

  test.each(["abc", "0", "-1", "1.5", "2abc", "11", "1e1", "0x2"])(
    "rejects shuffle %p without calling gh",
    async value => {
      inputs.shuffle = value;
      load.mockReturnValue({ assignees: ["alice", "bob"] });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining('"shuffle" must be a whole number from 1 to 10'));
      expect(getState).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
    }
  );

  test.each([["1", 1], ["10", 10]])("accepts the edge shuffle %p", async (value, expected) => {
    inputs.shuffle = value;
    load.mockReturnValue({ assignees: Array.from({ length: 12 }, (_, i) => `user${i}`) });
    await executeAction();
    expect(addAssignees.mock.calls[0][1]).toHaveLength(expected);
    expect(log.fail).not.toHaveBeenCalled();
  });

  test("treats an empty shuffle as 1", async () => {
    inputs.shuffle = "";
    load.mockReturnValue({ assignees: ["alice", "bob"] });
    await executeAction();
    expect(addAssignees.mock.calls[0][1]).toHaveLength(1);
    expect(log.fail).not.toHaveBeenCalled();
  });

  describe("precedence of shuffle and count", () => {
    const users = ["alice", "bob", "carol", "dave"];

    test.each([["1", 3, 1], ["4", 2, 4]])("input %p wins over config count %p", async (shuffle, configCount, expected) => {
      inputs.shuffle = shuffle;
      load.mockReturnValue({ assignees: users, count: configCount });
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toHaveLength(expected);
    });

    test("config count is used when the input is empty", async () => {
      inputs.shuffle = "";
      load.mockReturnValue({ assignees: users, count: 3 });
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toHaveLength(3);
    });

    test("defaults to 1 when neither the input nor the config sets it", async () => {
      inputs.shuffle = "";
      load.mockReturnValue({ assignees: users });
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toHaveLength(1);
    });

    test("input applies to CODEOWNERS too", async () => {
      inputs.shuffle = "2";
      existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      readFileSync.mockReturnValue("* @alice @bob @carol");
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toHaveLength(2);
    });
  });

  describe("configuration file location", () => {
    const NEW_PATH = ".qubership/pr-assigner-config.yml";
    const OLD_PATH = ".github/pr-assigner-config.yml";
    const codeowners = path.join(".github", "CODEOWNERS");

    test("reads the .qubership file by default, also when the old one exists", async () => {
      existsSync.mockImplementation(file => file === NEW_PATH || file === OLD_PATH);
      await executeAction();
      expect(load).toHaveBeenCalledWith(NEW_PATH, { optional: true });
      expect(log.warn).not.toHaveBeenCalled();
    });

    test("still reads the old .github file and says where the default is now", async () => {
      existsSync.mockImplementation(file => file === OLD_PATH);
      await executeAction();
      expect(load).toHaveBeenCalledWith(OLD_PATH, { optional: false });
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining(NEW_PATH));
      expect(log.warn).not.toHaveBeenCalled();
    });

    test("without any file and without the input, logs that CODEOWNERS is used, with no warning", async () => {
      existsSync.mockImplementation(file => file.endsWith(codeowners));
      readFileSync.mockReturnValue("* @alice");
      await executeAction();
      expect(load).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining("No configuration file found, using CODEOWNERS"));
      expect(log.warn).not.toHaveBeenCalled();
      expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
    });

    test("warns about a missing explicit path and uses CODEOWNERS, not a default file", async () => {
      inputs["configuration-path"] = "typo.yml";
      existsSync.mockImplementation(file => file === NEW_PATH || file.endsWith(codeowners));
      readFileSync.mockReturnValue("* @alice");
      await executeAction();
      expect(load).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("typo.yml not found"));
      expect(log.fail).not.toHaveBeenCalled();
      expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
    });

    test("an invalid .qubership file falls back to a valid old one", async () => {
      existsSync.mockImplementation(file => file === NEW_PATH || file === OLD_PATH);
      load.mockImplementation(file => (file === OLD_PATH ? { assignees: ["bob"] } : undefined));
      await executeAction();
      expect(load).toHaveBeenNthCalledWith(1, NEW_PATH, { optional: true });
      expect(load).toHaveBeenNthCalledWith(2, OLD_PATH, { optional: false });
      expect(addAssignees).toHaveBeenCalledWith(42, ["bob"]);
    });

    test("an invalid .qubership file alone falls back to CODEOWNERS", async () => {
      existsSync.mockImplementation(file => file === NEW_PATH || file.endsWith(codeowners));
      readFileSync.mockReturnValue("* @alice");
      load.mockReturnValue(undefined);
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
      expect(log.info).toHaveBeenCalledWith("ℹ️ No usable configuration file found, using CODEOWNERS.");
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("an invalid old file still stops the action", async () => {
      existsSync.mockImplementation(file => file === OLD_PATH || file.endsWith(codeowners));
      load.mockReturnValue(undefined);
      await executeAction();
      expect(load).toHaveBeenCalledWith(OLD_PATH, { optional: false });
      expect(addAssignees).not.toHaveBeenCalled();
    });

    test.each([["custom.yml"], [OLD_PATH]])("the explicit path %p wins over both default files", async explicit => {
      inputs["configuration-path"] = explicit;
      existsSync.mockReturnValue(true);
      await executeAction();
      expect(load).toHaveBeenCalledTimes(1);
      expect(load).toHaveBeenCalledWith(explicit, { optional: false });
    });

    test("a missing explicit path does not try the default files: warns and fails without CODEOWNERS", async () => {
      inputs["configuration-path"] = "typo.yml";
      existsSync.mockImplementation(file => file === NEW_PATH || file === OLD_PATH);
      await executeAction();
      expect(load).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledWith("⚠️ Configuration file typo.yml not found.");
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Can't find CODEOWNERS"));
    });

    test("with no source at all it does not claim to use CODEOWNERS", async () => {
      existsSync.mockReturnValue(false);
      await executeAction();
      expect(log.info).toHaveBeenCalledWith("ℹ️ No configuration file found.");
      expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining("using CODEOWNERS"));
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Can't find CODEOWNERS"));
    });

    test("an existing explicit path is used without a warning", async () => {
      inputs["configuration-path"] = "custom.yml";
      existsSync.mockImplementation(file => file === "custom.yml");
      await executeAction();
      expect(load).toHaveBeenCalledWith("custom.yml", { optional: false });
      expect(log.warn).not.toHaveBeenCalled();
    });
  });

  describe("assignees input", () => {
    const use = (value, shuffle = "10") => {
      inputs.assignees = value;
      inputs.shuffle = shuffle;
    };
    const assigned = () => addAssignees.mock.calls[0][1];

    test.each([
      ["commas", "alice,bob,carol"],
      ["spaces", "alice bob carol"],
      ["LF lines", "alice\nbob\ncarol"],
      ["CRLF lines", "alice\r\nbob\r\ncarol"],
      ["mixed separators", "alice, bob\r\n  carol,"],
    ])("reads %s", async (_name, value) => {
      use(value);
      await executeAction();
      expect(assigned()).toHaveLength(3);
      expect(assigned()).toEqual(expect.arrayContaining(["alice", "bob", "carol"]));
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("reads no file, even when configuration and CODEOWNERS exist", async () => {
      use("zed");
      existsSync.mockReturnValue(true);
      load.mockReturnValue({ assignees: ["alice"], count: 3 });
      await executeAction();
      expect(assigned()).toEqual(["zed"]);
      expect(existsSync).not.toHaveBeenCalled();
      expect(readFileSync).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
    });

    test("does not take the count of an existing configuration file", async () => {
      use("alice,bob,carol", "");
      load.mockReturnValue({ assignees: ["x"], count: 3 });
      await executeAction();
      expect(assigned()).toHaveLength(1);
    });

    test.each([[""], ["   "], ["\n \n"]])("the value %p counts as not set and the files are searched", async value => {
      use(value, "");
      await executeAction();
      expect(assigned()).toEqual(["alice"]);
      expect(load).toHaveBeenCalled();
    });

    test("only separators fail with no candidates and no fallback", async () => {
      use(",,,");
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith("❗️ No assignees found in the assignees input.");
      expect(load).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
    });

    test("only teams and e-mail addresses warn and fail, with no fallback", async () => {
      use("org/team,@org/other,a@b.c");
      await executeAction();
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Skipped entries"));
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees left in the assignees input"));
      expect(load).not.toHaveBeenCalled();
    });

    test.each([["alice"], ["@alice"]])("passes %p to gh as alice", async value => {
      use(value);
      await executeAction();
      expect(assigned()).toEqual(["alice"]);
    });

    test.each([["@me"], ["@copilot"], ["dependabot[bot]"], ["mona-cat_octo"]])("keeps %p", async value => {
      use(value);
      await executeAction();
      expect(assigned()).toEqual([value]);
    });

    test("removes duplicates ignoring the letter case", async () => {
      use("alice, @Alice, ALICE");
      await executeAction();
      expect(assigned()).toEqual(["alice"]);
    });

    test("skips a line with a double quote and keeps the other lines", async () => {
      use('alice\n"bob"\ncharlie');
      await executeAction();
      expect(assigned()).toHaveLength(2);
      expect(assigned()).toEqual(expect.arrayContaining(["alice", "charlie"]));
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("double quote"));
    });

    test("a single line with one quoted name is dropped whole", async () => {
      use('alice, "bob", charlie');
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees left"));
      expect(addAssignees).not.toHaveBeenCalled();
    });

    test("the author as the only candidate assigns nobody and succeeds", async () => {
      use("author");
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("self-assign true assigns the author from the input", async () => {
      use("alice,author");
      inputs["self-assign"] = "true";
      await executeAction();
      expect(assigned()).toEqual(["author"]);
    });

    test("the conflict is reported before an invalid shuffle or self-assign", async () => {
      use("alice", "abc");
      inputs["self-assign"] = "no";
      inputs["configuration-path"] = "custom.yml";
      await executeAction();
      expect(log.fail).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("cannot be used together"));
    });

    test.each([["custom.yml"], ["typo.yml"]])("together with configuration-path %p fails before anything else", async file => {
      use("alice");
      inputs["configuration-path"] = file;
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith('❗️ Inputs "assignees" and "configuration-path" cannot be used together.');
      expect(existsSync).not.toHaveBeenCalled();
      expect(readFileSync).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(getState).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
    });
  });

  describe("skip-drafts and skip-bots", () => {
    const setPullRequest = extra => {
      context.payload = { pull_request: { number: 42, user: { login: "author", type: "User" }, ...extra } };
    };
    const assertSkipped = reason => {
      expect(getState).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(existsSync).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(log.fail).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining(reason));
      expect(writeSummary.mock.calls.at(-1)[0]).toMatchObject({ short: true, result: `skipped: ${reason}` });
      expect(Object.fromEntries(setOutput.mock.calls)).toEqual({ assignees: "", reviewers: "", source: "", assigned: "false" });
    };
    const assertProcessed = () => {
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining("Skipped"));
    };
    const D = "the pull request is a draft";
    const B = "the pull request was opened by a bot";

    test.each([
      [true, "Bot", "true", "true", D],
      [true, "Bot", "true", "false", D],
      [true, "Bot", "false", "true", B],
      [true, "User", "false", "true", null],
      [false, "Bot", "true", "false", null],
      [false, "Bot", "true", "true", B],
      [false, "User", "true", "true", null],
    ])("draft %p, author %p, skip-drafts %p, skip-bots %p", async (draft, type, drafts, bots, reason) => {
      setPullRequest({ draft, user: { login: "author", type } });
      inputs["skip-drafts"] = drafts;
      inputs["skip-bots"] = bots;
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      if (reason) assertSkipped(reason);
      else assertProcessed();
    });

    test("without the inputs a draft and a bot are processed as before", async () => {
      setPullRequest({ draft: true, user: { login: "renovate[bot]", type: "Bot" } });
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      assertProcessed();
    });

    test("a human with bot in the login is not skipped", async () => {
      setPullRequest({ user: { login: "robot-fan", type: "User" } });
      inputs["skip-bots"] = "true";
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      assertProcessed();
    });

    test.each(["TRUE", "True"])("accepts %p in any letter case", async value => {
      setPullRequest({ draft: true });
      inputs["skip-drafts"] = value;
      await executeAction();
      assertSkipped(D);
    });

    test.each(
      ["skip-drafts", "skip-bots"].flatMap(name => ["yes", "no", "0", "1", "off", ""].map(value => [name, value])),
    )("%s rejects %p before gh is called", async (name, value) => {
      inputs[name] = value;
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(`❗️ Input "${name}" must be "true" or "false".`);
      expect(getState).not.toHaveBeenCalled();
    });

    test("an invalid skip-bots fails even for a draft with skip-drafts true", async () => {
      setPullRequest({ draft: true });
      inputs["skip-drafts"] = "true";
      inputs["skip-bots"] = "maybe";
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("skip-bots"));
      expect(setOutput).not.toHaveBeenCalled();
    });

    test("a draft that already has an assignee is skipped without a gh call", async () => {
      setPullRequest({ draft: true });
      inputs["skip-drafts"] = "true";
      getState.mockReturnValue({ assignees: ["bob"], reviewRequests: 0 });
      await executeAction();
      assertSkipped(D);
    });

    test("a dry run is skipped in the same way", async () => {
      setPullRequest({ draft: true });
      inputs["skip-drafts"] = "true";
      inputs["dry-run"] = "true";
      await executeAction();
      assertSkipped(D);
      expect(log.success).not.toHaveBeenCalled();
    });

    test("the conflict of inputs is reported before a skip", async () => {
      setPullRequest({ draft: true });
      inputs["skip-drafts"] = "true";
      inputs.assignees = "a";
      inputs["configuration-path"] = "c.yml";
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("cannot be used together"));
    });

    test.each([
      ["draft", { draft: undefined }, "skip-drafts"],
      ["user.type", { user: { login: "author" } }, "skip-bots"],
      ["user", { user: undefined }, "skip-bots"],
    ])("a missing %s does not skip", async (_name, extra, input) => {
      setPullRequest(extra);
      inputs[input] = "true";
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      if (extra.user === undefined && "user" in extra) {
        expect(log.fail).toHaveBeenCalledWith("❗️ Can't read the author of the pull request.");
      } else {
        assertProcessed();
      }
    });

    test("a skip condition that holds skips even without the user", async () => {
      setPullRequest({ draft: true, user: undefined });
      inputs["skip-drafts"] = "true";
      inputs["skip-bots"] = "true";
      await executeAction();
      assertSkipped(D);
    });

    test("a missing author at the draw is a controlled error", async () => {
      setPullRequest({ user: {} });
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith("❗️ Can't read the author of the pull request.");
      expect(addAssignees).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
    });
  });

  describe("request-review", () => {
    const pool = { assignees: ["alice", "bob", "carol"] };
    const out = () => Object.fromEntries(setOutput.mock.calls);
    const last = () => writeSummary.mock.calls.at(-1)[0];

    beforeEach(() => {
      inputs["request-review"] = "true";
      load.mockReturnValue(pool);
    });

    test.each([["yes"], ["no"], ["0"], ["1"], ["off"], [""]])("rejects %p before gh is called", async value => {
      inputs["request-review"] = value;
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith('❗️ Input "request-review" must be "true" or "false".');
      expect(getState).not.toHaveBeenCalled();
    });

    test("false reads the state with the same single call and requests nobody", async () => {
      inputs["request-review"] = "false";
      await executeAction();
      expect(getState).toHaveBeenCalledTimes(1);
      expect(addReviewers).not.toHaveBeenCalled();
      expect(out().reviewers).toBe("");
      expect(last().requestReview).toBe(false);
    });

    test("assigns first, then requests the review from the same users, with one read", async () => {
      const order = [];
      addAssignees.mockImplementation(() => order.push("assign"));
      addReviewers.mockImplementation(() => order.push("review"));
      inputs.shuffle = "2";
      jest.spyOn(Math, "random").mockReturnValue(0);
      await executeAction();
      expect(order).toEqual(["assign", "review"]);
      expect(getState).toHaveBeenCalledTimes(1);
      expect(addAssignees).toHaveBeenCalledWith(42, ["bob", "carol"]);
      expect(addReviewers).toHaveBeenCalledWith(42, ["bob", "carol"]);
      expect(out()).toEqual({ assignees: "bob,carol", reviewers: "bob,carol", source: "configuration", assigned: "true" });
      expect(last()).toMatchObject({ requestReview: true, reviewers: ["bob", "carol"], result: "assigned bob, carol; requested review from bob, carol" });
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("an assignee exists, no review request: only the review is requested, drawn from the pool", async () => {
      getState.mockReturnValue({ assignees: ["zed"], reviewRequests: 0 });
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(addReviewers).toHaveBeenCalledTimes(1);
      expect(addReviewers.mock.calls[0][1]).not.toContain("zed");
      expect(load).toHaveBeenCalled();
      expect(out()).toMatchObject({ assignees: "", assigned: "false", source: "configuration" });
      expect(out().reviewers).toBe(addReviewers.mock.calls[0][1].join(","));
    });

    test("no assignee, a review request exists: only the assignment", async () => {
      getState.mockReturnValue({ assignees: [], reviewRequests: 1 });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(addReviewers).not.toHaveBeenCalled();
      expect(out().reviewers).toBe("");
    });

    test("both exist: nothing is done, short summary", async () => {
      getState.mockReturnValue({ assignees: ["zed"], reviewRequests: 2 });
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(addReviewers).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(last()).toMatchObject({ short: true });
      expect(out()).toEqual({ assignees: "", reviewers: "", source: "", assigned: "false" });
    });

    test("the author is never requested; with self-assign true nobody is", async () => {
      inputs["self-assign"] = "true";
      load.mockReturnValue({ assignees: ["alice", "Author"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["Author"]);
      expect(addReviewers).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining("cannot review"));
      expect(out()).toMatchObject({ assignees: "Author", reviewers: "", assigned: "true" });
    });

    test("@me is not requested, @copilot is", async () => {
      inputs.assignees = "@me, @copilot";
      load.mockReturnValue(undefined);
      inputs.shuffle = "2";
      await executeAction();
      expect(addReviewers).toHaveBeenCalledWith(42, expect.arrayContaining(["@copilot"]));
      expect(addReviewers.mock.calls[0][1]).not.toContain("@me");
    });

    test("a failed review request fails the step, the real state is reported", async () => {
      addReviewers.mockImplementation(() => { throw new Error("not a collaborator"); });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledWith(expect.stringMatching(/Assigned .*, but failed to request the review: not a collaborator/));
      expect(log.success).not.toHaveBeenCalled();
      expect(out()).toMatchObject({ assigned: "true", reviewers: "" });
      expect(out().assignees).toBe(addAssignees.mock.calls[0][1].join(","));
      expect(last().result).toMatch(/^assigned .*, but the review request failed$/);
      expect(last().reviewers).toEqual([]);
    });

    test("a failed review request without an assignment", async () => {
      getState.mockReturnValue({ assignees: ["zed"], reviewRequests: 0 });
      addReviewers.mockImplementation(() => { throw new Error("denied"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Failed to request the review: denied"));
      expect(out()).toMatchObject({ assigned: "false", assignees: "", reviewers: "" });
    });

    test("a failed assignment does not request the review", async () => {
      addAssignees.mockImplementation(() => { throw new Error("denied"); });
      await executeAction();
      expect(addReviewers).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
    });

    test("a failing read fails before anything is written", async () => {
      getState.mockImplementation(() => { throw new Error("Bad credentials"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Bad credentials"));
      expect(addAssignees).not.toHaveBeenCalled();
      expect(addReviewers).not.toHaveBeenCalled();
    });

    test("a dry run changes nothing and names both parts", async () => {
      inputs["dry-run"] = "true";
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(addReviewers).not.toHaveBeenCalled();
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("would assign"));
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("would request review from"));
      expect(out().assigned).toBe("false");
      expect(out().reviewers).not.toBe("");
    });

    test("a draft is skipped for both parts, before gh", async () => {
      context.payload = { pull_request: { number: 42, draft: true, user: { login: "author", type: "User" } } };
      inputs["skip-drafts"] = "true";
      await executeAction();
      expect(getState).not.toHaveBeenCalled();
      expect(addReviewers).not.toHaveBeenCalled();
    });

    test("the summary has the reviewers row only with the input", async () => {
      await executeAction();
      expect(last()).toMatchObject({ requestReview: true });
    });
  });

  describe("timeouts and uncertain results of gh", () => {
    const temp = () => Object.assign(new Error("HTTP 502: Bad Gateway (https://api.github.com/graphql)"), {});
    const empty = { assignees: [], reviewRequests: 0, requested: [], reviewed: [] };
    const out = () => Object.fromEntries(setOutput.mock.calls);
    const last = () => writeSummary.mock.calls.at(-1)[0];

    beforeEach(() => {
      inputs.assignees = "alice,bob";
      jest.spyOn(Math, "random").mockReturnValue(0.99);
      load.mockReturnValue(undefined);
      getState.mockReturnValue(empty);
    });

    test.each([
      ["gh-timeout", "4", 'Input "gh-timeout" must be a whole number of seconds from 5 to 600.'],
      ["gh-timeout", "abc", 'Input "gh-timeout" must be a whole number of seconds from 5 to 600.'],
      ["retries", "4", 'Input "retries" must be a whole number from 0 to 3.'],
      ["retries", "-1", 'Input "retries" must be a whole number from 0 to 3.'],
    ])("an invalid %s %p fails before gh", async (name, value, message) => {
      inputs[name] = value;
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(`❗️ ${message}`);
      expect(getState).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
    });

    test("the defaults: no repeat of a failed write, the failure is the usual one", async () => {
      addAssignees.mockImplementation(() => { throw new Error("denied"); });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(getState).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledWith("❗️ Failed to assign users: denied");
      expect(setOutput).not.toHaveBeenCalled();
    });

    test("an uncertain write that turns out applied is a success, with one extra read", async () => {
      addAssignees.mockImplementation(() => { throw temp(); });
      getState.mockReturnValueOnce(empty).mockReturnValueOnce({ ...empty, assignees: ["alice"] });
      await executeAction();
      expect(getState).toHaveBeenCalledTimes(2);
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(log.fail).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining("applied although gh reported an error"));
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("Assigned 1 user(s)"));
      expect(out()).toMatchObject({ assigned: "true", assignees: "alice" });
    });

    test("an unreadable state after an uncertain assignment: the result is unknown, no output", async () => {
      addAssignees.mockImplementation(() => { throw temp(); });
      getState.mockReturnValueOnce(empty).mockImplementationOnce(() => { throw new Error("HTTP 401: Bad credentials"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("result of the assignment is unknown"));
      expect(log.success).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
      expect(last().result).toBe("the assignment may have been applied, see the log");
    });

    test("a part of the assignment confirmed: kept in the outputs and the summary, the step fails", async () => {
      inputs.shuffle = "2";
      jest.spyOn(Math, "random").mockReturnValue(0.99);
      addAssignees.mockImplementation(() => { throw temp(); });
      getState.mockReturnValueOnce(empty).mockReturnValueOnce({ ...empty, assignees: ["alice"] });
      await executeAction();
      expect(out()).toMatchObject({ assigned: "true", assignees: "alice", reviewers: "" });
      expect(last().result).toBe("assigned alice, but the rest of the assignment failed");
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Assigned alice, but failed to assign the rest"));
      expect(log.success).not.toHaveBeenCalled();
    });

    test("a part confirmed and @copilot unknown: the summary lists both", async () => {
      inputs.assignees = "@copilot,alice,bob";
      inputs.shuffle = "3";
      addAssignees.mockImplementation(() => { throw temp(); });
      getState.mockReturnValueOnce(empty).mockReturnValue({ ...empty, assignees: ["alice"] });
      await executeAction();
      expect(out()).toMatchObject({ assigned: "true", assignees: "alice" });
      expect(last().result).toMatch(/^assigned alice, the rest of the assignment may have been applied/);
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("result for the rest is unknown"));
      expect(log.success).not.toHaveBeenCalled();
    });

    test("the assignment done and the review request unknown: the assignment is kept, the review is named as unknown", async () => {
      inputs["request-review"] = "true";
      addReviewers.mockImplementation(() => { throw temp(); });
      getState.mockReturnValueOnce(empty).mockImplementationOnce(() => { throw new Error("HTTP 404: Not Found"); });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(out()).toMatchObject({ assigned: "true", reviewers: "" });
      expect(out().assignees).toBe(addAssignees.mock.calls[0][1].join(","));
      expect(last().result).toMatch(/^assigned .*, the review request may have been applied$/);
      expect(log.fail).toHaveBeenCalledWith(expect.stringMatching(/result of the review request is unknown, it may have been applied/));
      expect(log.success).not.toHaveBeenCalled();
    });

    test("a part of the reviewers confirmed is kept in the outputs", async () => {
      inputs["request-review"] = "true";
      inputs.shuffle = "2";
      jest.spyOn(Math, "random").mockReturnValue(0.99);
      addReviewers.mockImplementation(() => { throw temp(); });
      getState.mockReturnValueOnce(empty).mockReturnValueOnce({ ...empty, requested: ["alice"], reviewRequests: 1 });
      await executeAction();
      expect(out()).toMatchObject({ assigned: "true", assignees: "alice,bob", reviewers: "alice" });
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("requested: alice"));
      expect(log.success).not.toHaveBeenCalled();
    });

    test("a token in the error text of gh never reaches the log, the summary or the outputs", async () => {
      const token = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
      addAssignees.mockImplementation(() => { throw new Error(`HTTP 422: bad ${token}`); });
      await executeAction();
      const everything = JSON.stringify([log.fail.mock.calls, log.info.mock.calls, log.warn.mock.calls, writeSummary.mock.calls.map(([report]) => report.result), setOutput.mock.calls]);
      expect(everything).not.toContain(token);
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("***"));
    });

    test("a failing first read names the reason without a token", async () => {
      getState.mockImplementation(() => { throw new Error("HTTP 401 Bearer ghp_abcdefghijklmnopqrstuvwxyz0123456789"); });
      await executeAction();
      expect(log.fail.mock.calls[0][0]).toContain("Failed to read the assignees of the pull request");
      expect(log.fail.mock.calls[0][0]).not.toContain("ghp_");
    });
  });

  describe("the state of the pull request", () => {
    test.each([["false"], ["true"]])("is read with exactly one call, request-review %p", async value => {
      inputs["request-review"] = value;
      await executeAction();
      expect(getState).toHaveBeenCalledTimes(1);
      expect(getState).toHaveBeenCalledWith(42);
    });

    test("existing review requests do not matter without request-review: the assignees are assigned, nobody is asked", async () => {
      inputs["request-review"] = "false";
      getState.mockReturnValue({ assignees: [], reviewRequests: 2 });
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
      expect(addReviewers).not.toHaveBeenCalled();
      expect(setOutput).toHaveBeenCalledWith("assigned", "true");
      expect(setOutput).toHaveBeenCalledWith("reviewers", "");
    });

    test("an existing assignee and review requests without request-review: nothing is done", async () => {
      inputs["request-review"] = "false";
      getState.mockReturnValue({ assignees: ["bob"], reviewRequests: 2 });
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(addReviewers).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(log.success).toHaveBeenCalledWith("✔️ PR already has assignees: bob");
    });

    test("output that is not JSON fails with the usual message and writes nothing", async () => {
      getState.mockImplementation(() => { throw new SyntaxError("Unexpected token"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith("❗️ Failed to read the assignees of the pull request: Unexpected token");
      expect(addAssignees).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
    });

    test("the existing assignees are joined with a space in the message", async () => {
      getState.mockReturnValue({ assignees: ["bob", "carol"], reviewRequests: 0 });
      await executeAction();
      expect(log.success).toHaveBeenCalledWith("✔️ PR already has assignees: bob carol");
    });
  });

  describe("the event", () => {
    test("an unreadable event fails with its own message, before anything else", async () => {
      readPullRequest.mockImplementationOnce(() => { throw new Error("Can't read the event payload: boom"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledWith("❗️ Can't read the event payload: boom");
      expect(getState).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(addReviewers).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
      expect(writeSummary).not.toHaveBeenCalled();
    });

    test("no pull request in the event keeps the old message and does nothing else", async () => {
      context.payload = {};
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith("❗️ No pull request found in the context.");
      expect(getState).not.toHaveBeenCalled();
      expect(setOutput).not.toHaveBeenCalled();
      expect(writeSummary).not.toHaveBeenCalled();
    });
  });

  describe("outputs", () => {
    const outputs = () => Object.fromEntries(setOutput.mock.calls);

    test("a real assignment from the configuration file", async () => {
      inputs.shuffle = "2";
      load.mockReturnValue({ assignees: ["alice", "bob", "carol"] });
      await executeAction();
      const value = outputs();
      expect(setOutput).toHaveBeenCalledTimes(4);
      expect(value.assigned).toBe("true");
      expect(value.source).toBe("configuration");
      expect(value.assignees).toBe(addAssignees.mock.calls[0][1].join(","));
      expect(value.assignees).toMatch(/^\w+,\w+$/);
    });

    test("the order of the draw is kept", async () => {
      inputs.shuffle = "3";
      // With 0 the draw turns [alice, bob, carol] into [bob, carol, alice]: not the order of the file.
      jest.spyOn(Math, "random").mockReturnValue(0);
      load.mockReturnValue({ assignees: ["alice", "bob", "carol"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["bob", "carol", "alice"]);
      expect(outputs().assignees).toBe("bob,carol,alice");
    });

    test("the input as the source", async () => {
      inputs.assignees = "alice";
      await executeAction();
      expect(outputs()).toEqual({ assignees: "alice", reviewers: "", source: "input", assigned: "true" });
    });

    test("CODEOWNERS as the source", async () => {
      existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      readFileSync.mockReturnValue("* @alice");
      await executeAction();
      expect(outputs()).toEqual({ assignees: "alice", reviewers: "", source: "codeowners", assigned: "true" });
    });

    test("@me and @copilot are kept as they are", async () => {
      inputs.assignees = "@me, @copilot";
      inputs.shuffle = "2";
      jest.spyOn(Math, "random").mockReturnValue(0);
      await executeAction();
      expect(outputs().assignees.split(",").sort()).toEqual(["@copilot", "@me"]);
      expect(outputs().assignees).not.toMatch(/ |,$/);
    });

    test("a dry run returns the chosen logins and assigned false", async () => {
      inputs["dry-run"] = "true";
      inputs.assignees = "alice";
      await executeAction();
      expect(outputs()).toEqual({ assignees: "alice", reviewers: "", source: "input", assigned: "false" });
    });

    test("the author is assigned with self-assign true", async () => {
      inputs["self-assign"] = "true";
      load.mockReturnValue({ assignees: ["alice", "Author"] });
      await executeAction();
      expect(outputs()).toEqual({ assignees: "Author", reviewers: "", source: "configuration", assigned: "true" });
    });

    test("an existing assignee gives empty values", async () => {
      getState.mockReturnValue({ assignees: ["bob"], reviewRequests: 0 });
      await executeAction();
      expect(outputs()).toEqual({ assignees: "", reviewers: "", source: "", assigned: "false" });
    });

    test("the author as the only candidate keeps the source", async () => {
      load.mockReturnValue({ assignees: ["Author"] });
      await executeAction();
      expect(outputs()).toEqual({ assignees: "", reviewers: "", source: "configuration", assigned: "false" });
    });

    test("the source stays configuration after the fallback to the legacy file", async () => {
      existsSync.mockImplementation(file => file.replace(/\\/g, "/").endsWith(".github/pr-assigner-config.yml"));
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      expect(outputs().source).toBe("configuration");
    });

    test.each([
      ["an invalid input", () => { inputs.shuffle = "abc"; }],
      ["a conflict of inputs", () => { inputs.assignees = "a"; inputs["configuration-path"] = "c.yml"; }],
      ["a failing gh pr view", () => getState.mockImplementation(() => { throw new Error("x"); })],
      ["a missing source", () => existsSync.mockReturnValue(false)],
      ["an unreadable source", () => { load.mockReturnValue(undefined); }],
      ["every entry skipped", () => load.mockReturnValue({ assignees: ["org/team"] })],
      ["a failing gh pr edit", () => addAssignees.mockImplementation(() => { throw new Error("denied"); })],
    ])("sets nothing after %s", async (_name, setup) => {
      setup();
      await executeAction();
      expect(setOutput).not.toHaveBeenCalled();
    });

    test("assigned is true only after gh pr edit has succeeded", async () => {
      const order = [];
      addAssignees.mockImplementation(() => order.push("edit"));
      setOutput.mockImplementation(name => { if (name === "assigned") order.push("output"); });
      await executeAction();
      expect(order).toEqual(["edit", "output"]);
    });

    test("a failing setOutput is not reported as a failed assignment", async () => {
      setOutput.mockImplementation(() => { throw new Error("no file command"); });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("failed to set the outputs"));
      expect(log.fail).not.toHaveBeenCalledWith(expect.stringContaining("Failed to assign users"));
    });

    test("the outputs are set before the job summary is written", async () => {
      const order = [];
      setOutput.mockImplementation(name => { if (name === "assigned") order.push("output"); });
      writeSummary.mockImplementation(() => { order.push("summary"); });
      await executeAction();
      expect(order).toEqual(["output", "summary"]);
    });
  });

  describe("job summary", () => {
    const report = () => writeSummary.mock.calls.at(-1)[0];

    test("an assignment: source, candidates and the assigned users", async () => {
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      expect(writeSummary).toHaveBeenCalledTimes(1);
      expect(report()).toMatchObject({
        dryRun: false,
        source: { name: "configuration file", path: expect.stringContaining("pr-assigner-config.yml") },
        candidates: ["alice"],
        skippedEntries: [],
        excluded: "",
        result: "assigned alice",
      });
    });

    test("a dry run says what would be assigned", async () => {
      inputs["dry-run"] = "true";
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      expect(report()).toMatchObject({ dryRun: true, result: "would assign alice" });
    });

    test("skipped entries come with their reasons", async () => {
      load.mockReturnValue({ assignees: ["alice", "org/team", "a@b.c", '"x"'] });
      await executeAction();
      expect(report().skippedEntries).toEqual(expect.arrayContaining([
        { value: "org/team", reason: expect.stringContaining("a team") },
        { value: "a@b.c", reason: expect.stringContaining("an e-mail") },
        { value: '"x"', reason: expect.stringContaining("double quote") },
      ]));
      expect(report().candidates).toEqual(["alice"]);
    });

    test("the excluded author is shown", async () => {
      load.mockReturnValue({ assignees: ["alice", "author"] });
      await executeAction();
      expect(report()).toMatchObject({ excluded: "author", candidates: ["alice"], result: "assigned alice" });
    });

    test("an existing assignee gives a short summary without a source", async () => {
      getState.mockReturnValue({ assignees: ["bob"], reviewRequests: 0 });
      await executeAction();
      expect(report()).toMatchObject({ short: true, source: null, candidates: [], result: "already assigned: bob" });
    });

    test("the author as the only candidate", async () => {
      load.mockReturnValue({ assignees: ["Author"] });
      await executeAction();
      expect(report().result).toContain("the author is the only candidate");
      expect(report().excluded).toBe("author");
    });

    test.each([
      ["no assignees in the source", { assignees: ["", " "] }, "failed: no assignees in the source"],
      ["every entry skipped", { assignees: ["org/team"] }, "failed: every entry was skipped"],
    ])("%s", async (_name, config, result) => {
      load.mockReturnValue(config);
      await executeAction();
      expect(report().result).toBe(result);
    });

    test("a missing CODEOWNERS still gives a summary", async () => {
      existsSync.mockReturnValue(false);
      await executeAction();
      expect(report()).toMatchObject({ source: null, result: "failed to load the source, see the log" });
    });

    test("an unreadable CODEOWNERS fails with a summary naming the file", async () => {
      existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      readFileSync.mockImplementation(() => { throw new Error("EACCES"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("EACCES"));
      expect(report()).toMatchObject({
        source: { name: "CODEOWNERS file", path: expect.stringContaining("CODEOWNERS") },
        result: "failed to load the source, see the log",
      });
      expect(addAssignees).not.toHaveBeenCalled();
    });

    test("an invalid explicit configuration is named in the summary", async () => {
      inputs["configuration-path"] = "my.yml";
      existsSync.mockReturnValue(true);
      load.mockReturnValue(undefined);
      await executeAction();
      expect(report()).toMatchObject({
        source: { name: "configuration file", path: "my.yml" },
        result: "failed to load the source, see the log",
      });
    });

    test("the CODEOWNERS path is part of the source", async () => {
      existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      readFileSync.mockReturnValue("* @alice");
      await executeAction();
      expect(report().source).toMatchObject({ name: "CODEOWNERS file", path: expect.stringContaining("CODEOWNERS") });
    });

    test("a failing assignment", async () => {
      addAssignees.mockImplementation(() => { throw new Error("denied"); });
      await executeAction();
      expect(report().result).toBe("failed to assign, see the log");
    });

    test.each([
      ["invalid shuffle", { shuffle: "abc" }],
      ["the conflict of inputs", { assignees: "a", "configuration-path": "c.yml" }],
    ])("is not written for %s", async (_name, extra) => {
      Object.assign(inputs, extra);
      await executeAction();
      expect(writeSummary).not.toHaveBeenCalled();
    });

    test("is not written without a pull request", async () => {
      context.payload = {};
      await executeAction();
      expect(writeSummary).not.toHaveBeenCalled();
    });
  });

  describe("CODEOWNERS general rule", () => {
    const run = async lines => {
      existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      readFileSync.mockReturnValue(lines.join("\n"));
      await executeAction();
    };

    test.each([
      [["*.md @docs", "* @alice"], "alice"],
      [["* @alice", "* @bob"], "bob"],
      [["** @alice", "* @bob"], "bob"],
      [["* @alice", "** @bob"], "bob"],
      [["* @alice", "*.js @bob"], "alice"],
      [["*.md @docs", "*.js @dev"], "dev"],
      [["*/docs @docs", "* @alice", "*.md @docs"], "alice"],
      [["* @alice # comment"], "alice"],
      [["*\t@alice", "*.md @docs"], "alice"],
    ])("%j gives %p", async (lines, expected) => {
      await run(lines);
      expect(addAssignees).toHaveBeenCalledWith(42, [expected]);
      expect(log.fail).not.toHaveBeenCalled();
    });

    test.each([
      [["* @alice", "*"]],
      [["* @alice", "* # nobody"]],
      [["# only a comment", "# another"]],
    ])("%j fails and does not go back to an earlier rule", async lines => {
      await run(lines);
      expect(log.fail).toHaveBeenCalledTimes(1);
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees found in the CODEOWNERS file"));
      expect(addAssignees).not.toHaveBeenCalled();
    });
  });

  describe("dry-run", () => {
    const users = ["alice", "bob", "carol", "dave"];
    const sources = {
      assignees: () => { inputs.assignees = users.join(","); },
      configuration: () => { load.mockReturnValue({ assignees: users }); },
      codeowners: () => {
        existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
        readFileSync.mockReturnValue("* @alice @bob @carol @dave");
      },
    };

    test.each(["true", "TRUE", "True"])("%p assigns nobody and logs the chosen users", async value => {
      inputs["dry-run"] = value;
      inputs.shuffle = "2";
      sources.configuration();
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(getState).toHaveBeenCalledTimes(1);
      expect(log.success).toHaveBeenCalledTimes(1);
      expect(log.success).toHaveBeenCalledWith(expect.stringMatching(/^🔎 Dry run: would assign \w+, \w+ to PR #42$/));
      expect(log.fail).not.toHaveBeenCalled();
    });

    test.each(["false", "FALSE", "False"])("%p assigns as usual", async value => {
      inputs["dry-run"] = value;
      sources.configuration();
      await executeAction();
      expect(addAssignees).toHaveBeenCalledTimes(1);
      expect(log.success).not.toHaveBeenCalledWith(expect.stringContaining("Dry run"));
    });

    test.each(["yes", "no", "0", "1", "off", ""])("rejects %p before gh is called", async value => {
      inputs["dry-run"] = value;
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith('❗️ Input "dry-run" must be "true" or "false".');
      expect(getState).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
    });

    test.each(Object.keys(sources))("works with the %s source and shows who a real run assigns", async name => {
      for (const random of [0, 0.3, 0.7, 0.99]) {
        jest.resetModules();
        jest.spyOn(Math, "random").mockReturnValue(random);
        addAssignees.mockClear();
        log.success.mockClear();
        inputs["dry-run"] = "false";
        inputs.shuffle = "2";
        sources[name]();
        await executeAction();
        const real = addAssignees.mock.calls[0][1];

        jest.resetModules();
        jest.spyOn(Math, "random").mockReturnValue(random);
        addAssignees.mockClear();
        log.success.mockClear();
        inputs["dry-run"] = "true";
        await executeAction();
        expect(addAssignees).not.toHaveBeenCalled();
        expect(log.success).toHaveBeenCalledWith(`🔎 Dry run: would assign ${real.join(", ")} to PR #42`);
      }
    });

    test("an existing assignee is reported as usual and nothing is read", async () => {
      inputs["dry-run"] = "true";
      getState.mockReturnValue({ assignees: ["bob"], reviewRequests: 0 });
      await executeAction();
      expect(getState).toHaveBeenCalledTimes(1);
      expect(existsSync).not.toHaveBeenCalled();
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("already has assignees"));
      expect(log.success).not.toHaveBeenCalledWith(expect.stringContaining("Dry run"));
    });

    test("the author as the only candidate gives the usual message", async () => {
      inputs["dry-run"] = "true";
      load.mockReturnValue({ assignees: ["Author"] });
      await executeAction();
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining("nobody is assigned"));
      expect(log.success).not.toHaveBeenCalled();
    });

    test.each([
      ["a missing source", () => existsSync.mockReturnValue(false), "Can't find CODEOWNERS"],
      ["only teams", () => { inputs.assignees = "org/team"; }, "No assignees left"],
      ["a conflict of inputs", () => { inputs.assignees = "alice"; inputs["configuration-path"] = "c.yml"; }, "cannot be used together"],
      ["an invalid shuffle", () => { inputs.shuffle = "abc"; }, "shuffle"],
    ])("keeps failing on %s", async (_name, setup, text) => {
      inputs["dry-run"] = "true";
      setup();
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining(text));
      expect(addAssignees).not.toHaveBeenCalled();
    });

    test("a failing gh pr view still fails the step", async () => {
      inputs["dry-run"] = "true";
      getState.mockImplementation(() => { throw new Error("Bad credentials"); });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Bad credentials"));
      expect(log.success).not.toHaveBeenCalled();
    });
  });

  test.each(["no", "0", "off", "flase", "yes", ""])("rejects self-assign %p without calling gh", async value => {
    inputs["self-assign"] = value;
    load.mockReturnValue({ assignees: ["alice", "Author"] });
    await executeAction();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining('"self-assign" must be "true" or "false"'));
    expect(getState).not.toHaveBeenCalled();
    expect(addAssignees).not.toHaveBeenCalled();
  });

  test.each([["true", ["Author"]], ["TRUE", ["Author"]], ["True", ["Author"]]])(
    "accepts self-assign %p in any letter case",
    async (value, expected) => {
      inputs["self-assign"] = value;
      load.mockReturnValue({ assignees: ["alice", "Author"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, expected);
      expect(log.fail).not.toHaveBeenCalled();
    }
  );

  describe("self-assign false excludes the author", () => {
    test.each(["false", "False", "FALSE"])("self-assign %p never assigns the author", async value => {
      inputs["self-assign"] = value;
      inputs.shuffle = "2";
      load.mockReturnValue({ assignees: ["alice", "Author", "bob"] });
      await executeAction();
      const assigned = addAssignees.mock.calls[0][1];
      expect(assigned).toHaveLength(2);
      expect(assigned).toEqual(expect.arrayContaining(["alice", "bob"]));
      expect(assigned).not.toContain("Author");
      expect(log.fail).not.toHaveBeenCalled();
    });

    test.each([0, 0.5, 0.99])("the author is never drawn (random %p)", async random => {
      jest.spyOn(Math, "random").mockReturnValue(random);
      load.mockReturnValue({ assignees: ["alice", "author", "bob"] });
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toHaveLength(1);
      expect(addAssignees.mock.calls[0][1]).not.toContain("author");
    });

    test("the count is capped by the remaining candidates", async () => {
      inputs.shuffle = "3";
      load.mockReturnValue({ assignees: ["alice", "author", "bob"] });
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toHaveLength(2);
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("only 2 available"));
    });

    test("the author as the only entry assigns nobody and does not fail", async () => {
      load.mockReturnValue({ assignees: ["Author"] });
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(getState).toHaveBeenCalledTimes(1);
      expect(log.fail).not.toHaveBeenCalled();
      expect(log.info).toHaveBeenCalledWith(expect.stringContaining("nobody is assigned"));
    });

    test("a list without the author is drawn as before", async () => {
      load.mockReturnValue({ assignees: ["alice"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
    });

    test.each([["alice,Author"], ["alice, author"], ["Author alice"]])(
      "the author inside the single entry %p is excluded, not passed to gh",
      async entry => {
        inputs.shuffle = "2";
        load.mockReturnValue({ assignees: [entry, "bob"] });
        await executeAction();
        const assigned = addAssignees.mock.calls[0][1];
        expect(assigned).toHaveLength(2);
        expect(assigned).toEqual(expect.arrayContaining(["alice", "bob"]));
        expect(assigned.map(user => user.toLowerCase())).not.toContain("author");
      }
    );

    test("an entry with commas gives one login per argument", async () => {
      load.mockReturnValue({ assignees: ["alice,bob"] });
      inputs.shuffle = "2";
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toEqual(expect.arrayContaining(["alice", "bob"]));
      expect(addAssignees.mock.calls[0][1].some(user => user.includes(","))).toBe(false);
    });
  });

  describe("assignee logins", () => {
    test.each([['"alice'], ['a"b'], ['alice"'], ['"alice,bob"']])(
      "skips the entry %p with a double quote and keeps the rest",
      async login => {
        load.mockReturnValue({ assignees: ["bob", login] });
        await executeAction();
        expect(addAssignees).toHaveBeenCalledWith(42, ["bob"]);
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("double quote"));
        expect(log.fail).not.toHaveBeenCalled();
      }
    );

    test.each([["alice"], ["mona-cat_octo"], ["dependabot[bot]"]])("passes the login %p through unchanged", async login => {
      load.mockReturnValue({ assignees: [login] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, [login]);
      expect(log.warn).not.toHaveBeenCalled();
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("an entry with quotes is dropped whole, not split into its parts", async () => {
      inputs.shuffle = "5";
      load.mockReturnValue({ assignees: ['"alice,bob,carol"', "dave"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["dave"]);
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("double quote"));
    });

    test("an entry with a single quote mark in the middle of a list is dropped whole", async () => {
      inputs.shuffle = "5";
      load.mockReturnValue({ assignees: ['alice,"bob,carol', "dave"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["dave"]);
    });

    test.each([["@me"], ["@copilot"]])("keeps the gh special value %p as it is", async value => {
      load.mockReturnValue({ assignees: [value] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, [value]);
      expect(log.warn).not.toHaveBeenCalled();
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("a gh special value can be drawn together with logins", async () => {
      inputs.shuffle = "3";
      load.mockReturnValue({ assignees: ["@me", "@Alice", "bob"] });
      await executeAction();
      expect(addAssignees.mock.calls[0][1]).toEqual(expect.arrayContaining(["@me", "Alice", "bob"]));
    });

    test.each([["* @alice,@me"], ["* @alice @me"], ["* @copilot,@bob"]])(
      "CODEOWNERS %p: the @ of every owner is removed, no gh special value is passed",
      async line => {
        existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
        readFileSync.mockReturnValue(line);
        inputs.shuffle = "5";
        await executeAction();
        const assigned = addAssignees.mock.calls[0][1];
        expect(assigned.some(user => user.startsWith("@"))).toBe(false);
        expect(assigned).toHaveLength(2);
      }
    );

    test("a CODEOWNERS owner keeps being read without its @, also @me", async () => {
      existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      readFileSync.mockReturnValue("* @me");
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["me"]);
    });

    test("removes a leading @ from a login in the configuration file", async () => {
      load.mockReturnValue({ assignees: ["@alice"] });
      await executeAction();
      expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
    });

    test.each([["org/team"], ["@org/team"], ["alice@example.com"]])("skips %p and never passes it to gh", async entry => {
      inputs.shuffle = "3";
      load.mockReturnValue({ assignees: ["alice", entry, "bob"] });
      await executeAction();
      const assigned = addAssignees.mock.calls[0][1];
      expect(assigned).toHaveLength(2);
      expect(assigned).toEqual(expect.arrayContaining(["alice", "bob"]));
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("Skipped entries"));
      expect(log.fail).not.toHaveBeenCalled();
    });

    test("fails with the usual message when every entry is skipped", async () => {
      load.mockReturnValue({ assignees: ["org/team", "a@b.c"] });
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees"));
      expect(addAssignees).not.toHaveBeenCalled();
    });

    describe("teams together with the author", () => {
      test("only a team, self-assign false: fails", async () => {
        load.mockReturnValue({ assignees: ["org/team"] });
        await executeAction();
        expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees"));
        expect(addAssignees).not.toHaveBeenCalled();
      });

      test("author and a team, self-assign false: succeeds without assigning", async () => {
        load.mockReturnValue({ assignees: ["Author", "org/team"] });
        await executeAction();
        expect(log.fail).not.toHaveBeenCalled();
        expect(addAssignees).not.toHaveBeenCalled();
        expect(log.info).toHaveBeenCalledWith(expect.stringContaining("nobody is assigned"));
      });

      test("author and a team, self-assign true: assigns the author", async () => {
        inputs["self-assign"] = "true";
        load.mockReturnValue({ assignees: ["Author", "org/team"] });
        await executeAction();
        expect(addAssignees).toHaveBeenCalledWith(42, ["Author"]);
        expect(log.fail).not.toHaveBeenCalled();
      });

      test("a user and a team, self-assign false: assigns the user, the team does not take a place", async () => {
        inputs.shuffle = "2";
        load.mockReturnValue({ assignees: ["alice", "org/team"] });
        await executeAction();
        expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("only 1 available"));
      });
    });

    describe("CODEOWNERS line", () => {
      beforeEach(() => {
        existsSync.mockImplementation(file => file.endsWith(path.join(".github", "CODEOWNERS")));
      });

      test("a team in a mixed line is skipped, the users are drawn as before", async () => {
        inputs.shuffle = "3";
        readFileSync.mockReturnValue("* @alice @bob @org/team");
        await executeAction();
        const assigned = addAssignees.mock.calls[0][1];
        expect(assigned).toHaveLength(2);
        expect(assigned).toEqual(expect.arrayContaining(["alice", "bob"]));
        expect(log.fail).not.toHaveBeenCalled();
      });

      test("a drawn team never reaches gh, whatever the draw gives", async () => {
        readFileSync.mockReturnValue("* @alice @org/team");
        for (const random of [0, 0.5, 0.99]) {
          jest.resetModules();
          addAssignees.mockClear();
          jest.spyOn(Math, "random").mockReturnValue(random);
          await executeAction();
          expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
        }
      });

      test("a comment at the end of the line is not an owner", async () => {
        inputs.shuffle = "3";
        readFileSync.mockReturnValue("* @alice @bob # the default owners");
        await executeAction();
        const assigned = addAssignees.mock.calls[0][1];
        expect(assigned).toHaveLength(2);
        expect(assigned).toEqual(expect.arrayContaining(["alice", "bob"]));
        expect(log.warn).not.toHaveBeenCalledWith(expect.stringContaining("Skipped"));
      });

      test("an e-mail owner is skipped", async () => {
        inputs.shuffle = "3";
        readFileSync.mockReturnValue("* @alice bob@example.com");
        await executeAction();
        expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
        expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("an e-mail address"));
      });

      test("a line with only teams fails with the usual message", async () => {
        readFileSync.mockReturnValue("* @org/team-a @org/team-b");
        await executeAction();
        expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("No assignees"));
        expect(addAssignees).not.toHaveBeenCalled();
      });
    });

    test("removes duplicates after splitting, ignoring the letter case and keeping the first spelling", async () => {
      inputs.shuffle = "5";
      load.mockReturnValue({ assignees: ["Alice,bob", "alice", "BOB"] });
      await executeAction();
      const assigned = addAssignees.mock.calls[0][1];
      expect(assigned).toHaveLength(2);
      expect(assigned).toEqual(expect.arrayContaining(["Alice", "bob"]));
      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining("only 2 available"));
    });
  });

  test("self-assigns the author using a case-insensitive match", async () => {
    inputs["self-assign"] = "true";
    load.mockReturnValue({ assignees: ["alice", "Author", "bob"] });
    await executeAction();
    expect(addAssignees).toHaveBeenCalledWith(42, ["Author"]);
    expect(log.fail).not.toHaveBeenCalled();
  });

  test("selects the shuffled candidate before applying the count", async () => {
    load.mockReturnValue({ assignees: ["alice", "bob", "carol"] });
    jest.spyOn(Math, "random").mockReturnValue(0);
    await executeAction();
    expect(addAssignees).toHaveBeenCalledWith(42, ["bob"]);
    expect(log.fail).not.toHaveBeenCalled();
  });

  test("reports assignment command failures", async () => {
    addAssignees.mockImplementation(() => { throw new Error("Permission denied"); });
    await executeAction();
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Permission denied"));
    expect(log.success).not.toHaveBeenCalled();
  });

  test("the shuffle key of the configuration file is ignored", async () => {
    inputs.shuffle = "";
    load.mockReturnValue({ assignees: ["alice", "bob", "carol"], shuffle: 3 });
    await executeAction();
    expect(addAssignees.mock.calls[0][1]).toHaveLength(1);
  });

  test("an invalid configuration does not fall back to an existing CODEOWNERS", async () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue("* @alice");
    load.mockReturnValue(undefined);
    await executeAction();
    expect(readFileSync).not.toHaveBeenCalled();
    expect(getState).toHaveBeenCalledTimes(1);
    expect(addAssignees).not.toHaveBeenCalled();
  });

  test("stops when configuration validation fails", async () => {
    load.mockReturnValue(undefined);
    await executeAction();
    expect(getState).toHaveBeenCalledTimes(1);
    expect(addAssignees).not.toHaveBeenCalled();
  });

  describe("a pull request that already has an assignee", () => {
    beforeEach(() => {
      getState.mockReturnValue({ assignees: ["bob"], reviewRequests: 0 });
      jest.spyOn(Math, "random");
    });

    test("succeeds without reading any source, drawing or assigning", async () => {
      existsSync.mockReturnValue(true);
      await executeAction();
      expect(getState).toHaveBeenCalledTimes(1);
      expect(getState).toHaveBeenCalledWith(42);
      expect(existsSync).not.toHaveBeenCalled();
      expect(readFileSync).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(Math.random).not.toHaveBeenCalled();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("bob"));
      expect(log.fail).not.toHaveBeenCalled();
    });

    test.each([
      ["an unusable assignees input", "org/team,,,"],
      ["a list of only separators", ",,,"],
    ])("does not check %s", async (_name, value) => {
      inputs.assignees = value;
      await executeAction();
      expect(addAssignees).not.toHaveBeenCalled();
      expect(log.fail).not.toHaveBeenCalled();
      expect(log.success).toHaveBeenCalledWith(expect.stringContaining("bob"));
    });

    test("does not notice a missing source", async () => {
      existsSync.mockReturnValue(false);
      await executeAction();
      expect(log.fail).not.toHaveBeenCalled();
    });

    test.each([
      ["the conflict of inputs", { assignees: "alice", "configuration-path": "c.yml" }, "cannot be used together"],
      ["an invalid shuffle", { shuffle: "abc" }, "shuffle"],
      ["an invalid self-assign", { "self-assign": "maybe" }, "self-assign"],
    ])("still fails on %s, before gh is called", async (_name, extra, text) => {
      Object.assign(inputs, extra);
      await executeAction();
      expect(log.fail).toHaveBeenCalledWith(expect.stringContaining(text));
      expect(getState).not.toHaveBeenCalled();
    });
  });

  test("a failing gh pr view fails the step with a message and assigns nobody", async () => {
    getState.mockImplementation(() => { throw new Error("Bad credentials"); });
    await executeAction();
    expect(log.fail).toHaveBeenCalledTimes(1);
    expect(log.fail).toHaveBeenCalledWith(expect.stringContaining("Bad credentials"));
    expect(load).not.toHaveBeenCalled();
    expect(addAssignees).not.toHaveBeenCalled();
  });

  test("without an assignee the source is read and gh pr view is called once", async () => {
    await executeAction();
    expect(getState).toHaveBeenCalledTimes(1);
    expect(addAssignees).toHaveBeenCalledWith(42, ["alice"]);
  });
});
