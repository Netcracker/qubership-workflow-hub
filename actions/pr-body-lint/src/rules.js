'use strict';

const { parseMarkdown, normalizeTitle, stripHtmlComments, normalizeNewlines } = require('./parse');

function plural(count, one, many) {
  return count === 1 ? one : many;
}

/** Find sections for a config entry: by anchor id first, then by headings. */
function findSections(configSection, sections, titleMatching) {
  const id = configSection.id.toLowerCase();
  const byAnchor = sections.filter((section) => section.anchor === id);
  if (byAnchor.length) return byAnchor;

  const aliases = new Set(configSection.titles.map(normalizeTitle));
  const exact = sections.filter((section) => aliases.has(section.normalizedTitle));
  if (exact.length) return exact;

  if (titleMatching === 'loose') {
    return sections.filter((section) => {
      const title = section.normalizedTitle;
      return [...aliases].some(
        (alias) => title.includes(alias) || (title !== '' && alias.includes(title))
      );
    });
  }

  return [];
}

/**
 * Compare two bodies the way a reviewer would: comments and checkbox state do
 * not count as authored content. Ticking a box must not make an untouched
 * template look like a filled description.
 */
function normalizeForComparison(text) {
  return stripHtmlComments(normalizeNewlines(text))
    .replace(/\[[xX]\]/g, '[ ]')
    .replace(/\s+/g, ' ')
    .trim();
}

function lint({ body, config, templateBody }) {
  const parsed = parseMarkdown(body);
  const violations = [];
  const results = [];

  const add = (severity, violation) => {
    violations.push({ severity, ...violation });
  };

  for (const configSection of config.sections) {
    const matches = findSections(configSection, parsed.sections, config.title_matching);
    const fallbackTitle = configSection.titles[0] || configSection.id;

    if (matches.length === 0) {
      if (configSection.required) {
        add('error', {
          sectionId: configSection.id,
          section: fallbackTitle,
          rule: 'missing-section',
          message: `Required section "${fallbackTitle}" was not found. Add the "## ${fallbackTitle}" heading.`,
        });
      }
      results.push({
        id: configSection.id,
        title: fallbackTitle,
        required: configSection.required,
        status: configSection.required ? 'fail' : 'skipped',
        notes: ['section not found'],
      });
      continue;
    }

    if (matches.length > 1 && !configSection.allow_duplicates) {
      add('error', {
        sectionId: configSection.id,
        section: matches[0].title,
        rule: 'duplicate-section',
        line: matches[1].startLine,
        message: `Section "${matches[0].title}" appears ${matches.length} times (lines ${matches
          .map((section) => section.startLine)
          .join(', ')}). Keep one.`,
      });
    }

    const first = matches[0];
    const result = {
      id: configSection.id,
      title: first.title,
      required: configSection.required,
      status: 'pass',
      words: first.words,
      chars: first.chars,
      checked: 0,
      checkboxes: 0,
      notes: [],
    };
    let failed = false;

    const fail = (rule, message, section, line) => {
      failed = true;
      add('error', {
        sectionId: configSection.id,
        section: section ? section.title : fallbackTitle,
        rule,
        message,
        line: line != null ? line : section ? section.startLine : undefined,
      });
    };

    for (const section of matches) {
      const where = matches.length > 1 ? ` (line ${section.startLine})` : '';

      if (!section.hasContent) {
        // Nothing to check inside an empty section: one clear message beats a
        // pile of derivative "too short" / "no checklist" complaints.
        if (!configSection.allow_empty) {
          fail('empty-section', `Section is empty${where}: add content.`, section);
        }
        continue;
      }
      if (configSection.min_words != null && section.words < configSection.min_words) {
        fail(
          'min-words',
          `Too short${where}: ${section.words} ${plural(
            section.words,
            'word',
            'words'
          )}, minimum ${configSection.min_words}.`,
          section
        );
      }
      if (configSection.min_chars != null && section.chars < configSection.min_chars) {
        fail(
          'min-chars',
          `Too short${where}: ${section.chars} ${plural(
            section.chars,
            'character',
            'characters'
          )}, minimum ${configSection.min_chars}.`,
          section
        );
      }
      if (configSection.max_words != null && section.words > configSection.max_words) {
        fail(
          'max-words',
          `Too long${where}: ${section.words} ${plural(
            section.words,
            'word',
            'words'
          )}, maximum ${configSection.max_words}.`,
          section
        );
      }
      if (configSection.pattern && !configSection.pattern.test(section.searchText)) {
        fail('pattern', `${configSection.pattern_message}${where}`, section);
      }
      for (const rule of configSection.forbid_patterns) {
        if (rule.re.test(section.searchText)) {
          fail('forbidden-pattern', `${rule.message}${where}`, section);
        }
      }

      if (configSection.checkbox) {
        const total = section.checkboxes.length;
        const checked = section.checkboxes.filter((box) => box.checked).length;
        const checkbox = configSection.checkbox;

        if (checkbox.required && total === 0) {
          fail('checkbox-missing', `No checklist found in the section${where}.`, section);
        }
        if (checkbox.min_items != null && total < checkbox.min_items) {
          fail(
            'checkbox-min-items',
            `Checklist needs at least ${checkbox.min_items} items, found ${total}${where}.`,
            section
          );
        }
        if (checkbox.min_checked != null && checked < checkbox.min_checked) {
          fail(
            'checkbox-min-checked',
            `Tick at least ${checkbox.min_checked} ${plural(
              checkbox.min_checked,
              'item',
              'items'
            )}, ${checked} ticked${where}.`,
            section
          );
        }
        if (checkbox.max_checked != null && checked > checkbox.max_checked) {
          fail(
            'checkbox-max-checked',
            `Tick at most ${checkbox.max_checked} ${plural(
              checkbox.max_checked,
              'item',
              'items'
            )}, ${checked} ticked${where}.`,
            section
          );
        }
        if (checkbox.all_checked && checked < total) {
          fail(
            'checkbox-all-checked',
            `Tick all items: ${total - checked} of ${total} are unticked${where}.`,
            section
          );
        }

        result.checked += checked;
        result.checkboxes += total;
      }
    }

    if (configSection.min_words != null) {
      result.notes.push(
        `${result.words} ${plural(result.words, 'word', 'words')} (min ${configSection.min_words})`
      );
    } else {
      result.notes.push(`${result.words} ${plural(result.words, 'word', 'words')}`);
    }
    if (result.checkboxes > 0) {
      result.notes.push(`${result.checked} of ${result.checkboxes} ticked`);
    }

    result.status = failed ? 'fail' : 'pass';
    results.push(result);
  }

  const document = config.document;
  const bodyText = stripHtmlComments(parsed.body);
  const documentSection = 'PR description';

  if (document.min_words != null && parsed.words < document.min_words) {
    add('error', {
      sectionId: 'document',
      section: documentSection,
      rule: 'document-min-words',
      message: `The description is too short: ${parsed.words} ${plural(
        parsed.words,
        'word',
        'words'
      )}, minimum ${document.min_words}.`,
    });
  }
  if (document.max_words != null && parsed.words > document.max_words) {
    add('error', {
      sectionId: 'document',
      section: documentSection,
      rule: 'document-max-words',
      message: `The description is too long: ${parsed.words} ${plural(
        parsed.words,
        'word',
        'words'
      )}, maximum ${document.max_words}.`,
    });
  }
  if (
    document.require_issue_ref &&
    document.issue_ref_pattern &&
    !document.issue_ref_pattern.test(bodyText)
  ) {
    add('error', {
      sectionId: 'document',
      section: documentSection,
      rule: 'issue-ref',
      message: 'No issue reference found. Add something like "Closes #123".',
    });
  }
  for (const rule of document.forbid_patterns) {
    if (rule.re.test(bodyText)) {
      add('error', {
        sectionId: 'document',
        section: documentSection,
        rule: 'document-forbidden-pattern',
        message: rule.message,
      });
    }
  }

  if (document.must_differ_from_template) {
    if (templateBody == null) {
      add('warning', {
        sectionId: 'document',
        section: documentSection,
        rule: 'template-unavailable',
        message:
          'PR template not found; the "description differs from template" check was skipped.',
      });
    } else if (normalizeForComparison(parsed.body) === normalizeForComparison(templateBody)) {
      add('error', {
        sectionId: 'document',
        section: documentSection,
        rule: 'template-unchanged',
        message: 'The PR description is unchanged from the template. Fill in the sections.',
      });
    }
  }

  const errors = violations.filter((violation) => violation.severity === 'error');
  const warnings = violations.filter((violation) => violation.severity === 'warning');

  return {
    parsed,
    violations,
    errors,
    warnings,
    results,
    ok: errors.length === 0,
  };
}

/**
 * Verify that every required section from the config exists in the template
 * file. Protects against config/template drift — the most common failure mode
 * of strict-template setups.
 *
 * @returns {{missing: Array<{id: string, titles: string[]}>, extra: string[]}}
 */
function verifyTemplate({ config, templateBody }) {
  const parsed = parseMarkdown(templateBody);
  const missing = [];

  for (const configSection of config.sections) {
    if (!configSection.required) continue;
    const matches = findSections(configSection, parsed.sections, config.title_matching);
    if (matches.length === 0) {
      missing.push({ id: configSection.id, titles: configSection.titles });
    }
  }

  const knownTitles = new Set();
  for (const configSection of config.sections) {
    for (const title of configSection.titles) knownTitles.add(normalizeTitle(title));
  }
  const extra = parsed.sections
    .filter((section) => section.title !== '')
    .filter((section) => !knownTitles.has(section.normalizedTitle))
    .map((section) => section.title);

  return { missing, extra };
}

module.exports = {
  findSections,
  normalizeForComparison,
  lint,
  verifyTemplate,
};
