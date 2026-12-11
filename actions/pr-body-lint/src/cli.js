#!/usr/bin/env node

import fs from 'node:fs';
import process from 'node:process';
import console from 'node:console';
import { parseArgv } from './args.js';
import { loadConfig, ConfigError } from './config.js';
import { lint, verifyTemplate } from './rules.js';
import { buildReport, truncateForComment, plural, MARKER } from './report.js';
import { GitHubClient, describeGitHubError } from './github.js';
import { escapeWorkflowData, escapeWorkflowProperty } from './workflow.js';

const EXIT_OK = 0;
const EXIT_VIOLATIONS = 1;
const EXIT_CONFIG = 2;

function input(name) {
  const key = `INPUT_${name.replace(/ /g, '_').toUpperCase()}`;
  const value = process.env[key];
  return typeof value === 'string' ? value.trim() : undefined;
}

function bool(value, fallback) {
  if (value === undefined) return fallback;
  if (value === true) return true;
  if (value === false) return false;
  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return fallback;
}

function list(value) {
  if (value == null || value === true) return [];
  return String(value)
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function readEvent(eventPath) {
  if (!eventPath) return null;
  try {
    return JSON.parse(fs.readFileSync(eventPath, 'utf8'));
  } catch {
    return null;
  }
}

function readBodyFile(filePath) {
  if (filePath === '-') return fs.readFileSync(0, 'utf8');
  return fs.readFileSync(filePath, 'utf8');
}

function readOptional(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function setOutput(name, value) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  try {
    fs.appendFileSync(file, `${name}=${value}\n`);
  } catch {
    /* output is best-effort */
  }
}

function annotate(level, title, message) {
  process.stdout.write(
    `::${level} title=${escapeWorkflowProperty(title)}::${escapeWorkflowData(message)}\n`
  );
}

async function main() {
  const opts = parseArgv(process.argv.slice(2));
  const json = Boolean(opts.json);
  const dryRun = Boolean(opts.dryRun);
  const inActions = process.env.GITHUB_ACTIONS === 'true';

  const configPath =
    (typeof opts.config === 'string' && opts.config) ||
    input('config') ||
    '.github/pr-lint.config.json';

  let config;
  try {
    config = loadConfig(configPath);
  } catch (err) {
    if (err instanceof ConfigError) {
      if (json) {
        process.stdout.write(
          `${JSON.stringify({ ok: false, configError: err.message, details: err.details }, null, 2)}\n`
        );
      } else {
        console.error(`PR lint: ${err.message}`);
        for (const detail of err.details) console.error(`  - ${detail}`);
      }
      if (inActions && !json) {
        annotate('error', 'PR lint: config', [err.message, ...err.details].join('; '));
      }
      return EXIT_CONFIG;
    }
    throw err;
  }

  const templatePath =
    (typeof opts.template === 'string' && opts.template) ||
    input('template') ||
    config.template;
  const templateBody = readOptional(templatePath);

  const mode = opts.verifyTemplate
    ? 'verify-template'
    : typeof opts.mode === 'string'
      ? opts.mode
      : input('mode') || 'lint';

  if (!['lint', 'verify-template'].includes(mode)) {
    console.error(`PR lint: unknown mode "${mode}" (available: lint, verify-template)`);
    return EXIT_CONFIG;
  }

  if (mode === 'verify-template') {
    if (templateBody == null) {
      const message = `Template not found: ${templatePath}`;
      if (json) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`);
      else console.error(message);
      if (inActions && !json) annotate('error', 'PR lint: template', message);
      return EXIT_CONFIG;
    }

    const { missing, extra } = verifyTemplate({ config, templateBody });

    if (json) {
      process.stdout.write(
        `${JSON.stringify(
          { ok: missing.length === 0, template: templatePath, missing, extra },
          null,
          2
        )}\n`
      );
    } else if (missing.length) {
      console.error(`Template "${templatePath}" is missing required sections:`);
      for (const item of missing) {
        console.error(`  - ${item.id}: expected the "## ${item.titles[0]}" heading`);
        if (inActions && !json) {
          annotate(
            'error',
            'PR lint: template',
            `Section "${item.id}" is missing from the template: expected the "## ${item.titles[0]}" heading.`
          );
        }
      }
      if (extra.length) {
        console.error(`Headings not covered by the config (not checked): ${extra.join(', ')}`);
      }
    } else {
      console.log(`Template "${templatePath}" matches the config.`);
      if (extra.length) {
        console.log(`Headings not covered by the config (not checked): ${extra.join(', ')}`);
      }
    }

    return missing.length ? EXIT_VIOLATIONS : EXIT_OK;
  }

  const event = readEvent(
    typeof opts.event === 'string' ? opts.event : process.env.GITHUB_EVENT_PATH
  );
  let pullRequest = event && event.pull_request ? event.pull_request : null;
  const repo =
    process.env.GITHUB_REPOSITORY || (typeof opts.repo === 'string' ? opts.repo : '') || '';
  const prNumber =
    pullRequest && pullRequest.number
      ? pullRequest.number
      : typeof opts.pr === 'string'
        ? Number(opts.pr)
        : input('pr-number')
          ? Number(input('pr-number'))
          : null;

  const token =
    (typeof opts.token === 'string' && opts.token) ||
    input('github-token') ||
    process.env.GITHUB_TOKEN ||
    '';

  const client = new GitHubClient({ token, repo });

  const hasExplicitBody =
    typeof opts.body === 'string' ||
    typeof opts.bodyFile === 'string' ||
    Boolean(input('body'));

  // workflow_run and manual runs have no pull_request payload: fetch the PR so
  // that skip rules (bots, drafts, labels) work there too.
  if (!pullRequest && prNumber && client.enabled && !hasExplicitBody) {
    try {
      pullRequest = await client.getPullRequest(prNumber);
    } catch (err) {
      if (!json) {
        console.warn(`Could not fetch PR #${prNumber}: ${describeGitHubError(err)}`);
      }
    }
  }

  const skipBots = bool(opts.skipBots !== undefined ? opts.skipBots : input('skip-bots'), true);
  const skipDrafts = bool(
    opts.skipDrafts !== undefined ? opts.skipDrafts : input('skip-drafts'),
    false
  );
  const skipLabels = list(opts.skipLabels !== undefined ? opts.skipLabels : input('skip-labels'));
  const prLabels = pullRequest
    ? (pullRequest.labels || [])
        .map((label) => (typeof label === 'string' ? label : label && label.name))
        .filter(Boolean)
    : [];

  const skip = (reason) => {
    if (json) {
      process.stdout.write(`${JSON.stringify({ ok: true, skipped: reason }, null, 2)}\n`);
    } else {
      console.log(`PR #${prNumber}: ${reason}, check skipped.`);
    }
    return EXIT_OK;
  };

  if (
    pullRequest &&
    skipBots &&
    (pullRequest.user?.type === 'Bot' || /\[bot\]$/i.test(pullRequest.user?.login || ''))
  ) {
    return skip('author is a bot');
  }
  if (pullRequest && skipDrafts && pullRequest.draft) {
    return skip('draft pull request');
  }
  if (pullRequest && skipLabels.length && prLabels.some((label) => skipLabels.includes(label))) {
    return skip('label from skip-labels');
  }

  let body;
  if (typeof opts.body === 'string') body = opts.body;
  else if (typeof opts.bodyFile === 'string') body = readBodyFile(opts.bodyFile);
  else if (input('body')) body = input('body');
  else if (pullRequest && typeof pullRequest.body === 'string') body = pullRequest.body;

  if (body === undefined && client.enabled && prNumber) {
    const fetched = await client.getPullRequest(prNumber);
    body = (fetched && fetched.body) || '';
  }
  if (body === undefined) body = '';

  const result = lint({ body, config, templateBody });
  const report = buildReport({
    violations: result.violations,
    results: result.results,
    configPath,
    includePassed: config.report.include_passed,
  });

  const wantComment = !opts.noComment && !dryRun && bool(input('comment'), true);
  let commentUrl = null;

  if (wantComment && client.enabled && prNumber) {
    try {
      const response = await client.upsertComment(prNumber, truncateForComment(report), MARKER);
      commentUrl = response && response.html_url;
    } catch (err) {
      const reason = describeGitHubError(err);
      const level = err && err.status === 403 ? 'notice' : 'warning';
      if (!json) console.warn(`Comment was not published: ${reason}`);
      if (inActions && !json) {
        annotate(level, 'PR lint', `Comment was not published: ${reason}`);
      }
    }
  }

  const labels = list(opts.labels !== undefined ? opts.labels : input('labels'));
  if (!dryRun && client.enabled && prNumber && labels.length) {
    try {
      if (result.ok) {
        for (const label of labels) await client.removeLabel(prNumber, label);
      } else {
        await client.addLabels(prNumber, labels);
      }
    } catch (err) {
      const reason = describeGitHubError(err);
      const level = err && err.status === 403 ? 'notice' : 'warning';
      if (!json) console.warn(`Labels were not updated: ${reason}`);
      if (inActions && !json) {
        annotate(level, 'PR lint', `Labels were not updated: ${reason}`);
      }
    }
  }

  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) {
    try {
      fs.appendFileSync(summaryFile, `${report}\n`);
    } catch {
      /* step summary is best-effort */
    }
  }

  setOutput('result', result.ok ? 'pass' : 'fail');
  setOutput('violations', String(result.errors.length));

  if (json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          ok: result.ok,
          errorCount: result.errors.length,
          warningCount: result.warnings.length,
          errors: result.errors,
          warnings: result.warnings,
          results: result.results,
          commentUrl,
        },
        null,
        2
      )}\n`
    );
  } else {
    if (result.ok) {
      console.log('PR lint: check passed.');
    } else {
      console.log(
        `PR lint: ${result.errors.length} ${plural(result.errors.length, 'issue', 'issues')}.`
      );
      for (const violation of result.errors) {
        console.log(`  - ${violation.section}: ${violation.message}`);
      }
    }
    for (const warning of result.warnings) console.log(`  ! ${warning.message}`);
    if (commentUrl) console.log(`Report in PR: ${commentUrl}`);
  }

  if (inActions && !json) {
    for (const violation of result.errors.slice(0, 10)) {
      annotate('error', `PR lint: ${violation.section}`, violation.message);
    }
    for (const warning of result.warnings.slice(0, 5)) {
      annotate('warning', `PR lint: ${warning.section}`, warning.message);
    }
  }

  const failOnViolation = bool(
    opts.failOnViolation !== undefined ? opts.failOnViolation : input('fail-on-violation'),
    true
  );

  return result.ok || !failOnViolation ? EXIT_OK : EXIT_VIOLATIONS;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    const message = err && err.message ? err.message : String(err);
    console.error(message);
    if (process.env.GITHUB_ACTIONS === 'true') {
      process.stdout.write(`::error title=PR lint::${escapeWorkflowData(message)}\n`);
    }
    process.exitCode = EXIT_CONFIG;
  });
