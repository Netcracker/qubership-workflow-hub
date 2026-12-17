import process from "node:process";
import fs from "node:fs";
import path from "node:path";
import ConfigLoader from "./loader.js";
import log from "@qubership/action-logger";

const DEFAULT_CONFIG_PATH = ".qubership/pr-assigner-config.yml";
// The location used before .qubership/. Still read, so that existing repositories keep working.
const LEGACY_CONFIG_PATH = ".github/pr-assigner-config.yml";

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
    // The general rule is the one whose pattern is * or **, not one that merely starts with *. The last one applies.
    const generalRule = cleanedLines.findLast(line => ['*', '**'].includes(line.split(/\s+/, 1)[0]));
    const targetLine = generalRule ?? cleanedLines[cleanedLines.length - 1];
    // An empty result is reported by the caller, once for every source.
    if (!targetLine) return [];
    const tokens = targetLine.split(/\s+/).slice(1);
    const comment = tokens.findIndex(token => token.startsWith('#'));
    const owners = comment === -1 ? tokens : tokens.slice(0, comment);
    return owners.filter(user => user.trim() !== '');
}

// Candidates from the configuration file: { found: false } when no file is used, null when the action must stop.
function fromConfiguration(inputPath, tried) {
    // An explicit path is the only candidate; without it the default locations are tried in order.
    const files = inputPath ? [inputPath] : [DEFAULT_CONFIG_PATH, LEGACY_CONFIG_PATH];
    let ignored = false;
    for (const file of files) {
        if (!fs.existsSync(file)) continue;
        // The new default location must not break a repository that passed before: an unusable file there is skipped.
        const optional = !inputPath && file === DEFAULT_CONFIG_PATH;
        if (!optional) Object.assign(tried, { name: "configuration file", path: file });
        const config = new ConfigLoader().load(file, { optional });
        if (!config) {
            if (!optional) return null;
            ignored = true;
            continue;
        }
        if (!inputPath && file === LEGACY_CONFIG_PATH) {
            log.info(`ℹ️ ${LEGACY_CONFIG_PATH} is used. The default location is now ${DEFAULT_CONFIG_PATH}.`);
        }
        return {
            found: true,
            source: {
                kind: "configuration",
                name: "configuration file",
                label: `configuration file: ${file}`,
                path: file,
                entries: config.assignees ?? [],
                count: config.count,
                ghValues: true,
            },
        };
    }
    return { found: false, ignored };
}

function fromCodeowners(inputPath, ignored, tried) {
    const filePath = findCodeowners();
    const next = filePath ? ", using CODEOWNERS." : ".";
    if (inputPath) {
        log.warn(`⚠️ Configuration file ${inputPath} not found${next}`);
    } else {
        log.info(`ℹ️ No ${ignored ? "usable " : ""}configuration file found${next}`);
    }
    if (!filePath) {
        log.fail(`❗️ Can't find CODEOWNERS file.`);
        return null;
    }
    Object.assign(tried, { name: "CODEOWNERS file", path: filePath });
    let entries;
    try {
        entries = getUsersFromCodeowners(filePath);
    } catch (error) {
        log.fail(`❗️ Failed to read ${filePath}: ${error.message}`);
        return null;
    }
    return {
        kind: "codeowners",
        name: "CODEOWNERS file",
        label: "CODEOWNERS file",
        path: filePath,
        entries,
        ghValues: false,
    };
}

// Picks the one source of candidates: the assignees input, a configuration file or CODEOWNERS.
// Returns null when the action must stop; the reason is already reported.
// `tried` receives the source that was attempted, also when it fails, for the job summary.
export function readCandidates({ assigneesInput, inputPath, tried = {} }) {
    if (assigneesInput) {
        // One line is one entry, so a bad line does not take the others with it.
        return {
            kind: "input",
            name: "assignees input",
            label: "assignees input",
            entries: assigneesInput.split(/\r?\n/),
            ghValues: true,
        };
    }

    const config = fromConfiguration(inputPath, tried);
    if (!config) return null;
    return config.found ? config.source : fromCodeowners(inputPath, config.ignored, tried);
}
