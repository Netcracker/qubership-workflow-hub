import process from "node:process";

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

// The last part of a text, for an error message: a long output is cut at the start.
export function tail(text, limit = 4096) {
    const value = String(text ?? "").trim();
    return value.length > limit ? `…${value.slice(-limit)}` : value;
}
