export const MAX_ASSIGNEES = 10;

export function parseCount(value) {
    const text = String(value).trim();
    if (!/^[0-9]+$/.test(text)) return null;
    const count = Number(text);
    return count >= 1 && count <= MAX_ASSIGNEES ? count : null;
}

// true or false in any letter case; null for anything else.
export function parseBoolean(value) {
    const normalized = String(value).toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return null;
}

// Reads and validates the inputs through getInput, in a fixed order.
// Returns { error } with the message of the first problem, or { values }.
export function readInputs(getInput) {
    const assigneesInput = getInput("assignees").trim();
    const inputPath = getInput("configuration-path");
    // The conflict is reported first, before the other inputs are checked or anything is read.
    if (assigneesInput && inputPath) {
        return { error: `Inputs "assignees" and "configuration-path" cannot be used together.` };
    }

    const shuffleInput = getInput("shuffle");
    const inputCount = shuffleInput === "" ? undefined : parseCount(shuffleInput);
    if (inputCount === null) {
        return { error: `Input "shuffle" must be a whole number from 1 to ${MAX_ASSIGNEES}.` };
    }

    const booleans = {};
    for (const [key, name] of [
        ["selfAssign", "self-assign"],
        ["dryRun", "dry-run"],
        ["skipDrafts", "skip-drafts"],
        ["requestReview", "request-review"],
        ["skipBots", "skip-bots"],
    ]) {
        const value = parseBoolean(getInput(name));
        if (value === null) return { error: `Input "${name}" must be "true" or "false".` };
        booleans[key] = value;
    }

    return { values: { assigneesInput, inputPath, inputCount, ...booleans } };
}
