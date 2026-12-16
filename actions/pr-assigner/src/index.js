import process from "node:process";
import * as core from "@actions/core";
import * as github from "@actions/github";
import fs from "node:fs";
import path from "node:path";
import ConfigLoader from "./loader.js";
import GhCommand from "./command.js";
import log from "@qubership/action-logger";

function findCodeowners(startDir = process.cwd()) {
    const repoRoot = startDir;
    const candidates = [
        path.join(repoRoot, ".github", "CODEOWNERS"),
        path.join(repoRoot, "CODEOWNERS"),
        path.join(repoRoot, "docs", "CODEOWNERS"),
    ];

    for (const filePath of candidates) {
        if (fs.existsSync(filePath)) {
            return filePath;
        }
    }
    return null;
}

function getUsersFromCodeowners(codeownersPath) {
    log.info(`🔍 CODEOWNERS file found on: ${codeownersPath}`);
    const codeownersContent = fs.readFileSync(codeownersPath, 'utf8');
    const lines = codeownersContent.split('\n');

    const cleanedLines = lines
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'));
    const userLine = cleanedLines.find(line => line.startsWith('*'));
    const targetLine = userLine ?? cleanedLines[cleanedLines.length - 1];
    if (!targetLine) {
        log.fail(`❗️ No user found in CODEOWNERS file`);
        return [];
    }
    const tokens = targetLine.split(/\s+/).slice(1);
    const comment = tokens.findIndex(token => token.startsWith('#'));
    const owners = comment === -1 ? tokens : tokens.slice(0, comment);
    return owners.filter(user => user.trim() !== '');
}

// Values that gh itself understands in --add-assignee; they keep their leading @.
const GH_SPECIAL_ASSIGNEES = new Set(["@me", "@copilot"]);

// Why an entry cannot be an assignee, or null when it is passed to gh as it is.
function skipReason(user) {
    if (GH_SPECIAL_ASSIGNEES.has(user)) return null;
    if (user.includes("/")) return "a team, not a user";
    if (user.includes("@")) return "an e-mail address";
    return null;
}

const MAX_ASSIGNEES = 10;
const DEFAULT_CONFIG_PATH = ".qubership/pr-assigner-config.yml";
// The location used before .qubership/. Still read, so that existing repositories keep working.
const LEGACY_CONFIG_PATH = ".github/pr-assigner-config.yml";

function parseCount(value) {
    const text = String(value).trim();
    if (!/^[0-9]+$/.test(text)) return null;
    const count = Number(text);
    return count >= 1 && count <= MAX_ASSIGNEES ? count : null;
}

function shuffleArray(array) {
    for (let i = array.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [array[i], array[j]] = [array[j], array[i]];
    }
    return array;
}

async function run() {

    const pullRequest = github.context.payload.pull_request;

    if (!pullRequest) return log.fail("❗️ No pull request found in the context.");


    const inputPath = core.getInput("configuration-path");
    // An explicit path is the only candidate; without it the default locations are tried in order.
    const candidates = inputPath ? [inputPath] : [DEFAULT_CONFIG_PATH, LEGACY_CONFIG_PATH];

    const shuffleInput = core.getInput("shuffle");
    const inputCount = shuffleInput === "" ? undefined : parseCount(shuffleInput);
    if (inputCount === null) {
        return log.fail(`❗️ Input "shuffle" must be a whole number from 1 to ${MAX_ASSIGNEES}.`);
    }
    let count = inputCount ?? 1;
    const selfAssignInput = core.getInput("self-assign").toLowerCase();
    if (selfAssignInput !== "true" && selfAssignInput !== "false") {
        return log.fail(`❗️ Input "self-assign" must be "true" or "false".`);
    }
    const selfAssign = selfAssignInput === "true";

    let assignees = [];
    let sourceUsed = "CODEOWNERS file";
    let fromCodeowners = true;

    let config;
    let configurationPath;
    let ignored = false;
    for (const file of candidates) {
        if (!fs.existsSync(file)) continue;
        // The new default location must not break a repository that passed before: an unusable file there is skipped.
        const optional = !inputPath && file === DEFAULT_CONFIG_PATH;
        config = new ConfigLoader().load(file, { optional });
        if (config) {
            configurationPath = file;
            break;
        }
        if (!optional) return;
        ignored = true;
    }

    if (config) {
        if (!inputPath && configurationPath === LEGACY_CONFIG_PATH) {
            log.info(`ℹ️ ${LEGACY_CONFIG_PATH} is used. The default location is now ${DEFAULT_CONFIG_PATH}.`);
        }
        assignees = config.assignees ?? assignees;
        count = inputCount ?? config.count ?? count;
        sourceUsed = `configuration file: ${configurationPath}`;
        fromCodeowners = false;

    } else {
        const filePath = findCodeowners();
        const next = filePath ? ", using CODEOWNERS." : ".";
        if (inputPath) {
            log.warn(`⚠️ Configuration file ${inputPath} not found${next}`);
        } else {
            log.info(`ℹ️ No ${ignored ? "usable " : ""}configuration file found${next}`);
        }
        if (!filePath) return log.fail(`❗️ Can't find CODEOWNERS file.`);
        assignees = getUsersFromCodeowners(filePath);
    }

    log.dim(`Count for shuffle: ${count}`);
    log.dim(`Assignees: ${assignees}`);
    log.dim(`Source used: ${sourceUsed}`);


    // One entry must be one login: gh reads a comma-separated value as several users.
    // An entry with a double quote is dropped whole: gh reads the value as CSV, so the quotes change how it is split.
    const skipped = [];
    assignees = assignees.filter(entry => {
        const text = String(entry ?? "");
        if (text.includes('"')) skipped.push(`${text} (contains a double quote)`);
        return !text.includes('"');
    });
    assignees = assignees
        .flatMap(entry => String(entry ?? "").split(/[\s,]+/))
        // The leading @ is removed once, after splitting. Only the configuration file may use the gh values @me and @copilot.
        .map(user => (!fromCodeowners && GH_SPECIAL_ASSIGNEES.has(user) ? user : user.replace(/^@/, "")))
        .filter(user => user !== "");
    if (assignees.length === 0 && skipped.length === 0) return log.fail(`❗️ No assignees found in the configuration file.`);

    // Teams and e-mail addresses cannot be assigned: skip them.
    assignees = assignees.filter(user => {
        const reason = skipReason(user);
        if (reason) skipped.push(`${user} (${reason})`);
        return reason === null;
    });
    if (skipped.length > 0) {
        log.warn(`⚠️ Skipped entries that cannot be assigned: ${JSON.stringify(skipped)}`);
    }
    if (assignees.length === 0) return log.fail(`❗️ No assignees left: every entry was skipped.`);
    const seen = new Set();
    assignees = assignees.filter(user => {
        const key = user.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    const author = pullRequest.user.login;
    log.dim(`Pull request author: ${author}`);

    const authorLogin = author.toLowerCase();
    const isAuthor = user => user.toLowerCase() === authorLogin;
    const authorAssignee = assignees.filter(isAuthor);

    if (selfAssign && authorAssignee.length > 0) {
        assignees = authorAssignee;
        log.dim(`Author found in CODEOWNERS, assigning to self: ${assignees}`);
    }
    else {
        if (!selfAssign && authorAssignee.length > 0) {
            assignees = assignees.filter(user => !isAuthor(user));
            log.dim(`self-assign is off, the author is excluded: ${assignees}`);
            if (assignees.length === 0) {
                return log.info(`ℹ️ The author is the only candidate and self-assign is off, nobody is assigned.`);
            }
        }

        if (count > assignees.length) {
            log.warn(`⚠️ Requested ${count} assignees, but only ${assignees.length} available. Using ${assignees.length}.`);
            count = assignees.length;
        }

        if (assignees.length > 1) {
            assignees = shuffleArray(assignees);
        }
        assignees = assignees.slice(0, count);
    }

    try {
        const ghCommand = new GhCommand();
        const currentAssignees = ghCommand.getAssigneesCommand(pullRequest.number);

        if (currentAssignees && currentAssignees.length > 0) {
            log.success(`✔️ PR already has assignees: ${currentAssignees}`);
            return;
        }

        log.dim(`Final assignees to assign: ${assignees}`);
        ghCommand.addAssigneesCommand(pullRequest.number, assignees);

        log.success(`✔️ Assigned ${assignees.length} user(s) to PR #${pullRequest.number}: ${assignees.join(", ")}`);
    } catch (error) {
        log.fail(`❗️ Failed to assign users: ${error.message}`);
    }
}

export default run();
