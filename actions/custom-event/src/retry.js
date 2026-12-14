import { setTimeout as sleep } from "node:timers/promises";
import { isNoResponse } from "./errors.js";

export const MAX_RETRIES = 5;
export const MAX_RETRY_DELAY = 60;

const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);

// Only the status and the headers are read. The text of a response can quote the payload, so it never is.
function header(error, name) {
  const value = error?.response?.headers?.[name];
  return value === undefined || value === null ? null : String(value).trim();
}

// How long GitHub asks to wait, in seconds, or null when the failure is not a rate limit.
// The headers of the GitHub documentation for exceeding a rate limit are all taken into account and the longest
// wait wins, because a response can carry both: retry-after, and the time until x-ratelimit-reset when
// x-ratelimit-remaining is 0. A 429 that carries neither header waits at least a minute.
function rateLimitWait(error) {
  const waits = [];
  const retryAfter = header(error, "retry-after");
  if (retryAfter !== null && /^\d+$/.test(retryAfter)) waits.push(Number(retryAfter));
  if (header(error, "x-ratelimit-remaining") === "0") {
    const reset = header(error, "x-ratelimit-reset");
    if (reset !== null && /^\d+$/.test(reset)) {
      waits.push(Math.max(1, Number(reset) - Math.floor(Date.now() / 1000)));
    } else {
      waits.push(MAX_RETRY_DELAY);
    }
  }
  if (waits.length === 0) return error?.status === 429 ? MAX_RETRY_DELAY : null;
  return Math.max(...waits);
}

// A failure is worth repeating when it can pass by itself: no response at all, a server error,
// or a rate limit (a 429, or a 403 that says when to come back).
export function isRetryable(error) {
  if (isNoResponse(error)) return true;
  if (RETRY_STATUSES.has(error.status)) return true;
  return error.status === 403 && rateLimitWait(error) !== null;
}

// A rate limit is not a problem of one target: the next request of the same token would be refused too.
export function isRateLimited(error) {
  return !isNoResponse(error) && (error.status === 429 || (error.status === 403 && rateLimitWait(error) !== null));
}

// The pause before repeat number "repeat" (1, 2, ...): delay * 2^(repeat - 1), at most MAX_RETRY_DELAY,
// or the longer wait that GitHub asked for. Returns null when GitHub asks for more than the maximum.
export function pauseSeconds(repeat, delaySeconds, error) {
  const backoff = Math.min(MAX_RETRY_DELAY, delaySeconds * 2 ** (repeat - 1));
  const asked = rateLimitWait(error);
  if (asked === null) return backoff;
  if (asked > MAX_RETRY_DELAY) return null;
  return Math.max(backoff, asked);
}

const describeFailure = (error) => (isNoResponse(error) ? "no response" : `HTTP ${error.status}`);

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
