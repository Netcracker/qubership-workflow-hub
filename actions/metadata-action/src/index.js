import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";

import ConfigLoader from "./loader.js";
import RefNormalizer from "./extractor.js";
import Report from "./report.js";

// --- constants ---

const DEFAULT_MAX_TAG_LENGTH = 128;
const DEFAULT_SHORT_SHA_LENGTH = 7;
const DEFAULT_TEMPLATE = "{{ref-name}}-{{timestamp}}-{{runNumber}}";
const DEFAULT_DIST_TAG = "latest";
const DEFAULT_REPLACE_SYMBOL = "-";
const DEFAULT_CONFIG_PATH = "./.github/metadata-action-config.yml";
const TAG_TEMPLATE_KEY = "tag";

// --- utility functions ---
function generateSnapshotVersionParts() {
  const now = new Date();
  const iso = now.toISOString();
  const date = iso.slice(0, 10).replace(/-/g, "");
  const time = iso.slice(11, 19).replace(/:/g, "");
  return { date, time, timestamp: `${date}${time}` };
}

function extractSemverParts(versionString) {
  const normalized = versionString.replace(/^v/i, "");
  const match = normalized.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  if (!match) {
    log.dim(`Not a valid semver string (skip): ${versionString}`);
    return { major: "", minor: "", patch: "" };
  }
  const [, major, minor, patch] = match;
  return { major, minor, patch };
}

// Cache for compiled regex patterns to improve performance (bounded to avoid unbounded growth)
const patternCache = new Map();
const PATTERN_CACHE_MAX = 100;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// The ref name is normalized with `replace-symbol`, so the pattern must be normalized
// the same way: "/" -> replaceSymbol (literally), "*" stays a wildcard.
function matchesPattern(refName, pattern, replaceSymbol = DEFAULT_REPLACE_SYMBOL) {
  const cacheKey = JSON.stringify([pattern, replaceSymbol]);
  if (!patternCache.has(cacheKey)) {
    const regexSource = pattern
      .split("*")
      .map((fragment) => escapeRegExp(fragment.replace(/\//g, () => replaceSymbol)))
      .join(".*");
    if (patternCache.size >= PATTERN_CACHE_MAX) {
      const firstKey = patternCache.keys().next().value;
      if (firstKey !== undefined) {
        patternCache.delete(firstKey);
      }
    }
    patternCache.set(cacheKey, new RegExp(`^${regexSource}$`));
  }
  return patternCache.get(cacheKey).test(refName);
}

function findTemplate(refName, templates, replaceSymbol = DEFAULT_REPLACE_SYMBOL) {
  if (!Array.isArray(templates) || templates.length === 0) return null;
  for (const item of templates) {
    if (!item || typeof item !== "object") {
      log.dim("Invalid template entry (skip): not an object");
      continue;
    }
    const keys = Object.keys(item);
    const pattern = keys[0];
    if (!pattern || typeof pattern !== "string") {
      log.dim("Invalid template entry (skip): missing pattern key");
      continue;
    }
    if (matchesPattern(refName, pattern, replaceSymbol)) {
      return item[pattern];
    }
  }
  return null;
}

// Regex for template placeholder matching (cached for performance)
// Supports optional length modifier: {{key:8}}
const TEMPLATE_PLACEHOLDER_REGEX = /{{\s*([\w.-]+)(?::(\d+))?\s*}}/g;

// Renders the template and tracks unknown placeholders by their occurrences in the source
// template (not by scanning the rendered text). `keptEnds` holds the end offsets (in the
// rendered text) of unknown placeholders that were kept as-is.
function renderTemplate(template, values) {
  const unknown = new Set();
  const keptEnds = new Set();
  let text = "";
  let lastIndex = 0;
  for (const found of template.matchAll(TEMPLATE_PLACEHOLDER_REGEX)) {
    const [match, key, maxLen] = found;
    text += template.slice(lastIndex, found.index);
    lastIndex = found.index + match.length;
    if (!Object.hasOwn(values, key) || values[key] === null || values[key] === undefined) {
      unknown.add(maxLen ? `${key}:${maxLen}` : key);
      text += match;
      keptEnds.add(text.length);
      continue;
    }
    const value = String(values[key]);
    text += maxLen ? value.slice(0, parseInt(maxLen, 10)) : value;
  }
  text += template.slice(lastIndex);
  return { text, unknown: Array.from(unknown), keptEnds };
}

function warnUnknownPlaceholders(unknown) {
  if (unknown.length > 0) {
    log.warn(`Unknown template placeholders (kept as-is): ${unknown.join(", ")}`);
  }
}

function fillTemplate(template, values, warnOnMissing = false) {
  const { text, unknown } = renderTemplate(template, values);
  if (warnOnMissing) warnUnknownPlaceholders(unknown);
  return text;
}

// Splits the rendered text into tags. `keptEnds` of every tag are the end offsets (relative to the tag)
// of kept unknown placeholders inside it.
function splitTags(text, keptEnds = new Set()) {
  const tags = [];
  let start = 0;
  for (const part of text.split(",")) {
    const value = part.trim();
    if (value) {
      const valueStart = start + (part.length - part.trimStart().length);
      const valueEnd = valueStart + value.length;
      const ends = Array.from(keptEnds)
        .filter((end) => end > valueStart && end <= valueEnd)
        .map((end) => end - valueStart);
      tags.push({ value, keptEnds: ends });
    }
    start += part.length + 1;
  }
  return tags;
}

// Truncates to maxLen and strips trailing non-alphanumeric characters.
// The closing "}}" of a kept unknown placeholder that lies entirely within maxLen is protected:
// stripping never goes below the end of the last such placeholder. maxLen stays a hard limit.
function truncateTag(tag, maxLen = DEFAULT_MAX_TAG_LENGTH, keptEnds = []) {
  const sliced = tag.slice(0, maxLen);
  const protectedUntil = Math.max(0, ...keptEnds.filter((end) => end <= sliced.length));
  return sliced.slice(0, protectedUntil) + sliced.slice(protectedUntil).replace(/[^a-zA-Z0-9]+$/, "");
}

// Truncates every tag and drops the ones that end up empty (e.g. "---" or "___").
// Items are plain strings or { value, keptEnds } objects.
function truncateTags(tags, maxLen, label) {
  const result = [];
  for (const item of tags) {
    const { value: tag, keptEnds = [] } = typeof item === "string" ? { value: item } : item;
    const truncated = truncateTag(tag, maxLen, keptEnds);
    if (!truncated) {
      log.warn(`${label} is empty after truncation and was dropped: "${tag}"`);
      continue;
    }
    if (truncated !== tag) {
      log.warn(`${label} was truncated from ${tag.length} to ${truncated.length} characters: "${tag}" -> "${truncated}"`);
    }
    result.push(truncated);
  }
  return result;
}

function normalizeExtraTags(extraTags) {
  if (!extraTags) return [];
  return extraTags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

async function run() {
  try {
    log.group("[meta] Metadata Action Initialization");

    const inputs = {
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

    log.setDebug(inputs.debug);
    log.debugJSON("Action Inputs", inputs);

    const ref = inputs.ref || (github.context.eventName === "pull_request" ? github.context.payload.pull_request?.head?.ref : github.context.ref);
    if (!ref) {
      const payloadKeys = Object.keys(github.context.payload || {}).join(", ");
      log.warn(`Ref is undefined (event: ${github.context.eventName || "unknown"}, payload keys: ${payloadKeys || "none"})`);
      throw new Error("Ref is undefined; set input 'ref' or ensure github.context.ref is available.");
    }

    log.info(`Ref: ${ref}`);

    const refData = new RefNormalizer().extract(ref, inputs.replaceSymbol);

    // --- tag-max-length logic ---
    let tagMaxLength = parseInt(inputs.tagMaxLength, 10);
    if (Number.isNaN(tagMaxLength) || tagMaxLength < 1) {
      if (inputs.tagMaxLength) {
        log.warn(`Invalid tag-max-length value: ${inputs.tagMaxLength}, fallback to ${DEFAULT_MAX_TAG_LENGTH}`);
      }
      tagMaxLength = DEFAULT_MAX_TAG_LENGTH;
    }

    // --- short-sha logic ---
    const rawShortSha = core.getInput("short-sha");
    let shortShaLength = parseInt(rawShortSha, 10);

    if (Number.isNaN(shortShaLength) || shortShaLength < 1 || shortShaLength > 40) {
      log.warn(`Invalid short-sha value: ${rawShortSha}, fallback to ${DEFAULT_SHORT_SHA_LENGTH}`);
      shortShaLength = DEFAULT_SHORT_SHA_LENGTH;
    }

    const fullSha = github.context.sha;
    const shortSha = fullSha.slice(0, shortShaLength);
    log.info(`Commit: ${shortSha} (full: ${fullSha}, length: ${shortShaLength})`);

    // --- Config load ---
    const loader = new ConfigLoader();
    const config = loader.load(inputs.configPath, inputs.debug);

    log.debugJSON("Loaded Configuration", config);

    const defaultTemplate = inputs.defaultTemplate || config?.["default-template"] || DEFAULT_TEMPLATE;
    const defaultTag = inputs.defaultTag || config?.["default-tag"] || DEFAULT_DIST_TAG;

    log.dim(`Default Template: ${defaultTemplate}`);
    log.dim(`Default Tag: ${defaultTag}`);

    const selectedTemplateAndTag = {
      template: null,
      distTag: null,
    };

    if (config) {
      selectedTemplateAndTag.template = findTemplate(!refData.isTag ? refData.normalizedName : TAG_TEMPLATE_KEY, config["branches-template"], inputs.replaceSymbol);
      selectedTemplateAndTag.distTag = findTemplate(refData.normalizedName, config["distribution-tag"], inputs.replaceSymbol);
    }

    if (!selectedTemplateAndTag.template) {
      log.notice(`No template found for ref: ${refData.normalizedName}, using default -> ${defaultTemplate}`);
      selectedTemplateAndTag.template = defaultTemplate;
    }

    if (!selectedTemplateAndTag.distTag) {
      log.notice(`No dist-tag found for ref: ${refData.normalizedName}, using default -> ${defaultTag}`);
      selectedTemplateAndTag.distTag = defaultTag;
    }

    const parts = generateSnapshotVersionParts();
    const semverParts = extractSemverParts(refData.normalizedName);

    // Only include necessary GitHub context fields to avoid memory overhead
    const githubValues = {
      "github.repository": `${github.context.repo.owner}/${github.context.repo.repo}`,
      "github.ref": github.context.ref,
      "github.sha": fullSha,
      "github.actor": github.context.actor,
      "github.workflow": github.context.workflow,
      "github.run_id": github.context.runId,
      "github.run_number": github.context.runNumber,
      "github.event_name": github.context.eventName,
    };

    const values = {
      ...refData,
      "short-sha": shortSha,
      "sha": fullSha,
      ...semverParts,
      ...parts,
      "dist-tag": selectedTemplateAndTag.distTag,
      ...githubValues,
      // Aliases for template compatibility
      "ref-name": refData.normalizedName,
      "runNumber": github.context.runNumber,
    };

    const aliasMap = {
      "ref-name": ["ref_name", "refName"],
      "short-sha": ["short_sha", "shortSha"],
      "dist-tag": ["dist_tag", "distTag"],
      "runNumber": ["run_number"],
    };
    for (const [sourceKey, aliases] of Object.entries(aliasMap)) {
      if (Object.hasOwn(values, sourceKey)) {
        for (const alias of aliases) {
          if (!Object.hasOwn(values, alias)) values[alias] = values[sourceKey];
        }
      }
    }

    log.debugJSON("Template Values", values);

    const { text: rendered, unknown: unknownPlaceholders, keptEnds } = renderTemplate(selectedTemplateAndTag.template, values);
    if (inputs.failOnUnknownPlaceholder && unknownPlaceholders.length > 0) {
      throw new Error(`Unknown template placeholders: ${unknownPlaceholders.join(", ")} (template: ${selectedTemplateAndTag.template})`);
    }
    warnUnknownPlaceholders(unknownPlaceholders);
    const allTags = truncateTags(splitTags(rendered, keptEnds), tagMaxLength, "Tag");

    if (inputs.mergeTags && inputs.extraTags) {
      log.info(`Merging extra tags: ${inputs.extraTags}`);
      allTags.push(...truncateTags(normalizeExtraTags(inputs.extraTags), tagMaxLength, "Extra tag"));
    }

    const result = allTags.join(", ");

    log.success(`Rendered Metadata: ${result}`);

    log.endGroup();

    // --- Outputs ---
    core.setOutput("result", result);
    // "ref" kept for backward compatibility, prefer "ref-name"
    core.setOutput("ref", refData.normalizedName);
    core.setOutput("ref-name", refData.normalizedName);
    core.setOutput("commit", fullSha);
    core.setOutput("short-sha", shortSha);
    core.setOutput("date", parts.date);
    core.setOutput("time", parts.time);
    core.setOutput("timestamp", parts.timestamp);
    core.setOutput("major", semverParts.major);
    core.setOutput("minor", semverParts.minor);
    core.setOutput("patch", semverParts.patch);
    core.setOutput("dist-tag", selectedTemplateAndTag.distTag);
    core.setOutput("runNumber", github.context.runNumber);
    core.setOutput("ref-type", refData.type);

    if (inputs.showReport) {
      const reportItem = {
        ref: refData.normalizedName,
        sha: fullSha,
        shortSha,
        semver: semverParts.major ? `${semverParts.major}.${semverParts.minor}.${semverParts.patch}` : null,
        timestamp: parts.timestamp,
        template: selectedTemplateAndTag.template,
        distTag: selectedTemplateAndTag.distTag,
        extraTags: inputs.extraTags,
        renderResult: result,
        // Keep report compact and stable
        github: {
          repository: githubValues["github.repository"],
          ref: githubValues["github.ref"],
          sha: githubValues["github.sha"],
          actor: githubValues["github.actor"],
          workflow: githubValues["github.workflow"],
          run_id: githubValues["github.run_id"],
          run_number: githubValues["github.run_number"],
          event_name: githubValues["github.event_name"],
        }
      };
      await new Report().writeSummary(reportItem, inputs.dryRun);
    }

    log.success("Action completed successfully.");

    // For testing purpose
    return { result, refData, shortSha, parts, semverParts };
  } catch (error) {
    // setFailed already emits the error annotation; do not duplicate it with log.error
    core.setFailed(error.message);
  }
}

run();

export default run;
export const __testables = {
  generateSnapshotVersionParts,
  extractSemverParts,
  matchesPattern,
  findTemplate,
  fillTemplate,
  normalizeExtraTags,
  truncateTag,
  truncateTags,
  renderTemplate,
  splitTags,
  _patternCache: patternCache,
  _PATTERN_CACHE_MAX: PATTERN_CACHE_MAX,
};


