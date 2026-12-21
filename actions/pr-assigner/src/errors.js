import process from "node:process";

const MAX_REASON = 200;
// A stated wait longer than this is not waited for.
export const MAX_WAIT_SECONDS = 10;

// Every text taken from gh goes through this before it is logged, put into the summary or an error message:
// tokens and the values of GH_TOKEN and GITHUB_TOKEN are replaced with ***.
export function redact(value, env = process.env) {
    let text = String(value ?? "");
    for (const secret of [env.GH_TOKEN, env.GITHUB_TOKEN]) {
        if (secret && secret.length >= 4) text = text.split(secret).join("***");
    }
    return text
        .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "***")
        .replace(/\bBearer\s+\S+/gi, "Bearer ***");
}

function textOf(error) {
    const stderr = error?.stderr ? String(error.stderr) : "";
    return `${error?.message ?? ""}\n${stderr}`;
}

// A status line of gh starts a line: "HTTP 502: Bad Gateway (https://api.github.com/...)".
const status = code => new RegExp(`(?:^|\\n)\\s*(?:gh: )?HTTP ${code}\\b`);

// The class of an error, from the process error code and exact patterns, never from a bare substring.
// kind: "temporary" | "rate-limit" | "never" | "unknown"; waitSeconds: a stated wait, when there is one.
// tooLong: the stated wait is longer than MAX_WAIT_SECONDS.
export function classifyError(error) {
    const text = textOf(error);
    const wait = /Retry-After:\s*(\d+)/i.exec(text) ?? /try again in (\d+) seconds?/i.exec(text);
    const waitSeconds = wait ? Number(wait[1]) : undefined;
    const tooLong = waitSeconds !== undefined && waitSeconds > MAX_WAIT_SECONDS;
    const result = kind => ({ kind, waitSeconds, tooLong: kind === "rate-limit" && tooLong });

    if (error?.code === "ENOENT") return result("never");
    if (error?.code === "ETIMEDOUT") return result("temporary");
    if (status(429).test(text) || (status(403).test(text) && /rate limit/i.test(text))) return result("rate-limit");
    if (status(401).test(text) || status(403).test(text) || status(404).test(text) || status(422).test(text)
        || /Could not resolve to a User/i.test(text)) return result("never");
    if (status("50[0234]").test(text)
        || /connection reset by peer/i.test(text) || /i\/o timeout/i.test(text) || /TLS handshake timeout/i.test(text)
        || /unexpected EOF/i.test(text) || /error connecting to api\.github\.com/i.test(text)) return result("temporary");
    return result("unknown");
}

// A short, safe reason for a log line: the class and the first line of the error, redacted and cut.
export function shortReason(error, info = classifyError(error)) {
    const first = redact(error?.message ?? String(error)).split("\n").find(line => line.trim() !== "") ?? "";
    const cut = first.length > MAX_REASON ? `${first.slice(0, MAX_REASON)}…` : first;
    return `${info.kind}: ${cut}`;
}
