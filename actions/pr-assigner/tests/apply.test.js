import { describe, expect, jest, test } from "@jest/globals";
import { applyChanges } from "../src/apply.js";
import { GhClient } from "../src/gh-client.js";

const err = (message, props = {}) => Object.assign(new Error(message), props);
const temp = () => err("HTTP 502: Bad Gateway (https://api.github.com/graphql)");
const empty = { assignees: [], reviewRequests: 0, requested: [], reviewed: [] };
const withState = extra => ({ ...empty, ...extra });

// A fake gh: lists of results for the writes and the reads (an Error is thrown), a fake sleep, a record of the order.
function make({ retries = 0, assign = [], review = [], reads = [] } = {}) {
  const order = [];
  const sleeps = [];
  const queue = list => () => { const next = list.length > 0 ? list.shift() : undefined; if (next instanceof Error) throw next; };
  const nextAssign = queue(assign);
  const nextReview = queue(review);
  const command = {
    addAssigneesCommand: jest.fn((n, users) => { order.push(["assign", users]); nextAssign(); }),
    addReviewersCommand: jest.fn((n, users) => { order.push(["review", users]); nextReview(); }),
    getStateCommand: jest.fn((n, options) => {
      order.push(["read", options?.withReviews ? "reviews" : "plain"]);
      const next = reads.length > 0 ? reads.shift() : empty;
      if (next instanceof Error) throw next;
      return next;
    }),
  };
  const gh = new GhClient({ command, retries, sleep: async ms => { sleeps.push(ms); }, warn: () => {} });
  return { gh, command, order, sleeps };
}
const base = { number: 42, assignees: ["alice"], reviewers: ["alice"], needAssignees: true, dryRun: false };

describe("applyChanges without errors", () => {
  test("assigns first, then requests the review, with no read", async () => {
    const { gh, order } = make();
    expect(await applyChanges({ gh, ...base })).toEqual({ dryRun: false, error: null, assigned: ["alice"], requested: ["alice"], notes: [] });
    expect(order.map(([kind]) => kind)).toEqual(["assign", "review"]);
  });

  test("only the review when the pull request already has an assignee", async () => {
    const { gh, command } = make();
    expect(await applyChanges({ gh, ...base, needAssignees: false })).toMatchObject({ error: null, assigned: [], requested: ["alice"] });
    expect(command.addAssigneesCommand).not.toHaveBeenCalled();
  });

  test("no review call without reviewers", async () => {
    const { gh, command } = make();
    expect((await applyChanges({ gh, ...base, reviewers: [] })).requested).toEqual([]);
    expect(command.addReviewersCommand).not.toHaveBeenCalled();
  });

  test("a dry run writes and reads nothing", async () => {
    const { gh, command } = make();
    expect(await applyChanges({ gh, ...base, dryRun: true })).toMatchObject({ dryRun: true, error: null, assigned: [], requested: [] });
    expect(gh.calls).toBe(0);
    expect(command.addAssigneesCommand).not.toHaveBeenCalled();
  });
});

describe("a write that fails for certain", () => {
  test.each([
    ["a plain error", err("denied")],
    ["a never error", err("HTTP 422: Validation Failed")],
    ["an unknown user", err("Could not resolve to a User with the login of 'x'")],
  ])("%s: no re-read, no repeat, not unknown", async (_name, error) => {
    const { gh, order } = make({ retries: 3, assign: [error] });
    const result = await applyChanges({ gh, ...base });
    expect(result.error).toMatchObject({ stage: "assign", unknown: false });
    expect(result.assigned).toEqual([]);
    expect(order.map(([kind]) => kind)).toEqual(["assign"]);
  });

  test("a failed assignment stops before the review", async () => {
    const { gh, command } = make({ assign: [err("denied")] });
    await applyChanges({ gh, ...base });
    expect(command.addReviewersCommand).not.toHaveBeenCalled();
  });

  test("a failed review keeps what was assigned", async () => {
    const { gh } = make({ review: [err("not a collaborator")] });
    expect(await applyChanges({ gh, ...base })).toMatchObject({ error: { stage: "review", message: "not a collaborator", unknown: false }, assigned: ["alice"], requested: [] });
  });

  test("a failed review with an existing assignee assigned nothing", async () => {
    const { gh } = make({ review: [err("x")] });
    expect((await applyChanges({ gh, ...base, needAssignees: false })).assigned).toEqual([]);
  });

  test("a rate limit on the last attempt is certain: no check", async () => {
    const { gh, order } = make({ retries: 0, assign: [err("HTTP 429: Too Many Requests")] });
    const result = await applyChanges({ gh, ...base });
    expect(result.error).toMatchObject({ stage: "assign", unknown: false });
    expect(order.map(([kind]) => kind)).toEqual(["assign"]);
  });

  test("a rate limit with a long wait is not retried, and says why", async () => {
    const { gh, order } = make({ retries: 3, assign: [err("HTTP 429\nRetry-After: 120")] });
    const result = await applyChanges({ gh, ...base });
    expect(result.error.message).toMatch(/not retried/);
    expect(order).toHaveLength(1);
  });
});

describe("a write with an uncertain result, retries 1", () => {
  test("re-reads, finds nothing, writes again", async () => {
    const { gh, order, sleeps } = make({ retries: 1, assign: [temp()] });
    const result = await applyChanges({ gh, ...base, reviewers: [] });
    expect(result).toMatchObject({ error: null, assigned: ["alice"] });
    expect(order).toEqual([["assign", ["alice"]], ["read", "plain"], ["assign", ["alice"]]]);
    expect(sleeps).toEqual([1000]);
  });

  test("re-reads and finds it applied: no second write, a note", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp()], reads: [withState({ assignees: ["Alice"] })] });
    const result = await applyChanges({ gh, ...base, reviewers: [] });
    expect(result.error).toBeNull();
    expect(result.assigned).toEqual(["alice"]);
    expect(result.notes[0]).toContain("applied although gh reported an error");
    expect(order.filter(([kind]) => kind === "assign")).toHaveLength(1);
  });

  test("writes again only what is missing", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp()], reads: [withState({ assignees: ["alice"] })] });
    await applyChanges({ gh, ...base, assignees: ["alice", "bob"], reviewers: [] });
    expect(order.filter(([kind]) => kind === "assign").map(([, users]) => users)).toEqual([["alice", "bob"], ["bob"]]);
  });

  test("a rate limit is repeated after a re-read too", async () => {
    const { gh, order } = make({ retries: 1, assign: [err("HTTP 429: Too Many Requests")] });
    await applyChanges({ gh, ...base, reviewers: [] });
    expect(order.map(([kind]) => kind)).toEqual(["assign", "read", "assign"]);
  });

  test("the pauses grow 1 s, 2 s", async () => {
    const { gh, sleeps } = make({ retries: 2, assign: [temp(), temp()] });
    await applyChanges({ gh, ...base, reviewers: [] });
    expect(sleeps).toEqual([1000, 2000]);
  });
});

describe("the final check after the last uncertain attempt (also with retries 0)", () => {
  test("everything confirmed: a success, with one extra read and no second write", async () => {
    const { gh, order } = make({ retries: 0, assign: [temp()], reads: [withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, reviewers: [] });
    expect(result).toMatchObject({ error: null, assigned: ["alice"] });
    expect(order.map(([kind]) => kind)).toEqual(["assign", "read"]);
  });

  test("nothing confirmed: a certain failure", async () => {
    const { gh } = make({ retries: 0, assign: [temp()] });
    const result = await applyChanges({ gh, ...base });
    expect(result.error).toMatchObject({ stage: "assign", unknown: false });
    expect(result.assigned).toEqual([]);
  });

  test("a part confirmed: that part is kept, the review is not tried", async () => {
    const { gh, command } = make({ retries: 0, assign: [temp()], reads: [withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, assignees: ["alice", "bob"] });
    expect(result.assigned).toEqual(["alice"]);
    expect(result.error).toMatchObject({ stage: "assign", unknown: false });
    expect(command.addReviewersCommand).not.toHaveBeenCalled();
  });

  test("the last attempt after retries is checked too", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp(), temp()], reads: [empty, withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, reviewers: [] });
    expect(result).toMatchObject({ error: null, assigned: ["alice"] });
    expect(order.map(([kind]) => kind)).toEqual(["assign", "read", "assign", "read"]);
  });

  test("the state cannot be read: the result is unknown, nothing is repeated", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp()], reads: [err("HTTP 401: Bad credentials")] });
    const result = await applyChanges({ gh, ...base });
    expect(result.error).toMatchObject({ stage: "assign", unknown: true });
    expect(result.assigned).toEqual([]);
    expect(order.filter(([kind]) => kind === "assign")).toHaveLength(1);
  });

  test("the re-read is itself retried before the result is called unknown", async () => {
    const { gh, command } = make({ retries: 2, assign: [temp(), temp()], reads: [temp(), withState({ assignees: [] }), withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, reviewers: [] });
    expect(result).toMatchObject({ error: null, assigned: ["alice"] });
    expect(command.getStateCommand.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});

describe("the review request", () => {
  test("an uncertain review request keeps the assignment, and an unreadable state makes it unknown", async () => {
    const { gh } = make({ retries: 1, review: [temp()], reads: [err("HTTP 404: Not Found")] });
    const result = await applyChanges({ gh, ...base });
    expect(result.assigned).toEqual(["alice"]);
    expect(result.error).toMatchObject({ stage: "review", unknown: true });
    expect(result.requested).toEqual([]);
  });

  test("the re-read before a review repeat asks for the reviews", async () => {
    const { gh, order } = make({ retries: 1, review: [temp()] });
    await applyChanges({ gh, ...base });
    expect(order.find(([kind]) => kind === "read")).toEqual(["read", "reviews"]);
  });

  test("a reviewer who already reviewed is not requested again", async () => {
    const { gh, order } = make({ retries: 1, review: [temp()], reads: [withState({ reviewed: ["Alice"] })] });
    const result = await applyChanges({ gh, ...base });
    expect(result).toMatchObject({ error: null, requested: ["alice"] });
    expect(order.filter(([kind]) => kind === "review")).toHaveLength(1);
  });

  test("a pending request counts as present", async () => {
    const { gh, order } = make({ retries: 0, review: [temp()], reads: [withState({ requested: ["alice"], reviewRequests: 1 })] });
    expect(await applyChanges({ gh, ...base })).toMatchObject({ error: null, requested: ["alice"] });
    expect(order.filter(([kind]) => kind === "review")).toHaveLength(1);
  });

  test("a request that was not created is requested again", async () => {
    const { gh, order } = make({ retries: 1, review: [temp()], reads: [withState({ requested: [], reviewed: [] })] });
    await applyChanges({ gh, ...base });
    expect(order.filter(([kind]) => kind === "review")).toHaveLength(2);
  });

  test("a team slug in the requests does not stand for a user", async () => {
    const { gh, order } = make({ retries: 1, review: [temp()], reads: [withState({ requested: ["alice-team"], reviewRequests: 1 })] });
    await applyChanges({ gh, ...base });
    expect(order.filter(([kind]) => kind === "review")).toHaveLength(2);
  });

  test("a part of the reviewers confirmed: that part is kept and the step fails for the rest", async () => {
    const { gh } = make({ retries: 0, review: [temp()], reads: [withState({ requested: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, assignees: ["alice", "bob"], reviewers: ["alice", "bob"] });
    expect(result.requested).toEqual(["alice"]);
    expect(result.error).toMatchObject({ stage: "review", unknown: false });
  });
});

describe("gh values that a read cannot confirm", () => {
  test("@copilot after an uncertain write: the write is never repeated, the result is unknown", async () => {
    const { gh, order } = make({ retries: 2, assign: [temp()] });
    const result = await applyChanges({ gh, ...base, assignees: ["@copilot"], reviewers: [] });
    expect(result.error).toMatchObject({ stage: "assign", unknown: true });
    expect(order.filter(([kind]) => kind === "assign")).toHaveLength(1);
  });

  test("@me is treated the same way", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp()] });
    const result = await applyChanges({ gh, ...base, assignees: ["@me"], reviewers: [] });
    expect(result.error).toMatchObject({ unknown: true });
    expect(order.filter(([kind]) => kind === "assign")).toHaveLength(1);
  });

  test("a login that is confirmed is kept, @copilot stays unknown and is not written again", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp()], reads: [withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, assignees: ["@copilot", "alice"], reviewers: [] });
    expect(result.assigned).toEqual(["alice"]);
    expect(result.error).toMatchObject({ stage: "assign", unknown: true });
    expect(order.filter(([kind]) => kind === "assign")).toHaveLength(1);
  });

  test("a login that is missing is written again without @copilot, and the result stays unknown", async () => {
    const { gh, order } = make({ retries: 1, assign: [temp()] });
    const result = await applyChanges({ gh, ...base, assignees: ["@copilot", "alice"], reviewers: [] });
    expect(order.filter(([kind]) => kind === "assign").map(([, users]) => users)).toEqual([["@copilot", "alice"], ["alice"]]);
    expect(result.assigned).toEqual(["alice"]);
    expect(result.error).toMatchObject({ stage: "assign", unknown: true });
  });

  test("alice confirmed, bob not, @copilot unknown: the result stays unknown", async () => {
    const { gh } = make({ retries: 1, assign: [temp(), temp()], reads: [withState({ assignees: ["alice"] }), withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, assignees: ["@copilot", "alice", "bob"], reviewers: [] });
    expect(result.assigned).toEqual(["alice"]);
    expect(result.error).toMatchObject({ stage: "assign", unknown: true });
  });

  test("a certain failure of the repeat does not hide the unknown part", async () => {
    const { gh } = make({ retries: 1, assign: [temp(), err("HTTP 422: Validation Failed")], reads: [withState({ assignees: ["alice"] })] });
    const result = await applyChanges({ gh, ...base, assignees: ["@copilot", "alice", "bob"], reviewers: [] });
    expect(result.error).toMatchObject({ unknown: true });
  });

  test("a certain failure for @copilot is not unknown", async () => {
    const { gh } = make({ retries: 2, assign: [err("HTTP 422: Validation Failed")] });
    expect((await applyChanges({ gh, ...base, assignees: ["@copilot"], reviewers: [] })).error).toMatchObject({ unknown: false });
  });

  test("a write of @copilot that worked the first time is a success", async () => {
    const { gh } = make({ retries: 2 });
    expect(await applyChanges({ gh, ...base, assignees: ["@copilot"], reviewers: [] })).toMatchObject({ error: null, assigned: ["@copilot"] });
  });
});

describe("the number of gh calls", () => {
  test.each([0, 1, 2, 3])("never goes over the bound, retries %i", async retries => {
    const always = n => Array.from({ length: n }, () => temp());
    // The assignment fails until its last attempt, the review always fails, every read shows nothing.
    const { gh } = make({ retries, assign: always(retries), review: always(retries + 1) });
    const first = await gh.readState(42);
    expect(first).toBeDefined();
    const result = await applyChanges({ gh, ...base });
    expect(gh.calls).toBeLessThanOrEqual(GhClient.maxCalls(retries));
    expect(result.error?.stage ?? "review").toBe("review");
  });

  test.each([0, 1, 2, 3])("the worst case of reads that fail for ever stays within the bound, retries %i", async retries => {
    const always = n => Array.from({ length: n * 10 }, () => temp());
    const { gh } = make({ retries, assign: always(10), reads: always(10) });
    await gh.readState(42).catch(() => {});
    await applyChanges({ gh, ...base }).catch(() => {});
    expect(gh.calls).toBeLessThanOrEqual(GhClient.maxCalls(retries));
  });
});
