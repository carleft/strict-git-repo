#!/usr/bin/env bash
# Validate commit subjects in a revision range against Conventional Commits.
#   scripts/check-commits.sh origin/main..HEAD
# Matches the rule enforced by .githooks/commit-msg, so CI and local agree.
set -euo pipefail

range="${1:-}"
[[ -n "$range" ]] || { echo "usage: check-commits.sh <rev-range>" >&2; exit 2; }

pattern='^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([A-Za-z0-9._/-]+\))?!?: .+'
bad=0
total=0

if ! commits="$(git log --no-merges --pretty=format:%s "$range")"; then
  echo "check-commits: cannot read revision range: $range" >&2
  exit 2
fi

while IFS= read -r subject; do
  [[ -n "$subject" ]] || continue
  case "$subject" in
    Merge\ *|Revert\ *|fixup!*|squash!*|amend!*) continue ;;
  esac
  total=$((total + 1))
  if ! [[ "$subject" =~ $pattern ]]; then
    echo "check-commits: invalid subject: $subject" >&2
    bad=$((bad + 1))
  fi
done <<< "$commits"

if ((bad > 0)); then
  echo "check-commits: $bad of $total commit(s) do not follow Conventional Commits" >&2
  echo "check-commits: <type>(<scope>): <summary>, for example: fix: handle empty config" >&2
  exit 1
fi

echo "check-commits: $total commit(s) OK"
