# PR body lint

Deterministic linter for pull request descriptions. It checks that the PR body
follows a strict template: required sections are present, checklists are
ticked, placeholders are replaced, and the description is not an untouched copy
of the template.

It runs as a GitHub Action, has no dependencies and does not execute code from
the pull request (the one caveat is the workflow file on `pull_request`, see
[Security](#security-and-forks)).

## Why

GitHub lets you define a PR template (`.github/pull_request_template.md`), but
it is only seed text. Unlike issue forms, a PR template cannot declare required
fields, and the author can simply erase everything. GitHub's documentation says
it directly: issue forms are not supported for pull requests.

The check therefore has to live outside the template. This action covers the
usual requirements:

- required sections with headings (with aliases and hidden anchors);
- minimum size of a section and of the whole description;
- checklists: minimum items, minimum/maximum ticked, "tick all";
- a required reference such as `Closes #123`;
- no `{{...}}`, `TODO`, `TBD` or `FIXME` leftovers;
- detection of an untouched template, even if the author only ticked boxes;
- protection against template/config drift (`--verify-template`).

The result is a failing status check, one sticky comment with the report, and
an optional label. The check re-runs on `edited`, so the author does not need
to push a commit to fix the description.

## Quick start

1. Copy three files from this repository into yours:

   - `.github/pull_request_template.md` — the strict template;
   - `.github/pr-lint.config.json` — the rules;
   - `.github/workflows/pr-lint-body.yml` — the lint workflow.

   [`examples/pr-lint-comment.yml`](examples/pr-lint-comment.yml) is optional:
   it posts the report on fork PRs (see [Security](#security-and-forks)).

2. Add `Lint description` to the required status checks
   (Settings → Rules → Rulesets → Require status checks to pass).

3. Protect `.github/workflows/` with CODEOWNERS: on the `pull_request` trigger
   GitHub takes the workflow file from the PR merge commit, and editing it is
   the only way around the check (see [Security](#security-and-forks)).

During rollout set `fail-on-violation: false`: the action will comment on
violations without blocking merges.

## How it works

```text
pull_request: opened, edited, synchronize, reopened, ready_for_review
        │
        ▼
checkout base branch ──► config + template (trusted version)
        │
        ▼
event payload (body) ──► parser ──► rules ──► report
        │                                      │
        │                                      ├─ sticky comment (marker)
        │                                      ├─ label add/remove
        │                                      └─ exit code → status check
        ▼
no PR code is checked out or executed
```

The markdown parser is not a full CommonMark implementation. It reliably does
three things: finds ATX headings outside code fences, extracts section content
and checklists, and reads template anchors. HTML comments do not count as
content, so template instructions never pass the "section is filled" check.

## Template and anchors

A section can be found in two ways: by a heading from `titles` or by a hidden
anchor. The anchor survives heading renames:

```markdown
## Summary

<!-- prlint: id=summary -->
<!-- What changed and why. -->
```

If the anchor is removed, the linter falls back to the heading. If both are
changed, the section is considered missing. This is intentionally strict:
headings must be predictable, otherwise neither people nor automation can rely
on them.

## Configuration

The config lives in `.github/pr-lint.config.json`; the schema is
`lint.schema.json`.

### Section (`sections[]`)

| Field | Type | Default | Meaning |
| --- | --- | --- | --- |
| `id` | string | — | Unique id; matches the `prlint: id=...` anchor |
| `titles` | string[] | — | Heading aliases (compared without case or markup) |
| `required` | boolean | `true` | A missing section is an error |
| `allow_empty` | boolean | `false` | Allow an empty section |
| `allow_duplicates` | boolean | `false` | Allow repeated headings |
| `min_words` / `max_words` | integer | — | Section size limits |
| `min_chars` | integer | — | Minimum number of characters |
| `pattern` | string | — | Required regex in the section content |
| `pattern_message` | string | — | Error text for `pattern` |
| `forbid_patterns` | array | `[]` | Forbidden regexes |
| `checkbox` | object | — | Checklist rules |

### Checklist (`checkbox`)

| Field | Meaning |
| --- | --- |
| `required` | The section must contain at least one item |
| `min_items` | Minimum number of items |
| `min_checked` | Minimum number of ticked items |
| `max_checked` | Maximum number of ticked items (for example, "exactly one type of change") |
| `all_checked` | Every item must be ticked |

### Document (`document`)

| Field | Meaning |
| --- | --- |
| `min_words` / `max_words` | Size of the whole description without headings and markup |
| `must_differ_from_template` | The description must not equal the template |
| `require_issue_ref` | Require `Closes #123` anywhere in the body |
| `issue_ref_pattern` | Custom regex for the issue reference |
| `forbid_patterns` | Forbidden regexes in the whole description |

Top-level fields: `template` (path to the template), `title_matching`
(`exact` by default, or `loose`), `report.include_passed` (whether to show
successful sections in the report), `version`.

### Regex syntax

Patterns are JavaScript regular expressions. For readability a pattern may
start with inline flags: `(?i)`, `(?im)`, `(?m)`. The `g` and `y` flags are
ignored because the same expression is applied many times.

```json
{ "pattern": "(?im)^\\s*(TODO|TBD)\\b", "message": "Remove TODO." }
```

### Comparison with the template

`must_differ_from_template` compares the PR body with the template from the
base branch, not from the head. An author cannot weaken the check by editing
the template in the same PR. Checkbox state is ignored in the comparison: if
the author only ticked boxes and wrote nothing, the template is still
considered unfilled.

## Template consistency check

The most common failure of strict templates is drift: the template and the
rules no longer match. `mode: verify-template` reports sections the config
requires but the template lacks, and template headings the config does not
cover. In this repository `.github/workflows/test-pr-body-lint.yml` exercises
this mode in the action's end-to-end tests, against the fixtures in
`actions/pr-body-lint/test/fixtures/`.

If you add a verify-template workflow to your repository, keep it non-required
when it is path-filtered: a required check that does not run on a PR stays
pending forever.

Locally, from the repository root:

```bash
node actions/pr-body-lint/src/cli.js --verify-template --config .github/pr-lint.config.json
```

As an action step:

```yaml
- uses: netcracker/qubership-workflow-hub/actions/pr-body-lint@v3.0.1
  with:
    mode: verify-template
```

## Local usage

Run from the repository root:

```bash
# check a file with a PR description
node actions/pr-body-lint/src/cli.js --body-file pr.md --config .github/pr-lint.config.json

# read the body from stdin
cat pr.md | node actions/pr-body-lint/src/cli.js --body-file - --config .github/pr-lint.config.json

# machine-readable output for scripts
node actions/pr-body-lint/src/cli.js --body-file pr.md --json --no-comment --config .github/pr-lint.config.json

# verify the template against the rules
node actions/pr-body-lint/src/cli.js --verify-template --json --config .github/pr-lint.config.json
```

Exit codes: `0` — success, `1` — violations, `2` — config or usage error.
Without a GitHub token the action behaves as a regular CLI and publishes
nothing.

## Action inputs

| Input | Default | Meaning |
| --- | --- | --- |
| `github-token` | `github.token` | Token for the comment and labels |
| `config` | `.github/pr-lint.config.json` | Path to the rules |
| `template` | from the config | Path to the template |
| `mode` | `lint` | `lint` or `verify-template` |
| `comment` | `true` | Update the sticky comment; disable for fork PRs |
| `labels` | — | Comma-separated labels: added on violations, removed on success |
| `fail-on-violation` | `true` | Fail on violations |
| `skip-bots` | `true` | Skip PRs opened by bots |
| `skip-drafts` | `false` | Skip draft PRs |
| `skip-labels` | — | Labels that opt a PR out of linting |
| `pr-number` | — | PR number for `workflow_dispatch` and `workflow_run` |

Outputs: `result` (`pass`/`fail`) and `violations` (number of blocking
violations).

## Security and forks

The default workflow uses `pull_request` and checks out the **base** revision.
This is safer than `pull_request_target`: the job gets no secrets and no PR
code is executed. The PR body is read from the event payload.

There are two limitations.

**Fork tokens are read-only.** `GITHUB_TOKEN` cannot write comments or labels.
The workflow disables `comment` and `labels` when the PR comes from a fork
(`head.repo.full_name != github.repository`). Violations are still visible to
the author: the action emits `::error` annotations, which appear on the Checks
tab. If comments on fork PRs are required, enable
[`examples/pr-lint-comment.yml`](examples/pr-lint-comment.yml): it runs on
`workflow_run` with a write token, reads the body through the API, never
checks out PR code and updates the same sticky comment. In the main workflow
set `comment: false` then, otherwise same-repository PRs get two reports. The
first PR from an outside contributor also needs workflow approval.

**The workflow file comes from the PR merge commit.** On `pull_request` GitHub
runs the version of `.github/workflows/pr-lint-body.yml` from the PR, so the author
can modify the workflow and bypass the check. For forks an edited workflow
needs maintainer approval; for branches inside the repository it does not.
Mitigations: CODEOWNERS and required reviews on `.github/workflows/`.

| Trigger | Secrets in the check job | Fork token | Comments and labels | Main risk |
| --- | --- | --- | --- | --- |
| `pull_request` (recommended) | no | read-only | same-repository PRs only | the workflow file can be edited |
| `pull_request_target` | yes | write | all PRs | pwn request if the head is checked out |
| `pull_request` + `workflow_run` | no in the check job | write in the reporter | all PRs | two workflows, harder to debug |

If policy allows `pull_request_target` and comments on forks are mandatory, use
it with a **base** checkout: never check out the head and never run PR code.
The action reads only the event payload and files from the base branch, so with
that checkout a fork cannot execute its code through it.

## Limitations

- The description is checked, not the code or the PR title.
- The markdown parser is simplified: setext headings (`===`) and headings
  inside HTML blocks are not supported.
- `title_matching: loose` may produce false matches; exact matching is the
  default.
- The action does not replace review and does not check the meaning of the
  text. Semantic checks are possible as a separate layer, but they are
  non-deterministic and require an API key.
- Very long descriptions are truncated in the comment; the full report stays in
  the step log and the job summary.

## Repository layout

```text
actions/pr-body-lint/
  action.yml                         GitHub Action metadata
  src/cli.js                         entry point, modes, GitHub API
  src/parse.js                       markdown parser
  src/rules.js                       rule engine
  src/config.js                      config validation
  src/report.js                      markdown report
  src/github.js                      comments, labels
  src/args.js, src/workflow.js       helpers
  lint.schema.json                   JSON Schema for the config
  examples/pr-lint-comment.yml       fork report via workflow_run
  test/                              node:test, fixtures

# This repository's own configuration (the action lints this repository)
.github/pull_request_template.md     strict template
.github/pr-lint.config.json          rules
.github/workflows/pr-lint-body.yml   lint workflow
.github/workflows/test-pr-body-lint.yml  unit tests, action behavior, summary report
```

## Development

Run from the action directory:

```bash
cd actions/pr-body-lint
npm test
```

There are no dependencies; locally you need Node.js 20.11+. The action itself
runs on Node.js 24: it is available on GitHub-hosted runners, and self-hosted
runners need `actions/runner` 2.327.1 or newer.

## License

MIT.
