import { redact } from "./errors.js";

// The writes through gh, in a fixed order: the assignees first, then the review request.
// It does not touch core or the log: it returns what was done and, when a write failed, the stage and the message.
// With dryRun nothing is written.
export function applyChanges({ gh, number, assignees, reviewers, needAssignees, dryRun }) {
    if (dryRun) return { dryRun: true, error: null, assigned: [], requested: [] };

    if (needAssignees) {
        try {
            gh.addAssigneesCommand(number, assignees);
        } catch (error) {
            return { dryRun: false, error: { stage: "assign", message: redact(error.message) }, assigned: [], requested: [] };
        }
    }
    const assigned = needAssignees ? assignees : [];

    if (reviewers.length > 0) {
        try {
            gh.addReviewersCommand(number, reviewers);
        } catch (error) {
            return { dryRun: false, error: { stage: "review", message: redact(error.message) }, assigned, requested: [] };
        }
    }
    return { dryRun: false, error: null, assigned, requested: reviewers };
}
