import { describe, expect, jest, test } from "@jest/globals";
import { applyChanges } from "../src/apply.js";

const make = () => ({ calls: [], addAssigneesCommand: jest.fn(), addReviewersCommand: jest.fn() });
const base = { number: 42, assignees: ["alice"], reviewers: ["alice"], needAssignees: true, dryRun: false };

describe("applyChanges", () => {
  test("assigns first, then requests the review", () => {
    const gh = make();
    const order = [];
    gh.addAssigneesCommand.mockImplementation(() => order.push("assign"));
    gh.addReviewersCommand.mockImplementation(() => order.push("review"));
    expect(applyChanges({ gh, ...base })).toEqual({ dryRun: false, error: null, assigned: ["alice"], requested: ["alice"] });
    expect(order).toEqual(["assign", "review"]);
    expect(gh.addAssigneesCommand).toHaveBeenCalledWith(42, ["alice"]);
    expect(gh.addReviewersCommand).toHaveBeenCalledWith(42, ["alice"]);
  });

  test("only the review when the pull request already has an assignee", () => {
    const gh = make();
    expect(applyChanges({ gh, ...base, needAssignees: false })).toEqual({ dryRun: false, error: null, assigned: [], requested: ["alice"] });
    expect(gh.addAssigneesCommand).not.toHaveBeenCalled();
  });

  test("no review call without reviewers", () => {
    const gh = make();
    expect(applyChanges({ gh, ...base, reviewers: [] }).requested).toEqual([]);
    expect(gh.addReviewersCommand).not.toHaveBeenCalled();
  });

  test("a dry run writes nothing", () => {
    const gh = make();
    expect(applyChanges({ gh, ...base, dryRun: true })).toEqual({ dryRun: true, error: null, assigned: [], requested: [] });
    expect(gh.addAssigneesCommand).not.toHaveBeenCalled();
    expect(gh.addReviewersCommand).not.toHaveBeenCalled();
  });

  test("a failed assignment stops before the review", () => {
    const gh = make();
    gh.addAssigneesCommand.mockImplementation(() => { throw new Error("denied"); });
    expect(applyChanges({ gh, ...base })).toEqual({ dryRun: false, error: { stage: "assign", message: "denied" }, assigned: [], requested: [] });
    expect(gh.addReviewersCommand).not.toHaveBeenCalled();
  });

  test("a failed review keeps what was assigned", () => {
    const gh = make();
    gh.addReviewersCommand.mockImplementation(() => { throw new Error("not a collaborator"); });
    expect(applyChanges({ gh, ...base })).toEqual({
      dryRun: false, error: { stage: "review", message: "not a collaborator" }, assigned: ["alice"], requested: [],
    });
  });

  test("a failed review with an existing assignee assigned nothing", () => {
    const gh = make();
    gh.addReviewersCommand.mockImplementation(() => { throw new Error("x"); });
    expect(applyChanges({ gh, ...base, needAssignees: false }).assigned).toEqual([]);
  });
});
