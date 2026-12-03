import log from "@qubership/action-logger";

// Regex for template placeholder matching (cached for performance)
// Supports optional length modifier: {{key:8}}
const TEMPLATE_PLACEHOLDER_REGEX = /{{\s*([\w.-]+)(?::(\d+))?\s*}}/g;

// Returns the placeholders of the template whose key is one of `keys`, as written (e.g. "{{ dist-tag:3 }}").
export function findPlaceholders(template, keys) {
  return Array.from(template.matchAll(TEMPLATE_PLACEHOLDER_REGEX))
    .filter(([, key]) => keys.includes(key))
    .map(([match]) => match);
}

// Renders the template and tracks unknown placeholders by their occurrences in the source
// template (not by scanning the rendered text). `keptEnds` holds the end offsets (in the
// rendered text) of unknown placeholders that were kept as-is.
export function renderTemplate(template, values) {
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

export function warnUnknownPlaceholders(unknown) {
  if (unknown.length > 0) {
    log.warn(`Unknown template placeholders (kept as-is): ${unknown.join(", ")}`);
  }
}

export function fillTemplate(template, values, warnOnMissing = false) {
  const { text, unknown } = renderTemplate(template, values);
  if (warnOnMissing) warnUnknownPlaceholders(unknown);
  return text;
}
