import { describeError, isNoResponse } from "./errors.js";
import { isRateLimited, sendWithRetry } from "./retry.js";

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
  // GitHub treats owner and repo names without regard to case, so a repeat in another case is a duplicate.
  // The first spelling is kept.
  const unique = new Map();
  for (const entry of input.split(/[\s,]+/).filter(Boolean)) {
    if (!unique.has(entry.toLowerCase())) unique.set(entry.toLowerCase(), entry);
  }
  const entries = Array.from(unique.values());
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
// A failure on one target does not stop the others, except a rate limit: the next targets would be refused
// the same way, so they are skipped and no request is made for them. Returns the result of every target
// and the failed ones.
export async function dispatchToTargets({ send, targets, retries, retryDelay, log }) {
  const results = [];
  const failed = [];
  let rateLimited = false;
  for (const target of targets) {
    if (rateLimited) {
      results.push({ target, status: null, attempts: 0 });
      failed.push(`${target} (skipped after a rate limit)`);
      continue;
    }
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
      if (isRateLimited(error)) {
        rateLimited = true;
        log.warn("The rate limit applies to the token, so the remaining targets are skipped");
      }
    }
  }
  return { results, failed };
}
