import { classifyError } from "./errors.js";

// Values gh understands but the state does not show as logins: they cannot be confirmed by a read.
const UNCONFIRMABLE = new Set(["@me", "@copilot"]);

function present(kind, state) {
    const logins = kind === "assign" ? state.assignees : [...(state.requested ?? []), ...(state.reviewed ?? [])];
    return new Set(logins.map(login => login.toLowerCase()));
}

// One write with the check of its result. The result of a write that ended with a timeout, a dropped connection
// or a 5xx is uncertain, so before every repeat, and once after the last attempt, the state is read again and only
// what is still missing is written. @me and @copilot cannot be matched to a login by a read, so a write that ended
// uncertain is never repeated for them: when they are part of such a write the result is unknown for them.
// Returns { confirmed, failure, notes }; failure is null, or { message, unknown }.
async function writeWithCheck({ gh, kind, number, wanted }) {
    const write = kind === "assign" ? users => gh.writeAssignees(number, users) : users => gh.writeReviewers(number, users);
    const notes = [];
    const verifiable = wanted.filter(user => !UNCONFIRMABLE.has(user));
    const unverifiable = wanted.length > verifiable.length;
    let remaining = wanted;
    let confirmed = [];
    let lost = false; // an uncertain write that included values that cannot be checked

    for (let attempt = 1; ; attempt++) {
        try {
            write(remaining);
            if (lost) {
                return { confirmed: verifiable, failure: { message: "the result of the first attempt for @me or @copilot cannot be checked", unknown: true }, notes };
            }
            return { confirmed: wanted, failure: null, notes };
        } catch (error) {
            const message = gh.describe(error);
            const info = classifyError(error);
            if (!gh.canRetry(error)) return { confirmed, failure: { message, unknown: false }, notes };
            const last = attempt > gh.retries;
            // A rate limit rejects the call: nothing was applied, so the last attempt needs no check.
            if (info.kind === "rate-limit" && last) return { confirmed, failure: { message, unknown: false }, notes };
            if (remaining.some(user => UNCONFIRMABLE.has(user))) lost = true;

            let state;
            try {
                state = await gh.readState(number, { withReviews: kind === "review" });
            } catch {
                return { confirmed, failure: { message, unknown: true }, notes };
            }
            const there = present(kind, state);
            confirmed = verifiable.filter(user => there.has(user.toLowerCase()));
            const missing = verifiable.filter(user => !there.has(user.toLowerCase()));
            if (missing.length === 0) {
                if (unverifiable) return { confirmed, failure: { message, unknown: true }, notes };
                notes.push(`ℹ️ The ${kind === "assign" ? "assignment" : "review request"} was applied although gh reported an error.`);
                return { confirmed: wanted, failure: null, notes };
            }
            if (last) return { confirmed, failure: { message, unknown: lost && confirmed.length === 0 }, notes };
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
