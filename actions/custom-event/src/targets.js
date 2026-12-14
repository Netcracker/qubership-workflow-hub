import { describeError, isNoResponse } from "./errors.js";
import { sendWithRetry } from "./retry.js";

export const MAX_TARGETS = 20;

const SEGMENT = /^[A-Za-z0-9_.-]+$/;

// The messages never quote an entry, because the list is read as plain text.
// "." and ".." would be read as path steps in the API URL, so they are not accepted as a name.
function isValidTarget(entry) {
  const parts = entry.split("/");
  return parts.length === 2 && parts.every((part) => SEGMENT.test(part) && part !== "." && part !== "..");
}

// Returns null when no list is given, otherwise the unique targets in the order they were written.
export function parseTargets(input) {
  if (input.trim() === "") return null;
  const entries = Array.from(new Set(input.split(/[\s,]+/).filter(Boolean)));
  if (entries.length === 0) {
    throw new Error("targets must list at least one repository");
  }
  if (entries.length > MAX_TARGETS) {
    throw new Error(`targets lists ${entries.length} repositories, at most ${MAX_TARGETS} are allowed`);
  }
  if (!entries.every(isValidTarget)) {
    throw new Error("targets must list repositories as owner/repo, with letters, digits, dots, underscores and dashes");
  }
  return entries;
}

// Sends one request per target, one after another, with the retries of each target on their own.
// A failure on one target does not stop the others. Returns the result of every target and the failed ones.
export async function dispatchToTargets({ send, targets, retries, retryDelay, log }) {
  const results = [];
  const failed = [];
  for (const target of targets) {
    const [owner, repo] = target.split("/");
    const progress = { attempts: 0 };
    try {
      const { status } = await sendWithRetry(() => send(owner, repo), {
        retries,
        delaySeconds: retryDelay,
        log,
        progress,
      });
      results.push({ target, status, attempts: progress.attempts });
      log.success(`✅ ${target}: status ${status}`);
    } catch (error) {
      const noResponse = isNoResponse(error);
      results.push({ target, status: noResponse ? null : error.status, attempts: progress.attempts });
      failed.push(`${target} (${noResponse ? "no response" : `HTTP ${error.status}`})`);
      log.warn(`${target}: ${describeError(error)}`);
    }
  }
  return { results, failed };
}
