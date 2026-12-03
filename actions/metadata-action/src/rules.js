import { matchesRawName } from "./matcher.js";
import { findPlaceholders } from "./template.js";

// The placeholder of the old "distribution-tag" list and its aliases (see ALIAS_MAP in run.js).
const DIST_TAG_KEYS = ["dist-tag", "dist_tag", "distTag"];

function ruleMatches(match, refData) {
  if (!match || typeof match !== "object") return false;
  const { type, name } = match;
  // A rule without any condition would catch every ref; the schema forbids it, guard anyway.
  if (type === undefined && name === undefined) return false;
  if (type !== undefined && type !== refData.type) return false;
  if (name !== undefined && !matchesRawName(refData.rawName, name)) return false;
  return true;
}

// Returns the first rule whose `match` fits the ref, or null. `name` is compared with the
// original Git name (rawName), `type` with the detected ref type ("branch", "tag" or "unknown").
export function findRule(rules, refData) {
  if (!Array.isArray(rules)) return null;
  return rules.find((rule) => ruleMatches(rule?.match, refData)) ?? null;
}

// `{{dist-tag}}` (with aliases and length modifiers) has no meaning in the `rules` format:
// the needed tag is a separate item of `tags`. Throws a migration error listing all findings.
export function assertNoDistTagPlaceholders(rules, defaultTemplate) {
  const findings = [];
  (Array.isArray(rules) ? rules : []).forEach((rule, index) => {
    for (const tag of rule?.tags ?? []) {
      for (const placeholder of findPlaceholders(tag, DIST_TAG_KEYS)) {
        findings.push(`${placeholder} in rules[${index}].tags`);
      }
    }
  });
  for (const placeholder of findPlaceholders(defaultTemplate ?? "", DIST_TAG_KEYS)) {
    findings.push(`${placeholder} in default-template`);
  }
  if (findings.length > 0) {
    throw new Error(
      `The placeholder {{dist-tag}} is not supported with 'rules' (${findings.join("; ")}). ` +
        "Put the needed tag as a separate item of 'tags' instead.",
    );
  }
}
