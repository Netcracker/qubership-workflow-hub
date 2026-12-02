// Fallback values used when an input is empty or invalid.
// Keep them in sync with the defaults declared in action.yml (checked by tests/defaults.test.js).
export const DEFAULT_MAX_TAG_LENGTH = 128;
export const DEFAULT_SHORT_SHA_LENGTH = 7;
export const DEFAULT_REPLACE_SYMBOL = "-";

// Fallbacks that are not input defaults of action.yml.
export const DEFAULT_TEMPLATE = "{{ref-name}}-{{timestamp}}-{{runNumber}}";
export const DEFAULT_DIST_TAG = "latest";
export const DEFAULT_CONFIG_PATH = "./.github/metadata-action-config.yml";
export const TAG_TEMPLATE_KEY = "tag";
