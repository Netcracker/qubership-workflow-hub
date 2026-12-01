#! /usr/bin/env bash

# Job summary: the rows are collected during the run and written on exit, so a failed run has it as well
STAGE=""
SUMMARY_TITLE="Maven release"
SUMMARY_ROWS=()
SUMMARY_FAILURE_NOTE=""

function add_summary_row() {
    SUMMARY_ROWS+=("| $1 | $2 |")
}

function write_summary() {
    local rc=$?
    # Nothing to report: the input check has passed
    if [ "${rc}" -eq 0 ] && [ "${#SUMMARY_ROWS[@]}" -eq 0 ]; then
        return
    fi
    if [ "${rc}" -ne 0 ]; then
        echo "::error::${SUMMARY_TITLE} failed at: ${STAGE}"
    fi
    {
        echo "### ${SUMMARY_TITLE}${MODULE:+: \`${MODULE}\`}"
        echo ""
        echo "| | |"
        echo "| --- | --- |"
        if [ "${rc}" -eq 0 ]; then
            echo "| Result | ✅ Success |"
        else
            echo "| Result | ❌ Failed at: ${STAGE} |"
        fi
        if [ "${#SUMMARY_ROWS[@]}" -ne 0 ]; then
            printf '%s\n' "${SUMMARY_ROWS[@]}"
        fi
        echo ""
        if [ "${rc}" -ne 0 ] && [ -n "${SUMMARY_FAILURE_NOTE}" ]; then
            echo "> [!CAUTION]"
            echo "> ${SUMMARY_FAILURE_NOTE}"
            echo ""
        fi
    } >> "${GITHUB_STEP_SUMMARY:-/dev/null}"
}

# The functions below rely on errexit of the step shell: the first failed command ends the step
trap write_summary EXIT

function check_version_type() {
    STAGE="Check inputs"
    if [[ $1 != "major" && $1 != "minor" && $1 != "patch" ]]; then
        SUMMARY_FAILURE_NOTE="Invalid version type. Please use major, minor or patch."
        echo "${SUMMARY_FAILURE_NOTE}"
        exit 1
    fi
}

function check_module() {
    STAGE="Check inputs"
    if [ -z "$1" ]; then
        SUMMARY_FAILURE_NOTE="Module is required."
        echo "${SUMMARY_FAILURE_NOTE}"
        exit 1
    fi
}

function check_token() {
    STAGE="Check inputs"
    if [ -z "$1" ]; then
        SUMMARY_FAILURE_NOTE="token input parameter is required."
        echo "${SUMMARY_FAILURE_NOTE}"
        exit 1
    fi
}

# Maven prints errors to stdout, show them if the version cannot be read
function project_version() {
    local version
    if ! version=$(mvn help:evaluate -Dexpression=project.version -q -DforceStdout); then
        echo "${version}" >&2
        return 1
    fi
    echo "${version}"
}

function set_release_version() {
    # shellcheck disable=2164
    cd "${GITHUB_WORKSPACE}/${MODULE}"
    git config --global user.name "qubership-actions[bot]"
    git config --global user.email "qubership-actions[bot]@users.noreply.github.com"
    echo "Bumping ${MODULE} version"
    STAGE="Read the current version"
    if [ "${DRY_RUN}" != "false" ]; then
        add_summary_row "Mode" "Dry run: the current version is deployed without a release"
    else
        add_summary_row "Mode" "Release (${VERSION_TYPE})"
    fi
    CURRENT_VERSION=$(project_version)
    echo "Current version: ${CURRENT_VERSION}"
    add_summary_row "Current version" "\`${CURRENT_VERSION}\`"
    if [ "${DRY_RUN}" != "false" ]; then
        echo "Dry run. Not bumping version."
    else
        major=$(echo "${CURRENT_VERSION}" | cut -d "." -f 1)
        minor=$(echo "${CURRENT_VERSION}" | cut -d "." -f 2)
        if [ "${VERSION_TYPE}" == "major" ]; then
            RELEASE_VERSION_ARG="-DreleaseVersion=$((major + 1)).0.0"
        elif [ "${VERSION_TYPE}" == "minor" ]; then
            RELEASE_VERSION_ARG="-DreleaseVersion=${major}.$((minor + 1)).0"
        else
            RELEASE_VERSION_ARG=""
        fi
        export RELEASE_VERSION_ARG
    fi
}

function set_profile() {
    if [ "${PROFILE}" != "" ]; then
        echo "Using profile ${PROFILE}"
        PROFILE_ARG="-P${PROFILE}"
        add_summary_row "Profile" "\`${PROFILE}\`"
    else
        echo "No profile specified"
        PROFILE_ARG=""
    fi
    export PROFILE_ARG
}

function bump_version_and_build() {
    # shellcheck disable=2164
    cd "${GITHUB_WORKSPACE}/${MODULE}"
    if [ "${DRY_RUN}" != "false" ]; then
        STAGE="Build and deploy the current version"
        echo "::group::Building ${MODULE} current version."
        echo "Dry run. Not bumping version."
        echo "ℹ️ Dry run mvn command:"
        echo "mvn --batch-mode deploy $MVN_ARGS ${PROFILE_ARG}"
        # shellcheck disable=2086
        mvn --batch-mode deploy $MVN_ARGS ${PROFILE_ARG}
        echo "::endgroup::"
        RELEASE_VERSION=$(project_version)
        export RELEASE_VERSION
        echo "RELEASE_VERSION=${RELEASE_VERSION}" >> "$GITHUB_OUTPUT"
        add_summary_row "Deployed version" "\`${RELEASE_VERSION}\`"
        echo "Dry run. Not committing."
        return
    fi

    STAGE="Prepare the release"
    SUMMARY_FAILURE_NOTE="Nothing was published. Check whether the release commit and the tag were pushed before running the release again."
    echo "::group::Preparing ${MODULE} release."
    echo "ℹ️ Versions plugin mvn command:"
    echo "mvn --batch-mode versions:use-releases -DgenerateBackupPoms=false"
    mvn --batch-mode versions:use-releases -DgenerateBackupPoms=false
    echo "ℹ️ Release preparation mvn command:"
    echo "mvn --batch-mode release:prepare -DautoVersionSubmodules=true -DpushChanges=true -DtagNameFormat=\"v@{project.version}\" ${RELEASE_VERSION_ARG} ${PROFILE_ARG} ${MVN_ARGS}"
    # shellcheck disable=2086
    mvn --batch-mode release:prepare -DautoVersionSubmodules=true -DpushChanges=true -DtagNameFormat="v@{project.version}" ${RELEASE_VERSION_ARG} ${PROFILE_ARG} ${MVN_ARGS}
    echo "::endgroup::"
    # scm.tag=v2.0.2
    RELEASE_VERSION=$(sed -n "s/scm.tag=v//p" release.properties)
    export RELEASE_VERSION
    echo "RELEASE_VERSION=${RELEASE_VERSION}" >> "$GITHUB_OUTPUT"
    add_summary_row "Release version" "\`${RELEASE_VERSION}\`"
    add_summary_row "Next development version" "\`$(project_version)\`"
    add_summary_row "Tag" "[\`v${RELEASE_VERSION}\`](${GITHUB_SERVER_URL:-https://github.com}/${GITHUB_REPOSITORY_OWNER:-}/${MODULE}/tree/v${RELEASE_VERSION})"

    STAGE="Perform the release"
    SUMMARY_FAILURE_NOTE="The release commit and the tag \`v${RELEASE_VERSION}\` are already pushed, but the artifacts may be not published."
    echo "::group::Releasing ${MODULE} version ${RELEASE_VERSION}"
    echo "ℹ️ Release perform mvn command:"
    echo "mvn --batch-mode release:perform -DpushChanges=true ${PROFILE_ARG} ${MVN_ARGS}"
    # shellcheck disable=2086
    mvn --batch-mode release:perform -DpushChanges=true ${PROFILE_ARG} ${MVN_ARGS}
    echo "::endgroup::"
}

function bump_dependencies_versions() {
    SUMMARY_TITLE="Maven dependencies bump"
    SUMMARY_FAILURE_NOTE="The release itself is already published."
    # shellcheck disable=2164
    cd "${GITHUB_WORKSPACE}/${MODULE}"
    # To update pom.xml dependencies with the next -SNAPSHOT version need to deploy SNAPSHOT version
    if [ "${DRY_RUN}" != "false" ]; then
        echo "Dry run. Not updating dependencies."
        return
    fi
    STAGE="Read the current version"
    VERSION=$(project_version)
    export VERSION
    add_summary_row "Version" "\`${VERSION}\`"

    STAGE="Build and deploy the next snapshot"
    echo "::group::Building ${MODULE} version ${VERSION}"
    # shellcheck disable=2086
    mvn --batch-mode deploy -DskipTests=true $MVN_ARGS ${PROFILE_ARG}
    echo "::endgroup::"

    STAGE="Update dependencies"
    echo "::group::Updating ${MODULE} dependencies versions to next-snapshot"
    mvn --batch-mode versions:use-next-snapshots -DgenerateBackupPoms=false -Dincludes="org.qubership.cloud*:*,org.qubership.core*:*"
    echo "::endgroup::"

    STAGE="Commit the dependencies"
    echo "::group::Clean and commit pom.xml with next-snapshot version."
    echo "Committing pom.xml with release version."
    mvn --batch-mode clean
    gitdiffstat=$(git diff --stat)
    if [ -z "${gitdiffstat}" ]; then
        echo "No changes"
        add_summary_row "Dependencies" "No changes"
    else
        git add .
        git commit -m "Bump dependencies versions to next-snapshot [skip ci]"
        git push
        add_summary_row "Dependencies" "Updated to the next snapshots"
    fi
    echo "::endgroup::"
}
