import log from "@qubership/action-logger";

import { DEFAULT_REPLACE_SYMBOL } from "./defaults.js";

// Cache for compiled regex patterns to improve performance (bounded to avoid unbounded growth)
export const patternCache = new Map();
export const PATTERN_CACHE_MAX = 100;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cachedPattern(cacheKey, buildSource) {
  if (!patternCache.has(cacheKey)) {
    if (patternCache.size >= PATTERN_CACHE_MAX) {
      const firstKey = patternCache.keys().next().value;
      if (firstKey !== undefined) {
        patternCache.delete(firstKey);
      }
    }
    patternCache.set(cacheKey, new RegExp(`^${buildSource()}$`));
  }
  return patternCache.get(cacheKey);
}

// The ref name is normalized with `replace-symbol`, so the pattern must be normalized
// the same way: "/" -> replaceSymbol (literally), "*" stays a wildcard.
export function matchesPattern(refName, pattern, replaceSymbol = DEFAULT_REPLACE_SYMBOL) {
  const regex = cachedPattern(JSON.stringify([pattern, replaceSymbol]), () =>
    pattern
      .split("*")
      .map((fragment) => escapeRegExp(fragment.replace(/\//g, () => replaceSymbol)))
      .join(".*"),
  );
  return regex.test(refName);
}

// Matches the original Git name (for example "feature/login") with a pattern where "*" is a wildcard.
// Nothing is normalized: `replace-symbol` has no influence on it.
export function matchesRawName(name, pattern) {
  const regex = cachedPattern(`raw:${pattern}`, () => pattern.split("*").map(escapeRegExp).join(".*"));
  return regex.test(name);
}

export function findTemplate(refName, templates, replaceSymbol = DEFAULT_REPLACE_SYMBOL) {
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
