import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import process from 'node:process';
import { spawn, spawnSync } from 'node:child_process';

const ROOT = path.join(import.meta.dirname, '..');
const CLI = path.join(ROOT, 'src', 'cli.js');
const FIXTURES = 'test/fixtures';

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
  });
}

function runAsync(args, extraEnv = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      cwd: ROOT,
      env: { ...process.env, ...extraEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

test('CLI passes a good pull request body', () => {
  const result = run([
    '--body-file',
    `${FIXTURES}/good-pr.md`,
    '--config',
    `${FIXTURES}/config.json`,
    '--json',
    '--no-comment',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, true);
  assert.equal(output.errorCount, 0);
});

test('CLI fails a bad pull request body with exit code 1', () => {
  const result = run([
    '--body-file',
    `${FIXTURES}/bad-pr.md`,
    '--config',
    `${FIXTURES}/config.json`,
    '--json',
    '--no-comment',
  ]);

  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.ok(output.errorCount > 0);
  assert.ok(output.errors.some((error) => error.rule === 'missing-section'));
});

test('CLI treats an untouched template as a violation', () => {
  const result = run([
    '--body-file',
    `${FIXTURES}/template.md`,
    '--config',
    `${FIXTURES}/config.json`,
    '--json',
    '--no-comment',
  ]);

  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.ok(output.errors.some((error) => error.rule === 'template-unchanged'));
});

test('CLI verify-template passes for a matching template', () => {
  const result = run([
    '--verify-template',
    '--config',
    `${FIXTURES}/config.json`,
    '--json',
  ]);

  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, true);
  assert.deepEqual(output.missing, []);
});

test('CLI verify-template reports missing sections', () => {
  const result = run([
    '--verify-template',
    '--config',
    `${FIXTURES}/config.json`,
    '--template',
    `${FIXTURES}/bad-pr.md`,
    '--json',
  ]);

  assert.equal(result.status, 1, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.ok(output.missing.length > 0);
});

test('CLI exits with code 2 on a broken config', () => {
  const result = run(['--config', 'test/fixtures/does-not-exist.json', '--json']);

  assert.equal(result.status, 2, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.ok, false);
  assert.match(output.configError, /Could not read config/);
});

test('CLI accepts a body without a PR context and prints a human report', () => {
  const result = run([
    '--body-file',
    `${FIXTURES}/bad-pr.md`,
    '--config',
    `${FIXTURES}/config.json`,
    '--no-comment',
  ]);

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /PR lint: \d+ issue/);
  assert.match(result.stdout, /Required section/);
});

test('CLI fetches PR metadata and skips bot PRs on workflow_run', async () => {
  const server = http.createServer((request, response) => {
    if (request.url === '/repos/acme/repo/pulls/7') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(
        JSON.stringify({
          number: 7,
          body: '## Summary\n\nAutomated dependency update.',
          draft: false,
          user: { login: 'dependabot[bot]', type: 'Bot' },
          labels: [],
        })
      );
      return;
    }
    response.writeHead(404, { 'content-type': 'application/json' });
    response.end('{}');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const result = await runAsync(
      [
        '--config',
        `${FIXTURES}/config.json`,
        '--json',
        '--no-comment',
        '--pr',
        '7',
        '--repo',
        'acme/repo',
        '--token',
        'test-token',
      ],
      {
        GITHUB_API_URL: `http://127.0.0.1:${port}`,
        GITHUB_REPOSITORY: 'acme/repo',
        GITHUB_EVENT_NAME: 'workflow_run',
        GITHUB_EVENT_PATH: '',
      }
    );

    assert.equal(result.status, 0, result.stderr);
    const output = JSON.parse(result.stdout);
    assert.equal(output.ok, true);
    assert.equal(output.skipped, 'author is a bot');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
