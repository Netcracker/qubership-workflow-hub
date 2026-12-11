'use strict';

const MARKER = '<!-- prlint:report -->';
const MAX_COMMENT_LENGTH = 65000;

function escapeCell(value) {
  return String(value == null ? '' : value)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Neutralize markdown in author-controlled strings (section headings come
 * from the PR body). Prevents links and images from being injected into the
 * report comment.
 */
function sanitizeInline(value) {
  return String(value == null ? '' : value)
    .replace(/[\\`*_\[\]()<>~!]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function plural(count, one, many) {
  return count === 1 ? one : many;
}

/**
 * Build the sticky comment / step summary markdown.
 */
function buildReport({ violations, results, configPath, includePassed = true, maxRows = 40 }) {
  const errors = violations.filter((violation) => violation.severity === 'error');
  const warnings = violations.filter((violation) => violation.severity === 'warning');
  const lines = [MARKER];

  if (errors.length === 0) {
    lines.push('### PR description check: passed', '');
    lines.push('All required sections are filled in and there are no blocking issues.', '');
  } else {
    lines.push(
      `### PR description check: ${errors.length} ${plural(
        errors.length,
        'issue',
        'issues'
      )} found`,
      ''
    );
    lines.push('Fix the description — the check will re-run automatically after the edit.', '');
    lines.push('| Section | What is wrong |', '| --- | --- |');
    for (const violation of errors.slice(0, maxRows)) {
      lines.push(
        `| ${escapeCell(sanitizeInline(violation.section || '—'))} | ${escapeCell(violation.message)} |`
      );
    }
    if (errors.length > maxRows) {
      lines.push(`| … | and ${errors.length - maxRows} more |`);
    }
    lines.push('');
  }

  if (warnings.length > 0) {
    lines.push('<details><summary>Warnings</summary>', '');
    for (const warning of warnings) {
      lines.push(`- ${escapeCell(warning.message)}`);
    }
    lines.push('', '</details>', '');
  }

  if (includePassed && results.length > 0) {
    lines.push('<details><summary>What was checked</summary>', '');
    for (const result of results) {
      const box = result.status === 'pass' ? 'x' : ' ';
      const notes = result.notes && result.notes.length ? ` — ${result.notes.join(', ')}` : '';
      lines.push(`- [${box}] ${escapeCell(sanitizeInline(result.title))}${notes}`);
    }
    lines.push('', '</details>', '');
  }

  lines.push(
    `<sub>Rules: <code>${escapeHtml(configPath)}</code>. The description is checked, not the code.</sub>`
  );

  return lines.join('\n');
}

function truncateForComment(markdown) {
  if (markdown.length <= MAX_COMMENT_LENGTH) return markdown;
  const cut = markdown.slice(0, MAX_COMMENT_LENGTH - 120);
  return `${cut}\n\n…report truncated. See the full list in the Actions step log.`;
}

module.exports = {
  MARKER,
  buildReport,
  truncateForComment,
  escapeCell,
  sanitizeInline,
  plural,
};
