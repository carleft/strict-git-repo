#!/usr/bin/env bash
# The only path that changes VERSION and creates a tag.
#   scripts/release.sh patch "notes"
#   scripts/release.sh minor
#   scripts/release.sh 1.2.3
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "release: $*" >&2; exit 1; }

version_gt() {
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<< "$1"
  IFS=. read -r b1 b2 b3 <<< "$2"
  (( a1 > b1 )) && return 0
  (( a1 < b1 )) && return 1
  (( a2 > b2 )) && return 0
  (( a2 < b2 )) && return 1
  (( a3 > b3 ))
}

semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'

bump="${1:-patch}"
notes="${2:-}"

[[ "$(git rev-parse --abbrev-ref HEAD)" == "main" ]] || die "must be on main"
[[ -z "$(git status --porcelain)" ]] || die "working tree is not clean"

has_remote=0
if git remote get-url origin >/dev/null 2>&1; then
  has_remote=1
  git fetch origin main --quiet
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "main is not in sync with origin/main"
fi

current="$(tr -d '[:space:]' < VERSION)"
[[ "$current" =~ $semver ]] || die "VERSION is not a semver without leading zeros: $current"

if [[ "$bump" =~ $semver ]]; then
  new="$bump"
else
  if [[ "$bump" == *.* ]]; then
    die "version $bump is not MAJOR.MINOR.PATCH without leading zeros"
  fi
  IFS=. read -r major minor patch <<< "$current"
  case "$bump" in
    patch) patch=$((patch + 1)) ;;
    minor) minor=$((minor + 1)); patch=0 ;;
    major) major=$((major + 1)); minor=0; patch=0 ;;
    *) die "bump must be patch, minor, major, or x.y.z" ;;
  esac
  new="$major.$minor.$patch"
fi

[[ -z "$(git tag -l "v$new")" ]] || die "tag v$new already exists"
version_gt "$new" "$current" || die "new version $new must be greater than current $current"

printf '%s\n' "$new" > VERSION

# Keep Node metadata in sync when this is a Node project.
extra_files=""
if [[ -f package.json ]]; then
  node -e '
    const fs = require("fs");
    const data = JSON.parse(fs.readFileSync("package.json", "utf8"));
    if ("version" in data) {
      data.version = process.argv[1];
      fs.writeFileSync("package.json", JSON.stringify(data, null, 2) + "\n");
    }
  ' "$new"
  extra_files="package.json"
  if [[ -f package-lock.json ]]; then
    node -e '
      const fs = require("fs");
      const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
      lock.version = process.argv[1];
      if (lock.packages && lock.packages[""]) lock.packages[""].version = process.argv[1];
      fs.writeFileSync("package-lock.json", JSON.stringify(lock, null, 2) + "\n");
    ' "$new"
    extra_files="$extra_files package-lock.json"
  fi
fi

if [[ -f CHANGELOG.md ]]; then
  tmp="$(mktemp)"
  awk -v ver="$new" -v day="$(date -u +%Y-%m-%d)" -v notes="$notes" '
    { print }
    $0 == "<!-- releases -->" {
      print ""
      print "## v" ver " - " day
      print ""
      if (notes != "") print notes; else print "- Release v" ver
    }
  ' CHANGELOG.md > "$tmp"
  mv "$tmp" CHANGELOG.md
  git add VERSION CHANGELOG.md $extra_files
else
  git add VERSION $extra_files
fi

RELEASE_COMMIT=1 git commit -m "chore(release): v$new"
RELEASE_COMMIT=1 git tag -a "v$new" -m "v$new"

if [[ "$has_remote" -eq 1 ]]; then
  if ! RELEASE_COMMIT=1 git push origin HEAD --follow-tags; then
    die "push failed; if main is protected, merge the release commit via PR and run: git push origin v$new"
  fi
  if command -v gh >/dev/null 2>&1 && git remote get-url origin | grep -q github.com; then
    if [[ -n "$notes" ]]; then
      gh release create "v$new" --title "v$new" --notes "$notes"
    else
      gh release create "v$new" --title "v$new" --generate-notes
    fi
  fi
else
  echo "no origin remote; tagged v$new locally (push later with: git push origin main --follow-tags)"
fi

echo "released v$new"
