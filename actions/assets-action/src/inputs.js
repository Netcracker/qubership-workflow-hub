export const DEFAULT_GH_TIMEOUT = 600;
export const GH_TIMEOUT_RANGE = { min: 5, max: 3600 };

// gh-timeout in seconds: an empty value is the default, anything that is not a whole number in the range is an error.
export function parseGhTimeout(value) {
    const text = String(value ?? "").trim();
    if (text === "") return DEFAULT_GH_TIMEOUT;
    if (!/^[0-9]+$/.test(text)) return null;
    const seconds = Number(text);
    return seconds >= GH_TIMEOUT_RANGE.min && seconds <= GH_TIMEOUT_RANGE.max ? seconds : null;
}

export const GH_TIMEOUT_ERROR = `Input "gh-timeout" must be a whole number of seconds from ${GH_TIMEOUT_RANGE.min} to ${GH_TIMEOUT_RANGE.max}.`;

// GITHUB_TOKEN first, as in the earlier versions, then GH_TOKEN; a value of only spaces is not a token.
export function resolveToken(env) {
    for (const name of ["GITHUB_TOKEN", "GH_TOKEN"]) {
        const value = env[name]?.trim();
        if (value) return value;
    }
    return null;
}

// The numeric inputs: a missing or empty value is the default and 0 is a value like any other. A value that is not
// valid gives the default and a warning, not an error, so that a workflow that runs today does not start to fail.
export const NUMERIC_INPUTS = {
    retries: { fallback: 3, whole: true, expected: "a whole number, 0 or more" },
    "retry-delay-ms": { fallback: 1000, whole: true, expected: "a whole number, 0 or more" },
    factor: { fallback: 1, whole: false, expected: "a number, 0 or more" },
    "compression-level": { fallback: 9, whole: true, max: 9, expected: "a whole number from 0 to 9" },
};

export function parseNumber(name, value, warn) {
    const { fallback, whole, max = Number.MAX_SAFE_INTEGER, expected } = NUMERIC_INPUTS[name];
    const text = String(value ?? "").trim();
    if (text === "") return fallback;
    const pattern = whole ? /^[0-9]+$/ : /^([0-9]+(\.[0-9]*)?|\.[0-9]+)$/;
    if (pattern.test(text) && Number(text) <= max) return Number(text);
    warn(`⚠️ Input "${name}" must be ${expected}, got "${text}": the default ${fallback} is used.`);
    return fallback;
}

// dry-run is strict: a value read as "false" by mistake would publish. true or false in any letter case, else null.
// An input that is not set arrives as "false", the default of action.yml, so an empty value was set by the caller.
export function parseDryRun(value) {
    const normalized = String(value ?? "").trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return null;
}

export const DRY_RUN_ERROR = 'Input "dry-run" must be "true" or "false".';

// "owner/repo", as the runner sets GITHUB_REPOSITORY in every run; null for anything else.
export function parseRepository(value) {
    const [owner, repo, rest] = String(value ?? "").split("/");
    return owner && repo && rest === undefined ? { owner, repo } : null;
}
