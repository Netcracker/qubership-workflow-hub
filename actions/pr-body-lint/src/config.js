'use strict';

const fs = require('node:fs');

class ConfigError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'ConfigError';
    this.details = details;
  }
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * Compile a JS regular expression. A leading inline flag group such as
 * (?i) or (?im) is supported for config readability; g/y flags are dropped
 * because the same regex is used with .test() many times.
 */
function compilePattern(pattern, extraFlags = '') {
  let source = String(pattern);
  let flags = extraFlags;
  const inline = source.match(/^\(\?([imsx]+)\)/);
  if (inline) {
    source = source.slice(inline[0].length);
    flags += inline[1];
  }
  flags = [...new Set(flags.replace(/[gy]/g, ''))].join('');
  try {
    return new RegExp(source, flags);
  } catch (err) {
    throw new ConfigError(`Invalid regular expression "${pattern}": ${err.message}`);
  }
}

function readNumber(raw, field, where, errors, { integer = true } = {}) {
  if (raw == null) return undefined;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0) {
    errors.push(`${where}.${field}: expected a non-negative number`);
    return undefined;
  }
  if (integer && !Number.isInteger(raw)) {
    errors.push(`${where}.${field}: expected an integer`);
    return undefined;
  }
  return raw;
}

function normalizePattern(raw, where, errors) {
  if (raw == null) return null;
  if (typeof raw === 'string') {
    try {
      return { re: compilePattern(raw), message: `Forbidden pattern matched: ${raw}` };
    } catch (err) {
      errors.push(`${where}: ${err.message}`);
      return null;
    }
  }
  if (!isObject(raw)) {
    errors.push(`${where}: expected a string or an object { pattern, flags, message }`);
    return null;
  }
  if (typeof raw.pattern !== 'string' || raw.pattern === '') {
    errors.push(`${where}.pattern: required string`);
    return null;
  }
  try {
    const re = compilePattern(raw.pattern, typeof raw.flags === 'string' ? raw.flags : '');
    return {
      re,
      message:
        typeof raw.message === 'string' ? raw.message : `Forbidden pattern: ${raw.pattern}`,
    };
  } catch (err) {
    errors.push(`${where}: ${err.message}`);
    return null;
  }
}

function normalizeCheckbox(raw, where, errors) {
  if (raw == null) return null;
  if (!isObject(raw)) {
    errors.push(`${where}: expected an object`);
    return null;
  }

  const checkbox = {
    required: raw.required === true,
    min_items: readNumber(raw.min_items, 'min_items', where, errors),
    min_checked: readNumber(raw.min_checked, 'min_checked', where, errors),
    max_checked: readNumber(raw.max_checked, 'max_checked', where, errors),
    all_checked: raw.all_checked === true,
  };

  if (
    checkbox.min_checked != null &&
    checkbox.max_checked != null &&
    checkbox.min_checked > checkbox.max_checked
  ) {
    errors.push(`${where}: min_checked is greater than max_checked`);
  }

  return checkbox;
}

function normalizeSection(raw, index, errors) {
  const where = `sections[${index}]`;
  if (!isObject(raw)) {
    errors.push(`${where}: expected an object`);
    return null;
  }

  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) errors.push(`${where}.id: required non-empty string`);

  const titleValues = asArray(raw.titles != null ? raw.titles : raw.title)
    .map((value) => String(value).trim())
    .filter(Boolean);
  const titles = [...new Set(titleValues)];

  if (titles.length === 0) {
    errors.push(`${where}.titles: at least one section title is required`);
  }

  let pattern = null;
  if (raw.pattern != null) {
    try {
      pattern = compilePattern(raw.pattern);
    } catch (err) {
      errors.push(`${where}.pattern: ${err.message}`);
    }
  }

  const forbidPatterns = asArray(raw.forbid_patterns)
    .map((entry, j) => normalizePattern(entry, `${where}.forbid_patterns[${j}]`, errors))
    .filter(Boolean);

  return {
    id: id || `section-${index + 1}`,
    titles,
    required: raw.required !== false,
    allow_empty: raw.allow_empty === true,
    allow_duplicates: raw.allow_duplicates === true,
    min_words: readNumber(raw.min_words, 'min_words', where, errors),
    min_chars: readNumber(raw.min_chars, 'min_chars', where, errors),
    max_words: readNumber(raw.max_words, 'max_words', where, errors),
    pattern,
    pattern_message:
      typeof raw.pattern_message === 'string'
        ? raw.pattern_message
        : `Section "${titles[0] || id}" does not match the required format.`,
    forbid_patterns: forbidPatterns,
    checkbox: normalizeCheckbox(raw.checkbox, `${where}.checkbox`, errors),
  };
}

function normalizeDocument(raw, errors) {
  const where = 'document';
  if (raw == null) raw = {};
  if (!isObject(raw)) {
    errors.push(`${where}: expected an object`);
    return {};
  }

  let issueRefPattern;
  try {
    issueRefPattern = raw.issue_ref_pattern
      ? compilePattern(raw.issue_ref_pattern)
      : compilePattern('(?i)\\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\\s+#\\d+');
  } catch (err) {
    errors.push(`${where}.issue_ref_pattern: ${err.message}`);
  }

  return {
    min_words: readNumber(raw.min_words, 'min_words', where, errors),
    max_words: readNumber(raw.max_words, 'max_words', where, errors),
    must_differ_from_template: raw.must_differ_from_template === true,
    require_issue_ref: raw.require_issue_ref === true,
    issue_ref_pattern: issueRefPattern,
    forbid_patterns: asArray(raw.forbid_patterns)
      .map((entry, j) => normalizePattern(entry, `${where}.forbid_patterns[${j}]`, errors))
      .filter(Boolean),
  };
}

/**
 * Validate and normalize a raw config object. Throws ConfigError with a list
 * of human-readable problems.
 */
function normalizeConfig(raw) {
  if (!isObject(raw)) throw new ConfigError('The config must be a JSON object.');

  const errors = [];
  const sections = asArray(raw.sections)
    .map((section, index) => normalizeSection(section, index, errors))
    .filter(Boolean);

  const seen = new Set();
  for (const section of sections) {
    if (seen.has(section.id)) errors.push(`sections: duplicate id "${section.id}"`);
    seen.add(section.id);
  }

  const titleMatching = raw.title_matching === 'loose' ? 'loose' : 'exact';
  if (raw.title_matching != null && !['exact', 'loose'].includes(raw.title_matching)) {
    errors.push('title_matching: allowed values are "exact" or "loose"');
  }

  const config = {
    version: raw.version == null ? 1 : raw.version,
    template:
      typeof raw.template === 'string' && raw.template.trim() !== ''
        ? raw.template.trim()
        : '.github/pull_request_template.md',
    title_matching: titleMatching,
    sections,
    document: normalizeDocument(raw.document, errors),
    report: {
      include_passed: !isObject(raw.report) || raw.report.include_passed !== false,
    },
  };

  if (errors.length) throw new ConfigError('The config contains errors.', errors);
  return config;
}

function loadConfig(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (err) {
    throw new ConfigError(`Could not read config "${filePath}": ${err.message}`);
  }

  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new ConfigError(`Config "${filePath}" is not valid JSON: ${err.message}`);
  }

  return normalizeConfig(raw);
}

module.exports = {
  ConfigError,
  compilePattern,
  normalizeConfig,
  loadConfig,
};
