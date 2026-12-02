import * as core from "@actions/core";
import log from "@qubership/action-logger";

import { DEFAULT_CONFIG_PATH, DEFAULT_MAX_TAG_LENGTH, DEFAULT_REPLACE_SYMBOL, DEFAULT_SHORT_SHA_LENGTH } from "./defaults.js";

// Parses an integer input; returns null when it is not a number or is outside [min, max].
export function parseIntInRange(raw, { min = 1, max = Infinity } = {}) {
  const value = parseInt(raw, 10);
  return Number.isNaN(value) || value < min || value > max ? null : value;
}

export function readInputs() {
  return {
    ref: core.getInput("ref"),
    debug: ["true", "1", "yes", "on"].includes(core.getInput("debug")?.toLowerCase()),
    dryRun: core.getInput("dry-run") === "true",
    showReport: core.getInput("show-report") === "true",
    replaceSymbol: core.getInput("replace-symbol") || DEFAULT_REPLACE_SYMBOL,
    mergeTags: core.getInput("merge-tags") === "true",
    extraTags: core.getInput("extra-tags") || "",
    configPath: core.getInput("configuration-path") || DEFAULT_CONFIG_PATH,
    defaultTemplate: core.getInput("default-template"),
    defaultTag: core.getInput("default-tag"),
    tagMaxLength: core.getInput("tag-max-length"),
    failOnUnknownPlaceholder: core.getInput("fail-on-unknown-placeholder") === "true",
  };
}

export function resolveTagMaxLength(raw) {
  const value = parseIntInRange(raw, { min: 1 });
  if (value !== null) return value;
  if (raw) {
    log.warn(`Invalid tag-max-length value: ${raw}, fallback to ${DEFAULT_MAX_TAG_LENGTH}`);
  }
  return DEFAULT_MAX_TAG_LENGTH;
}

export function resolveShortShaLength(raw) {
  const value = parseIntInRange(raw, { min: 1, max: 40 });
  if (value !== null) return value;
  log.warn(`Invalid short-sha value: ${raw}, fallback to ${DEFAULT_SHORT_SHA_LENGTH}`);
  return DEFAULT_SHORT_SHA_LENGTH;
}
