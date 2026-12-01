#!/usr/bin/env bash
# Run: bash actions/maven-monorepo-release/tests/test_versions.sh
set -euo pipefail

# shellcheck source=/dev/null
. "$(dirname "${BASH_SOURCE[0]}")/../action-script.sh"

check() {
    local current=$1 bump_type=$2 expected_release=$3 expected_next=$4
    local release next
    release=$(bump_version "$current" "$bump_type")
    next=$(get_next_snapshot_version "$release")
    if [[ "$release $next" != "$expected_release $expected_next" ]]; then
        echo "FAIL: $current $bump_type: got $release $next, expected $expected_release $expected_next"
        exit 1
    fi
}

check 2.1.3-SNAPSHOT patch 2.1.3 2.1.4-SNAPSHOT
check 2.1.4-SNAPSHOT patch 2.1.4 2.1.5-SNAPSHOT
check 2.1.3-SNAPSHOT minor 2.2.0 2.2.1-SNAPSHOT
check 2.1.3-SNAPSHOT major 3.0.0 3.0.1-SNAPSHOT
check 2.1.3-SNAPSHOT 1.2.3 1.2.3 1.2.4-SNAPSHOT
check 2.1.3 patch 2.1.4 2.1.5-SNAPSHOT
check 2.1.9-SNAPSHOT patch 2.1.9 2.1.10-SNAPSHOT

echo "OK"
