#!/usr/bin/env bash
# Render a CHANGELOG body from Conventional Commits between two refs.
#   scripts/changelog.sh <from-ref> [to-ref] <version> [notes]
# Prints Markdown; the version heading is written by release.sh.
set -euo pipefail

from="${1:-}"
to="${2:-HEAD}"
version="${3:-}"
notes="${4:-}"

[[ -n "$version" ]] || { echo "changelog: version is required" >&2; exit 2; }

range="$to"
[[ -n "$from" ]] && range="$from..$to"

git log --no-merges --pretty=format:'%h%x1f%s%x1f%b%x1e' "$range" | awk -v ver="$version" -v notes="$notes" '
BEGIN { RS = "\036"; FS = "\037" }

function entry(scope, summary, hash) {
  if (scope != "") return "* **" scope ":** " summary " (" hash ")"
  return "* " summary " (" hash ")"
}

{
  hash = $1
  gsub(/^[ \t\n]+|[ \t\n]+$/, "", hash)
  subject = $2
  gsub(/^[ \t\n]+|[ \t\n]+$/, "", subject)
  body = $3
  gsub(/\r/, "", subject)
  gsub(/\r/, "", body)
  if (subject == "") next
  if (subject ~ /^(Merge |Revert "|fixup!|squash!|amend!)/) next
  if (subject ~ /^chore\(release\):/) next

  if (!match(subject, /^[A-Za-z]+/)) next
  type = substr(subject, 1, RLENGTH)
  rest = substr(subject, RLENGTH + 1)

  scope = ""
  if (substr(rest, 1, 1) == "(") {
    end = index(rest, ")")
    if (end > 1) {
      scope = substr(rest, 2, end - 2)
      rest = substr(rest, end + 1)
    }
  }

  bang = 0
  if (substr(rest, 1, 1) == "!") {
    bang = 1
    rest = substr(rest, 2)
  }
  sub(/^: /, "", rest)
  summary = rest

  if (bang || body ~ /(^|\n)BREAKING[ -]CHANGE:/) {
    nb += 1
    breaking[nb] = entry(scope, summary, hash)
  }
  if (type == "feat") {
    nf += 1
    features[nf] = entry(scope, summary, hash)
  } else if (type == "fix") {
    nx += 1
    fixes[nx] = entry(scope, summary, hash)
  } else if (type == "perf") {
    np += 1
    perf[np] = entry(scope, summary, hash)
  } else if (type == "refactor") {
    nr += 1
    refactors[nr] = entry(scope, summary, hash)
  } else if (type == "revert") {
    nv += 1
    reverts[nv] = entry(scope, summary, hash)
  }
}

function section(title, list, count,   i) {
  if (count == 0) return
  print "### " title
  print ""
  for (i = 1; i <= count; i += 1) print list[i]
  print ""
}

END {
  printed = 0
  if (notes != "") {
    print notes
    print ""
    printed = 1
  }
  if (nb > 0) { section("⚠ BREAKING CHANGES", breaking, nb); printed = 1 }
  if (nf > 0) { section("Features", features, nf); printed = 1 }
  if (nx > 0) { section("Bug Fixes", fixes, nx); printed = 1 }
  if (np > 0) { section("Performance Improvements", perf, np); printed = 1 }
  if (nr > 0) { section("Code Refactoring", refactors, nr); printed = 1 }
  if (nv > 0) { section("Reverts", reverts, nv); printed = 1 }
  if (!printed) print "- Release v" ver
}
'
