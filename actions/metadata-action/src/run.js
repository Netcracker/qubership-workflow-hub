import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";

import { DEFAULT_DIST_TAG, DEFAULT_TEMPLATE, TAG_TEMPLATE_KEY } from "./defaults.js";
import ConfigLoader from "./loader.js";
import RefNormalizer from "./extractor.js";
import Report from "./report.js";
import { readInputs, resolveShortShaLength, resolveTagMaxLength } from "./inputs.js";
import { findTemplate } from "./matcher.js";
import { assertNoDistTagPlaceholders, findRule } from "./rules.js";
import { normalizeExtraTags, splitTags, truncateTags } from "./tags.js";
import { renderTemplate, warnUnknownPlaceholders } from "./template.js";
import { extractSemverParts, generateSnapshotVersionParts } from "./version.js";

// Aliases for template compatibility: source key -> additional names
const ALIAS_MAP = {
  "ref-name": ["ref_name", "refName"],
  "short-sha": ["short_sha", "shortSha"],
  "dist-tag": ["dist_tag", "distTag"],
  "runNumber": ["run_number"],
};

// The head of a pull request is always a branch; payload.pull_request.head.ref is a bare branch name,
// so it is turned into a full ref to let RefNormalizer classify it.
function resolvePullRequestRef() {
  const headRef = github.context.payload?.pull_request?.head?.ref;
  return headRef ? `refs/heads/${headRef}` : undefined;
}

function resolveRef(inputs) {
  const ref = inputs.ref || (github.context.eventName === "pull_request" ? resolvePullRequestRef() : github.context.ref);
  if (!ref) {
    const payloadKeys = Object.keys(github.context.payload || {}).join(", ");
    log.warn(`Ref is undefined (event: ${github.context.eventName || "unknown"}, payload keys: ${payloadKeys || "none"})`);
    throw new Error("Ref is undefined; set input 'ref' or ensure github.context.ref is available.");
  }
  return ref;
}

// The `rules` format: the first matching rule gives the list of tags; without a match the default
// template is used. There is no distribution tag in this format, so the `dist-tag` output is empty.
function selectRule(config, refData, inputs, defaultTemplate) {
  // The configuration file itself (the rules and its own default-template) never uses {{dist-tag}}.
  assertNoDistTagPlaceholders(config.rules, config["default-template"]);
  if (inputs.defaultTag || config["default-tag"]) {
    log.notice("default-tag is ignored when the configuration uses 'rules'");
  }

  const rule = findRule(config.rules, refData);
  if (rule) {
    return { template: rule.tags.join(", "), tagTemplates: rule.tags, distTag: "" };
  }

  // The fallback (possibly the default-template input of the workflow) is checked only when it is really used.
  assertNoDistTagPlaceholders([], defaultTemplate);
  log.notice(`No rule found for ref: ${refData.normalizedName}, using default -> ${defaultTemplate}`);
  return { template: defaultTemplate, tagTemplates: null, distTag: "" };
}

// The old configuration format, the default-tag input and the dist-tag output are deprecated.
// One warning per run lists what is used; everything keeps working until the removal.
function warnDeprecatedUsage(config, inputs) {
  const used = [];
  if (config?.["branches-template"] !== undefined) used.push("branches-template");
  if (config?.["distribution-tag"] !== undefined) used.push("distribution-tag");
  if (config?.["default-tag"] !== undefined) used.push("default-tag in the configuration file");
  if (inputs.defaultTag) used.push("the default-tag input");
  if (used.length > 0) {
    log.warn(
      `Deprecated and planned to be removed in a future major version: ${used.join(", ")}. ` +
        "Migrate to the 'rules' configuration format (see the README of metadata-action).",
    );
  }
}

function selectTemplateAndTag(config, refData, inputs) {
  const defaultTemplate = inputs.defaultTemplate || config?.["default-template"] || DEFAULT_TEMPLATE;
  const defaultTag = inputs.defaultTag || config?.["default-tag"] || DEFAULT_DIST_TAG;

  log.dim(`Default Template: ${defaultTemplate}`);

  if (config?.rules) {
    return selectRule(config, refData, inputs, defaultTemplate);
  }

  log.dim(`Default Tag: ${defaultTag}`);
  warnDeprecatedUsage(config, inputs);

  let template = null;
  let distTag = null;

  if (config) {
    template = findTemplate(!refData.isTag ? refData.normalizedName : TAG_TEMPLATE_KEY, config["branches-template"], inputs.replaceSymbol);
    distTag = findTemplate(refData.normalizedName, config["distribution-tag"], inputs.replaceSymbol);
  }

  if (!template) {
    log.notice(`No template found for ref: ${refData.normalizedName}, using default -> ${defaultTemplate}`);
    template = defaultTemplate;
  }

  if (!distTag) {
    log.notice(`No dist-tag found for ref: ${refData.normalizedName}, using default -> ${defaultTag}`);
    distTag = defaultTag;
  }

  return { template, tagTemplates: null, distTag };
}

// Only include necessary GitHub context fields to avoid memory overhead
function buildGithubValues(fullSha) {
  return {
    "github.repository": `${github.context.repo.owner}/${github.context.repo.repo}`,
    "github.ref": github.context.ref,
    "github.sha": fullSha,
    "github.actor": github.context.actor,
    "github.workflow": github.context.workflow,
    "github.run_id": github.context.runId,
    "github.run_number": github.context.runNumber,
    "github.event_name": github.context.eventName,
  };
}

function buildTemplateValues({ refData, shortSha, fullSha, semverParts, parts, distTag, githubValues }) {
  const values = {
    ...refData,
    "short-sha": shortSha,
    "sha": fullSha,
    ...semverParts,
    ...parts,
    "dist-tag": distTag,
    ...githubValues,
    // Aliases for template compatibility
    "ref-name": refData.normalizedName,
    "runNumber": github.context.runNumber,
  };

  for (const [sourceKey, aliases] of Object.entries(ALIAS_MAP)) {
    if (Object.hasOwn(values, sourceKey)) {
      for (const alias of aliases) {
        if (!Object.hasOwn(values, alias)) values[alias] = values[sourceKey];
      }
    }
  }

  return values;
}

// Renders the selected template into tags. A template string (old format, fallback) may list several
// comma-separated tags; in the `rules` format every item of `tags` is rendered separately and must give
// exactly one tag, so a comma that appears after substitution is an error instead of a silent split.
function renderTags(selected, values) {
  if (!selected.tagTemplates) {
    const { text, unknown, keptEnds } = renderTemplate(selected.template, values);
    return { tags: splitTags(text, keptEnds), unknown };
  }

  const tags = [];
  const unknown = new Set();
  for (const tagTemplate of selected.tagTemplates) {
    const rendered = renderTemplate(tagTemplate, values);
    if (rendered.text.includes(",")) {
      throw new Error(`The tag template "${tagTemplate}" rendered to "${rendered.text}", which contains a comma; one item of 'tags' must give one tag.`);
    }
    rendered.unknown.forEach((placeholder) => unknown.add(placeholder));
    tags.push(...splitTags(rendered.text, rendered.keptEnds));
  }
  return { tags, unknown: Array.from(unknown) };
}

function renderResult(selected, values, inputs, tagMaxLength) {
  const { tags, unknown } = renderTags(selected, values);
  if (inputs.failOnUnknownPlaceholder && unknown.length > 0) {
    throw new Error(`Unknown template placeholders: ${unknown.join(", ")} (template: ${selected.template})`);
  }
  warnUnknownPlaceholders(unknown);
  const allTags = truncateTags(tags, tagMaxLength, "Tag");

  if (inputs.mergeTags && inputs.extraTags) {
    log.info(`Merging extra tags: ${inputs.extraTags}`);
    allTags.push(...truncateTags(normalizeExtraTags(inputs.extraTags), tagMaxLength, "Extra tag"));
  }

  return allTags.join(", ");
}

function setOutputs({ result, refData, fullSha, shortSha, parts, semverParts, distTag }) {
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
  core.setOutput("dist-tag", distTag);
  core.setOutput("runNumber", github.context.runNumber);
  core.setOutput("ref-type", refData.type);
}

async function writeReport({ inputs, result, refData, fullSha, shortSha, parts, semverParts, selected, githubValues }) {
  const reportItem = {
    ref: refData.normalizedName,
    sha: fullSha,
    shortSha,
    semver: semverParts.major ? `${semverParts.major}.${semverParts.minor}.${semverParts.patch}` : null,
    timestamp: parts.timestamp,
    template: selected.template,
    distTag: selected.distTag,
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
    },
  };
  await new Report().writeSummary(reportItem, inputs.dryRun);
}

async function run() {
  try {
    log.group("[meta] Metadata Action Initialization");

    const inputs = readInputs();

    log.setDebug(inputs.debug);
    log.debugJSON("Action Inputs", inputs);

    const ref = resolveRef(inputs);
    log.info(`Ref: ${ref}`);

    const refData = new RefNormalizer().extract(ref, inputs.replaceSymbol);

    const tagMaxLength = resolveTagMaxLength(inputs.tagMaxLength);
    const shortShaLength = resolveShortShaLength(core.getInput("short-sha"));

    const fullSha = github.context.sha;
    const shortSha = fullSha.slice(0, shortShaLength);
    log.info(`Commit: ${shortSha} (full: ${fullSha}, length: ${shortShaLength})`);

    const config = new ConfigLoader().load(inputs.configPath, inputs.debug);
    log.debugJSON("Loaded Configuration", config);

    const selected = selectTemplateAndTag(config, refData, inputs);

    const parts = generateSnapshotVersionParts();
    const semverParts = extractSemverParts(refData.normalizedName);
    const githubValues = buildGithubValues(fullSha);
    const values = buildTemplateValues({ refData, shortSha, fullSha, semverParts, parts, distTag: selected.distTag, githubValues });
    log.debugJSON("Template Values", values);

    const result = renderResult(selected, values, inputs, tagMaxLength);
    log.success(`Rendered Metadata: ${result}`);

    log.endGroup();

    setOutputs({ result, refData, fullSha, shortSha, parts, semverParts, distTag: selected.distTag });

    if (inputs.showReport) {
      await writeReport({ inputs, result, refData, fullSha, shortSha, parts, semverParts, selected, githubValues });
    }

    log.success("Action completed successfully.");

    // For testing purpose
    return { result, refData, shortSha, parts, semverParts };
  } catch (error) {
    // setFailed already emits the error annotation; do not duplicate it with log.error
    core.setFailed(error.message);
  }
}

export default run;
