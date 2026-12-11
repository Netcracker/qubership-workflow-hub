'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseMarkdown, normalizeTitle, countWords, toProse } = require('../src/parse');

test('splits markdown into sections and keeps content', () => {
  const parsed = parseMarkdown(
    '## Summary\n\nHello world.\n\n## Checklist\n\n- [x] Done\n- [ ] Todo\n'
  );

  assert.equal(parsed.sections.length, 2);
  assert.equal(parsed.sections[0].title, 'Summary');
  assert.equal(parsed.sections[0].words, 2);
  assert.equal(parsed.sections[1].title, 'Checklist');
  assert.equal(parsed.sections[1].checkboxes.length, 2);
  assert.equal(parsed.sections[1].checkboxes[0].checked, true);
  assert.equal(parsed.sections[1].checkboxes[1].checked, false);
});

test('ignores headings inside fenced code blocks', () => {
  const parsed = parseMarkdown(
    ['## Real', '', '```md', '## Fake', '```', '', 'Text', ''].join('\n')
  );

  assert.deepEqual(
    parsed.sections.map((section) => section.title),
    ['Real']
  );
});

test('ignores headings and checkboxes hidden in html comments', () => {
  const parsed = parseMarkdown(
    ['<!--', '## Hidden', '- [ ] hidden item', '-->', '## Visible', '', 'Body', ''].join('\n')
  );

  assert.deepEqual(
    parsed.sections.map((section) => section.title),
    ['Visible']
  );
  assert.equal(parsed.sections[0].checkboxes.length, 0);
});

test('reads template anchors', () => {
  const parsed = parseMarkdown('## Summary\n\n<!-- prlint: id=summary -->\n\nText\n');
  assert.equal(parsed.sections[0].anchor, 'summary');
});

test('detects empty section that contains only comments', () => {
  const parsed = parseMarkdown('## Summary\n\n<!-- write something -->\n');
  assert.equal(parsed.sections[0].hasContent, false);
  assert.equal(parsed.sections[0].words, 0);
});

test('comments do not count as prose', () => {
  const parsed = parseMarkdown(
    '## Summary\n\n<!-- ten words that must not count at all here -->\n\nReal text.\n'
  );
  assert.equal(parsed.sections[0].words, 2);
});

test('images count as content even without words', () => {
  const parsed = parseMarkdown('## Screenshots\n\n![before](before.png)\n');
  assert.equal(parsed.sections[0].hasContent, true);
  assert.equal(parsed.sections[0].hasMedia, true);
});

test('keeps heading text with trailing hashes and C#', () => {
  const parsed = parseMarkdown('## C# support\n\n## Title ###\n\nText\n');
  assert.deepEqual(
    parsed.sections.map((section) => section.title),
    ['C# support', 'Title']
  );
});

test('normalizes titles', () => {
  assert.equal(normalizeTitle('  **Type of change:**  '), 'type of change');
  assert.equal(normalizeTitle('How was it tested?'), 'how was it tested');
});

test('counts words in latin and cyrillic text', () => {
  assert.equal(countWords('Привет, мир! 42'), 3);
  assert.equal(countWords('one-two three'), 2);
  assert.equal(countWords(''), 0);
});

test('prose strips links, code and urls', () => {
  const prose = toProse(
    'See [the docs](https://example.com) and `npm test`.\n\n```sh\nnpm ci\n```\n'
  );
  assert.equal(prose, 'See the docs and .');
});
