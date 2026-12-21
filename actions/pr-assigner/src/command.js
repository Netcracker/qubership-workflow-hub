import { execFileSync } from "node:child_process";

function toPrNumber(value) {
    const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    if (!Number.isSafeInteger(number) || number < 1) {
        throw new Error("Pull request number must be a positive integer");
    }
    return String(number);
}

const DEFAULT_TIMEOUT_MS = 60000;

const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);
const invalid = () => new Error("Unexpected response of gh pr view");

// A list of objects that each pass the check, or an error: the structure of the gh JSON is checked, not trusted.
function list(value, check) {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || !value.every(entry => isObject(entry) && check(entry))) throw invalid();
    return value;
}

class GhCommand {
    // Every call has a timeout; a call that does not end is killed (SIGKILL) and fails with ETIMEDOUT.
    constructor({ timeoutMs = DEFAULT_TIMEOUT_MS, executable = "gh", env } = {}) {
        this.executable = executable;
        this.options = { timeout: timeoutMs, killSignal: "SIGKILL", ...(env ? { env } : {}) };
    }

    run(args) {
        return execFileSync(this.executable, args, this.options);
    }

    // The state of the pull request in one call:
    // { assignees: [logins], reviewRequests: number, requested: [logins or team slugs], reviewed: [logins] }.
    // A request for a user or for a team counts as one. reviewed is read only with withReviews.
    getStateCommand(prNumber, { withReviews = false } = {}) {
        const fields = withReviews ? "assignees,reviewRequests,reviews" : "assignees,reviewRequests";
        const args = ["pr", "view", toPrNumber(prNumber), "--json", fields];
        const state = JSON.parse(this.run(args).toString());
        if (!isObject(state)) throw invalid();
        const assignees = list(state.assignees, user => typeof user.login === "string");
        const requests = list(state.reviewRequests, entry => typeof entry.login === "string" || typeof entry.slug === "string");
        const reviews = withReviews ? list(state.reviews, review => review.author === null || (isObject(review.author) && typeof review.author.login === "string")) : [];
        return {
            assignees: assignees.map(user => user.login),
            reviewRequests: requests.length,
            requested: requests.map(entry => entry.login ?? entry.slug),
            reviewed: reviews.filter(review => review.author).map(review => review.author.login),
        };
    }

    addAssigneesCommand(prNumber, assignees) {
        const args = ["pr", "edit", toPrNumber(prNumber), ...assignees.map(user => `--add-assignee=${user}`)];
        return this.run(args);
    }

    addReviewersCommand(prNumber, reviewers) {
        const args = ["pr", "edit", toPrNumber(prNumber), ...reviewers.map(user => `--add-reviewer=${user}`)];
        return this.run(args);
    }
}

export default GhCommand;
