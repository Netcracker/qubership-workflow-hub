import { describe, expect, test } from "@jest/globals";
import { decideNeeds, getSkipReason } from "../src/decide.js";

const D = "the pull request is a draft";
const B = "the pull request was opened by a bot";

describe("getSkipReason", () => {
  test.each([
    [true, "Bot", true, true, D],
    [true, "Bot", false, true, B],
    [true, "Bot", true, false, D],
    [true, "User", false, true, null],
    [false, "Bot", true, false, null],
    [false, "Bot", true, true, B],
    [false, "User", true, true, null],
    [true, "User", false, false, null],
  ])("draft %p, author %p, skip-drafts %p, skip-bots %p", (draft, type, skipDrafts, skipBots, reason) => {
    expect(getSkipReason({ draft, user: { type } }, skipDrafts, skipBots)).toBe(reason);
  });

  test("a missing field never skips", () => {
    expect(getSkipReason({}, true, true)).toBeNull();
    expect(getSkipReason({ user: {} }, true, true)).toBeNull();
    expect(getSkipReason({ draft: "true" }, true, true)).toBeNull();
  });

  test("one condition that holds skips even when the data for the other is missing", () => {
    expect(getSkipReason({ draft: true }, true, true)).toBe(D);
    expect(getSkipReason({ user: { type: "Bot" } }, true, true)).toBe(B);
  });
});

describe("decideNeeds", () => {
  test.each([
    ["", false, false, { needAssignees: true, needReviewers: false }],
    ["bob", false, false, { needAssignees: false, needReviewers: false }],
    ["", true, false, { needAssignees: true, needReviewers: true }],
    ["bob", true, false, { needAssignees: false, needReviewers: true }],
    ["", true, true, { needAssignees: true, needReviewers: false }],
    ["bob", true, true, { needAssignees: false, needReviewers: false }],
    ["bob", false, true, { needAssignees: false, needReviewers: false }],
  ])("assignees %p, request-review %p, review requests %p", (currentAssignees, requestReview, hasReviewRequests, expected) => {
    expect(decideNeeds({ requestReview, currentAssignees, hasReviewRequests })).toEqual(expected);
  });

  test("an undefined assignee string needs assignees", () => {
    expect(decideNeeds({ requestReview: false, currentAssignees: undefined, hasReviewRequests: false }).needAssignees).toBe(true);
  });
});
