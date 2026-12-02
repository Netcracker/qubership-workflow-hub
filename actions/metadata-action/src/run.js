import * as core from "@actions/core";
import * as github from "@actions/github";
import log from "@qubership/action-logger";

import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_DIST_TAG,
  DEFAULT_MAX_TAG_LENGTH,
  DEFAULT_REPLACE_SYMBOL,
  DEFAULT_SHORT_SHA_LENGTH,
  DEFAULT_TEMPLATE,
  TAG_TEMPLATE_KEY,
} from "./defaults.js";
import ConfigLoader from "./loader.js";
import RefNormalizer from "./extractor.js";
import Report from "./report.js";
import { findTemplate } from "./matcher.js";
import { normalizeExtraTags, splitTags, truncateTags } from "./tags.js";
import { renderTemplate, warnUnknownPlaceholders } from "./template.js";
import { extractSemverParts, generateSnapshotVersionParts } from "./version.js";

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

export default run;
