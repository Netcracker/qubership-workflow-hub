# 🚀 Upload Assets to Release

Upload files and folders from the workspace to a GitHub release. Directories are automatically archived before upload; individual files are uploaded as-is. Supports glob patterns, configurable archive format, compression level, and exponential-backoff retries.

---

## Features

- Accepts one or more comma-separated file/directory paths or glob patterns via `item-path`.
- Automatically archives directories using the configured archive type (`zip`, `tar`, `tar.gz`).
- Uploads individual files directly without archiving.
- Uploads all assets to a GitHub release identified by `tag` using the `gh` CLI with `--clobber` (overwrites existing assets of the same name).
- Retries failed uploads with configurable delay and exponential backoff factor.
- Supports a dry run that lists what would be uploaded and uploads nothing.
- Writes a Job Summary table showing upload status (`Uploaded`, `Failed`, `NotFound`, `Duplicate asset name`, `Skipped due to conflicts`) for every processed item.

---

## 📌 Inputs

| Name | Description | Required | Default |
| ---- | ----------- | -------- | ------- |
| `tag` | Git tag of the release to upload assets to. | Yes | — |
| `item-path` | Comma-separated list of file/folder paths or glob patterns to upload. Directories are archived; files are uploaded directly. | Yes | — |
| `archive-type` | Archive format used when packaging a directory. Supported values: `zip`, `tar`, `tar.gz`. | No | `zip` |
| `compression-level` | Compression level of `zip` and `tar.gz` archives (0 = no compression, 9 = maximum). `tar` is never compressed. | No | `9` |
| `retries` | Total number of upload attempts; `0` and `1` mean one attempt, no retry. | No | `3` |
| `retry-delay-ms` | Initial delay between retry attempts in milliseconds. | No | `1000` |
| `gh-timeout` | Seconds for one upload attempt, a whole number from 5 to 3600. An attempt that does not end in time is stopped and counts as failed. | No | `600` |
| `factor` | Exponential backoff multiplier applied to the delay after each retry. `1` keeps the delay constant. | No | `1` |
| `dry-run` | `true` lists what would be uploaded and uploads nothing; `true` or `false` in any letter case, anything else is an error. Needs the release after `v3.2.0`, see [Dry run](#dry-run). | No | `false` |

---

## 📌 Outputs

This action does not produce any step outputs. Upload results are written to the GitHub Actions Job Summary.

---

## How it works

1. Reads all inputs: `tag`, `item-path`, `archive-type`, `compression-level`, `retries`, `retry-delay-ms`, `factor`, `gh-timeout`, `dry-run`.
2. Splits `item-path` on commas and expands each entry using `@actions/glob`. Directories and matching files are collected into a de-duplicated set.
3. Fails immediately if no files or directories match the provided patterns.
4. Fails if two items would get the same asset name, see [Unique asset names](#unique-asset-names). With `dry-run: true` it then lists the items with their asset names and ends here.
5. For each matched item:
   - If it is a **directory**, creates an archive (using the `archiver` library) named `<dir-name>.<archive-type>` in a temporary directory of the run.
   - If it is a **file**, uses the file path directly.
6. Calls `gh release upload <tag> <asset> --repo <owner>/<repo> --clobber` to upload the asset. The `--clobber` flag replaces any existing release asset with the same name.
7. On upload failure, makes up to `retries` attempts in total, with a first pause of `retry-delay-ms`, multiplied by `factor` for each pause after it.
8. After all items are processed, writes a Markdown table to the GitHub Actions Job Summary showing each item's path, asset file name, and upload status.

---

## Additional Information

### Glob patterns in `item-path`

`item-path` is split on commas and each part is passed to `@actions/glob`. You can mix exact paths with glob patterns:

```yaml
item-path: "dist/my-app, artifacts/**/*.jar"
```

When a pattern matches a directory, the directory is taken whole and archived, and what lies inside it is not uploaded again; the entries of the same pattern that come after the directory are still processed. For example `dist/*` over `dist/a.txt`, `dist/sub/f.txt` and `dist/z.txt` uploads `a.txt`, the archive `sub.zip` and `z.txt`. `dist/**` takes the directory `dist` alone.

Patterns are independent: `dist, dist/a.txt` uploads both the archive `dist.zip` and `a.txt`, because the second pattern names the file itself. A path that several patterns return is processed once. The log names every directory taken whole and says how many entries inside it were left out.

### Archive naming

A directory is archived as `<folder-name>.<archive-type>`: `dist/my-app` with `archive-type: zip` gives `my-app.zip`.

The archive is built in a directory of its own under `RUNNER_TEMP` and removed after the last upload attempt. The action writes nothing into the workspace, and the archive is not there for a later step. If `RUNNER_TEMP` lies inside a directory to archive, that item fails.

> [!WARNING]
> **Behaviour change in the release after `v3.2.0`.** Earlier versions write the archive beside the directory, over a file of that name, and leave it there. Now it is removed with the temporary directory, so a later step that reads it, such as `upload-artifact` of `dist.zip`, no longer finds it.

If a later step needs the archive, make it in a step of your own and give the file to `item-path`: a file is uploaded as it is and stays where it is.

```yaml
- run: cd dist && zip -r ../dist.zip .
- uses: netcracker/qubership-workflow-hub/actions/assets-action@v2.2.0
  with:
    tag: v1.0.0
    item-path: dist.zip
  env:
    GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

### Unique asset names

The asset name of a file is its own name, of a directory `<folder-name>.<archive-type>`. Two matched items of one name, such as `a/app.jar` and `b/app.jar`, or a folder `dist` and a file `dist.zip`, fail the step before anything is archived or uploaded, in a dry run too. All shared names are listed at once.

The names are compared exactly, as they are on the runner. GitHub changes some characters of an asset name, so names such as `my app.jar` and `my.app.jar` are not reported and the second still replaces the first.

This needs the release after `v3.2.0`: earlier versions silently replace one such item with the other.

### Token

The token is read from the environment of the step: `GITHUB_TOKEN` first, then `GH_TOKEN`; a value of only spaces does not count. Without either the action fails before it touches a file. `gh` itself prefers `GH_TOKEN`; this action keeps the order of its earlier versions. The token is given only to the `gh` process the action starts.

### Timeout

`gh-timeout` is for each attempt, not for all of them; the default of 600 s leaves room for a large file (500 MB at 5 MB/s takes about 100 s). A hung `gh` is killed, the attempt fails with the message "did not end in N s", and the retries go on. The output of `gh` is captured, cleaned of tokens and written to the log; an error message and the summary hold only its last 4096 characters.

### Numeric inputs

`retries`, `retry-delay-ms`, `factor` and `compression-level` take `0` as a value; a missing or empty one is the default. A value that is not valid (`abc`, `-1`, `1.5` where a whole number is expected, a level above 9) gives a warning and the default. Numbers are written in plain decimal form: `factor` takes `2` or `1.5`, not `1e2`.

This needs the release after `v3.2.0`: earlier versions, `v2.2.0` of the examples below too, read `0` as the default and do not apply the level to `tar.gz`.

### Retry backoff

With the default `factor: 1` the delay stays constant at `retry-delay-ms` between each retry. Setting `factor: 2` doubles each next delay: three attempts wait 1 s and then 2 s. Releases up to `v3.2.0` multiply before the first pause too (2 s and 4 s).

---

## Dry run

> [!WARNING]
> `dry-run` needs the release after `v3.2.0`. Earlier versions, `v2.2.0` of the examples below too, ignore the input and **really upload** the files.

With `dry-run: true` the action matches `item-path` as usual and writes each item with the asset name it would get to the log and the job summary. It creates no archive, does not call `gh` and needs no token. As in a real run, it fails when the patterns together match nothing, or when a directory meets an unsupported `archive-type`.

It does not check that the release exists, that GitHub can be reached, that the token may write, or that the archive can be built.

```yaml
- uses: netcracker/qubership-workflow-hub/actions/assets-action@<release with dry-run>
  with:
    tag: v1.0.0
    item-path: "dist/*"
    dry-run: "true"
```

## Usage

```yaml
name: Upload Release Assets

on:
  release:
    types: [created]

jobs:
  upload-assets:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4

      - name: Upload Assets to Release
        uses: netcracker/qubership-workflow-hub/actions/assets-action@v2.2.0
        with:
          tag: ${{ github.ref_name }}
          item-path: "dist/my-app, reports"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

### Upload with custom archive format and retries

```yaml
name: Upload Release Assets

on:
  workflow_dispatch:
    inputs:
      tag:
        required: true

jobs:
  upload-assets:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - uses: actions/checkout@v4

      - name: Upload Assets to Release
        uses: netcracker/qubership-workflow-hub/actions/assets-action@v2.2.0
        with:
          tag: ${{ inputs.tag }}
          item-path: "build/output, docs/api"
          archive-type: tar.gz
          compression-level: "6"
          retries: "5"
          retry-delay-ms: "2000"
          factor: "2"
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```

---

## Notes

- Always pin to `@v2.2.0` or a specific SHA — never `@main` in production.
- The job must have `permissions: contents: write` — without it `gh release upload` will fail with a 403 error.
- If a release asset with the same name already exists, `--clobber` overwrites it silently. `gh` removes the old asset before it uploads the new one, so an upload that fails can leave the release without the old asset.
- Files that do not exist at runtime are logged as `NotFound` and skipped rather than failing the entire action.
