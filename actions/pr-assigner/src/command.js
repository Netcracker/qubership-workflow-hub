import { execFileSync } from "node:child_process";

function toPrNumber(value) {
    const number = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    if (!Number.isSafeInteger(number) || number < 1) {
        throw new Error("Pull request number must be a positive integer");
    }
    return String(number);
}

class GhCommand {
    getAssigneesCommand(prNumber) {
        const args = ["pr", "view", toPrNumber(prNumber), "--json", "assignees", "--jq", '.assignees | map(.login) | join(" ")'];
        return execFileSync("gh", args).toString().trim();
    }

    // The assignees and the review requests in one call: { assignees: [logins], reviewRequests: number }.
    // A request for a user or for a team counts as one.
    getStateCommand(prNumber) {
        const args = ["pr", "view", toPrNumber(prNumber), "--json", "assignees,reviewRequests"];
        const state = JSON.parse(execFileSync("gh", args).toString());
        return {
            assignees: (state.assignees ?? []).map(user => user.login),
            reviewRequests: (state.reviewRequests ?? []).length,
        };
    }

    addAssigneesCommand(prNumber, assignees) {
        const args = ["pr", "edit", toPrNumber(prNumber), ...assignees.map(user => `--add-assignee=${user}`)];
        return execFileSync("gh", args);
    }

    addReviewersCommand(prNumber, reviewers) {
        const args = ["pr", "edit", toPrNumber(prNumber), ...reviewers.map(user => `--add-reviewer=${user}`)];
        return execFileSync("gh", args);
    }
}

export default GhCommand;
