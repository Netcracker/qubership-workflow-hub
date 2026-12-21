import fs from "node:fs";
import process from "node:process";

function isObject(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The pull request of the event named by GITHUB_EVENT_PATH.
// Returns null when there is none: no variable, no file, no pull_request or one that is not an object.
// Throws an Error with a clear message when the file cannot be read or is not valid JSON.
export function readPullRequest() {
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (!eventPath) return null;

    let content;
    try {
        content = fs.readFileSync(eventPath, "utf8");
    } catch (error) {
        // A missing file is "no pull request", as before; any other failure is reported.
        if (error?.code === "ENOENT") return null;
        throw new Error(`Can't read the event payload: ${error.message}`);
    }

    let payload;
    try {
        payload = JSON.parse(content);
    } catch (error) {
        throw new Error(`Can't read the event payload: ${error.message}`);
    }
    if (!isObject(payload) || !isObject(payload.pull_request)) return null;
    return payload.pull_request;
}
