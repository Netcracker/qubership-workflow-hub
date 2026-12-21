import * as core from "@actions/core";
import log from "@qubership/action-logger";
import { applyChanges } from "./apply.js";
import { chooseUsers } from "./choose.js";
import GhCommand from "./command.js";
import { decideNeeds, getSkipReason } from "./decide.js";
import { readPullRequest } from "./event.js";
import { readInputs } from "./inputs.js";
import { createFinish, reportApplied, setOutputs } from "./report.js";
import { readCandidates } from "./sources.js";

// Reads the assignees and the review requests of the pull request: the stage that talks to GitHub before the decision.
function readState(gh, number, requestReview) {
    // Without request-review the state is read as before, with the same single call.
    if (requestReview) {
        const state = gh.getStateCommand(number);
        return { currentAssignees: state.assignees.join(" "), hasReviewRequests: state.reviewRequests > 0 };
    }
    return { currentAssignees: gh.getAssigneesCommand(number), hasReviewRequests: false };
}

export async function run() {
    // Inputs: the event, then the values, validated in a fixed order.
    let pullRequest;
    try {
        pullRequest = readPullRequest();
    } catch (error) {
        return log.fail(`❗️ ${error.message}`);
    }
    if (!pullRequest) return log.fail("❗️ No pull request found in the context.");

    const inputs = readInputs(name => core.getInput(name));
    if (inputs.error) return log.fail(`❗️ ${inputs.error}`);
    const { assigneesInput, inputPath, inputCount, selfAssign, dryRun, skipDrafts, requestReview, skipBots } = inputs.values;

    const report = { dryRun, source: null, candidates: [], skipped: [], skippedEntries: [], requestReview, reviewers: [], excluded: "", short: false, result: "" };
    const finish = createFinish(report);

    // Decide: nothing to do for a draft or a bot, from the event, before any gh call.
    const whySkipped = getSkipReason(pullRequest, skipDrafts, skipBots);
    if (whySkipped) {
        report.short = true;
        setOutputs({ assigned: false });
        await finish(`skipped: ${whySkipped}`);
        return log.info(`ℹ️ Skipped: ${whySkipped}.`);
    }

    // Decide: what is needed, from the state of the pull request.
    const ghCommand = new GhCommand();
    let state;
    try {
        state = readState(ghCommand, pullRequest.number, requestReview);
    } catch (error) {
        return log.fail(`❗️ Failed to read the assignees of the pull request: ${error.message}`);
    }
    const { currentAssignees } = state;
    const { needAssignees, needReviewers } = decideNeeds({ requestReview, ...state });
    if (!needAssignees && !needReviewers) {
        report.short = true;
        setOutputs({ assigned: false });
        await finish(`already assigned: ${currentAssignees}`);
        return log.success(requestReview
            ? `✔️ PR already has assignees (${currentAssignees}) and review requests`
            : `✔️ PR already has assignees: ${currentAssignees}`);
    }

    // The source of the candidates.
    const tried = {};
    const source = readCandidates({ assigneesInput, inputPath, tried });
    if (!source) {
        if (tried.name) report.source = tried;
        await finish("failed to load the source, see the log");
        return;
    }
    report.source = source;

    // Choose the users.
    const chosen = chooseUsers({ source, author: pullRequest.user?.login, selfAssign, inputCount, needReviewers });
    for (const [level, text] of chosen.logs) log[level](text);
    report.skipped = chosen.skipped;
    report.skippedEntries = chosen.skippedEntries;
    report.excluded = chosen.excluded;
    report.candidates = chosen.candidates;
    if (chosen.failure) {
        await finish(chosen.failure.summary);
        return log.fail(`❗️ ${chosen.failure.message}`);
    }
    if (chosen.nobody) {
        setOutputs({ assigned: false, source: source.kind });
        await finish("nobody: the author is the only candidate and self-assign is off");
        return log.info(`ℹ️ The author is the only candidate and self-assign is off, nobody is assigned.`);
    }
    report.reviewers = chosen.reviewers;

    // Apply, then report.
    const plan = { needAssignees, assignees: chosen.assignees, reviewers: chosen.reviewers, source, number: pullRequest.number };
    const applied = applyChanges({ gh: ghCommand, number: plan.number, dryRun, ...plan });
    await reportApplied({ applied, plan, report, finish });
}
