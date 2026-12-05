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

main_branch="main"
allow_direct_push="true"
config_file="$here/../.strict-git-repo.conf"
if [[ -f "$config_file" ]]; then
  main_branch="$(sed -n 's/^MAIN_BRANCH=//p' "$config_file")"
  allow_direct_push="$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' "$config_file")"
fi

die() { echo "release: $*" >&2; exit 1; }
[[ -n "$main_branch" ]] || die "MAIN_BRANCH is missing from .strict-git-repo.conf"
[[ "$allow_direct_push" == "true" || "$allow_direct_push" == "false" ]] \
  || die "ALLOW_DIRECT_PUSH must be true or false in .strict-git-repo.conf"

require_no_tag() { [[ -z "$(git tag -l "v$1")" ]] || die "tag v$1 already exists"; }

bump="${1:-patch}"
notes="${2:-}"

[[ "$(git rev-parse --abbrev-ref HEAD)" == "$main_branch" ]] || die "must be on $main_branch"
[[ -z "$(git status --porcelain)" ]] || die "working tree is not clean"

has_remote=0
is_github=0
if git remote get-url origin >/dev/null 2>&1; then
  has_remote=1
  if git remote get-url origin | grep -q github.com; then is_github=1; fi
  git fetch origin "$main_branch" --quiet \
    || die "cannot fetch origin/$main_branch; check the remote and network, then retry"
  [[ "$(git rev-parse HEAD)" == "$(git rev-parse "origin/$main_branch")" ]] || die "$main_branch is not in sync with origin/$main_branch"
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
# all inputs parse, so a bad manifest or project file leaves no dirt behind.
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

[[ -f .version-sync.json ]] \
  || die "missing .version-sync.json; run: strict-git-repo init to generate it"
sync_log="$tmp/sync.log"
if ! bash scripts/sync-version.sh --write --out "$tmp" "$new" > "$sync_log"; then
  cat "$sync_log" >&2
  die "version sync failed; fix the files above, then retry"
fi
files=()
add_file() {
  local candidate="$1" existing
  if [[ "${#files[@]}" -gt 0 ]]; then
    for existing in "${files[@]}"; do
      [[ "$existing" == "$candidate" ]] && return 0
    done
  fi
  files+=("$candidate")
}
while IFS= read -r line; do
  [[ -n "$line" ]] && add_file "$line"
done < "$sync_log"
[[ "${#files[@]}" -gt 0 ]] || die "version sync produced no files"

if [[ -f CHANGELOG.md ]]; then
  changelog_source="CHANGELOG.md"
  [[ -f "$tmp/CHANGELOG.md" ]] && changelog_source="$tmp/CHANGELOG.md"
  grep -qx '<!-- releases -->' "$changelog_source" || die "CHANGELOG.md has no '<!-- releases -->' marker"
  previous_tag="$(git describe --tags --abbrev=0 --match 'v[0-9]*' HEAD 2>/dev/null || true)"
  bash scripts/changelog.sh "$previous_tag" HEAD "$new" "$notes" > "$tmp/body.md" \
    || die "changelog generation failed"
  [[ -s "$tmp/body.md" ]] || printf -- '- Release v%s\n' "$new" > "$tmp/body.md"
  awk -v ver="$new" -v day="$(date -u +%Y-%m-%d)" -v body="$tmp/body.md" '
    { print }
    $0 == "<!-- releases -->" {
      print ""
      print "## v" ver " - " day
      print ""
      while ((getline line < body) > 0) print line
      close(body)
    }
  ' "$changelog_source" > "$tmp/CHANGELOG.next.md"
  mv "$tmp/CHANGELOG.next.md" "$tmp/CHANGELOG.md"
  add_file CHANGELOG.md
fi

apply_and_commit() {
  local f
  for f in "${files[@]}"; do
    [[ -f "$tmp/$f" ]] || die "version sync did not produce $f; refusing to change the working tree"
  done
  for f in "${files[@]}"; do
    mv -f "$tmp/$f" "$f"
  done
  printf 'version sync: %s\n' "${files[*]}"
  git add "${files[@]}"
  printf 'review with: git diff --cached\n'
  if [[ "${RELEASE_REVIEW:-1}" != "0" && -t 0 && -t 1 ]]; then
    if ! read -r -p "Press Enter to create the release commit, or Ctrl+C to cancel: " _; then
      echo "release: cancelled before commit; staged changes remain" >&2
      exit 1
    fi
  fi
  RELEASE_COMMIT=1 git commit -m "chore(release): v$new"
}

if [[ "$has_remote" -eq 0 ]]; then
  apply_and_commit
  tag_version "$new"
  echo "released v$new"
  exit 0
fi

# Commit on a release branch so a rejected push leaves the release branch untouched; the tag is
# created only once the release commit is on the configured main branch, which keeps it valid when it
# is protected and moves through a squash-merged PR.
branch="release/v$new"
[[ -z "$(git branch --list "$branch")" ]] || die "branch $branch already exists; finish or delete it first"
git checkout -q -b "$branch"
apply_and_commit

if [[ "$allow_direct_push" == "true" ]] && RELEASE_COMMIT=1 git push origin "HEAD:refs/heads/$main_branch"; then
  git checkout -q "$main_branch"
  git merge -q --ff-only "$branch"
  git branch -q -d "$branch"
  tag_version "$new"
  echo "released v$new"
  exit 0
fi

git push -q -u origin "$branch" || die "$main_branch rejected the release and $branch could not be pushed; the release commit is on local branch $branch"
echo "$main_branch rejected the release push; the release commit is on branch $branch"
if [[ "$is_github" -eq 1 ]] && command -v gh >/dev/null 2>&1; then
  if ! gh pr create --base "$main_branch" --head "$branch" --title "chore(release): v$new" --body "Release v$new."; then
    echo "could not open the PR; open it yourself, titled 'chore(release): v$new'" >&2
  fi
fi
echo "after the release PR is merged, update $main_branch and run: scripts/release.sh --tag"
