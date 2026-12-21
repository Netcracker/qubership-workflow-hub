# 🚀 PR Assigner GitHub Action

This **PR Assigner** GitHub Action automatically assigns a pull request to users from the `assignees` input, a configuration file, or the `CODEOWNERS` file.

## Features

- Assigns pull requests to users given in the `assignees` input, a configuration file or `CODEOWNERS`.
- Supports shuffling of assignees to distribute assignments evenly with using the Fisher-Yates algorithm.

## 📌 Inputs

| Name                 | Description                                                                              | Required | Default                             |
| -------------------- | ---------------------------------------------------------------------------------------- | -------- | ----------------------------------- |
| `assignees`          | Logins to assign from, instead of any file. See the section below.                       | No       | none                                |
| `shuffle`            | Number of assignees to assign (overrides config `count`).                                | No       | none (`1` if `count` is unset)      |
| `dry-run`            | Log who would be assigned, change nothing: `true` or `false`.                            | No       | `false`                             |
| `gh-timeout`         | Seconds for one `gh` call, 5 to 600.                                                     | No       | `60`                                |
| `retries`            | How many times a failed `gh` call is tried again, 0 to 3.                                | No       | `0`                                 |
| `request-review`     | Also request a review from the chosen users: `true` or `false`.                          | No       | `false`                             |
| `skip-drafts`        | Do nothing for a draft pull request: `true` or `false`.                                  | No       | `false`                             |
| `skip-bots`          | Do nothing for a pull request opened by a bot (Renovate, Dependabot): `true` or `false`. | No       | `false`                             |
| `self-assign`        | Assign the PR to its author alone if listed: `true` or `false`.                          | No       | `false`                             |
| `configuration-path` | Path to the configuration file.                                                          | No       | `.qubership/pr-assigner-config.yml` |

## Usage Example

The examples use the tag `v3.2.0`. Earlier releases ignore the inputs `assignees`, `dry-run`, `skip-drafts`, `skip-bots` and `request-review`, have no outputs or job summary, and without `configuration-path` find only `.github/pr-assigner-config.yml`; use `v3.2.0` or later for what is described here.

```yaml

# Example 1 — No config file, fallback to CODEOWNERS and use input for count
name: Assign PR (CODEOWNERS only)
on:
  pull_request:
    types: [opened, reopened, synchronize]

permissions:
  pull-requests: write
  contents: read

jobs:
  assign:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: PR Auto-Assignment (from CODEOWNERS)
        uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
        with:
          shuffle: 2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

```yaml

# Example 2 — Use config file and (optionally) override count via input
name: Assign PR
on:
  pull_request:
    types: [opened, reopened, synchronize]

permissions:
  pull-requests: write
  contents: read

jobs:
  assign:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout Repository
        uses: actions/checkout@v4

      - name: PR Auto-Assignment
        uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
        with:
          configuration-path: ".qubership/pr-assigner-config.yml"
          shuffle: 2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

## Assignees Input

With `assignees` set, no file is read: neither a configuration file nor CODEOWNERS. Logins are separated by commas, spaces or new lines. One line is one entry, so a double quote drops that whole line with a warning.

The other rules are the same as for the configuration file: a leading `@` is removed (`@me` and `@copilot` keep it), teams and e-mail addresses are skipped, duplicates are removed, and `shuffle` and `self-assign` apply. A `count` from a configuration file does not apply. If nothing usable is left, the action fails; it does not fall back to the files.

`assignees` cannot be combined with `configuration-path`. An empty or blank value counts as not set.

No checkout is needed with this input, but `gh` then has to be told the repository with `GH_REPO`. The input comes with `v3.2.0`:

```yaml
name: Assign pull request

on:
  pull_request:
    types: [opened, reopened, synchronize]

permissions:
  pull-requests: write

jobs:
  assign:
    runs-on: ubuntu-latest
    steps:
      - name: Assign pull request
        uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
        with:
          assignees: |
            alice
            bob
            charlie
          shuffle: 2
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          GH_REPO: ${{ github.repository }}
```

## Configuration File

The configuration file (`pr-assigner-config.yml`) can be defined; by default the action looks for `.qubership/pr-assigner-config.yml`. The old location `.github/pr-assigner-config.yml` is still read when the new file does not exist. Here is an example configuration:

```yaml
assignees:
  - borislavr
  - nookyo
count: 2
```

- `assignees`: List of GitHub usernames to assign to the pull request.
- `count`: Optional, a whole number from 1 to 10. Number of assignees to assign. If not specified, the default value is 1. Used when no `shuffle` input is set.
- `shuffle`: Accepted for compatibility and ignored. Use the `shuffle` input or `count`.
- Any other key is rejected by the schema.

## Behavior and Precedence

- Source of assignees:
  1) The `assignees` input, when it is set.
  2) Otherwise, if the configuration file exists (`configuration-path`; by default `.qubership/pr-assigner-config.yml`, then the old `.github/pr-assigner-config.yml`) — use its `assignees`. An invalid file fails the action; it does not fall back to CODEOWNERS.
     - The one exception is the default `.qubership/pr-assigner-config.yml` (not set through the input): if it cannot be read, is not valid YAML or does not match the schema, a warning is logged and the action goes on with `.github/pr-assigner-config.yml`, then CODEOWNERS. A file that loads is used, even if no candidate is left after the filtering (then the action fails).
     - If `configuration-path` is set and the file does not exist, the action logs a warning and uses CODEOWNERS. Without the input and without a file it only logs that CODEOWNERS is used.
  3) Otherwise take the owners from CODEOWNERS (`.github/CODEOWNERS`, then `CODEOWNERS`, then `docs/CODEOWNERS`):
     - Use the general rule, whose pattern is exactly `*` or `**`; if there are several, the last one. A general rule without owners fails the action. Earlier versions selected the first rule starting with `*`, so upgrading may change the selected assignees when the file has several such rules.
     - Without a general rule use the last non-empty, non-comment line.
- How many assignees (both values must be whole numbers from 1 to 10; the `shuffle` input is validated before `gh pr view`, the `count` of the configuration file when the file is loaded, which is after it):
  - `shuffle` input takes precedence when provided.
  - Otherwise use `count` from config file.
  - If neither provided, defaults to `1`.
- Selection is randomized using the Fisher–Yates shuffle for fair distribution.

## Skipping Drafts and Bots

```yaml
on:
  pull_request:
    types: [opened, reopened, ready_for_review]

jobs:
  assign:
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      - uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
        with:
          assignees: alice,bob,charlie
          skip-drafts: "true"
          skip-bots: "true"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          GH_REPO: ${{ github.repository }}
```

## Timeouts and Retries

Every `gh` call has a timeout (`gh-timeout`, 60 s by default); a call that does not end in time is killed and counts as a temporary failure. Without `gh-timeout` a hung call used to hold the step until the job limit.

With `retries` above 0 a failed call is tried again, only for a **temporary** failure, with the pauses 1 s, 2 s, 4 s. The class is decided by exact patterns of the `gh` error, not by a bare substring:

| Class | Examples | Retried |
| ----- | -------- | ------- |
| Temporary | the timeout, `HTTP 500`, `502`, `503`, `504` at the start of an error line, `connection reset by peer`, `i/o timeout`, `TLS handshake timeout`, `unexpected EOF`, `error connecting to api.github.com` | yes |
| Rate limit | `HTTP 429`, `HTTP 403` with a rate-limit text | yes; a stated wait (`Retry-After: N`, `try again in N seconds`) of more than 10 s is not waited for |
| Never | `HTTP 401`, `403` without a rate limit, `404`, `422`, an unknown or unassignable user, `gh` not installed | no |
| Anything else | | no |

- **Reads** are repeated as they are.
- **Writes** are never repeated blindly. After a timeout, a dropped connection or a 5xx the result is uncertain (GitHub may have done the work), so before every repeat the pull request is read again, what is already there is removed, and only the missing assignees and reviewers are written.
- A reviewer counts as present when there is a pending request (a user or a team) or when they have already left a review, of any state, even for an older version of the pull request; such a reviewer is not asked again. A request cancelled by hand while the run was repeating looks like "not created" and is requested again.
- **A final check also runs with `retries: 0`**: after the last uncertain attempt of a write the state is read once more. So with the defaults one extra `gh pr view` can follow a write that ended uncertain. If everything is confirmed the run is a success (the log says it was applied although `gh` reported an error); a part confirmed is kept and the step fails for the rest; if the state cannot be read the result is **unknown**.
- **Unknown result.** What is confirmed stays in the outputs and the summary, and the unknown operation is named in the summary (`the assignment may have been applied`, `the review request may have been applied`) and is not in the outputs; the step fails and no success line is logged. If the unknown one is the first write (the assignment), nothing is confirmed and no output is set.
- `@me` and `@copilot` cannot be matched to a login by a read, so a write that ended uncertain is **never repeated** for them: the other users are checked and written as usual, and the result for `@me` or `@copilot` is reported as unknown (the step fails, it may have been applied).
- A response of `gh pr view` with a wrong structure fails with `Unexpected response of gh pr view` and is not retried. Text taken from `gh` is cleaned of tokens (`ghp_`, `github_pat_`, `Bearer`, the values of `GH_TOKEN` and `GITHUB_TOKEN`) before it is logged or put into the summary.
- At most `(r+1) + 2(r+1)(r+2)` `gh` calls are made in a run, for `r` retries: 5, 14, 27 or 44 for 0, 1, 2 or 3.
- The retries were checked with a fake `gh` and a fake clock; a real GitHub failure cannot be produced in the tests.

## Requesting a Review

With `request-review: true` the users chosen by the draw are also requested as reviewers, after the assignment. There is one pool and one draw: the reviewers are the same users, never copied from the existing assignees. Needs `pull-requests: write`.

- The two parts are independent. The assignment is done when the pull request has no assignee; the review request when it has no review request yet (a request for a user or a team counts). A pull request that has an assignee but no review request still gets its review request, drawn from the pool.
- The author is never requested, because GitHub does not allow it: with `self-assign: true` the author is assigned and nobody is requested, which is logged. `@me` is not requested, `@copilot` is. Teams stay skipped, as for assignees.
- If the assignment succeeded and the review request failed, the step fails and says so; the outputs and the summary show what was really done (`assigned: true`, `reviewers` empty). Nothing is logged as a success for the review.
- A chosen user without access to the repository makes GitHub refuse the request; that is the failure above.
- The action does not read the review requests again after a failure, so it cannot say whether GitHub added some of the reviewers before it refused the rest. The report (`reviewers` empty) assumes that nobody was added; look at the pull request if it matters.
- The review request has not been run against a real repository by the tests of this action (they check the commands and the logic); `@copilot` and a user without access are worth a manual check in your repository.
- The state is read in the same single `gh pr view` call; the summary gets a `Reviewers` row. Without the input nothing changes.

```yaml
- uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
  with:
    assignees: alice,bob,charlie
    shuffle: 2
    request-review: "true"
  env:
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    GH_REPO: ${{ github.repository }}
```

## Dry Run

With `dry-run: true` the action goes through every step of a real run and does not call `gh pr edit`: it logs `Dry run: would assign alice, bob to PR #N` and succeeds. A pull request that already has an assignee, or an author who is the only candidate with `self-assign: false`, gives the usual message. The errors of a real run stay errors, including a failing `gh pr view`.

- The action still reads the pull request (`gh pr view`), unless the run is skipped by `skip-drafts` or `skip-bots`, so a token is needed, but only read access: `pull-requests: read`, plus `contents: read` when a file is read.
- A dry run does not prove that the assignment works: GitHub can refuse a login that does not exist or cannot be assigned, and no request checks the users.
- The draw is random, so a real run can pick other people from the same pool.

A preview without a checkout, with the least rights. The input `dry-run` comes with `v3.2.0`: an older release ignores it and really assigns.

```yaml
name: Preview PR assignment

on:
  pull_request:
    types: [opened, reopened]

permissions:
  pull-requests: read

jobs:
  preview:
    runs-on: ubuntu-latest
    steps:
      - uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
        with:
          assignees: alice,bob,charlie
          shuffle: 2
          dry-run: "true"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          GH_REPO: ${{ github.repository }}
```

## Permissions

Minimum recommended permissions for the job:

```yaml
permissions:
  pull-requests: write   # required to assign users
  contents: read         # to read config/CODEOWNERS
```

The token is not an input: pass it to the step through `env`, as in the examples above.

```yaml
env:
  GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

For pull requests from forks, `GITHUB_TOKEN` is read-only by default. The assignment may fail if the token lacks write permissions. The action does not automatically skip fork pull requests. Skip such pull requests in the workflow if you do not want the possible error.

## Job Summary

The action writes a job summary to the run page (a table), once it has got as far as reading the candidates, and a short one (only the mode and the result) when the pull request already has an assignee or is skipped as a draft or a bot. It is also written when no source can be used:

| Row        | Content                                                                                                             |
| ---------- | ------------------------------------------------------------------------------------------------------------------- |
| Mode       | `assignment` or `dry run`                                                                                           |
| Source     | The `assignees` input, the configuration file or CODEOWNERS, with the path                                          |
| Candidates | The pool the draw is made from: the logins left after the filtering and the `self-assign` handling                  |
| Skipped    | Each skipped entry with the reason: a team, an e-mail address or a double quote                                     |
| Excluded   | The login of the author, when `self-assign` is false and the author was in the list                                 |
| Result     | Who was assigned, who would be assigned (dry run), who is already assigned, or why nobody was assigned or it failed |

- It is written always, there is no input for it, and it needs no extra permission. Without `GITHUB_STEP_SUMMARY` (a local run) nothing is written, and a failing write only logs a warning.
- It is not written when an input is invalid or the event has no pull request: the error in the log is enough.
- The values come from files and inputs, so they are escaped as text, long entries are cut and a long list ends with `and N more`.
- The log lines are the same as before.

## Outputs

The outputs are set at every successful end of the action. When the step fails (invalid input, no usable source, a failing `gh` call), none of them is set. The one exception is `request-review: true` when the assignment succeeded and the review request failed: then the outputs report what was done (`assigned: true`, `reviewers` empty) and the step still fails.

| Output      | Description                                                                                                                                     |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `assignees` | The logins passed to `gh pr edit`, separated by commas without spaces, in the order of the draw. Empty when nobody was chosen.                  |
| `reviewers` | The logins a review was requested from (a dry run: the ones that would be asked), comma-separated. Empty when none or without `request-review`. |
| `source`    | Where the candidates came from: `input`, `configuration` or `codeowners`. Empty when no source was read.                                        |
| `assigned`  | `true` only when this run assigned somebody through `gh pr edit`, otherwise `false`.                                                            |

| Case                                                   | `assigned` | `assignees`     | `source`        |
| ------------------------------------------------------ | ---------- | --------------- | --------------- |
| Assigned                                               | `true`     | the logins      | the real source |
| Dry run                                                | `false`    | the chosen ones | the real source |
| Review requested (`request-review`), assignee existed  | `false`    | empty           | the real source |
| Skipped as a draft or a bot                            | `false`    | empty           | empty           |
| The pull request already has an assignee               | `false`    | empty           | empty           |
| The author is the only candidate, `self-assign: false` | `false`    | empty           | the real source |

- `assignees` holds the values given to `gh`, so `@me` and `@copilot` stay as they are (for example `alice,@copilot`): the action does not learn the real login. A dry run follows the same rule.
- Outputs are strings. Compare `assigned` as a string; a bare `if: steps.assign.outputs.assigned` is always true, because `"false"` is not empty. This matters after a dry run, which sets `assignees` and `assigned: false`.
- The values come from files and inputs, so treat them as untrusted: pass them through `env:`, never straight into a `run:` script.

```yaml
- name: Assign pull request
  id: assign
  uses: netcracker/qubership-workflow-hub/actions/pr-assigner@v3.2.0
  with:
    assignees: alice,bob,charlie
    shuffle: 2
  env:
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
    GH_REPO: ${{ github.repository }}

- name: Process assignment
  if: steps.assign.outputs.assigned == 'true'
  env:
    ASSIGNEES: ${{ steps.assign.outputs.assignees }}
    SOURCE: ${{ steps.assign.outputs.source }}
  run: |
    printf 'Assigned users: %s\n' "$ASSIGNEES"
    printf 'Source: %s\n' "$SOURCE"
```

## Additional Information

- If the configuration file is not found, the action will attempt to use the CODEOWNERS file to determine the assignees.
- If the CODEOWNERS file is not found or cannot be processed, the action will fail.
- Empty lines and comments (`# ...`) in CODEOWNERS are ignored, and so is a comment at the end of the owners line.
- This is simpler than GitHub's matching: GitHub applies the last matching rule to each changed file, while the action picks one common pool of assignees and does not look at the changed files.
- The assignees array is shuffled using the Fisher-Yates algorithm to ensure even distribution of assignments.
- With `skip-drafts: true` a draft pull request is skipped, and with `skip-bots: true` so is one opened by a bot (the author account type is `Bot`, not a login pattern). Both are decided from the event, before any `gh` call, and a draft is reported first. A skipped run succeeds, logs the reason, writes the short summary and sets `assigned: false`.
- A field missing in the event never skips. A draft skipped on `opened` is not assigned later unless the workflow also runs on `ready_for_review` (`types: [opened, reopened, ready_for_review]`).
- Next the action checks whether the pull request already has an assignee. If it has, the step succeeds and nothing else is read or drawn, so a missing CODEOWNERS or a broken configuration or `assignees` list is not reported on such a pull request.
- With `request-review: true` this is so only when the pull request also has a review request. If it has an assignee but no review request, the source is read and the users are drawn for the review request alone.
- Before the skips and the check (and before any `gh` call) only the inputs are validated: the conflict of `assignees` and `configuration-path`, `shuffle`, `self-assign`, `dry-run`, `request-review`, `skip-drafts`, `skip-bots`, `gh-timeout` and `retries`. The content of the `assignees` list is checked later, only when somebody has to be assigned.
- The check itself needs one `gh` call, also when the author is the only candidate. If the author cannot be read from the event when the draw needs it, the action fails with a clear message.
- `self-assign` accepts only `true` or `false` (any letter case). Other values, such as `no`, `0` or an empty string, used to be read as `true`; they now fail the action before any assignment, so check workflows that set the input.
- With `self-assign: false` the PR author is removed from the candidates before the draw, so the author never gets their own pull request. If the author is the only candidate, nobody is assigned and the step still succeeds (an info message is logged).
- An entry that holds several logins separated by commas or spaces is split into single logins, a leading `@` is removed (`@alice` becomes `alice`), and duplicates are removed ignoring the letter case (the first spelling stays).
- The values `@me` and `@copilot` are understood by `gh` and keep their `@` in the configuration file. In CODEOWNERS the leading `@` of every owner is removed, as before.
- Entries that cannot be assigned are skipped with a warning that lists them, and the rest are used as before: a team (`@org/team`), an e-mail address, and an entry with a double quote (`gh` reads the value as CSV, so the whole entry is dropped, not split). A skipped entry never takes a place in the draw. If nothing is left, the action fails with "No assignees". Every other value is passed to `gh` as it is, so logins such as `mona-cat_octo` and `dependabot[bot]` work.

### Configuration File Schema

The configuration file must follow the [configuration schema](./config.schema.json): `assignees` (required, at least one unique string) and `count` (optional integer from 1 to 10). The key `shuffle` is accepted but ignored; other keys are rejected.
