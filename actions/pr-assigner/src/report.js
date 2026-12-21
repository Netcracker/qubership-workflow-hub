import * as core from "@actions/core";
import log from "@qubership/action-logger";
import { writeSummary } from "./summary.js";

// The outputs are strings. They are set only at a successful end of the action.
// assignees holds the values passed to gh, so @me and @copilot stay as they are.
export function setOutputs({ assigned, assignees = [], reviewers = [], source = "" }) {
    core.setOutput("assignees", assignees.join(","));
    core.setOutput("reviewers", reviewers.join(","));
    core.setOutput("source", source);
    core.setOutput("assigned", String(assigned));
}

// Sets the result line of the summary and writes it.
export function createFinish(report) {
    return async result => {
        report.result = result;
        await writeSummary(report);
    };
}

const summaryOf = (done, reviewNote) => [done, reviewNote].filter(Boolean).join("; ");

// Reports what applyChanges did: the outputs, then the summary, then the log, in this order.
// A failure of a write fails the step; a failed review request after a done assignment still sets the outputs first.
export async function reportApplied({ applied, plan, report, finish }) {
    const { needAssignees, assignees, reviewers, source, number } = plan;

    if (applied.dryRun) {
        setOutputs({ assigned: false, assignees: needAssignees ? assignees : [], reviewers, source: source.kind });
        await finish(summaryOf(
            needAssignees ? `would assign ${assignees.join(", ")}` : "",
            reviewers.length > 0 ? `would request review from ${reviewers.join(", ")}` : "",
        ));
        if (needAssignees) log.success(`🔎 Dry run: would assign ${assignees.join(", ")} to PR #${number}`);
        if (reviewers.length > 0) log.success(`🔎 Dry run: would request review from ${reviewers.join(", ")} on PR #${number}`);
        return;
    }

    const { assigned, requested, error } = applied;
    if (error?.stage === "assign") {
        await finish("failed to assign, see the log");
        return log.fail(`❗️ Failed to assign users: ${error.message}`);
    }
    if (error?.stage === "review") {
        // Part of the work is done: the outputs and the summary tell what really happened, and the step fails.
        const done = needAssignees ? `assigned ${assigned.join(", ")}` : "nothing was assigned";
        try {
            setOutputs({ assigned: needAssignees, assignees: assigned, source: source.kind });
        } catch (outputError) {
            log.warn(`⚠️ Could not set the outputs: ${outputError.message}`);
        }
        report.reviewers = [];
        await finish(`${done}, but the review request failed`);
        return log.fail(`❗️ ${needAssignees ? `Assigned ${assigned.join(", ")}, but failed` : "Failed"} to request the review: ${error.message}`);
    }

    // The work is done by now: a failure here must not be reported as a failed assignment.
    try {
        setOutputs({ assigned: needAssignees, assignees: assigned, reviewers: requested, source: source.kind });
    } catch (outputError) {
        await finish(summaryOf(assigned.length > 0 ? `assigned ${assigned.join(", ")}` : "", requested.length > 0 ? `requested review from ${requested.join(", ")}` : "") + ", but the outputs could not be set");
        return log.fail(`❗️ The pull request is updated, but failed to set the outputs: ${outputError.message}`);
    }
    await finish(summaryOf(
        assigned.length > 0 ? `assigned ${assigned.join(", ")}` : "",
        requested.length > 0 ? `requested review from ${requested.join(", ")}` : "",
    ));
    if (assigned.length > 0) log.success(`✔️ Assigned ${assigned.length} user(s) to PR #${number}: ${assigned.join(", ")}`);
    if (requested.length > 0) log.success(`✔️ Requested review from ${requested.length} user(s) on PR #${number}: ${requested.join(", ")}`);
}
