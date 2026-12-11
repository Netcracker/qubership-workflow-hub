# Actions & Reusable Workflows Catalog

Central directory of available GitHub Actions and Reusable Workflows in this repository.

Purpose:

- Single place to browse everything (active + deprecated) with short descriptions.
- Shows deprecation status so you avoid adopting legacy components.
- Fast jumping-off point to each Action / Workflow detail readme.

Deprecation & evolution rules are defined in [Standards & Change Policy](standards-and-change-policy.md).
Always check that document before modifying or depending on a deprecated component.

---

## 🔄 Actions

| Action                                                                          | Description                                                                            |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| [assets-action](../actions/assets-action/README.md)                             | Archive a folder and upload it to a GitHub Release as a release asset                  |
| [branch-action](../actions/branch-action/README.md)                             | Create a new branch from a tag/branch with auto-named conventions and optional push    |
| [cdxgen](../actions/cdxgen/README.md)                                           | Generate a CycloneDX SBOM and optional vulnerability report for the project            |
| [chart-version](../actions/chart-version/README.md)                             | Update version/appVersion fields in a Helm Chart.yaml                                  |
| [charts-values-update-action](../actions/charts-values-update-action/README.md) | Bump image versions in Helm values.yaml and prepare a chart release                    |
| [cla-assistant](../actions/cla-assistant/README.md)                             | Enforce CLA/DCO signing on pull requests via comment-based signatures                  |
| [config-resolver](../actions/config-resolver/README.md)                         | Schema-aware config resolver emitting flat JSON — docker/v1 by default, generic flattening for any other schema |
| [container-package-cleanup](../actions/container-package-cleanup/README.md)     | Delete stale GHCR container images or Maven package versions by age and tag rules      |
| [custom-event](../actions/custom-event/README.md)                               | Trigger a repository_dispatch event in the same or another repo with a custom payload  |
| [docker-action](../actions/docker-action/README.md)                             | Build and push multi-platform Docker images, with optional Trivy/Grype scans           |
| [email-action](../actions/email-action/README.md)                               | Send email notifications via SMTP with fallback to repository variables for connection settings |
| [ghcr-discover-repo-packages](../actions/ghcr-discover-repo-packages/README.md) | Discover GHCR container packages owned by a repository and return them as JSON         |
| [k8s-hardening-scan](../actions/k8s-hardening-scan/README.md)                   | Validate Kubernetes hardening compliance with Kubescape (and optionally Trivy)         |
| [maven-monorepo-release](../actions/maven-monorepo-release/README.md)           | Release Maven components from a monorepo with independent versioning per component      |
| [maven-release](../actions/maven-release/README.md)                             | Release a Maven artifact (version bump, GPG sign, deploy) — dry-run by default         |
| [maven-snapshot-deploy](../actions/maven-snapshot-deploy/README.md)             | Deploy Maven SNAPSHOT artifacts to Maven Central or GitHub Packages                    |
| [metadata-action](../actions/metadata-action/README.md)                         | Render tags per ref from rules or legacy templates; strict mode for placeholders       |
| [poetry-publisher](../actions/poetry-publisher/README.md)                       | Build, test, and publish a Poetry Python package to Test PyPI                          |
| [pr-add-messages](../actions/pr-add-messages/README.md)                         | Append commit messages from a PR into the PR description                               |
| [pr-assigner](../actions/pr-assigner/README.md)                                 | Auto-assign PR reviewers from config or CODEOWNERS with random shuffle                 |
| [pr-body-lint](../actions/pr-body-lint/README.md)                               | Lint PR descriptions against a strict template with sticky reports and labels          |
| [renovate-lookup](../actions/renovate-lookup/README.md)                         | Check Renovate dependency lookups and retry soft failures once                         |
| [renovate-monitor](../actions/renovate-monitor/README.md)                       | Combine Renovate job results with the Dependency Dashboard and manage a health issue   |
| [renovate-validate](../actions/renovate-validate/README.md)                     | Validate renovate.json and resolve inherited presets                                   |
| [smart-download](../actions/smart-download/README.md)                           | Download workflow artifacts by name, IDs, or glob pattern                              |
| [store-input-params](../actions/store-input-params/README.md)                   | Persist workflow_dispatch inputs as a JSON artifact for downstream jobs                |
| [sync-files-action](../actions/sync-files-action/README.md)                     | Copy files per a JSON from/to mapping and open a pull request with the changes         |
| [tag-action](../actions/tag-action/README.md)                                   | Create / delete / check Git tags with optional GitHub Release creation                 |
| [verify-json](../actions/verify-json/README.md)                                 | Validate a JSON file against a JSON Schema                                             |
| [wait-for-workflow](../actions/wait-for-workflow/README.md)                     | Poll GitHub until a target workflow run completes successfully                         |

### Deprecated Actions

> **APM packages:** Use Renovate to update APM packages. Do not use
> `apm-packages-update` in new workflows.

| Action                      | Replacement / Note                                                  |
| --------------------------- | ------------------------------------------------------------------- |
| [apm-packages-update](../actions/apm-packages-update/README.md) | **Deprecated.** Do not use in new workflows. Use Renovate to update APM packages. |
| [docker-config-resolver](../actions/docker-config-resolver/README.md) | Superseded by [config-resolver](../actions/config-resolver/README.md) — same docker output shape for valid configs, stricter validation (`components` is required) |
| [commit-and-push]           | (DELETED) Use native Git steps                                      |
| [pom-updater]               | (DELETED) Prefer metadata-action + build tooling                    |
| [tag-checker]               | (DELETED) Functionality superseded by tag-action                    |
| [archive-and-upload-assets] | (DELETED) Superseded by assets-action (consolidated implementation) |

> **⚠️ Warning:** If you have issues with **deleted actions**, please use **v1.0.6** version.

### Deprecated Inputs, Outputs and Formats

These keep working and are planned to be removed in a future major version. With the old format the action logs a
warning when an old configuration key or the `default-tag` input is used; it does not warn about the `{{dist-tag}}`
placeholder alone and cannot see whether a later step reads the `dist-tag` output. With `rules` the action fails with a
migration error on `{{dist-tag}}` and only logs a notice that `default-tag` is ignored.

| Action | Deprecated | Replacement / Note |
| --- | --- | --- |
| [metadata-action](../actions/metadata-action/README.md) | Configuration format `branches-template` / `distribution-tag`, input `default-tag`, output `dist-tag`, placeholder `{{dist-tag}}` | The `rules` configuration format: write the needed tag as an item of `tags`. Migration notes are in the [README](../actions/metadata-action/README.md#migrating-from-the-old-format). |

---

## 🔄 Reusable Workflows

### Active

| Workflow                                         | Description                                                                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| [infra-docker-build](reusable/infra-docker-build.md) | Build Docker images from a component configuration with optional diff-based filtering     |
| [infra-helm-release](reusable/infra-helm-release.md) | Release Helm charts and Docker images with validation and GitHub Release assets            |
| [python-publish](reusable/python-publish.md)     | Build, test & publish Python package (Poetry)                                              |
| [release-drafter](reusable/release-drafter.md)   | Generate or refresh draft release notes                                                    |
| [npm-publish](reusable/npm-publish.md)           | Build, test, and publish npm packages to a registry (supports monorepo and single package) |
| [re-security-scan](reusable/re-security-scan.md) | On-demand security scan (Grype + Trivy)                                                    |

### Deprecated Workflows

| Workflow                                       | Replacement / Note                                                              |
| ---------------------------------------------- | ------------------------------------------------------------------------------- |
| [docker-publish](reusable/docker-publish.md)   | Use docker-action (action) + custom workflow                                    |
| [pom-updater](reusable/pom-updater.md)         | Superseded by metadata-action + build tooling                                   |
| [maven-publish.yml](reusable/maven-publish.md) | Replaced by standardized maven-publish reusable workflow (current above)        |
| maven-central-snapshot-deploy                  | Consolidated into maven-publish & maven-snapshot-deploy actions/workflows       |
| prettier.yaml & prettierFix.yaml               | Removed; rely on local prettier + CI lint job template (no standalone workflow) |
| re-maven-snapshot-deploy.yaml                  | Legacy name; use maven-snapshot-deploy action/workflow                          |
| [create-github-release.yml](reusable/github-release.md) | (DELETED in v2.0.0) Use `gh release create` + release-drafter + assets-action |
| [tag-creator](reusable/tag-creator.md)         | (DELETED in v2.0.0) Use tag-action                                              |
| [broadcast-files](reusable/broadcast-files.md) | (MOVED in v2.0.8) Lives in Netcracker/.github, not a reusable workflow          |
