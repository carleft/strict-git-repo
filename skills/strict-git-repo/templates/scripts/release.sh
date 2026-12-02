#!/usr/bin/env bash
# The only path that changes VERSION and creates a tag.
#   scripts/release.sh patch "notes"
#   scripts/release.sh minor
#   scripts/release.sh 1.2.3
set -euo pipefail
cd "$(dirname "$0")/.."

die() { echo "release: $*" >&2; exit 1; }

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
[[ "$current" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "VERSION is not x.y.z: $current"

if [[ "$bump" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  new="$bump"
else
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

printf '%s\n' "$new" > VERSION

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
  git add VERSION CHANGELOG.md
else
  git add VERSION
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
