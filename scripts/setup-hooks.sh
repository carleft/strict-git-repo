#!/usr/bin/env bash
# Symlink .githooks/* into the repository hooks directory so the guards run locally.
# An existing hook that is not our symlink is moved aside, never deleted.
set -euo pipefail
cd "$(dirname "$0")/.."

git_dir="$(git rev-parse --git-common-dir 2>/dev/null)" \
  || { echo "setup-hooks: not a git repository; nothing to do"; exit 0; }
git_dir="$(cd "$git_dir" && pwd -P)"
worktree="$(pwd -P)"
[[ -d .githooks ]] || { echo "setup-hooks: no .githooks directory; nothing to do"; exit 0; }

mkdir -p "$git_dir/hooks"
for hook in .githooks/*; do
  [[ -f "$hook" ]] || continue
  name="$(basename "$hook")"
  dest="$git_dir/hooks/$name"
  if [[ "$git_dir" == "$worktree/.git" ]]; then
    link="../../.githooks/$name"
  else
    link="$worktree/.githooks/$name"
  fi
  chmod +x "$hook"
  if [[ -L "$dest" ]] && [[ "$(readlink "$dest")" == "$link" ]]; then
    continue
  fi
  if [[ -e "$dest" || -L "$dest" ]]; then
    backup="$dest.backup"
    n=1
    while [[ -e "$backup" || -L "$backup" ]]; do
      backup="$dest.backup.$n"
      n=$((n + 1))
    done
    mv "$dest" "$backup"
    echo "setup-hooks: moved existing $name to $backup; it no longer runs. Merge it into .githooks/$name to keep it."
  fi
  ln -s "$link" "$dest"
done
echo "git hooks installed from .githooks/"
