import * as core from "@actions/core";
import * as github from "@actions/github";
import { readCandidates } from "./sources.js";
import { writeSummary } from "./summary.js";
import GhCommand from "./command.js";
import log from "@qubership/action-logger";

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
function parseCount(value) {
    const text = String(value).trim();
    if (!/^[0-9]+$/.test(text)) return null;
    const count = Number(text);
    return count >= 1 && count <= MAX_ASSIGNEES ? count : null;
}

// true or false in any letter case; null for anything else.
function parseBoolean(value) {
    const normalized = String(value).toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    return null;
}

// The outputs are strings. They are set only at a successful end of the action.
// assignees holds the values passed to gh, so @me and @copilot stay as they are.
function setOutputs({ assigned, assignees = [], source = "" }) {
    core.setOutput("assignees", assignees.join(","));
    core.setOutput("source", source);
    core.setOutput("assigned", String(assigned));
}

// Skips only on an explicit match: a missing field never skips a pull request.
function getSkipReason(pullRequest, skipDrafts, skipBots) {
    if (skipDrafts && pullRequest.draft === true) return "the pull request is a draft";
    if (skipBots && pullRequest.user?.type === "Bot") return "the pull request was opened by a bot";
    return null;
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


    const assigneesInput = core.getInput("assignees").trim();
    const inputPath = core.getInput("configuration-path");
    // The conflict is reported first, before the other inputs are checked or anything is read.
    if (assigneesInput && inputPath) {
        return log.fail(`❗️ Inputs "assignees" and "configuration-path" cannot be used together.`);
    }

    const shuffleInput = core.getInput("shuffle");
    const inputCount = shuffleInput === "" ? undefined : parseCount(shuffleInput);
    if (inputCount === null) {
        return log.fail(`❗️ Input "shuffle" must be a whole number from 1 to ${MAX_ASSIGNEES}.`);
    }
    let count = inputCount ?? 1;
    const selfAssign = parseBoolean(core.getInput("self-assign"));
    if (selfAssign === null) {
        return log.fail(`❗️ Input "self-assign" must be "true" or "false".`);
    }
    const dryRun = parseBoolean(core.getInput("dry-run"));
    if (dryRun === null) {
        return log.fail(`❗️ Input "dry-run" must be "true" or "false".`);
    }
    const skipDrafts = parseBoolean(core.getInput("skip-drafts"));
    if (skipDrafts === null) {
        return log.fail(`❗️ Input "skip-drafts" must be "true" or "false".`);
    }
    const skipBots = parseBoolean(core.getInput("skip-bots"));
    if (skipBots === null) {
        return log.fail(`❗️ Input "skip-bots" must be "true" or "false".`);
    }

    const report = { dryRun, source: null, candidates: [], skipped: [], skippedEntries: [], excluded: "", short: false, result: "" };
    const finish = async result => {
        report.result = result;
        await writeSummary(report);
    };

    // Nothing to do for a draft or a bot: decided from the event, before any gh call.
    const whySkipped = getSkipReason(pullRequest, skipDrafts, skipBots);
    if (whySkipped) {
        report.short = true;
        setOutputs({ assigned: false });
        await finish(`skipped: ${whySkipped}`);
        return log.info(`ℹ️ Skipped: ${whySkipped}.`);
    }

    // A pull request that already has an assignee needs nothing: no source is read and nothing is drawn.
    const ghCommand = new GhCommand();
    let currentAssignees;
    try {
        currentAssignees = ghCommand.getAssigneesCommand(pullRequest.number);
    } catch (error) {
        return log.fail(`❗️ Failed to read the assignees of the pull request: ${error.message}`);
    }
    if (currentAssignees && currentAssignees.length > 0) {
        report.short = true;
        setOutputs({ assigned: false });
        await finish(`already assigned: ${currentAssignees}`);
        return log.success(`✔️ PR already has assignees: ${currentAssignees}`);
    }

    const tried = {};
    const source = readCandidates({ assigneesInput, inputPath, tried });
    if (!source) {
        if (tried.name) report.source = tried;
        await finish("failed to load the source, see the log");
        return;
    }
    report.source = source;
    let assignees = source.entries;
    count = inputCount ?? source.count ?? count;

    log.dim(`Count for shuffle: ${count}`);
    log.dim(`Assignees: ${assignees}`);
    log.dim(`Source used: ${source.label}`);


    // One entry must be one login: gh reads a comma-separated value as several users.
    // An entry with a double quote is dropped whole: gh reads the value as CSV, so the quotes change how it is split.
    const skipped = report.skipped;
    assignees = assignees.filter(entry => {
        const text = String(entry ?? "");
        if (text.includes('"')) {
            skipped.push(`${text} (contains a double quote)`);
            report.skippedEntries.push({ value: text, reason: "contains a double quote" });
        }
        return !text.includes('"');
    });
    assignees = assignees
        .flatMap(entry => String(entry ?? "").split(/[\s,]+/))
        // The leading @ is removed once, after splitting. The configuration file and the input may use the gh values @me and @copilot, CODEOWNERS may not.
        .map(user => (source.ghValues && GH_SPECIAL_ASSIGNEES.has(user) ? user : user.replace(/^@/, "")))
        .filter(user => user !== "");
    if (assignees.length === 0 && skipped.length === 0) {
        await finish("failed: no assignees in the source");
        return log.fail(`❗️ No assignees found in the ${source.name}.`);
    }

    // Teams and e-mail addresses cannot be assigned: skip them.
    assignees = assignees.filter(user => {
        const reason = skipReason(user);
        if (reason) {
            skipped.push(`${user} (${reason})`);
            report.skippedEntries.push({ value: user, reason });
        }
        return reason === null;
    });
    if (skipped.length > 0) {
        log.warn(`⚠️ Skipped entries that cannot be assigned: ${JSON.stringify(skipped)}`);
    }
    if (assignees.length === 0) {
        await finish("failed: every entry was skipped");
        return log.fail(`❗️ No assignees left in the ${source.name}: every entry was skipped.`);
    }
    const seen = new Set();
    assignees = assignees.filter(user => {
        const key = user.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });

    const author = pullRequest.user?.login;
    if (!author) {
        await finish("failed: the author of the pull request is unknown");
        return log.fail("❗️ Can't read the author of the pull request.");
    }
    log.dim(`Pull request author: ${author}`);

    const authorLogin = author.toLowerCase();
    const isAuthor = user => user.toLowerCase() === authorLogin;
    const authorAssignee = assignees.filter(isAuthor);

    if (selfAssign && authorAssignee.length > 0) {
        assignees = authorAssignee;
        report.candidates = [...assignees];
        log.dim(`The author is in the list, assigning to self: ${assignees}`);
    }
    else {
        if (!selfAssign && authorAssignee.length > 0) {
            assignees = assignees.filter(user => !isAuthor(user));
            report.excluded = author;
            log.dim(`self-assign is off, the author is excluded: ${assignees}`);
            if (assignees.length === 0) {
                setOutputs({ assigned: false, source: source.kind });
                await finish("nobody: the author is the only candidate and self-assign is off");
                return log.info(`ℹ️ The author is the only candidate and self-assign is off, nobody is assigned.`);
            }
        }

        report.candidates = [...assignees];

        if (count > assignees.length) {
            log.warn(`⚠️ Requested ${count} assignees, but only ${assignees.length} available. Using ${assignees.length}.`);
            count = assignees.length;
        }

        if (assignees.length > 1) {
            assignees = shuffleArray(assignees);
        }
        assignees = assignees.slice(0, count);
    }

    log.dim(`Final assignees to assign: ${assignees}`);
    // Everything above runs as in a real run; only the write is skipped.
    if (dryRun) {
        setOutputs({ assigned: false, assignees, source: source.kind });
        await finish(`would assign ${assignees.join(", ")}`);
        return log.success(`🔎 Dry run: would assign ${assignees.join(", ")} to PR #${pullRequest.number}`);
    }
    try {
        ghCommand.addAssigneesCommand(pullRequest.number, assignees);
    } catch (error) {
        await finish("failed to assign, see the log");
        return log.fail(`❗️ Failed to assign users: ${error.message}`);
    }

    // The users are assigned by now: a failure here must not be reported as a failed assignment.
    try {
        setOutputs({ assigned: true, assignees, source: source.kind });
    } catch (error) {
        await finish(`assigned ${assignees.join(", ")}, but the outputs could not be set`);
        return log.fail(`❗️ Assigned ${assignees.join(", ")}, but failed to set the outputs: ${error.message}`);
    }
    await finish(`assigned ${assignees.join(", ")}`);
    log.success(`✔️ Assigned ${assignees.length} user(s) to PR #${pullRequest.number}: ${assignees.join(", ")}`);
}

export default run();
