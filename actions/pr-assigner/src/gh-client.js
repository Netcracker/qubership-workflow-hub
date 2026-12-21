import { setTimeout } from "node:timers";
import { classifyError, redact, shortReason } from "./errors.js";

const defaultSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Pauses before the repeats of a read: 1 s, then 2 s.
const READ_PAUSES_MS = [1000, 2000];

// The gh calls of one run. Only the read of the pull request is repeated, and only for a temporary failure
// (a timeout, a 5xx, a dropped connection, a rate limit with a short wait). A write is never repeated:
// it ends the action with the error, and the workflow can be run again.
export class GhClient {
    constructor({ command, sleep = defaultSleep, warn = () => {} }) {
        this.command = command;
        this.sleep = sleep;
        this.warn = warn;
    }

    isTemporary(error) {
        const info = classifyError(error);
        return (info.kind === "temporary" || info.kind === "rate-limit") && !info.tooLong;
    }

    async readState(number) {
        for (let attempt = 0; ; attempt++) {
            try {
                return this.command.getStateCommand(number);
            } catch (error) {
                if (attempt >= READ_PAUSES_MS.length || !this.isTemporary(error)) throw error;
                this.warn(`⚠️ gh failed (${shortReason(error)}); trying again in ${READ_PAUSES_MS[attempt] / 1000} s.`);
                await this.sleep(READ_PAUSES_MS[attempt]);
            }
        }
    }

    addAssigneesCommand(number, users) {
        return this.command.addAssigneesCommand(number, users);
    }

    addReviewersCommand(number, users) {
        return this.command.addReviewersCommand(number, users);
    }

    // The message of an error from gh, without tokens.
    describe(error) {
        return redact(error?.message ?? String(error));
    }
}
