import process from "node:process";
import * as core from "@actions/core";
import log from "@qubership/action-logger";

const MAX_ENTRIES = 20;
const MAX_TEXT = 200;

// The values come from files and inputs: keep them as plain text in an HTML table cell.
export function escapeCell(value) {
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    const cut = text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
    return cut.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function list(items) {
    if (items.length === 0) return "none";
    const shown = items.slice(0, MAX_ENTRIES).map(escapeCell).join(", ");
    return items.length > MAX_ENTRIES ? `${shown} and ${items.length - MAX_ENTRIES} more` : shown;
}

// Writes the job summary: where the candidates came from, who was skipped and why, who was assigned.
// Never fails the action; without GITHUB_STEP_SUMMARY (tests, local runs) it does nothing.
export async function writeSummary(report) {
    if (!process.env.GITHUB_STEP_SUMMARY) return;
    try {
        const rows = [
            ["Mode", report.dryRun ? "dry run" : "assignment"],
            ["Source", report.source ? escapeCell(report.source.label) : "not read"],
            ["Candidates", list(report.candidates)],
            ["Skipped", list(report.skipped)],
            ["Excluded", report.excluded ? "the author (self-assign is off)" : "none"],
            ["Result", escapeCell(report.result)],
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
