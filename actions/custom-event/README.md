# 🚀 Custom Event Action

Triggers a custom `repository_dispatch` event on a GitHub repository with an optional JSON payload.

---

## Features

- Triggers a `repository_dispatch` event on any repository accessible with the provided token
- Accepts an optional JSON client payload passed to the receiving workflow
- Supports cross-repository event dispatch via `owner` and `repo` inputs
- Validates the event type and the client payload before dispatch — fails fast on invalid JSON, a payload that
  is not an object, more than 10 top-level properties or an event type longer than 100 characters
- Supports `dry-run: true` to check the inputs and the target without a token and without sending anything
- Builds the payload from `client-payload`, from a JSON file (`payload-file`) and from environment variables
  (`payload-vars`)
- Sends the same event to several repositories with `targets`, one after another
- Repeats the request after a temporary failure when `retries` is set, with a growing pause
- Supports `inject-context: true` to add the sha, ref, run id, actor and repository of the sending run to the
  payload under one `context` key
- Outputs the HTTP status code returned by the GitHub API, the size of the payload and the target repository

---

## 📌 Inputs

| Name             | Description                                                                                                                                                                        | Required | Default |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------- |
| `event-type`     | The type of the custom event, 1 to 100 characters. Used as the `event_type` field in the dispatch request.                                                                         | Yes      | -       |
| `client-payload` | JSON object, at most 10 top-level properties. Received as `github.event.client_payload` in the target workflow. An empty value sends `{}`. Cannot be combined with `payload-file`. | No       | -       |
| `payload-file`   | Path of a JSON file inside the workspace, at most 64 KiB. Its object is sent as the payload. Cannot be combined with `client-payload`.                                             | No       | -       |
| `payload-vars`   | Names of environment variables, separated by commas, spaces or new lines, added to the payload as top-level properties (string values). Never list secrets.                        | No       | -       |
| `github-token`   | GitHub token. Needs write access to repository contents (see Token requirements). Falls back to `GITHUB_TOKEN` if not set.                                                         | No       | -       |
| `owner`          | Owner (user or organisation) of the target repository. Defaults to the current repository owner.                                                                                   | No       | -       |
| `repo`           | Name of the target repository. Defaults to the current repository name.                                                                                                            | No       | -       |
| `targets`        | Repositories (`owner/repo`) that all receive the event, separated by commas, spaces or new lines, at most 20, sent one after another. Cannot be combined with `owner` or `repo`.   | No       | -       |
| `dry-run`        | When `true`, check the inputs and report the target without a token and without sending the event. Accepts `true` or `false`.                                                      | No       | `false` |
| `inject-context` | When `true`, add the run context to the payload under the `context` key. Fails if the payload has a `context` property. `true`/`false`.                                            | No       | `false` |
| `retries`        | How many times to repeat the request after a temporary failure, an integer from 0 to 5. `0` is a single attempt. A repeat can deliver the event twice.                             | No       | `0`     |
| `retry-delay`    | Base pause in seconds before the first repeat, doubled for every next one, at most 60. An integer from 1 to 60.                                                                    | No       | `2`     |

---

## 📌 Outputs

| Name           | Description                                                                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `status`       | HTTP status code returned by the GitHub API dispatch request (`204` on success). With `targets`, `204` only when every target succeeded. Not set in a dry run or after a failure. |
| `payload-size` | Size in bytes (UTF-8) of the JSON payload that is sent, including the injected `context`. Also set in a dry run.                                                                  |
| `target`       | Target repository as `owner/repo`, after the defaults of `owner` and `repo` are applied; with `targets`, the targets joined by commas. Also set in a dry run.                     |
| `attempts`     | Number of requests that were sent (with `targets`, in total), set after the last attempt, also when it failed. Not set in a dry run.                                              |
| `results`      | With `targets` only: JSON array with `target`, `status` (`null` without a response) and `attempts` of every target, in the order given. Not set in a dry run.                     |

---

## How it works

The action calls the GitHub REST API to dispatch a `repository_dispatch` event on the target repository.
The event lands in any workflow that declares `on: repository_dispatch` with a matching `types` filter.
The receiving workflow file must exist on the default branch of the target repository, and the run uses the
latest commit of that branch: workflows that exist only in other branches or in a pull request do not receive
the event. A workflow without a `types` filter receives every `repository_dispatch` event.

The receiving workflow reads the payload via `github.event.client_payload`:

```yaml
on:
  repository_dispatch:
    types: [deploy-staging]

jobs:
  handle:
    runs-on: ubuntu-latest
    steps:
      - name: Print the version
        env:
          VERSION: ${{ github.event.client_payload.version }}
        run: echo "Version is $VERSION"
```

On success the action outputs `status: 204`. If the JSON payload is malformed or the token is
missing, the action fails immediately before making any API call.

---

## Additional Information

### Cross-repository dispatch

By default the action dispatches to the repository where the workflow is running. To dispatch to a
different repository, provide both `owner` and `repo` inputs. The `github-token` must be allowed to
write repository contents on the target repository (see [Token requirements](#token-requirements)).

```yaml
- name: Trigger event in another repo
  uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
  with:
    event-type: deploy-staging
    client-payload: '{"version": "1.2.3"}'
    github-token: ${{ secrets.PAT_TOKEN }}
    owner: my-org
    repo: my-other-repo
```

### Several target repositories

`targets` is a list of repositories (`owner/repo`, separated by commas, spaces or new lines, at most 20) that all
receive the same event, payload and token. Duplicates are ignored, whatever the case of the names, and the first spelling is kept. Use it instead of `owner` and `repo`, which cannot
be combined with it.

- The requests are sent one after another, never in parallel, to stay clear of the secondary rate limit.
  `retries` and `retry-delay` apply to each target on its own.
- A failure on one target does not stop the others. Every target is tried, then the step fails if at least one target
  failed. The message says how many targets GitHub accepted the event for and lists the others with their HTTP status,
  or "no response, unknown whether the event was delivered": without a response the action cannot tell whether GitHub
  created the event. "Accepted" means that GitHub took the dispatch request (`204`), not that the receiving workflow ran.
- A rate limit is the exception: it applies to the token, so the next targets would be refused the same way. After
  a rate limit that `retries` did not get past, the remaining targets are skipped without a request, are listed as
  "skipped after a rate limit", and show `status` `null` and `attempts` `0` in `results`.
- The `results` output is a JSON array with one object per target, in the order given:
  `{"target": "owner/repo", "status": 204, "attempts": 1}`. For a failed target `status` is the HTTP status of the last
  attempt, or `null` when there was no response. It never holds a response text or a value of the payload.
  `status` is `204` only when every target succeeded.
- A malformed entry, more than 20 targets and an empty list fail before any request, and so does a dry run. A dry run
  logs every target and sends nothing.

The `github-token` must have access to every target. `GITHUB_TOKEN` reaches only the current repository, so for a list
across repositories, and especially across organizations, use a PAT or a GitHub App token that covers all of them
(see [Token requirements](#token-requirements)).

> **Warning:** delivery is not atomic. When the step fails, some targets have received the event and some have not, and
> nothing is rolled back. Together with `retries`, a target can receive the event twice, so each receiving workflow
> must tolerate a duplicate event. Time adds up: with `retries: 5` and the longest pauses a single target can take up
> to 5 minutes, so keep the list short and allow for it in `timeout-minutes`.

```yaml
- name: Notify the consumers
  id: notify
  uses: netcracker/qubership-workflow-hub/actions/custom-event@<release after v3.1.0>
  with:
    event-type: library-released
    client-payload: '{"version": "1.2.3"}'
    targets: |
      my-org/service-a
      my-org/service-b
      other-org/service-c
    retries: 2
    github-token: ${{ secrets.PAT_TOKEN }}
```

The input and the output are not part of `v3.1.0` and earlier releases, so the example above does not pin a tag:
replace `<release after v3.1.0>` with the first release that contains `targets`.

### Client payload

The `client-payload` must be a JSON object passed as a string. Example payload:

```json
{
  "version": "1.2.3",
  "environment": "staging",
  "triggered-by": "release-workflow"
}
```

In the receiving workflow the payload is available as `github.event.client_payload`:

```yaml
on:
  repository_dispatch:
    types: [my-custom-event]

jobs:
  handle:
    runs-on: ubuntu-latest
    steps:
      - name: Print the version
        env:
          VERSION: ${{ github.event.client_payload.version }}
        run: echo "Version is $VERSION"
```

GitHub allows at most 10 top-level properties in `client_payload` and requires the total size to stay below
64 KB (the workflow events reference gives 65 535 characters). See the
[REST API reference](https://docs.github.com/en/rest/repos/repos#create-a-repository-dispatch-event).
The action checks the number of properties and does not check the size.

### Payload from a file and from variables

`payload-file` is the path of a JSON file, relative to the workspace, whose object becomes the payload. This is
convenient when the payload is kept in the repository or written by an earlier step, so it does not have to be quoted
inside the YAML. As for the other configuration files of the Qubership actions, keep a committed payload file in the
`.qubership/` directory, for example `.qubership/deploy-event.json`. The input has no default path: an input with a
default would always be active and could not be told from an explicit choice between `client-payload` and the file.

- The file must contain a JSON object and be at most 64 KiB. The limit only keeps the action from reading a huge
  file; it is not a check of the size limit of GitHub.
- The path must be relative. A path is rejected as written, before it is normalized, if it is absolute (also a drive
  path), has a `..` segment (with `/` or `\`) or contains a NUL byte. After that, the path with links resolved must
  still stay inside the workspace, and the checks apply to the file that is actually opened, so a link that leaves
  the workspace fails the action. Where `/proc/self/fd` is available (normally Linux, which the GitHub-hosted runners use), the
  location is taken from the open file itself, so nothing can be swapped between the check and the read. Where it is
  not available (other systems, or a Linux without `/proc`) the check is best-effort: it catches a mistake or a link,
  but not a process of the same job that changes the files while the action runs.
- A missing file, a directory, invalid JSON and a value that is not an object fail the action with a fixed message.
  The messages never quote the content of the file.
- `payload-file` and `client-payload` cannot be set together; set only one of them. When neither is set, the
  payload is `{}`.

`payload-vars` lists the names of environment variables, separated by commas, spaces or new lines. Each one is added
to the payload as a top-level property with the value of the variable as a string:

- A name must match `[A-Za-z_][A-Za-z0-9_]*`. A variable that is not set fails the action; an empty value is allowed.
- A name that is already a property of the payload fails the action; nothing is overwritten.
- The values are never logged.

The payload is built in a fixed order: `client-payload` or `payload-file`, then `payload-vars`, then the `context`
of `inject-context`. The limit of 10 top-level properties and the `payload-size` output apply to the final payload,
and the error message says which source made the limit overflow. A dry run reads the file and the variables too,
so it reports the real size and fails on the same errors.

> **Warning:** the payload is delivered to the receiving workflow and is visible in its event. Do not list a
> variable that holds a secret in `payload-vars`, even when the workflow exposes the secret as a variable.

```yaml
# .qubership/deploy-event.json holds {"version": "1.2.3"}
- name: Send the event
  uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
  env:
    ENVIRONMENT: staging
  with:
    event-type: deploy-staging
    payload-file: .qubership/deploy-event.json
    payload-vars: ENVIRONMENT
    github-token: ${{ secrets.GITHUB_TOKEN }}
```

### Retry

By default the request is sent once. With `retries` from `1` to `5` the action repeats it after a failure that
can pass by itself, and waits between the attempts:

- **Repeated:** no response at all (a network error; the log says "no response", not HTTP 500), HTTP `500`, `502`,
  `503`, `504`, HTTP `429`, and HTTP `403` that says when to come back (a `retry-after` header, or no requests left
  in `x-ratelimit-remaining`).
- **Not repeated:** `401`, `404`, `422` and a plain `403`. Repeating cannot help there, so the action fails at once.
- **Pause:** `retry-delay * 2^(n-1)` seconds before repeat number `n`, at most 60 seconds. When GitHub says how long
  to wait and it is longer, that wait is used: `retry-after`, or the time until `x-ratelimit-reset` when no requests
  are left. When a response carries both, the longer wait is used. A `429` with neither header waits 60 seconds, as the
  [GitHub documentation](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api#exceeding-the-rate-limit)
  advises. If GitHub asks for more than 60 seconds, the action stops repeating and fails.
- **Bound:** at most 5 repeats of at most 60 seconds each, so the pauses add up to at most 5 minutes. A job with a
  short `timeout-minutes` must allow for it.
- **Log:** each repeat shows the attempt, the HTTP status (or "no response") and the pause. The text of a response
  and the payload are never logged.
- `retries` and `retry-delay` accept only integers in their range, and an empty value selects the default; any other
  value fails the action before the request.
- The `attempts` output is the number of requests that were sent. It is set after the last attempt, whether it
  succeeded or failed, and it is not set in a dry run. `status` keeps its meaning. A dry run sends and repeats
  nothing but still checks both inputs.

> **Warning:** a dispatch is not idempotent. After a `5xx` or a lost connection the event may already have been
> created, and the action cannot tell. A repeat can therefore deliver the event twice, so the receiving workflow must
> tolerate a duplicate event. The action does not promise how many times an event is delivered.

```yaml
- name: Send the event with retries
  id: dispatch
  uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
  with:
    event-type: deploy-staging
    client-payload: '{"version": "1.2.3"}'
    retries: 3
    retry-delay: 5
    github-token: ${{ secrets.GITHUB_TOKEN }}
```

### Dry run

With `dry-run: true` the action reads and checks its inputs, works out the target repository and logs the event
type, the target and the payload size. It does not need a token, does not create an API client and does not make any
request, so no event is sent. The `status` output is not set in a dry run: it is only ever the status of a real
GitHub response, so `204` always means that the event was sent.

`dry-run` accepts `true` or `false` in any letter case, and an empty value means `false`. Any other value fails
the action, so a typo never turns a dry run into a real dispatch. A dry run cannot detect problems that only GitHub
can report, such as missing access to the target repository or a receiving workflow that does not exist.

```yaml
- name: Check the event without sending it
  uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
  with:
    event-type: deploy-staging
    client-payload: '{"version": "1.2.3"}'
    dry-run: true
```

### Payload size and target outputs

`payload-size` and `target` describe what the action is about to send. They are known before any request is made,
so they are set in a real run and in a dry run, and they stay set when the request then fails. Do not read them as
a sign of success: `status` is the only output that comes from a GitHub response, and it is not set in a dry run or
after a failed request. If the inputs fail validation, no output is set.

`payload-size` is the size of the JSON as the action serialises it, in bytes, the same number the log shows. It
includes the injected `context`. GitHub measures the request body, so the number is an estimate of the payload and
not a check of the size limit, which the action does not enforce. No output contains the payload or its values.

```yaml
- name: Send the event
  id: dispatch
  uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
  with:
    event-type: deploy-staging
    client-payload: '{"version": "1.2.3"}'
    github-token: ${{ secrets.GITHUB_TOKEN }}

- name: Report
  env:
    TARGET: ${{ steps.dispatch.outputs.target }}
    SIZE: ${{ steps.dispatch.outputs.payload-size }}
  run: echo "Sent ${SIZE} bytes to ${TARGET}"
```

### Run context

With `inject-context: true` the action adds one property, `context`, to the payload. It describes the workflow run
that sends the event, so the receiving workflow can trace the event back to it:

| Field        | Value                                                                    |
| ------------ | ------------------------------------------------------------------------ |
| `sha`        | The commit SHA of the sending run (`github.sha`)                         |
| `ref`        | The branch or tag ref of the sending run (`github.ref`)                  |
| `run-id`     | The run id as a string (`GITHUB_RUN_ID`)                                 |
| `actor`      | The user that started the run (`github.actor`)                           |
| `repository` | The sending repository as `owner/repo`, not the target repository        |

The rules:

- The check for an existing `context` runs only when the option is on. Then any existing `context` property, even
  `null`, fails the action: it is never overwritten. With `false` or without the input, a `context` property of the
  payload is sent as it is.
- The injected property counts toward the limit of 10 top-level properties, which GitHub applies to the payload that
  is sent. With the option on, 9 properties of your own pass and 10 are rejected; without it, 10 still pass.
- In a dry run the context is added too, so the logged payload size is the size of what would be sent. Neither the
  payload nor the context values are written to the log.

`inject-context` accepts `true` or `false` in any letter case, and an empty value means `false`. Any other value
fails the action.

```yaml
- name: Send the event with the run context
  uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
  with:
    event-type: deploy-staging
    client-payload: '{"version": "1.2.3"}'
    github-token: ${{ secrets.GITHUB_TOKEN }}
    inject-context: true
```

In the receiving workflow the fields are available as `github.event.client_payload.context.sha` and so on.

### Token requirements

The token is taken from the `github-token` input. When the input is not set, the action uses the
`GITHUB_TOKEN` environment variable. The runner does not set that variable by itself, so pass it with
`env: GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}`. If neither is available, the action fails before any API
call.

Creating a dispatch event needs write access to the repository contents of the target repository:

| Token                            | Required access                                                             |
| -------------------------------- | --------------------------------------------------------------------------- |
| `GITHUB_TOKEN` (same repository) | `permissions: contents: write` in the workflow or the job                   |
| Classic PAT                      | `repo` scope                                                                |
| Fine-grained PAT                 | Repository permission **Contents: Read and write** on the target repository |
| GitHub App installation token    | Repository permission **Contents: Read and write** on the target repository |

The default `GITHUB_TOKEN` works only for the repository where the workflow runs, and only when the workflow
or the job grants `contents: write`; with `contents: read` the request is rejected. For cross-repository
dispatch use a PAT or a GitHub App token. A dispatch created with `GITHUB_TOKEN` does start the receiving
workflow, because `repository_dispatch` is an exception to the rule that events created with `GITHUB_TOKEN`
do not start workflows.

---

## Usage Example

```yaml
name: Trigger Custom Event

on:
  workflow_dispatch:

jobs:
  trigger-event:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - name: Trigger custom event
        uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
        with:
          event-type: deploy-staging
          client-payload: '{"version": "1.2.3", "environment": "staging"}'
          github-token: ${{ secrets.GITHUB_TOKEN }}
```

To dispatch to a different repository:

```yaml
      - name: Trigger event in another repo
        uses: netcracker/qubership-workflow-hub/actions/custom-event@v3.1.0
        with:
          event-type: deploy-staging
          client-payload: '{"version": "1.2.3"}'
          github-token: ${{ secrets.PAT_TOKEN }}
          owner: my-org
          repo: my-other-repo
```

---

## Notes

- `client-payload` must be a JSON object with at most 10 top-level properties and `event-type` at most 100
  characters long — otherwise the action fails immediately, before any API call.
- For cross-repository dispatch, ensure the token can write repository contents on the target repository.
- The default `GITHUB_TOKEN` is sufficient for same-repository dispatch when the job grants `contents: write`.
- Always pin to `@v3.1.0` or a specific SHA — never `@main` in production.
