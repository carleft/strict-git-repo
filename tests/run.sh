#!/usr/bin/env bash
# Self-tests for the server-side guard, the CLI, and the migration path.
# Everything runs inside a temp directory, so the working tree is never touched.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs"
GUARD_CHECKS="$ROOT/skills/strict-git-repo/lib/guard-checks.mjs"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=tests GIT_AUTHOR_EMAIL=tests@example.com
export GIT_COMMITTER_NAME=tests GIT_COMMITTER_EMAIL=tests@example.com

pass=0
fail=0
out=""
rc=0
ok() { pass=$((pass + 1)); printf 'ok - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
check() {
  if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (expected '$3', got '$2')"; fi
}
check_rc() {
  if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (expected rc $2, got $3)"; fi
}
contains() {
  if grep -qF -- "$2" <<<"$3"; then ok "$1"; else bad "$1: $3"; fi
}
not_contains() {
  if grep -qF -- "$2" <<<"$3"; then bad "$1: found '$2'"; else ok "$1"; fi
}

run_cli() {
  local dir="$1"
  shift
  out="$(cd "$dir" && node "$CLI" "$@" 2>&1)"
  rc=$?
}

new_git_repo() {
  local dir="$1"
  mkdir -p "$dir"
  git -C "$dir" init -q -b main
}

commit_all() {
  local dir="$1"
  local message="$2"
  git -C "$dir" add -A
  git -C "$dir" commit -qm "$message"
}

file_count() {
  find "$1" -type f -not -path '*/.git/*' | wc -l | tr -d ' '
}

scaffold() {
  local dir="$1"
  shift
  run_cli "$WORK" init "$dir" --quick --owner @alice "$@"
}

case_repo() {
  local dir="$1"
  new_git_repo "$dir"
  scaffold "$dir"
  printf '{"name":"demo","version":"1.0.0"}\n' > "$dir/package.json"
  commit_all "$dir" "feat: initial app"
}

run_guard() {
  local dir="$1"
  local script="$2"
  shift 2
  out="$(cd "$dir" && env STRICT_GIT_REPO_GUARD_RUN=1 "$@" node "$script" 2>&1)"
  rc=$?
}

mutate_check() {
  node - "$GUARD_CHECKS" "$1" "$2" <<'NODE'
const fs = require("node:fs");
const [src, dest, name] = process.argv.slice(2);
const begin = `// >>> strict-git-repo check:${name}`;
const end = `// <<< strict-git-repo check:${name}`;
const lines = fs.readFileSync(src, "utf8").split("\n");
const output = [];
let inside = false;
for (const line of lines) {
  if (line.trim() === begin) {
    inside = true;
    output.push("  // disabled by mutation test");
    continue;
  }
  if (line.trim() === end) {
    inside = false;
    continue;
  }
  if (!inside) output.push(line);
}
fs.writeFileSync(dest, output.join("\n"));
NODE
}

# ---------------------------------------------------------------- init
init_dir="$WORK/init-basic"
run_cli "$WORK" init "$init_dir" --quick --owner @alice
check_rc "init succeeds" 0 "$rc"
check "init writes exactly three files" "$(file_count "$init_dir")" 3
check "init creates a Git repository" "$(test -d "$init_dir/.git" && printf yes || printf no)" yes
check "init writes guard.yml" "$(test -f "$init_dir/.github/workflows/guard.yml" && printf yes || printf no)" yes
check "init writes CODEOWNERS" "$(test -f "$init_dir/.github/CODEOWNERS" && printf yes || printf no)" yes
check "init writes AGENTS.md" "$(test -f "$init_dir/AGENTS.md" && printf yes || printf no)" yes
check "init writes no VERSION" "$(test -e "$init_dir/VERSION" && printf yes || printf no)" no
check "init writes no CHANGELOG" "$(test -e "$init_dir/CHANGELOG.md" && printf yes || printf no)" no
check "init writes no GIT_RULES" "$(test -e "$init_dir/GIT_RULES.md" && printf yes || printf no)" no
check "init writes no scripts directory" "$(test -e "$init_dir/scripts" && printf yes || printf no)" no
check "init writes no .githooks directory" "$(test -e "$init_dir/.githooks" && printf yes || printf no)" no
check "init leaves three untracked files" "$(git -C "$init_dir" status --porcelain --untracked-files=all | wc -l | tr -d ' ')" 3
check "AGENTS block appears once" "$(grep -cF '<!-- strict-git-repo:begin -->' "$init_dir/AGENTS.md")" 1
contains "CODEOWNERS uses the selected owner" '@alice' "$(cat "$init_dir/.github/CODEOWNERS")"
check "CODEOWNERS note appears once" "$(grep -cF '# Managed by strict-git-repo' "$init_dir/.github/CODEOWNERS")" 1
contains "guard workflow has the conventional rule" 'strict-git-repo:rule conventional-commits' "$(cat "$init_dir/.github/workflows/guard.yml")"

run_cli "$WORK" init "$init_dir" --quick --owner @alice
check_rc "re-running init succeeds" 0 "$rc"
check "re-running init keeps three files" "$(file_count "$init_dir")" 3
check "re-running init keeps one AGENTS block" "$(grep -cF '<!-- strict-git-repo:begin -->' "$init_dir/AGENTS.md")" 1
check "re-running init keeps one CODEOWNERS note" "$(grep -cF '# Managed by strict-git-repo' "$init_dir/.github/CODEOWNERS")" 1

run_cli "$WORK" init "$init_dir" --quick --owner @bob
check_rc "init can update the CODEOWNERS owner" 0 "$rc"
contains "CODEOWNERS owner is updated" '@bob' "$(cat "$init_dir/.github/CODEOWNERS")"
not_contains "old CODEOWNERS owner is replaced" '@alice' "$(cat "$init_dir/.github/CODEOWNERS")"

agents_dir="$WORK/init-agents"
mkdir -p "$agents_dir"
printf '# AGENTS.md\n\nkeep this project rule\n' > "$agents_dir/AGENTS.md"
git -C "$agents_dir" init -q -b main
run_cli "$WORK" init "$agents_dir" --quick --owner @alice
check_rc "init preserves an existing AGENTS.md" 0 "$rc"
contains "existing AGENTS content is kept" "keep this project rule" "$(cat "$agents_dir/AGENTS.md")"
contains "managed block is appended" "strict-git-repo:begin" "$(cat "$agents_dir/AGENTS.md")"

agents_after="$WORK/init-agents-after"
mkdir -p "$agents_after"
printf '# AGENTS.md\n\nbefore block\n\n\n<!-- strict-git-repo:begin -->\nold managed block\n<!-- strict-git-repo:end -->\n\nafter block\n\n\ntail stays\n' > "$agents_after/AGENTS.md"
git -C "$agents_after" init -q -b main
run_cli "$WORK" init "$agents_after" --quick --owner @alice
check_rc "init replaces an existing managed AGENTS block" 0 "$rc"
not_contains "old AGENTS block is removed" "old managed block" "$(cat "$agents_after/AGENTS.md")"
contains "AGENTS content before the block is kept" "before block" "$(cat "$agents_after/AGENTS.md")"
contains "AGENTS content after the block is kept" $'after block\n\n\ntail stays' "$(cat "$agents_after/AGENTS.md")"

owners_dir="$WORK/init-owners"
mkdir -p "$owners_dir/.github"
printf '/docs/ @alice\n' > "$owners_dir/.github/CODEOWNERS"
git -C "$owners_dir" init -q -b main
run_cli "$WORK" init "$owners_dir" --quick --owner @alice
check_rc "init preserves an existing CODEOWNERS" 0 "$rc"
contains "existing CODEOWNERS rule is kept" '/docs/ @alice' "$(cat "$owners_dir/.github/CODEOWNERS")"
contains "managed CODEOWNERS block is appended" 'strict-git-repo:begin' "$(cat "$owners_dir/.github/CODEOWNERS")"
check "existing CODEOWNERS gets one note" "$(grep -cF '# Managed by strict-git-repo' "$owners_dir/.github/CODEOWNERS")" 1
run_cli "$WORK" init "$owners_dir" --quick --owner @alice
check "re-running init keeps one CODEOWNERS note on user content" "$(grep -cF '# Managed by strict-git-repo' "$owners_dir/.github/CODEOWNERS")" 1

guard_conflict="$WORK/init-guard-conflict"
mkdir -p "$guard_conflict/.github/workflows"
printf 'name: custom guard\n' > "$guard_conflict/.github/workflows/guard.yml"
git -C "$guard_conflict" init -q -b main
run_cli "$WORK" init "$guard_conflict" --quick --owner @alice
check_rc "init refuses to overwrite a differing guard.yml" 1 "$rc"
contains "guard conflict suggests --force" "--force" "$out"
check "guard conflict leaves the file intact" "$(cat "$guard_conflict/.github/workflows/guard.yml")" "name: custom guard"
run_cli "$WORK" init "$guard_conflict" --quick --owner @alice --force
check_rc "init --force replaces a differing guard.yml" 0 "$rc"
contains "guard.yml is replaced with the pinned template" "strict-git-repo:template" "$(cat "$guard_conflict/.github/workflows/guard.yml")"

run_cli "$WORK" init "$WORK/init-dry" --quick --owner @alice --dry-run
check_rc "init --dry-run succeeds" 0 "$rc"
if [[ ! -e "$WORK/init-dry" ]]; then ok "init --dry-run writes nothing"; else bad "init --dry-run created the directory"; fi

# ---------------------------------------------------------------- migration
legacy="$WORK/legacy"
new_git_repo "$legacy"
mkdir -p "$legacy/.githooks" "$legacy/scripts"
printf 'commit-msg: subject must follow\n' > "$legacy/.githooks/commit-msg"
printf 'pre-commit: VERSION changed\n' > "$legacy/.githooks/pre-commit"
printf 'pre-push: pushing tag\n' > "$legacy/.githooks/pre-push"
printf '#!/usr/bin/env bash\n# sync-version.sh\n' > "$legacy/scripts/release.sh"
printf '#!/usr/bin/env bash\n# setup-hooks: not a git repository\n' > "$legacy/scripts/setup-hooks.sh"
printf '#!/usr/bin/env bash\n# sync-version.mjs\n' > "$legacy/scripts/sync-version.sh"
printf '#!/usr/bin/env bash\n# Render a CHANGELOG body\n' > "$legacy/scripts/changelog.sh"
printf '#!/usr/bin/env bash\n# Validate commit subjects\n' > "$legacy/scripts/check-commits.sh"
printf '#!/usr/bin/env bash\nversion_gt() { :; }\n' > "$legacy/scripts/version.sh"
printf '{"files":[]}\n' > "$legacy/.version-sync.json"
printf 'MAIN_BRANCH=main\nALLOW_DIRECT_PUSH=true\nMERGE_STRATEGY=squash\n' > "$legacy/.strict-git-repo.conf"
printf '# GIT_RULES.md\nGit, commit, and release rules for this repository\n' > "$legacy/GIT_RULES.md"
commit_all "$legacy" "chore: old scaffold"

run_cli "$WORK" init "$legacy" --quick --owner @alice
check_rc "init refuses legacy files" 1 "$rc"
contains "legacy refusal points at migrate" "migrate --dry-run" "$out"
run_cli "$WORK" migrate "$legacy" --dry-run
check_rc "migrate --dry-run succeeds" 0 "$rc"
contains "migrate --dry-run lists removals" "remove" "$out"
check "migrate --dry-run leaves legacy files" "$(test -f "$legacy/.githooks/commit-msg" && printf yes || printf no)" yes
run_cli "$WORK" migrate "$legacy"
check_rc "migrate succeeds" 0 "$rc"
check "migrate removes hooks" "$(test -e "$legacy/.githooks" && printf yes || printf no)" no
check "migrate removes scripts" "$(test -e "$legacy/scripts" && printf yes || printf no)" no
check "migrate removes GIT_RULES.md" "$(test -e "$legacy/GIT_RULES.md" && printf yes || printf no)" no
check "migrate writes the three managed files" "$(file_count "$legacy")" 3

legacy_guard="$WORK/legacy-guard"
new_git_repo "$legacy_guard"
mkdir -p "$legacy_guard/.github/workflows" "$legacy_guard/scripts"
printf 'name: guard\n# reads .strict-git-repo.conf\n' > "$legacy_guard/.github/workflows/guard.yml"
printf 'MAIN_BRANCH=main\n' > "$legacy_guard/.strict-git-repo.conf"
printf '#!/usr/bin/env bash\nversion_gt() { :; }\n' > "$legacy_guard/scripts/version.sh"
commit_all "$legacy_guard" "chore: old guard"
run_cli "$WORK" migrate "$legacy_guard"
check_rc "migrate replaces a generated legacy guard.yml" 0 "$rc"
contains "legacy guard is replaced with the pinned template" "strict-git-repo:template" "$(cat "$legacy_guard/.github/workflows/guard.yml")"

legacy_modified="$WORK/legacy-modified"
new_git_repo "$legacy_modified"
mkdir -p "$legacy_modified/scripts"
printf 'my own release script\n' > "$legacy_modified/scripts/release.sh"
commit_all "$legacy_modified" "chore: custom script"
run_cli "$WORK" migrate "$legacy_modified"
check_rc "migrate refuses a modified legacy file" 1 "$rc"
contains "modified legacy refusal explains --force" "--force" "$out"
check "modified legacy file is untouched" "$(cat "$legacy_modified/scripts/release.sh")" "my own release script"
run_cli "$WORK" migrate "$legacy_modified" --force
check_rc "migrate --force removes a modified legacy file" 0 "$rc"
check "migrate --force leaves the three managed files" "$(file_count "$legacy_modified")" 3

# ---------------------------------------------------------------- release
release_dir="$WORK/release"
new_git_repo "$release_dir"
scaffold "$release_dir"
printf '1.0.0\n' > "$release_dir/VERSION"
printf '{"name":"demo","version":"1.0.0"}\n' > "$release_dir/package.json"
printf '{"name":"demo","version":"1.0.0","lockfileVersion":3,"packages":{"":{"version":"1.0.0"}}}\n' > "$release_dir/package-lock.json"
printf '[project]\nname = "demo"\nversion = "1.0.0"\n' > "$release_dir/pyproject.toml"
printf 'name: demo\nversion: 9.9.9\n' > "$release_dir/pubspec.yaml"
commit_all "$release_dir" "feat: initial app"

run_cli "$release_dir" release patch --dry-run
check_rc "release --dry-run succeeds" 0 "$rc"
contains "release --dry-run shows the next version" "1.0.0 -> 1.0.1" "$out"
check "release --dry-run leaves VERSION intact" "$(tr -d '[:space:]' < "$release_dir/VERSION")" 1.0.0
run_cli "$release_dir" release patch
check_rc "release creates a commit and tag" 0 "$rc"
check "release updates VERSION" "$(tr -d '[:space:]' < "$release_dir/VERSION")" 1.0.1
check "release updates package.json in place" "$(cd "$release_dir" && node -p 'require("./package.json").version')" 1.0.1
check "release updates package-lock.json" "$(cd "$release_dir" && node -p 'require("./package-lock.json").version')" 1.0.1
contains "release updates pyproject.toml" 'version = "1.0.1"' "$(cat "$release_dir/pyproject.toml")"
contains "release leaves unsupported adapters alone" 'version: 9.9.9' "$(cat "$release_dir/pubspec.yaml")"
check "release commit subject" "$(git -C "$release_dir" log -1 --format=%s)" "chore(release): v1.0.1"
check "release creates an annotated tag" "$(git -C "$release_dir" cat-file -t v1.0.1)" "tag"
check "release leaves a clean tree" "$(git -C "$release_dir" status --porcelain)" ""
run_cli "$release_dir" check --base HEAD~1
check_rc "check accepts the release commit" 0 "$rc"

printf 'dirty\n' > "$release_dir/dirty.txt"
run_cli "$release_dir" release patch
check_rc "release refuses a dirty tree" 1 "$rc"
contains "dirty release explains the problem" "not clean" "$out"
rm -f "$release_dir/dirty.txt"

git -C "$release_dir" tag v1.0.2 HEAD
run_cli "$release_dir" release patch
check_rc "release refuses an existing tag before writing" 1 "$rc"
contains "existing tag is named" "tag v1.0.2 already exists" "$out"
check "existing tag leaves VERSION intact" "$(tr -d '[:space:]' < "$release_dir/VERSION")" 1.0.1
check "existing tag leaves no new release commit" "$(git -C "$release_dir" log -1 --format=%s)" "chore(release): v1.0.1"
check "existing tag leaves a clean tree" "$(git -C "$release_dir" status --porcelain)" ""
git -C "$release_dir" tag -d v1.0.2 >/dev/null

git -C "$release_dir" checkout -q --detach
run_cli "$release_dir" release patch
check_rc "release refuses a detached HEAD" 1 "$rc"
contains "detached release explains the problem" "detached HEAD" "$out"
check "detached release leaves VERSION intact" "$(tr -d '[:space:]' < "$release_dir/VERSION")" 1.0.1
git -C "$release_dir" checkout -q main

# ---------------------------------------------------------------- check cases
check_dir="$WORK/check"
case_repo "$check_dir"
printf 'notes\n' > "$check_dir/notes.txt"
commit_all "$check_dir" "docs: add notes"
run_cli "$check_dir" check --base HEAD~1
check_rc "check accepts a valid commit" 0 "$rc"
contains "check reports ok" "check: ok" "$out"
run_cli "$check_dir" check
check_rc "check defaults to HEAD^..HEAD" 0 "$rc"

root_repo="$WORK/check-root"
new_git_repo "$root_repo"
scaffold "$root_repo"
printf '{"name":"demo","version":"1.0.0"}\n' > "$root_repo/package.json"
commit_all "$root_repo" "feat: initial app"
run_cli "$root_repo" check
check_rc "check accepts a root commit that introduces version files" 0 "$rc"
run_guard "$root_repo" "$GUARD_CHECKS" EVENT=push BEFORE_SHA=0000000000000000000000000000000000000000 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "guard accepts a root commit that introduces version files" 0 "$rc"

git -C "$check_dir" commit --allow-empty -m "bad message"
run_cli "$check_dir" check --base HEAD~1
check_rc "check rejects a non-Conventional commit" 1 "$rc"
contains "bad commit is named" "not a Conventional Commit" "$out"
git -C "$check_dir" reset -q --hard HEAD~1

perl -0pi -e 's/"version":"1\.0\.0"/"version":"1.0.1"/' "$check_dir/package.json"
commit_all "$check_dir" "feat: bump version"
run_cli "$check_dir" check --base HEAD~1
check_rc "check rejects a hand-edited version" 1 "$rc"
contains "hand-edited version is named" "outside a release commit" "$out"
git -C "$check_dir" reset -q --hard HEAD~1

perl -0pi -e 's/"name":"demo"/"name":"demo2"/' "$check_dir/package.json"
commit_all "$check_dir" "docs: update package metadata"
run_cli "$check_dir" check --base HEAD~1
check_rc "check allows non-version package.json edits" 0 "$rc"
git -C "$check_dir" reset -q --hard HEAD~1

perl -0pi -e 's/"version":"1\.0\.0"/"version":"1.0.1"/' "$check_dir/package.json"
commit_all "$check_dir" "chore(release): v1.0.1"
run_cli "$check_dir" check --base HEAD~1
check_rc "check accepts a release commit" 0 "$rc"
run_cli "$check_dir" check --base HEAD~1 --pr-title "update stuff"
check_rc "check rejects a non-Conventional PR title" 1 "$rc"
contains "bad PR title is named" "PR title is not a Conventional Commit" "$out"
run_cli "$check_dir" check --base HEAD~1 --pr-title "chore(release): v1.0.1"
check_rc "check accepts a release PR title" 0 "$rc"

git -C "$check_dir" tag v1.0.1 HEAD
run_cli "$check_dir" check --tag v1.0.1
check_rc "check accepts a tag on the release commit" 0 "$rc"
git -C "$check_dir" tag -d v1.0.1 >/dev/null
git -C "$check_dir" tag v1.0.1 HEAD~1
run_cli "$check_dir" check --tag v1.0.1
check_rc "check rejects a tag on a non-release commit" 1 "$rc"
contains "manual tag is named" "not \"chore(release)" "$out"
git -C "$check_dir" tag -d v1.0.1 >/dev/null
git -C "$check_dir" tag v1.0.2 HEAD
run_cli "$check_dir" check --tag v1.0.2
check_rc "check rejects a tag that does not match version fields" 1 "$rc"
contains "tag version mismatch is named" "does not match version fields" "$out"

plain_version="$WORK/check-plain"
new_git_repo "$plain_version"
scaffold "$plain_version"
printf '1.0.0\n' > "$plain_version/VERSION"
printf '{"name":"demo","version":"1.0.0"}\n' > "$plain_version/package.json"
commit_all "$plain_version" "feat: initial app"
printf '1.0.1\n' > "$plain_version/VERSION"
commit_all "$plain_version" "fix: bump version"
run_cli "$plain_version" check --base HEAD~1
check_rc "check rejects a non-release VERSION change" 1 "$rc"
contains "VERSION change is named" "VERSION" "$out"

drift_dir="$WORK/check-drift"
case_repo "$drift_dir"
printf '\n# loosened by an agent\n' >> "$drift_dir/.github/workflows/guard.yml"
commit_all "$drift_dir" "ci: touch guard"
run_cli "$drift_dir" check --base HEAD~1
check_rc "check rejects guard.yml drift" 1 "$rc"
contains "guard drift is named" "pinned guard template" "$out"

owners_drift="$WORK/check-owners"
case_repo "$owners_drift"
grep -v '/AGENTS.md' "$owners_drift/.github/CODEOWNERS" > "$owners_drift/.github/CODEOWNERS.tmp"
mv "$owners_drift/.github/CODEOWNERS.tmp" "$owners_drift/.github/CODEOWNERS"
commit_all "$owners_drift" "ci: drop AGENTS ownership"
run_cli "$owners_drift" check --base HEAD~1
check_rc "check rejects CODEOWNERS drift" 1 "$rc"
contains "CODEOWNERS drift is named" "CODEOWNERS does not cover AGENTS.md" "$out"

agents_drift="$WORK/check-agents-block"
case_repo "$agents_drift"
perl -0pi -e 's/<!-- strict-git-repo:begin -->.*?<!-- strict-git-repo:end -->\n?//s' "$agents_drift/AGENTS.md"
commit_all "$agents_drift" "docs: drop managed block"
run_cli "$agents_drift" check --base HEAD~1
check_rc "check rejects AGENTS.md block drift" 1 "$rc"
contains "AGENTS block drift is named" "AGENTS.md is missing the strict-git-repo managed block" "$out"

# ---------------------------------------------------------------- mutation checks
mutate_check "$WORK/mut-conventional.mjs" conventional-commits
mutate_check "$WORK/mut-version.mjs" version-release-only
mutate_check "$WORK/mut-tag.mjs" tag-release-ancestor
mutate_check "$WORK/mut-guard.mjs" guard-integrity

mutation_repo="$WORK/mut-conventional"
case_repo "$mutation_repo"
git -C "$mutation_repo" commit --allow-empty -m "bad message"
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation baseline: conventional commit is rejected" 1 "$rc"
run_guard "$mutation_repo" "$WORK/mut-conventional.mjs" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation: disabling conventional checks makes the case pass" 0 "$rc"

mutation_repo="$WORK/mut-title"
case_repo "$mutation_repo"
printf 'notes\n' > "$mutation_repo/notes.txt"
commit_all "$mutation_repo" "docs: add notes"
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=pull_request BASE_SHA=HEAD~1 HEAD_SHA=HEAD PR_TITLE="update stuff" MAIN_BRANCH=main
check_rc "mutation baseline: bad PR title is rejected" 1 "$rc"
contains "mutation baseline names the bad PR title" "PR title is not a Conventional Commit" "$out"
run_guard "$mutation_repo" "$WORK/mut-conventional.mjs" EVENT=pull_request BASE_SHA=HEAD~1 HEAD_SHA=HEAD PR_TITLE="update stuff" MAIN_BRANCH=main
check_rc "mutation: disabling conventional checks accepts the bad PR title" 0 "$rc"

mutation_repo="$WORK/mut-version"
case_repo "$mutation_repo"
perl -0pi -e 's/"version":"1\.0\.0"/"version":"1.0.1"/' "$mutation_repo/package.json"
commit_all "$mutation_repo" "feat: bump version"
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation baseline: version change is rejected" 1 "$rc"
run_guard "$mutation_repo" "$WORK/mut-version.mjs" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation: disabling version checks makes the case pass" 0 "$rc"

mutation_repo="$WORK/mut-tag"
case_repo "$mutation_repo"
printf 'notes\n' > "$mutation_repo/notes.txt"
commit_all "$mutation_repo" "docs: add notes"
git -C "$mutation_repo" tag v1.0.1 HEAD~1
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=push REF_TYPE=tag TAG=v1.0.1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation baseline: manual tag is rejected" 1 "$rc"
contains "mutation baseline names the non-release tag" "not \"chore(release)" "$out"
run_guard "$mutation_repo" "$WORK/mut-tag.mjs" EVENT=push REF_TYPE=tag TAG=v1.0.1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation: disabling tag checks makes the case pass" 0 "$rc"

mutation_repo="$WORK/mut-guard"
case_repo "$mutation_repo"
grep -v 'strict-git-repo:rule conventional-commits' "$mutation_repo/.github/workflows/guard.yml" > "$mutation_repo/.github/workflows/guard.yml.tmp"
mv "$mutation_repo/.github/workflows/guard.yml.tmp" "$mutation_repo/.github/workflows/guard.yml"
commit_all "$mutation_repo" "ci: loosen guard"
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation baseline: guard drift is rejected" 1 "$rc"
run_guard "$mutation_repo" "$WORK/mut-guard.mjs" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation: disabling guard checks makes the case pass" 0 "$rc"

mutation_repo="$WORK/mut-owners"
case_repo "$mutation_repo"
grep -v '/AGENTS.md' "$mutation_repo/.github/CODEOWNERS" > "$mutation_repo/.github/CODEOWNERS.tmp"
mv "$mutation_repo/.github/CODEOWNERS.tmp" "$mutation_repo/.github/CODEOWNERS"
commit_all "$mutation_repo" "ci: drop AGENTS ownership"
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation baseline: CODEOWNERS drift is rejected" 1 "$rc"
run_guard "$mutation_repo" "$WORK/mut-guard.mjs" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation: disabling guard checks accepts CODEOWNERS drift" 0 "$rc"

mutation_repo="$WORK/mut-agents"
case_repo "$mutation_repo"
perl -0pi -e 's/<!-- strict-git-repo:begin -->.*?<!-- strict-git-repo:end -->\n?//s' "$mutation_repo/AGENTS.md"
commit_all "$mutation_repo" "docs: drop managed block"
run_guard "$mutation_repo" "$GUARD_CHECKS" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation baseline: AGENTS.md block drift is rejected" 1 "$rc"
run_guard "$mutation_repo" "$WORK/mut-guard.mjs" EVENT=push BEFORE_SHA=HEAD~1 HEAD_SHA=HEAD MAIN_BRANCH=main
check_rc "mutation: disabling guard checks accepts AGENTS.md block drift" 0 "$rc"

# ---------------------------------------------------------------- doctor
FAKE_GH="$WORK/bin/gh"
mkdir -p "$WORK/bin"
cat > "$FAKE_GH" <<'GH'
#!/usr/bin/env bash
set -uo pipefail
if [[ "${FAKE_GH_LOG:-}" != "" ]]; then printf '%s\n' "$*" >> "$FAKE_GH_LOG"; fi
if [[ "$1" == "--version" ]]; then echo "gh 2.0.0"; exit 0; fi
[[ "$1" == "api" ]] || exit 2
shift
method="GET"
if [[ "$1" == "-X" ]]; then method="$2"; shift 2; fi
path="$1"
mode="${FAKE_GH_MODE:-off}"
if [[ -n "${FAKE_GH_STATE:-}" && -f "$FAKE_GH_STATE" ]]; then mode="$(cat "$FAKE_GH_STATE")"; fi
case "$path" in
  repos/acme/demo/branches/main/protection)
    if [[ "$method" == "PUT" ]]; then
      if [[ -n "${FAKE_GH_PAYLOAD:-}" ]]; then cat > "$FAKE_GH_PAYLOAD"; fi
      if [[ -n "${FAKE_GH_STATE:-}" ]]; then echo on > "$FAKE_GH_STATE"; fi
      echo '{}'
      exit 0
    fi
    if [[ "$mode" == "off" ]]; then echo "Branch not protected" >&2; exit 1; fi
    cat <<'JSON'
{"required_pull_request_reviews":{"require_code_owner_reviews":true,"required_approving_review_count":1},"required_status_checks":{"strict":true,"contexts":["guard"]},"enforce_admins":{"enabled":true},"allow_force_pushes":{"enabled":false},"allow_deletions":{"enabled":false}}
JSON
    ;;
  repos/acme/demo/contents/.github/workflows/guard.yml*)
    if [[ "$mode" == "stale" ]]; then
      content="$(printf 'old guard\n' | base64 | tr -d '\n')"
    else
      content="$(base64 < "$FAKE_REPO_DIR/.github/workflows/guard.yml" | tr -d '\n')"
    fi
    printf '{"content":"%s"}\n' "$content"
    ;;
  repos/acme/demo/contents/.github/CODEOWNERS*)
    if [[ "$mode" == "owners-stale" ]]; then
      content="$(printf '/docs/ @alice\n' | base64 | tr -d '\n')"
    else
      content="$(base64 < "$FAKE_REPO_DIR/.github/CODEOWNERS" | tr -d '\n')"
    fi
    printf '{"content":"%s"}\n' "$content"
    ;;
  repos/acme/demo/actions/workflows/guard.yml)
    echo '{"state":"active"}'
    ;;
  repos/acme/demo/actions/workflows/guard.yml/runs*)
    echo '{"workflow_runs":[{"conclusion":"success"}]}'
    ;;
  *)
    echo "unexpected gh api path: $path" >&2
    exit 1
    ;;
esac
GH
chmod +x "$FAKE_GH"

doctor_repo="$WORK/doctor"
new_git_repo "$doctor_repo"
git -C "$doctor_repo" remote add origin https://github.com/acme/demo.git
export STRICT_GIT_REPO_GH="$FAKE_GH"
export FAKE_GH_LOG="$WORK/gh.log"
export FAKE_GH_STATE="$WORK/gh.state"
export FAKE_GH_PAYLOAD="$WORK/gh.payload"
export FAKE_REPO_DIR="$doctor_repo"
scaffold "$doctor_repo"
rm -f "$FAKE_GH_LOG" "$FAKE_GH_STATE"

export FAKE_GH_MODE=off
run_cli "$doctor_repo" doctor
check_rc "doctor reports NOT-ENFORCED without branch protection" 1 "$rc"
contains "doctor names branch protection" "NOT-ENFORCED" "$out"
contains "doctor explains protection is off" "branch protection is off" "$out"

export FAKE_GH_MODE=on
run_cli "$doctor_repo" doctor
check_rc "doctor reports ENFORCED when protection and guard are live" 0 "$rc"
contains "doctor shows the enforced summary" "PR, CODEOWNERS, guard" "$out"

export FAKE_GH_MODE=stale
run_cli "$doctor_repo" doctor
check_rc "doctor reports NOT-ENFORCED for a stale remote guard" 1 "$rc"
contains "doctor detects remote guard drift" "remote guard.yml differs" "$out"

export FAKE_GH_MODE=owners-stale
run_cli "$doctor_repo" doctor
check_rc "doctor reports NOT-ENFORCED for stale remote CODEOWNERS" 1 "$rc"
contains "doctor detects remote CODEOWNERS drift" "remote CODEOWNERS differs" "$out"

doctor_before="$(git -C "$doctor_repo" status --porcelain)"
export FAKE_GH_MODE=on
run_cli "$doctor_repo" doctor
doctor_after="$(git -C "$doctor_repo" status --porcelain)"
check "doctor is read-only" "$doctor_before" "$doctor_after"

protect_repo="$WORK/protect"
new_git_repo "$protect_repo"
git -C "$protect_repo" remote add origin https://github.com/acme/demo.git
export FAKE_REPO_DIR="$protect_repo"
export FAKE_GH_MODE=off
run_cli "$WORK" init "$protect_repo" --quick --owner @alice
check_rc "init succeeds without branch protection consent" 0 "$rc"
contains "init prints the manual checklist" "NOT ENFORCED" "$out"
if grep -q 'PUT' "$FAKE_GH_LOG" 2>/dev/null; then bad "init wrote protection without consent"; else ok "init did not write protection without consent"; fi

rm -f "$FAKE_GH_STATE" "$FAKE_GH_PAYLOAD"
run_cli "$WORK" init "$protect_repo" --quick --owner @alice --protect
check_rc "init --protect configures branch protection" 0 "$rc"
if grep -q 'PUT' "$FAKE_GH_LOG" 2>/dev/null; then ok "init --protect called the protection API"; else bad "init --protect did not call the protection API"; fi
check "init --protect records protection" "$(cat "$FAKE_GH_STATE" 2>/dev/null || printf missing)" on
contains "protection requires pull requests and CODEOWNERS" '"require_code_owner_reviews":true' "$(cat "$FAKE_GH_PAYLOAD")"
contains "protection requires the guard check" '"guard"' "$(cat "$FAKE_GH_PAYLOAD")"
contains "protection forbids force pushes" '"allow_force_pushes":false' "$(cat "$FAKE_GH_PAYLOAD")"
contains "protection covers administrators" '"enforce_admins":true' "$(cat "$FAKE_GH_PAYLOAD")"

unset STRICT_GIT_REPO_GH FAKE_GH_LOG FAKE_GH_STATE FAKE_GH_PAYLOAD FAKE_REPO_DIR

# ---------------------------------------------------------------- syntax and repo shape
check "package.json version matches VERSION" \
  "$(node -p 'require("./package.json").version')" "$(tr -d '[:space:]' < VERSION)"
check "skill VERSION matches VERSION" \
  "$(tr -d '[:space:]' < skills/strict-git-repo/VERSION)" "$(tr -d '[:space:]' < VERSION)"
check "package description matches the README promise" \
  "$(node -p 'require("./package.json").description')" \
  "$(grep -o 'Server-side Git guardrails and a doctor for coding agents\.' README.md | head -1)"
check "README has exactly three badges" "$(grep -c '<img alt=' README.md)" 3
check "README has exactly one content image" "$(grep -c 'docs/assets/guard-flow.svg' README.md)" 1
not_contains "README drops the no-dependency claim" "No extra dependencies" "$(cat README.md)"
not_contains "README drops the language-agnostic claim" "Language-agnostic" "$(cat README.md)"
contains "README CLI table keeps placeholders inside code spans" '`--owner <@handle>`' "$(cat README.md)"
for file in "$CLI" "$ROOT"/skills/strict-git-repo/lib/*.mjs; do
  if node --check "$file" >/dev/null 2>&1; then ok "syntax: ${file#"$ROOT/"}"; else bad "syntax: ${file#"$ROOT/"}"; fi
done
if bash -n tests/run.sh; then ok "syntax: tests/run.sh"; else bad "syntax: tests/run.sh"; fi
contains "guard has one job" '  guard:' "$(cat "$ROOT/.github/workflows/guard.yml")"
contains "guard runs the pinned checker" 'STRICT_GIT_REPO_GUARD_RUN' "$(cat "$ROOT/.github/workflows/guard.yml")"
guard_render="$(ROOT="$ROOT" node --input-type=module <<'NODE'
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const root = process.env.ROOT;
const template = await import(pathToFileURL(path.join(root, "skills/strict-git-repo/lib/guard-template.mjs")).href);
const actual = readFileSync(path.join(root, ".github/workflows/guard.yml"), "utf8");
console.log(actual === template.renderGuardWorkflow() ? "same" : "different");
NODE
)"
check "repo guard.yml matches the pinned template" "$guard_render" "same"
check "repo CODEOWNERS has one note" "$(grep -cF '# Managed by strict-git-repo' "$ROOT/.github/CODEOWNERS")" 1
if command -v ruby >/dev/null 2>&1; then
  if ruby -ryaml -e 'YAML.load_file(ARGV[0])' "$ROOT/.github/workflows/guard.yml" >/dev/null 2>&1; then
    ok "guard workflow parses as YAML"
  else
    bad "guard workflow YAML parse"
  fi
else
  ok "guard workflow YAML parse (skipped: ruby not installed)"
fi

printf '\npassed: %d  failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
