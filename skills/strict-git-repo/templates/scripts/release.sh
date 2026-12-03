#!/usr/bin/env bash
# The only path that changes VERSION and creates a tag.
#   scripts/release.sh patch "notes"
#   scripts/release.sh minor
#   scripts/release.sh 1.2.3
#   scripts/release.sh --tag "notes"   # after a release PR merges: tag VERSION on main
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cd "$here/.."
source "$here/version.sh"

die() { echo "release: $*" >&2; exit 1; }

require_no_tag() { [[ -z "$(git tag -l "v$1")" ]] || die "tag v$1 already exists"; }

bump="${1:-patch}"
notes="${2:-}"

[[ "$(git rev-parse --abbrev-ref HEAD)" == "main" ]] || die "must be on main"
[[ -z "$(git status --porcelain)" ]] || die "working tree is not clean"

has_remote=0
is_github=0
if git remote get-url origin >/dev/null 2>&1; then
  has_remote=1
  if git remote get-url origin | grep -q github.com; then is_github=1; fi
  git fetch origin main --quiet
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]] || die "main is not in sync with origin/main"
fi

gh_release() { # version
  if [[ "$is_github" -eq 1 ]] && command -v gh >/dev/null 2>&1; then
    if [[ -n "$notes" ]]; then
      gh release create "v$1" --title "v$1" --notes "$notes"
    else
      gh release create "v$1" --title "v$1" --generate-notes
    fi
  fi
}

tag_version() { # version
  require_no_tag "$1"
  RELEASE_COMMIT=1 git tag -a "v$1" -m "v$1"
  if [[ "$has_remote" -eq 0 ]]; then
    echo "no origin remote; tagged v$1 locally (push later with: git push origin v$1)"
    return 0
  fi
  RELEASE_COMMIT=1 git push origin "v$1" || die "tag push failed; retry: git push origin v$1"
  gh_release "$1"
}

current="$(tr -d '[:space:]' < VERSION)"
is_semver "$current" || die "VERSION is not MAJOR.MINOR.PATCH without leading zeros: $current"

if [[ "$bump" == "--tag" ]]; then
  [[ "$current" != "0.0.0" ]] || die "VERSION 0.0.0 means unreleased; bump a release first"
  tag_version "$current"
  echo "tagged v$current"
  exit 0
fi

if is_semver "$bump"; then
  new="$bump"
else
  if [[ "$bump" == *.* ]]; then
    die "version $bump is not MAJOR.MINOR.PATCH without leading zeros"
  fi
  IFS=. read -r major minor patch <<< "$current"
  case "$bump" in
    patch) patch="$(inc "$patch")" ;;
    minor) minor="$(inc "$minor")"; patch=0 ;;
    major) major="$(inc "$major")"; minor=0; patch=0 ;;
    *) die "bump must be patch, minor, major, x.y.z, or --tag" ;;
  esac
  new="$major.$minor.$patch"
fi

require_no_tag "$new"
version_gt "$new" "$current" || die "new version $new must be greater than current $current"

# Build every file in a temp dir first; the working tree is touched only after
# all inputs parse, so a bad package.json or lockfile leaves no dirt behind.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
files=(VERSION)
printf '%s\n' "$new" > "$tmp/VERSION"

# Keep Node metadata in sync when this is a Node project.
if [[ -f package.json ]]; then
  command -v node >/dev/null 2>&1 || die "package.json exists but node is not installed"
  node -e '
    const fs = require("fs");
    const [src, dest, ver] = process.argv.slice(1);
    const data = JSON.parse(fs.readFileSync(src, "utf8"));
    if (!("version" in data)) {
      console.error("package.json has no \"version\" field");
      process.exit(2);
    }
    data.version = ver;
    fs.writeFileSync(dest, JSON.stringify(data, null, 2) + "\n");
  ' package.json "$tmp/package.json" "$new" || die "package.json is not valid JSON or has no version field"
  files+=(package.json)
  if [[ -f package-lock.json ]]; then
    node -e '
      const fs = require("fs");
      const [src, dest, ver] = process.argv.slice(1);
      const lock = JSON.parse(fs.readFileSync(src, "utf8"));
      lock.version = ver;
      if (lock.packages && lock.packages[""]) lock.packages[""].version = ver;
      fs.writeFileSync(dest, JSON.stringify(lock, null, 2) + "\n");
    ' package-lock.json "$tmp/package-lock.json" "$new" || die "package-lock.json is not valid JSON"
    files+=(package-lock.json)
  fi
fi

if [[ -f CHANGELOG.md ]]; then
  grep -qx '<!-- releases -->' CHANGELOG.md || die "CHANGELOG.md has no '<!-- releases -->' marker"
  awk -v ver="$new" -v day="$(date -u +%Y-%m-%d)" -v notes="$notes" '
    { print }
    $0 == "<!-- releases -->" {
      print ""
      print "## v" ver " - " day
      print ""
      if (notes != "") print notes; else print "- Release v" ver
    }
  ' CHANGELOG.md > "$tmp/CHANGELOG.md"
  files+=(CHANGELOG.md)
fi

# Keep a nested copy of VERSION in sync when this repo ships one.
if [[ -f skills/strict-git-repo/VERSION ]]; then
  mkdir -p "$tmp/skills/strict-git-repo"
  printf '%s\n' "$new" > "$tmp/skills/strict-git-repo/VERSION"
  files+=(skills/strict-git-repo/VERSION)
fi

apply_and_commit() {
  local f
  for f in "${files[@]}"; do
    mv -f "$tmp/$f" "$f"
  done
  git add "${files[@]}"
  RELEASE_COMMIT=1 git commit -m "chore(release): v$new"
}

if [[ "$has_remote" -eq 0 ]]; then
  apply_and_commit
  tag_version "$new"
  echo "released v$new"
  exit 0
fi

# Commit on a release branch so a rejected push leaves main untouched; the tag is
# created only once the release commit is on main, which keeps it valid when main
# is protected and moves through a squash-merged PR.
branch="release/v$new"
[[ -z "$(git branch --list "$branch")" ]] || die "branch $branch already exists; finish or delete it first"
git checkout -q -b "$branch"
apply_and_commit

if RELEASE_COMMIT=1 git push origin "HEAD:refs/heads/main"; then
  git checkout -q main
  git merge -q --ff-only "$branch"
  git branch -q -d "$branch"
  tag_version "$new"
  echo "released v$new"
  exit 0
fi

git push -q -u origin "$branch" || die "main rejected the release and $branch could not be pushed; the release commit is on local branch $branch"
echo "main rejected the release push; the release commit is on branch $branch"
if [[ "$is_github" -eq 1 ]] && command -v gh >/dev/null 2>&1; then
  if ! gh pr create --base main --head "$branch" --title "chore(release): v$new" --body "Release v$new."; then
    echo "could not open the PR; open it yourself, titled 'chore(release): v$new'" >&2
  fi
fi
echo "after the release PR is merged, update main and run: scripts/release.sh --tag"
