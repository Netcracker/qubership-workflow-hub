import process from "node:process";
import * as core from "@actions/core";
import log from "@qubership/action-logger";

const MAX_ENTRIES = 20;
const MAX_TEXT = 200;
// A result lists at most ten logins of 39 characters, so it is cut only as a safety net.
const MAX_RESULT = 1000;
// A skipped value is cut before its reason is added, so the reason is never lost.
const MAX_VALUE = 100;

// The values come from files and inputs: keep them as plain text in an HTML table cell.
export function escapeCell(value, limit = MAX_TEXT) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    const cut = text.length > limit ? `${text.slice(0, limit)}…` : text;
    return cut.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function list(items, escape = true) {
    if (items.length === 0) return "none";
    const shown = items.slice(0, MAX_ENTRIES).map(item => (escape ? escapeCell(item) : item)).join(", ");
    return items.length > MAX_ENTRIES ? `${shown} and ${items.length - MAX_ENTRIES} more` : shown;
}

// Writes the job summary: where the candidates came from, who was skipped and why, who was assigned.
// Never fails the action; without GITHUB_STEP_SUMMARY (tests, local runs) it does nothing.
export async function writeSummary(report) {
    if (!process.env.GITHUB_STEP_SUMMARY) return;
    try {
        const rows = report.short
            ? [
                ["Mode", report.dryRun ? "dry run" : "assignment"],
                ["Result", escapeCell(report.result, MAX_RESULT)],
            ]
            : [
                ["Mode", report.dryRun ? "dry run" : "assignment"],
                ["Source", report.source ? escapeCell(report.source.path ? `${report.source.name}: ${report.source.path}` : report.source.name) : "not read"],
                ["Candidates", list(report.candidates)],
                ["Skipped", list(report.skippedEntries.map(({ value, reason }) => `${escapeCell(value, MAX_VALUE)} (${escapeCell(reason)})`), false)],
                ...(report.requestReview ? [["Reviewers", list(report.reviewers ?? [])]] : []),
                ["Excluded", report.excluded ? `${escapeCell(report.excluded)} (PR author, self-assign is off)` : "none"],
                ["Result", escapeCell(report.result, MAX_RESULT)],
            ];
        await core.summary
            .addHeading("PR Assigner", 2)
            .addTable([
                [{ data: "Item", header: true }, { data: "Content", header: true }],
                ...rows.map(([item, content]) => [item, content]),
            ])
            .write();
    } catch (error) {
        log.warn(`⚠️ Could not write the job summary: ${error.message}`);
    }
}
