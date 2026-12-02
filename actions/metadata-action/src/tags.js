import log from "@qubership/action-logger";

import { DEFAULT_MAX_TAG_LENGTH } from "./defaults.js";

// Splits the rendered text into tags. `keptEnds` of every tag are the end offsets (relative to the tag)
// of kept unknown placeholders inside it.
export function splitTags(text, keptEnds = new Set()) {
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
export function truncateTag(tag, maxLen = DEFAULT_MAX_TAG_LENGTH, keptEnds = []) {
  const sliced = tag.slice(0, maxLen);
  const protectedUntil = Math.max(0, ...keptEnds.filter((end) => end <= sliced.length));
  return sliced.slice(0, protectedUntil) + sliced.slice(protectedUntil).replace(/[^a-zA-Z0-9]+$/, "");
}

// Truncates every tag and drops the ones that end up empty (e.g. "---" or "___").
// Items are plain strings or { value, keptEnds } objects.
export function truncateTags(tags, maxLen, label) {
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

export function normalizeExtraTags(extraTags) {
  if (!extraTags) return [];
  return extraTags
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}
