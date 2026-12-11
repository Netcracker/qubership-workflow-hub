import { setTimeout as sleep } from "node:timers/promises";

export const MAX_RETRIES = 5;
export const MAX_RETRY_DELAY = 60;

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

// Only the status and a header are read. The text of a response can quote the payload, so it never is.
function retryAfterSeconds(error) {
  const value = error?.response?.headers?.["retry-after"];
  if (value === undefined || value === null) return null;
  const text = String(value).trim();
  return /^\d+$/.test(text) ? Number(text) : null;
}

// A failure is worth repeating when it can pass by itself: no response at all, a server error,
// a rate limit, or a 403 that says when to come back (a secondary rate limit).
export function isRetryable(error) {
  const status = error?.status;
  if (status === undefined || status === null) return true;
  if (RETRY_STATUSES.has(status)) return true;
  return status === 403 && retryAfterSeconds(error) !== null;
}

// The pause before repeat number "repeat" (1, 2, ...): delay * 2^(repeat - 1), at most MAX_RETRY_DELAY,
// or the longer wait that GitHub asked for. Returns null when GitHub asks for more than the maximum.
export function pauseSeconds(repeat, delaySeconds, error) {
  const backoff = Math.min(MAX_RETRY_DELAY, delaySeconds * 2 ** (repeat - 1));
  const asked = retryAfterSeconds(error);
  if (asked === null) return backoff;
  if (asked > MAX_RETRY_DELAY) return null;
  return Math.max(backoff, asked);
}

const describeFailure = (error) => (error?.status ? `HTTP ${error.status}` : "no response");

// Calls send() and repeats it after a retryable failure, at most "retries" times.
// progress.attempts counts the requests that were sent, also when the last one fails.
export async function sendWithRetry(send, { retries, delaySeconds, log, progress, wait = sleep }) {
  for (let attempt = 1; ; attempt += 1) {
    progress.attempts = attempt;
    try {
      return await send();
    } catch (error) {
      const pause = attempt <= retries && isRetryable(error) ? pauseSeconds(attempt, delaySeconds, error) : null;
      if (pause === null) {
        if (retries > 0) {
          log.info(`Giving up after ${attempt} attempt${attempt === 1 ? "" : "s"}`);
        }
        throw error;
      }
      log.info(`Attempt ${attempt} of ${retries + 1} failed (${describeFailure(error)}), retrying in ${pause} s`);
      await wait(pause * 1000);
    }
  }
}
