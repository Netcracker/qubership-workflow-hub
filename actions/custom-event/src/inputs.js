import process from "node:process";

export function parseClientPayload(input) {
  try {
    return JSON.parse(input);
  } catch {
    // The JSON.parse message quotes a fragment of the input, so it must not be reported.
    throw new Error("Failed to parse client_payload: the value is not valid JSON");
  }
}

// Strict on purpose: a mistyped value must never be read as false, because that would turn a dry run
// into a real dispatch. An empty value selects the default (false).
export function parseBooleanInput(value, name) {
  const normalized = value.trim().toLowerCase();
  if (normalized === "") return false;
  if (normalized === "true") return true;
  if (normalized === "false") return false;
  throw new Error(`${name} must be true or false`);
}

// Strict, like the boolean inputs: an empty value selects the default, anything that is not an
// integer in the range fails the action.
export function parseIntegerInput(value, name, { min, max, fallback }) {
  const text = value.trim();
  if (text === "") return fallback;
  const number = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(number >= min && number <= max)) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return number;
}

export function resolveToken(input) {
  const token = input || process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error("GitHub token is required: set the github-token input or the GITHUB_TOKEN environment variable");
  }
  return token;
}
