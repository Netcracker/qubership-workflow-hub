import test from 'node:test';
import assert from 'node:assert/strict';

import { buildReport, truncateForComment, MARKER, plural, escapeCell } from '../src/report.js';

test('report starts with a marker for sticky comment updates', () => {
  const report = buildReport({
    violations: [],
    results: [],
    configPath: '.github/pr-lint.config.json',
  });
  assert.ok(report.startsWith(MARKER));
  assert.match(report, /PR description check: passed/);
});

test('report renders errors as a table and escapes pipes', () => {
  const report = buildReport({
    violations: [{ severity: 'error', section: 'Summary', message: 'Bad | very' }],
    results: [{ title: 'Summary', status: 'pass', notes: ['3 words'] }],
    configPath: 'rules.json',
  });

  assert.match(report, /1 issue found/);
  assert.match(report, /Bad \\\| very/);
  assert.match(report, /- \[x\] Summary — 3 words/);
  assert.match(report, /<code>rules\.json<\/code>/);
});

test('escapes backslashes before pipes so a cell cannot break the table', () => {
  assert.equal(escapeCell('a\\|b'), 'a\\\\\\|b');
});

test('report lists warnings separately', () => {
  const report = buildReport({
    violations: [
      { severity: 'warning', section: 'PR description', message: 'Template not found' },
    ],
    results: [],
    configPath: 'rules.json',
  });

  assert.match(report, /<summary>Warnings<\/summary>/);
  assert.match(report, /Template not found/);
});

test('report marks failed checks in the checklist', () => {
  const report = buildReport({
    violations: [{ severity: 'error', section: 'Type', message: 'Tick one item' }],
    results: [{ title: 'Type', status: 'fail', notes: ['0 of 4 ticked'] }],
    configPath: 'rules.json',
  });
  assert.match(report, /- \[ \] Type — 0 of 4 ticked/);
});

test('report truncates very long lists of violations', () => {
  const violations = Array.from({ length: 45 }, (_, index) => ({
    severity: 'error',
    section: 'Summary',
    message: `Issue ${index}`,
  }));
  const report = buildReport({ violations, results: [], configPath: 'rules.json' });
  assert.match(report, /and 5 more/);
});

test('comment truncation keeps the result under the GitHub limit', () => {
  const huge = `${MARKER}\n${'x'.repeat(70000)}`;
  const truncated = truncateForComment(huge);
  assert.ok(truncated.length < 65536);
  assert.match(truncated, /report truncated/);
});

test('report neutralizes markdown in author-controlled section titles', () => {
  const report = buildReport({
    violations: [
      { severity: 'error', section: '[click](https://evil.example)', message: 'Fix it' },
    ],
    results: [{ title: '![img](https://evil.example/x.png)', status: 'fail', notes: [] }],
    configPath: 'rules.json',
  });

  assert.equal(report.includes('](https://evil.example)'), false);
  assert.equal(report.includes('![img]'), false);
  assert.match(report, /click/);
});

test('plural picks the right english form', () => {
  assert.equal(plural(1, 'issue', 'issues'), 'issue');
  assert.equal(plural(2, 'issue', 'issues'), 'issues');
});
