#!/usr/bin/env bash
# Symlink .githooks/* into .git/hooks so the guards run locally.
set -euo pipefail
cd "$(dirname "$0")/.."

[[ -d .git ]] || exit 0
[[ -d .githooks ]] || exit 0

mkdir -p .git/hooks
for hook in .githooks/*; do
  [[ -f "$hook" ]] || continue
  name="$(basename "$hook")"
  rm -f ".git/hooks/$name"
  ln -s "../../.githooks/$name" ".git/hooks/$name"
  chmod +x "$hook"
done
echo "git hooks installed from .githooks/"
