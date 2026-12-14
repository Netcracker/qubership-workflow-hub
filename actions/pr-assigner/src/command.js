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

    addAssigneesCommand(prNumber, assignees) {
        const args = ["pr", "edit", toPrNumber(prNumber), ...assignees.map(user => `--add-assignee=${user}`)];
        return execFileSync("gh", args);
    }
}

export default GhCommand;
