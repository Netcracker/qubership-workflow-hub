'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeConfig } = require('../src/config');
const { lint, verifyTemplate, normalizeForComparison } = require('../src/rules');

function makeConfig(raw = {}) {
  return normalizeConfig({
    title_matching: 'exact',
    sections: [],
    document: {},
    ...raw,
  });
}

function rules(result) {
  return result.errors.map((violation) => violation.rule);
}

test('passes a filled body', () => {
  const config = makeConfig({
    sections: [
      { id: 'summary', titles: ['Summary'], min_words: 3 },
      { id: 'issue', titles: ['Issue'], pattern: '(?i)\\bcloses\\s+#\\d+' },
    ],
    document: { min_words: 4 },
  });
  const body = '## Summary\n\nAdds a linter for pull request bodies.\n\n## Issue\n\nCloses #7\n';

  const result = lint({ body, config, templateBody: null });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test('reports a missing required section', () => {
  const config = makeConfig({ sections: [{ id: 'summary', titles: ['Summary'] }] });
  const result = lint({ body: '## Other\n\nText\n', config, templateBody: null });

  assert.deepEqual(rules(result), ['missing-section']);
  assert.match(result.errors[0].message, /Summary/);
});

test('optional missing section is not an error', () => {
  const config = makeConfig({
    sections: [{ id: 'screenshots', titles: ['Screenshots'], required: false }],
  });
  const result = lint({ body: '## Other\n\nText\n', config, templateBody: null });
  assert.equal(result.ok, true);
});

test('reports an empty section', () => {
  const config = makeConfig({ sections: [{ id: 'summary', titles: ['Summary'] }] });
  const result = lint({ body: '## Summary\n\n<!-- fill me -->\n', config, templateBody: null });

  assert.deepEqual(rules(result), ['empty-section']);
});

test('enforces min_words and min_chars', () => {
  const config = makeConfig({
    sections: [{ id: 'summary', titles: ['Summary'], min_words: 10, min_chars: 100 }],
  });
  const result = lint({ body: '## Summary\n\nToo short.\n', config, templateBody: null });

  assert.ok(rules(result).includes('min-words'));
  assert.ok(rules(result).includes('min-chars'));
});

test('enforces checkbox min_checked, max_checked and all_checked', () => {
  const config = makeConfig({
    sections: [
      {
        id: 'type',
        titles: ['Type'],
        checkbox: { min_items: 2, min_checked: 1, max_checked: 1, all_checked: true },
      },
    ],
  });

  const noneChecked = lint({
    body: '## Type\n\n- [ ] A\n- [ ] B\n',
    config,
    templateBody: null,
  });
  assert.ok(rules(noneChecked).includes('checkbox-min-checked'));
  assert.ok(rules(noneChecked).includes('checkbox-all-checked'));

  const bothChecked = lint({
    body: '## Type\n\n- [x] A\n- [x] B\n',
    config,
    templateBody: null,
  });
  assert.ok(rules(bothChecked).includes('checkbox-max-checked'));
  assert.equal(rules(bothChecked).includes('checkbox-min-checked'), false);
});

test('requires the configured pattern in a section', () => {
  const config = makeConfig({
    sections: [
      {
        id: 'issue',
        titles: ['Issue'],
        pattern: '(?i)\\b(close[sd]?|fix(e[sd])?)\\s+#\\d+',
        pattern_message: 'Closes #123 is required.',
      },
    ],
  });

  assert.equal(
    lint({ body: '## Issue\n\nCloses #12\n', config, templateBody: null }).ok,
    true
  );

  const bad = lint({ body: '## Issue\n\nRefs #12\n', config, templateBody: null });
  assert.deepEqual(rules(bad), ['pattern']);
  assert.equal(bad.errors[0].message, 'Closes #123 is required.');
});

test('reports duplicate sections unless allowed', () => {
  const strict = makeConfig({ sections: [{ id: 'summary', titles: ['Summary'] }] });
  const duplicated = lint({
    body: '## Summary\n\nOne.\n\n## Summary\n\nTwo.\n',
    config: strict,
    templateBody: null,
  });
  assert.ok(rules(duplicated).includes('duplicate-section'));

  const lenient = makeConfig({
    sections: [{ id: 'summary', titles: ['Summary'], allow_duplicates: true }],
  });
  const allowed = lint({
    body: '## Summary\n\nOne.\n\n## Summary\n\nTwo.\n',
    config: lenient,
    templateBody: null,
  });
  assert.equal(allowed.ok, true);
});

test('finds a section by template anchor even after renaming the heading', () => {
  const config = makeConfig({ sections: [{ id: 'summary', titles: ['Summary'] }] });
  const body = '## What changed\n\n<!-- prlint: id=summary -->\n\nFilled in.\n';

  const result = lint({ body, config, templateBody: null });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test('loose title matching accepts longer headings', () => {
  const body = '## Testing plan\n\nRan the suite.\n';
  const exact = makeConfig({ sections: [{ id: 'tests', titles: ['Test'] }] });
  assert.equal(lint({ body, config: exact, templateBody: null }).ok, false);

  const loose = makeConfig({
    title_matching: 'loose',
    sections: [{ id: 'tests', titles: ['Test'] }],
  });
  assert.equal(lint({ body, config: loose, templateBody: null }).ok, true);
});

test('forbids placeholders in the document', () => {
  const config = makeConfig({
    document: {
      forbid_patterns: [{ pattern: '\\{\\{[^}]+\\}\\}', message: 'Remove {{...}}.' }],
    },
  });
  const result = lint({
    body: '## Summary\n\nValue: {{ ticket }}.\n',
    config,
    templateBody: null,
  });

  assert.deepEqual(rules(result), ['document-forbidden-pattern']);
});

test('detects an untouched template, ignoring checkbox state', () => {
  const template = '## Summary\n\n<!-- fill -->\n\n## Checklist\n\n- [ ] A\n- [ ] B\n';
  const config = makeConfig({ document: { must_differ_from_template: true } });

  const untouched = lint({
    body: template.replace('- [ ] A', '- [x] A'),
    config,
    templateBody: template,
  });
  assert.deepEqual(rules(untouched), ['template-unchanged']);

  const filled = lint({
    body: template.replace('<!-- fill -->', 'Real description.'),
    config,
    templateBody: template,
  });
  assert.equal(filled.ok, true, JSON.stringify(filled.errors));
});

test('warns instead of failing when the template is unavailable', () => {
  const config = makeConfig({ document: { must_differ_from_template: true } });
  const result = lint({ body: '## Summary\n\nText\n', config, templateBody: null });

  assert.equal(result.ok, true);
  assert.equal(result.warnings.length, 1);
  assert.equal(result.warnings[0].rule, 'template-unavailable');
});

test('normalizes checkbox state for template comparison', () => {
  assert.equal(
    normalizeForComparison('## A\n\n- [x] One\n'),
    normalizeForComparison('## A\n\n- [ ] One\n')
  );
});

test('verifyTemplate reports missing sections', () => {
  const config = makeConfig({
    sections: [
      { id: 'summary', titles: ['Summary'] },
      { id: 'tests', titles: ['Tests'] },
    ],
  });

  const result = verifyTemplate({ config, templateBody: '## Summary\n\nText\n' });
  assert.deepEqual(
    result.missing.map((item) => item.id),
    ['tests']
  );
  assert.deepEqual(result.extra, []);
});

test('verifyTemplate accepts an anchor as a section marker', () => {
  const config = makeConfig({ sections: [{ id: 'summary', titles: ['Summary'] }] });
  const result = verifyTemplate({
    config,
    templateBody: '## Renamed\n\n<!-- prlint: id=summary -->\n',
  });
  assert.equal(result.missing.length, 0);
});
