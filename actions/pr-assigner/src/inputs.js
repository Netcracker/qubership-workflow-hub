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

// A whole number in a range; an empty value is the default; null for anything else.
export function parseRange(value, { min, max, fallback }) {
    const text = String(value ?? "").trim();
    if (text === "") return fallback;
    if (!/^[0-9]+$/.test(text)) return null;
    const number = Number(text);
    return number >= min && number <= max ? number : null;
}

export const DEFAULT_GH_TIMEOUT = 60;
export const GH_TIMEOUT_RANGE = { min: 5, max: 600 };
export const RETRIES_RANGE = { min: 0, max: 3 };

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

    const ghTimeout = parseRange(getInput("gh-timeout"), { ...GH_TIMEOUT_RANGE, fallback: DEFAULT_GH_TIMEOUT });
    if (ghTimeout === null) {
        return { error: `Input "gh-timeout" must be a whole number of seconds from ${GH_TIMEOUT_RANGE.min} to ${GH_TIMEOUT_RANGE.max}.` };
    }
    const retries = parseRange(getInput("retries"), { ...RETRIES_RANGE, fallback: 0 });
    if (retries === null) {
        return { error: `Input "retries" must be a whole number from ${RETRIES_RANGE.min} to ${RETRIES_RANGE.max}.` };
    }

    return { values: { assigneesInput, inputPath, inputCount, ...booleans, ghTimeout, retries } };
}
