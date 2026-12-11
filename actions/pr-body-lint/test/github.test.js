import test from 'node:test';
import assert from 'node:assert/strict';

import { describeGitHubError } from '../src/github.js';

test('explains read-only token for fork pull requests', () => {
  const error = Object.assign(new Error('403 Resource not accessible'), { status: 403 });
  assert.match(describeGitHubError(error), /read-only/);
});

test('explains an invalid token', () => {
  assert.match(describeGitHubError({ status: 401, message: 'Bad credentials' }), /401/);
});

test('passes through unrelated errors', () => {
  assert.equal(describeGitHubError(new Error('boom')), 'boom');
});
