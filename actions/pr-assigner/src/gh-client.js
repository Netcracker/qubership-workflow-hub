import { setTimeout } from "node:timers";
import { classifyError, MAX_WAIT_SECONDS, redact, shortReason } from "./errors.js";

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const BASE_DELAY_MS = 1000;

// The gh calls of one run: reads are repeated on a temporary error, writes are only counted (apply.js decides
// about their repeats, because a write needs a check of the state first). Every call is counted against a budget.
export class GhClient {
    constructor({ command, retries = 0, sleep = defaultSleep, warn = () => {} }) {
        this.command = command;
        this.retries = retries;
        this.sleep = sleep;
        this.warn = warn;
        this.calls = 0;
    }

    // The upper bound of the gh calls of one run: the first read, then two writes (assign, review), each with at most
    // retries + 1 attempts and, before each repeat and after the last attempt, one re-read of retries + 1 attempts.
    static maxCalls(retries) {
        const attempts = retries + 1;
        return attempts + 2 * attempts * (attempts + 1);
    }

    count() {
        this.calls += 1;
        if (this.calls > GhClient.maxCalls(this.retries)) throw new Error("The number of gh calls is over the limit");
    }

    // The pause before the next attempt: 1 s, 2 s, 4 s. The warning names the class and a short reason, never the whole output.
    async backoff(attempt, error) {
        const info = classifyError(error);
        const delay = BASE_DELAY_MS * 2 ** (attempt - 1);
        this.warn(`⚠️ gh failed (${shortReason(error, info)}); attempt ${attempt} of ${this.retries + 1}, trying again in ${delay / 1000} s.`);
        await this.sleep(delay);
    }

    // True when the error may be tried again. A stated wait that is too long is never waited for.
    canRetry(error) {
        const info = classifyError(error);
        return (info.kind === "temporary" || info.kind === "rate-limit") && !info.tooLong;
    }

    // A message that says why a rate limit was not waited for.
    describe(error) {
        const info = classifyError(error);
        const text = redact(error?.message ?? String(error));
        return info.tooLong ? `${text} (GitHub asks to wait ${info.waitSeconds} s, more than ${MAX_WAIT_SECONDS} s: not retried)` : text;
    }

    async readState(number, { withReviews = false } = {}) {
        for (let attempt = 1; ; attempt++) {
            this.count();
            try {
                return withReviews ? this.command.getStateCommand(number, { withReviews }) : this.command.getStateCommand(number);
            } catch (error) {
                if (attempt > this.retries || !this.canRetry(error)) throw error;
                await this.backoff(attempt, error);
            }
        }
    }

    writeAssignees(number, users) {
        this.count();
        return this.command.addAssigneesCommand(number, users);
    }

    writeReviewers(number, users) {
        this.count();
        return this.command.addReviewersCommand(number, users);
    }
}
