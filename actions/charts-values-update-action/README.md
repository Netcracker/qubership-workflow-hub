# 🚀 Charts Values Update Action

Updates Docker image versions in Helm chart `values.yaml` files and `Chart.yaml`, then optionally
packages and publishes the charts and creates a release branch.

---

## Features

- Validates that `release-version` is a valid Docker image tag before making any changes
- Supports two version-resolution modes: direct (`replace`) and template-based (`parse`)
  with regex auto-discovery via `skopeo`
- Updates `version` in `Chart.yaml` and image tags in `values.yaml` across multiple charts in one pass
- Optionally creates a `release-<version>` branch, commits all changed files, and pushes it
- Optionally packages charts with `helm package` and publishes them to GHCR via `oci://`
- Optionally skips the version update (`skip-version-update: true`) to package or publish charts
  already updated by a previous run
- Emits a collapsible GitHub Actions job summary listing each updated image and its resolved version
- Outputs updated image versions as JSON for downstream steps

---

## 📌 Inputs

| Name | Description | Required | Default |
|------|-------------|----------|---------|
| `release-version` | Release version to set for the Helm chart and Docker images. Must be a valid Docker tag (alphanumeric, `.`, `_`, `-`, up to 128 chars). | Yes | - |
| `default-tag` | Fallback image tag used in `parse` mode when the resolved tag is not found in the registry, or the tags cannot be listed. Set to `''` to disable the check. | No | `main` |
| `chart-version` | Chart version written into `Chart.yaml`. Defaults to `release-version` when omitted. | No | - |
| `config-file` | Path to the YAML configuration file mapping charts to values files and image lists. | Yes | - |
| `create-release-branch` | When `true`, creates a `release-<version>` branch, commits the updated files, and pushes. | No | `true` |
| `version-replace-method` | Tag resolution strategy: `replace` sets tags verbatim; `parse` evaluates templates and regex patterns. | No | `parse` |
| `working-directory` | Working directory for all action steps. Useful for monorepos or test pipelines. | No | `.` |
| `package-charts` | When `true`, packages each chart with `helm package`. | No | `false` |
| `publish-charts` | When `true`, pushes packaged charts to `oci://ghcr.io/<repository>/` and uploads metadata. | No | `false` |
| `skip-version-update` | When `true`, skips updating chart and image versions, the summary, and release branch creation/commit. Only validates inputs and runs packaging/publishing on the existing files. | No | `false` |
| `helm-version` | Helm version installed when packaging or publishing charts. Overrides `helm_version` from the config file. | No | `helm_version` from config file, else `latest` |

---

## 📌 Outputs

| Name | Description |
|------|-------------|
| `images-versions` | JSON object mapping each image name to its resolved version. Empty when `skip-version-update` is `true`. |
| `chart-metadata` | JSON array with metadata of each published chart (name, version, appVersion, OCI reference). Available only when `publish-charts` is `true`. |
| `released-chart-artifact` | Artifact ID of the uploaded `.tgz` chart packages. Available only when `package-charts` is `true`. |
| `released-chart-atrifact` | Deprecated alias of `released-chart-artifact`. |
| `helm-version` | Resolved Helm version: `inputs.helm-version`, else `helm_version` from the config file, else `latest`. |

---

## How it works

Given a config file that maps Helm charts to their `values.yaml` files and image lists, the action
resolves each image tag (via the selected version method), updates the `version` field in
`Chart.yaml`, and rewrites every matched image line in the corresponding `values.yaml`.

The resolved versions are emitted as the `images-versions` output — a JSON object keyed by image
name, for example:

```json
{
  "qubership-zookeeper-operator": "1.1.8",
  "qubership-docker-zookeeper": "1.1.8",
  "qubership-zookeeper-monitoring": "1.1.8"
}
```

When `create-release-branch` is `true`, the action creates a `release-<version>` branch, commits
all modified files, and pushes it. When `publish-charts` is `true`, packaged charts are pushed to
GHCR and a `chart-metadata` JSON output is produced, for example:

```json
[
  {
    "name": "qubership-jaeger",
    "version": "0.0.8",
    "appVersion": "2.10.0",
    "type": "application",
    "mime-type": "application/vnd.qubership.helm.chart",
    "reference": "oci://ghcr.io/netcracker/qubership-jaeger/qubership-jaeger:0.0.8"
  }
]
```

The full metadata of each chart, including the `values.schema.json` and resource profile
components, is uploaded as the `charts-meta.json` artifact.

When `skip-version-update` is `true`, the action skips version resolution, file updates, the
summary, and release branch handling, and only runs input validation, packaging, publishing, and
metadata upload. This supports a two-phase release: run the action with `create-release-branch: true`
to update versions and build Docker images first, then run it again with `skip-version-update: true`
on the release branch to package and publish the charts only after every image is available.

After all updates, a collapsible job summary is appended to the GitHub Actions run listing each
image and its resolved version.

---

## Additional Information

### Config file format

The `config-file` must be a YAML file with an optional top-level `helm_version` and a top-level
`charts` list. Each entry maps one Helm chart to its values file and the images to update:

```yaml
helm_version: "v3.12.0"

charts:
  - name: my-service
    chart_file: charts/helm/my-service/Chart.yaml
    values_file: charts/helm/my-service/values.yaml
    image:
      - ghcr.io/${owner}/my-service:${tag}
      - ghcr.io/${owner}/my-service-ui:${tag}-${THIRD_PARTY_VERSION}
      - ghcr.io/${owner}/sidecar:#5\.\d+\.\d+
      - ghcr.io/${owner}/sidecar-v2:#latest
```

Each image entry is a full image reference including a tag template:

- `${tag}` and `${release}` are replaced with `release-version`.
- `${owner}` is replaced with `GITHUB_REPOSITORY_OWNER` (lowercased).
- Any other `${VAR}` token is resolved from the environment (e.g. repository variables).
- A tag prefixed with `#` is treated as a regex pattern (see below).

The optional `helm_version` key sets the Helm version used when packaging or publishing charts. If
`helm-version` is also passed as an action input, the input value takes precedence. When neither is
set, `latest` is used.

An example config file is included at
[`charts-values-update-config.yaml`](./charts-values-update-config.yaml).

### version-replace-method

| Method | Behaviour |
|--------|-----------|
| `replace` | Sets every image tag to `release-version` verbatim — no template evaluation. |
| `parse` | Evaluates `${tag}`, `${release}`, `${owner}`, and other `${VAR}` tokens; resolves regex patterns via `skopeo`. |

**Regex tag resolution** (`parse` mode only): prefix the tag portion with `#` followed by a Python
`re` fullmatch pattern.

- `#latest` resolves to the highest `X.Y.Z` tag — not the Docker `latest` tag.
- `#4\.\d+\.\d+` resolves to the highest tag matching that pattern.

Numeric parts of tags are compared as numbers, so `3.14.0` is higher than `3.9.9`. The run fails if
the tags of the image cannot be listed or no tag matches the pattern.

The action installs `skopeo` automatically if it is not present on the runner, and uses it to query
available tags. It logs in to `ghcr.io` with `GITHUB_TOKEN` from the environment, or with the
workflow token if it is not set.

---

## Example Usage

```yaml
name: Release Helm Charts

on:
  workflow_dispatch:

jobs:
  release:
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - name: Checkout
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1  # v7.0.1
        with:
          persist-credentials: true

      - name: Release Helm Charts
        uses: netcracker/qubership-workflow-hub/actions/charts-values-update-action@v3.0.1
        with:
          release-version: '1.0.0'
          chart-version: '1.0.0'
          config-file: './config/charts-config.yaml'
          create-release-branch: 'true'
          version-replace-method: 'parse'
          working-directory: './charts'
        env:
          ${{ insert }}: ${{ vars }} # This will insert all repository variables into env context
```

---

## Notes

- In `parse` mode `skopeo` authenticates with `ghcr.io` using the workflow token. Set `GITHUB_TOKEN`
  in the step `env` block to use another token, for example to read private images of another
  repository.
- When `create-release-branch` is `true`, the workflow token requires `contents: write` permission
  to create and push the release branch.
- When `publish-charts` is `true`, the token additionally requires `packages: write` permission to
  push charts to GHCR.
- Use `skip-version-update: true` with `create-release-branch: false` when publishing a second time;
  chart files must already contain the final versions.
- `skip-version-update` needs the release after `v3.2.0`. Earlier versions, `v3.0.1` too, ignore the input and
  update the versions again instead of only publishing.
- Always pin to `@v3.0.1` or a specific SHA — never `@main` in production.
