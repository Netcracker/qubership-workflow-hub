import * as core from "@actions/core";
import log from "@qubership/action-logger";

import { DEFAULT_CONFIG_PATH, DEFAULT_MAX_TAG_LENGTH, DEFAULT_REPLACE_SYMBOL, DEFAULT_SHORT_SHA_LENGTH } from "./defaults.js";

// Parses an integer input; returns null when it is not a number or is outside [min, max].
export function parseIntInRange(raw, { min = 1, max = Infinity } = {}) {
  const value = parseInt(raw, 10);
  return Number.isNaN(value) || value < min || value > max ? null : value;
}

const TRUE_VALUES = ["true", "1", "yes", "on"];

// Boolean inputs are on for "true", "1", "yes" and "on" (any case); everything else, including an
// empty or a missing value, is off. core.getBooleanInput is not used because it throws on other values.
export function parseBoolean(raw) {
  return TRUE_VALUES.includes(String(raw ?? "").toLowerCase());
}

export function readInputs() {
  return {
    ref: core.getInput("ref"),
    debug: parseBoolean(core.getInput("debug")),
    dryRun: parseBoolean(core.getInput("dry-run")),
    showReport: parseBoolean(core.getInput("show-report")),
    replaceSymbol: core.getInput("replace-symbol") || DEFAULT_REPLACE_SYMBOL,
    mergeTags: parseBoolean(core.getInput("merge-tags")),
    extraTags: core.getInput("extra-tags") || "",
    configPath: core.getInput("configuration-path") || DEFAULT_CONFIG_PATH,
    defaultTemplate: core.getInput("default-template"),
    defaultTag: core.getInput("default-tag"),
    tagMaxLength: core.getInput("tag-max-length"),
    failOnUnknownPlaceholder: parseBoolean(core.getInput("fail-on-unknown-placeholder")),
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
