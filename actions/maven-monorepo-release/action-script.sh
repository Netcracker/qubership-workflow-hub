#!/usr/bin/env bash
set -euo pipefail

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log_info() {
    echo -e "${BLUE}ℹ️ $1${NC}"
}

log_success() {
    echo -e "${GREEN}✅ $1${NC}"
}

log_error() {
    LAST_ERROR=$1
    echo -e "${RED}❌ $1${NC}" >&2
    echo "::error::$1" >&2
}

log_warning() {
    echo -e "${YELLOW}⚠️ $1${NC}"
}

# Job summary: the rows are collected during the run and written on exit, so a failed run has it as well
STAGE="Validate inputs"
LAST_ERROR=""
PUBLISHED=false
SUMMARY_ROWS=()
SUMMARY_WARNINGS=()

add_summary_row() {
    SUMMARY_ROWS+=("| $1 | $2 |")
}

# Annotation and summary warning; the optional file is a path in the repository
add_warning() {
    local message=$1
    local file=${2:-}

    echo "::warning${file:+ file=$file}::$message"
    SUMMARY_WARNINGS+=("${file:+\`$file\`: }$message")
}

write_summary() {
    local rc=$?
    local warning

    # Nothing to report: the validation step has passed
    if [[ "$rc" -eq 0 && "${#SUMMARY_ROWS[@]}" -eq 0 ]]; then
        return 0
    fi
    {
        echo "### Maven monorepo release${COMPONENT:+: \`$COMPONENT\`}"
        echo ""
        echo "| | |"
        echo "| --- | --- |"
        if [[ "$rc" -eq 0 ]]; then
            echo "| Result | ✅ Success |"
        else
            echo "| Result | ❌ Failed at: $STAGE |"
        fi
        if [[ "${#SUMMARY_ROWS[@]}" -ne 0 ]]; then
            printf '%s\n' "${SUMMARY_ROWS[@]}"
        fi
        echo ""
        if [[ "$rc" -ne 0 && -n "$LAST_ERROR" ]]; then
            printf '> [!CAUTION]\n> %s\n\n' "$LAST_ERROR"
        fi
        if [[ "$rc" -ne 0 && "$PUBLISHED" == "true" ]]; then
            printf '> [!IMPORTANT]\n> The release is already published, only the steps after it failed.\n\n'
        fi
        for warning in "${SUMMARY_WARNINGS[@]}"; do
            printf '> [!WARNING]\n> %s\n\n' "$warning"
        done
    } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

trap write_summary EXIT

# Validate inputs
validate_inputs() {
    local component=$1
    local version_type=$2
    local publish_target=$3
    local token=$4

    if [[ -z "$component" ]]; then
        log_error "component input is required"
        exit 1
    fi

    if [[ -z "$token" ]]; then
        log_error "token input is required"
        exit 1
    fi

    # Validate version type (allow: major, minor, patch, or semantic version like 1.2.3)
    if ! [[ "$version_type" =~ ^(major|minor|patch|[0-9]+\.[0-9]+\.[0-9]+)$ ]]; then
        log_error "version-type must be 'major', 'minor', 'patch', or a semantic version like '1.2.3'"
        exit 1
    fi

    # Validate publish target
    if ! [[ "$publish_target" =~ ^(central|github)$ ]]; then
        log_error "publish-target must be 'central' or 'github'"
        exit 1
    fi

    if [[ "$publish_target" == "central" ]]; then
        if [[ -z "${MAVEN_USERNAME:-}" ]] || [[ -z "${MAVEN_PASSWORD:-}" ]]; then
            log_error "maven-username and maven-password required for Maven Central publishing"
            exit 1
        fi
    fi

    log_success "Input validation passed"
}

# Validate monorepo structure
validate_monorepo_structure() {
    local component=$1

    STAGE="Validate monorepo structure"
    log_info "Validating monorepo structure..."

    # Check if component directory exists
    if [[ ! -d "$component" ]]; then
        log_error "Component directory '$component' not found"
        exit 1
    fi

    # Check if component has pom.xml
    if [[ ! -f "$component/pom.xml" ]]; then
        log_error "Component '$component' does not have pom.xml"
        exit 1
    fi

    # For non-parent components, validate parent reference
    if [[ "$component" != "parent" ]]; then
        local parent_groupid
        parent_groupid=$(mvn_evaluate "$component" project.parent.groupId)
        # Maven prints "null object or invalid expression" when there is no parent
        if [[ -z "$parent_groupid" || "$parent_groupid" == null* ]]; then
            log_warning "Component '$component' does not have a parent POM reference"
        else
            log_success "Component '$component' inherits from parent: $parent_groupid"
        fi
    fi

    log_success "Monorepo structure validation passed"
}

# Evaluate a Maven expression for the component.
# Maven prints errors to stdout, so the output is a value only when Maven succeeds.
mvn_evaluate() {
    local component=$1
    local expression=$2
    local output

    if ! output=$(cd "$component" && mvn help:evaluate -Dexpression="$expression" -q -DforceStdout); then
        log_error "Failed to evaluate $expression of $component"
        echo "$output" >&2
        return 1
    fi
    echo "$output"
}

# Calculate the release version, following the Maven Release Plugin scheme:
# a patch release of X.Y.Z-SNAPSHOT is X.Y.Z itself
bump_version() {
    local current=$1
    local bump_type=$2

    # Remove -SNAPSHOT suffix if present
    local base_version="${current%-SNAPSHOT}"

    # Parse version components
    local major minor patch
    local IFS='.'
    read -r major minor patch <<< "$base_version"

    major=${major:-0}
    minor=${minor:-0}
    patch=${patch:-0}

    case "$bump_type" in
        major)
            echo "$((major + 1)).0.0"
            ;;
        minor)
            echo "$major.$((minor + 1)).0"
            ;;
        patch)
            # A version without -SNAPSHOT is considered released already
            [[ "$current" == *-SNAPSHOT ]] || patch=$((patch + 1))
            echo "$major.$minor.$patch"
            ;;
        *)
            # Explicit version
            echo "$bump_type"
            ;;
    esac
}

# Get next snapshot version: released X.Y.Z -> X.Y.(Z+1)-SNAPSHOT
get_next_snapshot_version() {
    local release_version=$1
    # Without -SNAPSHOT the version counts as released, so this is the next patch
    echo "$(bump_version "$release_version" patch)-SNAPSHOT"
}

# Fail if the version has already been released.
# Asks the remote, because a shallow checkout has no tags.
check_not_released() {
    local component=$1
    local version=$2
    local tag_name="${component}-${version}"
    local rc=0

    git ls-remote --exit-code --tags origin "refs/tags/${tag_name}" > /dev/null || rc=$?
    case "$rc" in
        0)
            log_error "Tag $tag_name already exists: $component $version is already released. Set the component version to $(get_next_snapshot_version "$version") or pass an explicit version-type"
            exit 1
            ;;
        2)
            # No matching tag
            ;;
        *)
            log_error "Failed to check tag $tag_name on remote 'origin'"
            exit 1
            ;;
    esac
}

# Update version in pom.xml (and in the poms of its modules) using Maven
update_pom_version() {
    local component=$1
    local new_version=$2

    log_info "Updating version in $component/pom.xml to $new_version"
    # By default versions:set starts from the root aggregator and changes other components as well
    (cd "$component" && mvn versions:set -DnewVersion="$new_version" -DgenerateBackupPoms=false \
        -DprocessFromLocalAggregationRoot=false -q)
    # versions:set updates submodules as well
    git add -u -- "$component"
    log_success "Version updated to $new_version"
}

# Update the version of the dependency in all poms outside the component which use it.
# The release is already published here, so a failure is a warning.
update_dependency_version() {
    local component=$1
    local groupid=$2
    local artifactid=$3
    local new_version=$4
    local pom_file

    while IFS= read -r pom_file; do
        if ! grep -qF -e "<artifactId>${artifactid}</artifactId>" ${VERSION_PROPERTY:+-e "<${VERSION_PROPERTY}>"} "$pom_file"; then
            continue
        fi
        log_info "Updating $groupid:$artifactid to $new_version in $pom_file"
        # The version has just been released and may be not visible in the registry yet: force it
        if ! (
            cd "$(dirname "$pom_file")" || exit 1
            mvn versions:use-dep-version -Dincludes="$groupid:$artifactid" -DdepVersion="$new_version" \
                -DforceVersion=true -DgenerateBackupPoms=false -q || exit 1
            if [[ -n "${VERSION_PROPERTY:-}" ]]; then
                mvn versions:set-property -Dproperty="$VERSION_PROPERTY" -DnewVersion="$new_version" \
                    -DgenerateBackupPoms=false -q
            fi
        ); then
            add_warning "Failed to update $groupid:$artifactid to $new_version" "${pom_file#./}"
        fi
        git add -- "$pom_file"
    done < <(find . -name "pom.xml" -type f -not -path "*/target/*" -not -path "./$component/*")
}

# Update the version of the released parent in all poms which inherit from it.
# Edits the text: Maven cannot load a child whose parent in ../parent already has another version.
update_parent_references() {
    local groupid=$1
    local artifactid=$2
    local new_version=$3
    local pom_file

    while IFS= read -r pom_file; do
        GROUP_ID="$groupid" ARTIFACT_ID="$artifactid" NEW_VERSION="$new_version" perl -0777 -i -pe '
            s{<parent>.*?</parent>}{
                my $parent = $&;
                if ($parent =~ m{<groupId>\s*\Q$ENV{GROUP_ID}\E\s*</groupId>}
                    && $parent =~ m{<artifactId>\s*\Q$ENV{ARTIFACT_ID}\E\s*</artifactId>}) {
                    $parent =~ s{<version>[^<]*</version>}{<version>$ENV{NEW_VERSION}</version>};
                }
                $parent;
            }se' "$pom_file"
        if ! git diff --quiet -- "$pom_file"; then
            log_info "Updated parent version to $new_version in $pom_file"
            git add -- "$pom_file"
        fi
    done < <(find . -name "pom.xml" -type f -not -path "*/target/*")
}

# Create git tag
create_git_tag() {
    local component=$1
    local version=$2
    local tag_name="${component}-${version}"

    log_info "Creating git tag: $tag_name"
    git tag -a "$tag_name" -m "Release $component version $version"
}

# Commit staged changes
commit_changes() {
    local message=$1

    if git diff --cached --quiet; then
        log_warning "No changes to commit: $message"
        return 0
    fi

    log_info "Committing changes: $message"
    git commit -m "$message"
}

# Run Maven goals for the component
run_mvn() {
    local component=$1
    local goals=$2
    local maven_args=$3
    local maven_profile=$4
    local cmd="mvn $goals $maven_args"
    local rc=0

    [[ -n "$maven_profile" ]] && cmd="$cmd -P$maven_profile"
    echo "::group::$cmd"
    (cd "$component" && eval "$cmd") || rc=$?
    echo "::endgroup::"
    return "$rc"
}

# Get component info from pom.xml
get_component_info() {
    local component=$1
    local groupid
    local artifactid

    groupid=$(mvn_evaluate "$component" project.groupId) || return 1
    artifactid=$(mvn_evaluate "$component" project.artifactId) || return 1
    echo "$groupid:$artifactid"
}

# Write action outputs
write_outputs() {
    local component=$1
    local version=$2
    local component_info=$3

    {
        echo "RELEASE_VERSION=$version"
        echo "COMPONENT_RELEASED=$component"
        echo "ARTIFACTS=$component_info:$version"
    } >> "$GITHUB_OUTPUT"
}

# Release component
release_component() {
    local component=$1
    local version_type=$2
    local publish_target=$3
    local dry_run=$4
    local maven_profile=$5
    local maven_args=$6
    local update_parent_version=$7

    log_info "=========================================="
    log_info "Starting release of component: $component"
    log_info "=========================================="

    STAGE="Read versions"
    if [[ "$dry_run" != "false" ]]; then
        add_summary_row "Mode" "Dry run: nothing is published, committed or pushed"
    else
        add_summary_row "Mode" "Release ($version_type)"
    fi

    # Get current version
    local current_version
    current_version=$(mvn_evaluate "$component" project.version)

    if [[ -z "$current_version" ]]; then
        log_error "Failed to determine current version"
        exit 1
    fi

    log_info "Current version: $current_version"

    # Calculate new version
    local new_version
    new_version=$(bump_version "$current_version" "$version_type")

    # Validate before anything is published: both version calculations need plain X.Y.Z
    if ! [[ "$new_version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        log_error "Cannot release version '$new_version' (current: '$current_version'): expected X.Y.Z"
        exit 1
    fi

    local next_snapshot
    next_snapshot=$(get_next_snapshot_version "$new_version")

    log_success "Release version: $new_version"
    log_info "Next development version: $next_snapshot"
    add_summary_row "Current version" "\`$current_version\`"
    add_summary_row "Release version" "\`$new_version\`"
    add_summary_row "Next development version" "\`$next_snapshot\`"

    check_not_released "$component" "$new_version"

    # Get component info
    local component_info
    component_info=$(get_component_info "$component")
    add_summary_row "Artifact" "\`$component_info:$new_version\`"
    add_summary_row "Publish target" "$publish_target${maven_profile:+, profile \`$maven_profile\`}"

    STAGE="Build"
    if [[ "$dry_run" != "false" ]]; then
        log_warning "DRY RUN MODE - Nothing will be published, committed or pushed"
        log_info "Building $component version $current_version, release version would be $new_version"
        if ! run_mvn "$component" "clean package" "$maven_args" "$maven_profile"; then
            log_error "Dry run: build failed for $component"
            exit 1
        fi
        log_success "Dry run validation successful"
        write_outputs "$component" "$new_version" "$component_info"
        return 0
    fi

    git config --global user.name "qubership-actions[bot]"
    git config --global user.email "qubership-actions[bot]@users.noreply.github.com"

    # Build the release version
    update_pom_version "$component" "$new_version"
    if ! run_mvn "$component" "clean package" "$maven_args" "$maven_profile"; then
        log_error "Build failed for $component, nothing was pushed or published"
        exit 1
    fi
    log_success "Build successful"

    STAGE="Push the release commit and tag"
    # Push before publishing: a published artifact cannot be revoked if the push is rejected
    local tag_name="${component}-${new_version}"
    commit_changes "chore($component): release version $new_version"
    create_git_tag "$component" "$new_version"
    if ! git push --atomic origin HEAD "refs/tags/$tag_name"; then
        log_error "Failed to push release commit and tag $tag_name, nothing was published"
        exit 1
    fi
    log_success "Release commit and tag $tag_name pushed"
    add_summary_row "Tag" "[\`$tag_name\`](${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY:-}/tree/$tag_name)"

    STAGE="Deploy to $publish_target"
    log_info "Deploying to $publish_target..."
    if ! run_mvn "$component" "deploy -DskipTests" "$maven_args" "$maven_profile"; then
        log_error "Deployment to $publish_target failed, but tag $tag_name is already pushed. Fix the cause, delete the tag and re-run with version-type '$new_version'"
        exit 1
    fi
    log_success "Deployed to $publish_target"
    PUBLISHED=true
    STAGE="Update the next version and references"
    write_outputs "$component" "$new_version" "$component_info"

    # Update next snapshot version in pom.xml
    update_pom_version "$component" "$next_snapshot"
    commit_changes "chore($component): bump to next snapshot version $next_snapshot"

    local groupid="${component_info%:*}"
    local artifactid="${component_info#*:}"

    # Update parent version in other components if this was a parent release
    if [[ "$component" == "parent" ]] && [[ "$update_parent_version" == "true" ]]; then
        log_info "Updating parent version reference in other components..."
        update_parent_references "$groupid" "$artifactid" "$new_version"
    elif [[ "$component" == "parent" ]]; then
        add_warning "References to parent $current_version in other components are not updated: update-parent-version is not 'true'"
    fi

    # Update dependencies in other components if they depend on this component
    log_info "Checking for internal dependencies on $component..."
    update_dependency_version "$component" "$groupid" "$artifactid" "$new_version"
    commit_changes "chore($component): update dependencies on $groupid:$artifactid to $new_version"

    git push origin HEAD

    log_success "=========================================="
    log_success "Release of $component completed successfully!"
    log_success "Release version: $new_version"
    log_success "=========================================="
}
