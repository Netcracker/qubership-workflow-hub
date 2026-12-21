import { classifyError } from "./errors.js";

// Values gh understands but the state does not show as logins: they cannot be confirmed by a read.
const UNCONFIRMABLE = new Set(["@me", "@copilot"]);

function present(kind, state) {
    const logins = kind === "assign" ? state.assignees : [...(state.requested ?? []), ...(state.reviewed ?? [])];
    return new Set(logins.map(login => login.toLowerCase()));
}

// One write with the check of its result. The result of a write that ended with a timeout, a dropped connection
// or a 5xx is uncertain, so before every repeat, and once after the last attempt, the state is read again and only
// what is still missing is written. Returns { confirmed, failure, notes }; failure is null, or { message, unknown }.
async function writeWithCheck({ gh, kind, number, wanted }) {
    const write = kind === "assign" ? users => gh.writeAssignees(number, users) : users => gh.writeReviewers(number, users);
    const notes = [];
    let remaining = wanted;
    let confirmed = [];

    for (let attempt = 1; ; attempt++) {
        try {
            write(remaining);
            return { confirmed: wanted, failure: null, notes };
        } catch (error) {
            const message = gh.describe(error);
            const info = classifyError(error);
            if (!gh.canRetry(error)) return { confirmed, failure: { message, unknown: false }, notes };
            const last = attempt > gh.retries;
            // A rate limit rejects the call: nothing was applied, so the last attempt needs no check.
            if (info.kind === "rate-limit" && last) return { confirmed, failure: { message, unknown: false }, notes };

            let state;
            try {
                state = await gh.readState(number, { withReviews: kind === "review" });
            } catch {
                return { confirmed, failure: { message, unknown: true }, notes };
            }
            const there = present(kind, state);
            confirmed = wanted.filter(user => !UNCONFIRMABLE.has(user) && there.has(user.toLowerCase()));
            const missing = wanted.filter(user => UNCONFIRMABLE.has(user) || !there.has(user.toLowerCase()));
            if (missing.length === 0) {
                notes.push(`ℹ️ The ${kind === "assign" ? "assignment" : "review request"} was applied although gh reported an error.`);
                return { confirmed: wanted, failure: null, notes };
            }
            if (last) {
                const unconfirmable = missing.some(user => UNCONFIRMABLE.has(user));
                return { confirmed, failure: { message, unknown: confirmed.length === 0 && unconfirmable }, notes };
            }
            remaining = missing;
            await gh.backoff(attempt, error);
        }
    }
}

// The writes through gh, in a fixed order: the assignees first, then the review request.
// It does not touch core or the log: it returns what is confirmed and, when a write failed, the stage, the message
// and whether the result is unknown. With dryRun nothing is written.
export async function applyChanges({ gh, number, assignees, reviewers, needAssignees, dryRun }) {
    const result = { dryRun: false, error: null, assigned: [], requested: [], notes: [] };
    if (dryRun) return { ...result, dryRun: true };

    if (needAssignees) {
        const done = await writeWithCheck({ gh, kind: "assign", number, wanted: assignees });
        result.assigned = done.confirmed;
        result.notes.push(...done.notes);
        if (done.failure) {
            result.error = { stage: "assign", ...done.failure };
            return result;
        }
    }

    if (reviewers.length > 0) {
        const done = await writeWithCheck({ gh, kind: "review", number, wanted: reviewers });
        result.requested = done.confirmed;
        result.notes.push(...done.notes);
        if (done.failure) result.error = { stage: "review", ...done.failure };
    }
    return result;
}
