# PR automation — assigners and commit messages

## Clarifying questions

Extract answers from the user's message first. Ask only what is missing.
Trigger and runner are inferred per `workflow-patterns.md` → *Trigger rules* — do not ask.

If the user names the people to assign in the request, use the `assignees` input (no file is needed or read, do not combine it with `configuration-path`). First check the version you pin: `assignees` works only from v3.2.0, older ones ignore it. If the pin is older than v3.2.0, do not generate `assignees`: tell the user and use a configuration file or CODEOWNERS instead.

The same goes for `dry-run`, and it is more dangerous: a release older than v3.2.0 ignores `dry-run: true` and really assigns people. Never generate a workflow with `dry-run` for such a release; tell the user that a preview is not available there. For a release that has it, grant only `pull-requests: read` (add `contents: read` only if a file is read).

The same goes for `gh-timeout`, `request-review`, `skip-drafts` and `skip-bots`: an older release ignores them and assigns drafts and bot PRs. Never generate them for such a release; tell the user.

Otherwise, before asking, check the repository in this order, because the action uses the first source that exists:

1. A configuration file. With `configuration-path` only that file is checked (if it is missing, CODEOWNERS is used); without it `.qubership/pr-assigner-config.yml`, then the old `.github/pr-assigner-config.yml`. If a file exists, the action uses it and ignores CODEOWNERS, so generate the config-file variant and do not ask.
1. A CODEOWNERS file in `.github/CODEOWNERS`, `CODEOWNERS` (repo root) or `docs/CODEOWNERS`. If one exists, use CODEOWNERS mode and do not ask.

Only ask if none of them exists or the user explicitly requests a config-file override.

| Question | What it controls |
| --- | --- |
| How many assignees to assign? | Maps to `shuffle` input. Do not ask and do not set `shuffle` unless the user names a number: unset means `count` from the config file, or 1 without a file. A set `shuffle` overrides the file. |

---

## `pr-assigner`

Assigns users (assignees, not requested reviewers) to PRs. The action takes the candidates from the first source that exists: the `assignees` input, then the configuration file (`configuration-path`, else `.qubership/pr-assigner-config.yml`, else the old `.github/pr-assigner-config.yml`), otherwise CODEOWNERS. An invalid configuration file fails the action, there is no fallback to CODEOWNERS (only a default `.qubership/` file that cannot be read or is invalid is skipped with a warning).

A new repository that has neither needs no extra file: CODEOWNERS is enough.

**Trigger:** `pull_request` (opened, reopened, synchronize) — NOT `pull_request_target`.
`pull_request_target` is only needed when secrets are required from fork PRs. `pr-assigner` only needs `pull-requests: write` which is available on `pull_request`.

**Permissions:** `pull-requests: write`, `contents: read`

**Required env:**

```yaml
env:
  GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

### CODEOWNERS mode

No config file needed. The action searches three locations in order and uses the first file found:

1. `.github/CODEOWNERS`
1. `CODEOWNERS` (repo root)
1. `docs/CODEOWNERS`

Selection logic within the file:

- Uses the general rule, whose pattern is exactly `*` or `**` (the last one if there are several); `*.md` and similar are not general rules.
- Falls back to the last non-empty, non-comment line if there is no general rule. Changed files are not matched against the rules.
- A comment at the end of the line is ignored. Teams (`@org/team`) and e-mail addresses cannot be assigned: they are skipped with a warning, the users on the same line are still used.
- Entries of the assignee list (config file or CODEOWNERS) are split on commas and spaces, a leading `@` is removed (`@me` and `@copilot` keep it in the config file), and duplicates are removed ignoring the letter case.
- An entry with a double quote is dropped whole with a warning. Other values are passed to `gh` as they are.

Use `shuffle` input to control how many assignees are assigned. Leave it unset to take `count` from the config file (1 if there is none).

### Config file mode

Used whenever the file exists, also when CODEOWNERS exists: the file wins. Create it only when a per-repo assignee pool is needed.

Default path: `.qubership/pr-assigner-config.yml` (the old `.github/pr-assigner-config.yml` is still read). Pass custom path via `configuration-path` input; a missing path gives a warning and CODEOWNERS is used.

```yaml
assignees:
  - username1
  - username2
count: 2
```

| Field | Description |
| --- | --- |
| `assignees` | **Required.** List of GitHub usernames to assign from |
| `count` | Optional. Number of assignees to assign, a whole number from 1 to 10 (1 if not set) |
| `shuffle` | Accepted for compatibility and ignored; do not write it |

### Key inputs

| Input | Description |
| --- | --- |
| `shuffle` | Number of assignees to assign, a whole number from 1 to 10 — overrides config `count` |
| `assignees` | Logins separated by commas, spaces or new lines; no file is read. Not with `configuration-path`. Without a checkout also set `GH_REPO: ${{ github.repository }}` in `env`. Needs v3.2.0 or later |
| `gh-timeout` | Seconds for one `gh` call, 5 to 600; a call that does not end in time is killed and fails, nothing is repeated. Default: `60`. Needs the release after v3.2.0 |
| `request-review` | `true` also requests a review from the chosen users (never the author), after the assignment; needs `pull-requests: write`. Only `true` or `false`. Default: `false`. Needs v3.2.0 or later |
| `skip-drafts` | `true` does nothing for a draft PR; add `ready_for_review` to the triggers to assign it later. Only `true` or `false`. Default: `false`. Needs v3.2.0 or later |
| `skip-bots` | `true` does nothing for a PR opened by a bot (Renovate, Dependabot). Only `true` or `false`. Default: `false`. Needs v3.2.0 or later |
| `dry-run` | `true` logs who would be assigned and changes nothing; reads the PR, so `pull-requests: read` is enough. Only `true` or `false`. Default: `false`. Needs v3.2.0 or later |
| `configuration-path` | Path to config file. Default: `.qubership/pr-assigner-config.yml` |
| `self-assign` | `true` — allow PR author to be assigned if they appear in the assignee list. Only `true` or `false` are accepted, anything else fails the action. With `false` the author is never assigned (if they are the only candidate, nobody is). Default: `false` |

Since v3.2.0 the action also writes a job summary on the run page: the source, the candidates, the skipped entries with reasons and the result. No input or permission is needed.

From the same release the outputs `assignees` (comma-separated, `@me` and `@copilot` kept), `source` (`input`, `configuration` or `codeowners`) and `assigned` are set. Compare as a string, `steps.<id>.outputs.assigned == 'true'`, and pass the values through `env:`, never straight into a `run:` script. The output `reviewers` lists who was asked for a review (with `request-review`).

### Pipeline

```text
pull_request → pr-assigner
               skips a draft or a bot PR (if asked), then a PR that already has an assignee, else reads the input, config or CODEOWNERS and assigns users
```

Action ref (from Pin table):

```yaml
uses: netcracker/qubership-workflow-hub/actions/pr-assigner@<sha>  # vX.Y.Z
```

Always add a queue per pull request to the workflow, so two overlapping runs do not draw two different assignees. Keep `cancel-in-progress: false`: a cancelled run could leave the pull request without an assignee.

```yaml
concurrency:
  group: pr-assigner-${{ github.event.pull_request.number }}
  cancel-in-progress: false
```

### Fork safety note

For pull requests from forks, `GITHUB_TOKEN` is read-only by default. The assignment may fail if the token lacks write permissions. The action does not automatically skip fork pull requests. To avoid a possible error, skip fork PRs with an explicit check step before the action. If assignment for fork PRs is needed, use `pull_request_target` with an explicit fork check step before the action.

---

## `pr-add-messages`

Appends commit messages from the PR to the PR description. No inputs required.

**Trigger:** `pull_request` (opened, synchronize)
**Permissions:** `pull-requests: write`

### Pipeline

```text
pull_request → pr-add-messages
               collects commit messages, appends to PR description
```

No config file needed. No inputs needed.
