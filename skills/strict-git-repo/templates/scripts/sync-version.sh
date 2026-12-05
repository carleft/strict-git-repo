#!/usr/bin/env bash
# Synchronize the release version into the files declared in .version-sync.json.
#   scripts/sync-version.sh --check [version]
#   scripts/sync-version.sh --write [--out DIR] [version]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
exec node "$here/sync-version.mjs" "$@"
