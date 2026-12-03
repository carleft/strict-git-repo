#!/usr/bin/env bash
# Self-tests for the version helpers, the release script, the git hooks, the
# scaffolder, and the root/template governance files. Everything runs inside a
# temp dir, so the working tree is never touched.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# Hermetic git: ignore user and system config, provide an identity.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=tests GIT_AUTHOR_EMAIL=tests@example.com
export GIT_COMMITTER_NAME=tests GIT_COMMITTER_EMAIL=tests@example.com

pass=0
fail=0
ok()  { pass=$((pass + 1)); printf 'ok - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'FAIL - %s\n' "$1"; }
check() { # desc actual expected
  if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (expected '$3', got '$2')"; fi
}
check_rc() { # desc expected actual
  if [[ "$2" == "$3" ]]; then ok "$1"; else bad "$1 (expected rc $2, got $3)"; fi
}
contains() { # desc pattern text
  if grep -q -- "$2" <<<"$3"; then ok "$1"; else bad "$1: $3"; fi
}

source "$ROOT/scripts/version.sh"

# ---------------------------------------------------------------- version helpers
semver_status() { is_semver "$1" && printf yes || printf no; }
check "is_semver 1.2.3" "$(semver_status 1.2.3)" yes
check "is_semver 0.0.0" "$(semver_status 0.0.0)" yes
check "is_semver 01.2.3" "$(semver_status 01.2.3)" no
check "is_semver 1.2" "$(semver_status 1.2)" no
check "is_semver 1.2.3.4" "$(semver_status 1.2.3.4)" no
check "is_semver v1.2.3" "$(semver_status v1.2.3)" no
check "is_semver 1.2.3-rc1" "$(semver_status 1.2.3-rc1)" no
check "is_semver empty" "$(semver_status "")" no

gt_status() { version_gt "$1" "$2" && printf 0 || printf 1; }
check "1.0.0 > 0.9.9" "$(gt_status 1.0.0 0.9.9)" 0
check "0.9.9 > 1.0.0" "$(gt_status 0.9.9 1.0.0)" 1
check "equal versions are not greater" "$(gt_status 1.5.0 1.5.0)" 1
check "1.10.0 > 1.9.0" "$(gt_status 1.10.0 1.9.0)" 0
check "1.2.10 > 1.2.9" "$(gt_status 1.2.10 1.2.9)" 0
check "2.0.0 > 21-digit 1.x" "$(gt_status 2.0.0 1.99999999999999999999.0)" 0
check "int64 max + 1 > int64 max" "$(gt_status 9223372036854775808.0.0 9223372036854775807.0.0)" 0
check "small > 2^64" "$(gt_status 1.0.0 18446744073709551616.0.0)" 1
check "21 digits > 20 digits" "$(gt_status 100000000000000000000.0.0 99999999999999999999.0.0)" 0
check "20 digits > 21 digits" "$(gt_status 99999999999999999999.0.0 100000000000000000000.0.0)" 1
check "inc 0" "$(inc 0)" 1
check "inc 9" "$(inc 9)" 10
check "inc 99" "$(inc 99)" 100
check "inc int64 max" "$(inc 9223372036854775807)" 9223372036854775808
check "inc 20 nines" "$(inc 99999999999999999999)" 100000000000000000000

# ---------------------------------------------------------------- release script
release_repo() { # dir version [remote]
  local dir="$1" v="$2" remote="${3:-}"
  mkdir -p "$dir"
  if [[ -n "$remote" ]]; then git init -q --bare "$dir-origin.git"; fi
  cd "$dir" || exit 1
  git init -q -b main
  cp -R "$ROOT/scripts" .
  printf '%s\n' "$v" > VERSION
  printf '# Changelog\n\n<!-- releases -->\n' > CHANGELOG.md
  printf '{ "name": "t", "version": "%s" }\n' "$v" > package.json
  printf '{ "name": "t", "version": "%s", "lockfileVersion": 3, "packages": { "": { "version": "%s" } } }\n' "$v" "$v" > package-lock.json
  git add -A
  git commit -qm "chore: init"
  if [[ -n "$remote" ]]; then
    git remote add origin "$dir-origin.git"
    git push -q -u origin main
  fi
}
repo_version() { tr -d '[:space:]' < VERSION; }
run_release() { out="$(bash scripts/release.sh "$@" 2>&1)"; rc=$?; }

release_repo "$WORK/rel-ok" 1.0.0
run_release patch "first release"
check_rc "release patch succeeds" 0 "$rc"
check "VERSION bumped" "$(repo_version)" 1.0.1
check "package.json synced" "$(node -p 'require("./package.json").version')" 1.0.1
check "package-lock.json synced" "$(node -p 'require("./package-lock.json").version')" 1.0.1
check "lock packages entry synced" "$(node -p 'require("./package-lock.json").packages[""].version')" 1.0.1
check "release commit created" "$(git log -1 --format=%s)" "chore(release): v1.0.1"
check "tag is annotated" "$(git cat-file -t v1.0.1)" tag
check "tree clean after release" "$(git status --porcelain)" ""
contains "release notes recorded" "first release" "$(cat CHANGELOG.md)"
contains "CHANGELOG entry added" "^## v1.0.1 - " "$(cat CHANGELOG.md)"

release_repo "$WORK/rel-rollback" 1.5.0
run_release 1.3.0
check_rc "explicit rollback refused" 1 "$rc"
contains "rollback message" "must be greater than current" "$out"
check "VERSION intact after rollback" "$(repo_version)" 1.5.0
check "no tag after rollback" "$(git tag -l)" ""
check "tree clean after rollback" "$(git status --porcelain)" ""
run_release 1.5.0
check_rc "equal version refused" 1 "$rc"
run_release 1.5.0.0
check_rc "four-part version refused" 1 "$rc"
run_release 1.05.0
check_rc "leading zero refused" 1 "$rc"
run_release foo
check_rc "unknown bump word refused" 1 "$rc"

release_repo "$WORK/rel-badpkg" 1.0.0
printf '{ "name": "t", "version": ' > package.json
git add -A; git commit -qm "chore: corrupt package.json"
run_release patch
check_rc "malformed package.json fails" 1 "$rc"
check "VERSION intact after bad package.json" "$(repo_version)" 1.0.0
if grep -q '^## v' CHANGELOG.md; then bad "CHANGELOG written despite failure"; else ok "CHANGELOG intact after bad package.json"; fi
check "tree clean after bad package.json" "$(git status --porcelain)" ""
check "no tag after bad package.json" "$(git tag -l)" ""

release_repo "$WORK/rel-badlock" 1.0.0
printf 'not json\n' > package-lock.json
git add -A; git commit -qm "chore: corrupt lockfile"
run_release patch
check_rc "malformed lockfile fails" 1 "$rc"
check "VERSION intact after bad lockfile" "$(repo_version)" 1.0.0
check "package.json intact after bad lockfile" "$(node -p 'require("./package.json").version')" 1.0.0
check "tree clean after bad lockfile" "$(git status --porcelain)" ""

release_repo "$WORK/rel-badlog" 1.0.0
printf '# Changelog\n' > CHANGELOG.md
git add -A; git commit -qm "chore: drop changelog marker"
run_release patch
check_rc "CHANGELOG without marker fails" 1 "$rc"
contains "marker message" "no '<!-- releases -->' marker" "$out"
check "VERSION intact after bad CHANGELOG" "$(repo_version)" 1.0.0

release_repo "$WORK/rel-nover" 1.0.0
printf '{ "name": "t" }\n' > package.json
git add -A; git commit -qm "chore: package.json without version"
run_release patch
check_rc "package.json without version refused" 1 "$rc"
contains "missing version message" "has no version field" "$out"
check "VERSION intact after missing version" "$(repo_version)" 1.0.0
check "tree clean after missing version" "$(git status --porcelain)" ""

release_repo "$WORK/rel-dirty" 1.0.0
echo dirt > dirty.txt
run_release patch
check_rc "dirty tree refused" 1 "$rc"

release_repo "$WORK/rel-branch" 1.0.0
git checkout -qb feature
run_release patch
check_rc "release off main refused" 1 "$rc"

release_repo "$WORK/rel-tag" 1.0.0
git tag v1.0.1
run_release patch
check_rc "existing tag refused" 1 "$rc"

release_repo "$WORK/rel-huge" 1.2.99999999999999999999
run_release patch
check_rc "patch bump of a 20-digit component" 0 "$rc"
check "20-digit patch carried" "$(repo_version)" 1.2.100000000000000000000

release_repo "$WORK/rel-int64" 9223372036854775807.0.0
run_release major
check_rc "major bump past int64 max" 0 "$rc"
check "int64 max + 1" "$(repo_version)" 9223372036854775808.0.0

# ---------------------------------------------------------------- remotes and protected main
release_repo "$WORK/rel-remote" 1.0.0 remote
run_release patch "direct"
check_rc "remote release pushes main and tags" 0 "$rc"
check "remote release VERSION" "$(repo_version)" 1.0.1
check "local main equals origin/main" "$(git rev-parse main)" "$(git rev-parse origin/main)"
check "back on main after direct release" "$(git rev-parse --abbrev-ref HEAD)" main
check "release branch removed" "$(git branch --list 'release/v*')" ""
check "tag points at main" "$(git rev-parse v1.0.1^{commit})" "$(git rev-parse main)"
if git ls-remote --tags "$WORK/rel-remote-origin.git" | grep -q 'refs/tags/v1.0.1$'; then ok "tag pushed to origin"; else bad "tag not pushed"; fi
check "tree clean after remote release" "$(git status --porcelain)" ""

release_repo "$WORK/rel-stale" 1.0.0 remote
git branch release/v1.0.1
run_release patch
check_rc "stale release branch refused" 1 "$rc"
contains "stale branch message" "already exists" "$out"
check "tree clean after stale branch refusal" "$(git status --porcelain)" ""

# protected main: direct push rejected, release branch and PR instead
release_repo "$WORK/rel-protected" 1.0.0 remote
bare="$WORK/rel-protected-origin.git"
cat > "$bare/hooks/pre-receive" <<'HOOK'
#!/usr/bin/env bash
while read -r old new ref; do
  if [[ "$ref" == "refs/heads/main" ]]; then
    echo "protected branch: direct pushes to main are rejected" >&2
    exit 1
  fi
done
HOOK
chmod +x "$bare/hooks/pre-receive"
run_release patch "via pr"
check_rc "protected main release exits cleanly" 0 "$rc"
check "local main untouched by rejected release" "$(git rev-parse main)" "$(git rev-parse origin/main)"
check "no tag before the PR merges" "$(git tag -l)" ""
check "release commit on release branch" "$(git rev-parse --abbrev-ref HEAD)" "release/v1.0.1"
if git ls-remote --heads origin refs/heads/release/v1.0.1 | grep -q .; then ok "release branch pushed"; else bad "release branch missing"; fi
contains "next step printed" "scripts/release.sh --tag" "$out"
branch_sha="$(git rev-parse release/v1.0.1)"
if [[ "$branch_sha" != "$(git rev-parse main)" ]]; then ok "pre-merge release commit differs from main"; else bad "release branch equals main"; fi

# simulate the squash-merged release PR (GitHub writes a distinct squash commit), then tag main
merge_clone="$WORK/rel-protected-merge"
git clone -q --branch main "$bare" "$merge_clone"
cd "$merge_clone" || exit 1
git fetch -q origin release/v1.0.1
git merge -q --squash FETCH_HEAD
git commit -qm "chore(release): v1.0.1" -m "Squashed release PR"
rm -f "$bare/hooks/pre-receive"
git push -q origin main

cd "$WORK/rel-protected" || exit 1
git fetch -q origin main
git checkout -q main
git merge -q --ff-only origin/main
check "squash merge brought VERSION to main" "$(repo_version)" 1.0.1
run_release --tag "after merge"
check_rc "tag-only release after squash merge" 0 "$rc"
check "tag points at main after merge" "$(git rev-parse v1.0.1^{commit})" "$(git rev-parse main)"
check "tag is annotated" "$(git cat-file -t v1.0.1)" tag
if git ls-remote --tags "$bare" | grep -q 'refs/tags/v1.0.1$'; then ok "tag pushed after merge"; else bad "tag not pushed"; fi
if git merge-base --is-ancestor "$(git rev-parse v1.0.1^{commit})" main; then ok "tag commit is on main"; else bad "tag commit off main"; fi
if git merge-base --is-ancestor "$branch_sha" main; then bad "pre-merge commit unexpectedly on main"; else ok "pre-merge commit is not on main"; fi

if command -v ruby >/dev/null 2>&1; then
  ruby -ryaml -e '
    y = YAML.load_file(ARGV[0])
    step = y["jobs"]["tag"]["steps"].find { |s| s["name"].to_s.start_with?("Tag matches VERSION") }
    File.write(ARGV[1], step["run"])
  ' "$ROOT/.github/workflows/guard.yml" "$WORK/tag-step.sh"
  out="$(GITHUB_SHA="$(git rev-parse v1.0.1^{commit})" GITHUB_REF_NAME=v1.0.1 bash "$WORK/tag-step.sh" 2>&1)"; rc=$?
  check_rc "tag guard accepts a tag on squash-merged main" 0 "$rc"
  out="$(GITHUB_SHA="$branch_sha" GITHUB_REF_NAME=v1.0.1 bash "$WORK/tag-step.sh" 2>&1)"; rc=$?
  check_rc "tag guard rejects a tag off main" 1 "$rc"
else
  printf 'ok - tag guard step checks (skipped: ruby not installed)\n'
fi

run_release --tag
check_rc "second --tag refused" 1 "$rc"
contains "duplicate tag message" "already exists" "$out"

release_repo "$WORK/rel-tagzero" 0.0.0
run_release --tag
check_rc "--tag refuses an unreleased 0.0.0" 1 "$rc"

# ---------------------------------------------------------------- hooks
hooks_repo() { # dir
  mkdir -p "$1"
  cd "$1" || exit 1
  git init -q -b main
  mkdir -p scripts .githooks
  cp "$ROOT/scripts/setup-hooks.sh" scripts/
  cp "$ROOT/.githooks/commit-msg" "$ROOT/.githooks/pre-commit" "$ROOT/.githooks/pre-push" .githooks/
}

hooks_repo "$WORK/hooks"
printf '#!/bin/sh\necho custom\n' > .git/hooks/pre-commit
custom="$(cat .git/hooks/pre-commit)"
out="$(bash scripts/setup-hooks.sh 2>&1)"; rc=$?
check_rc "setup-hooks succeeds with a custom hook" 0 "$rc"
if [[ -f .git/hooks/pre-commit.backup ]]; then ok "custom hook backed up"; else bad "custom hook lost"; fi
check "backup preserves content" "$(cat .git/hooks/pre-commit.backup)" "$custom"
check "hook symlink target" "$(readlink .git/hooks/pre-commit)" "../../.githooks/pre-commit"
if [[ -x .githooks/pre-commit ]]; then ok "hook source is executable"; else bad "hook source not executable"; fi
contains "setup-hooks says the old hook is inactive" "no longer runs" "$out"
out="$(bash scripts/setup-hooks.sh 2>&1)"; rc=$?
check_rc "setup-hooks re-run succeeds" 0 "$rc"
if [[ ! -e .git/hooks/pre-commit.backup.1 ]]; then ok "re-run adds no second backup"; else bad "extra backup on re-run"; fi
check "backup intact after re-run" "$(cat .git/hooks/pre-commit.backup)" "$custom"
if [[ -L .git/hooks/commit-msg && -L .git/hooks/pre-push ]]; then ok "all hooks installed"; else bad "hooks missing"; fi

# ---------------------------------------------------------------- scaffolder
proj="$WORK/proj"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$proj" 2>&1)"; rc=$?
check_rc "scaffold init succeeds" 0 "$rc"
cd "$proj" || exit 1
check "scaffold branch is main" "$(git rev-parse --abbrev-ref HEAD)" main
check "scaffold has one commit" "$(git rev-list --count HEAD)" 1
check "scaffold has no tag" "$(git tag -l)" ""
check "scaffold VERSION" "$(repo_version)" 0.0.0
for f in .gitignore .gitattributes AGENTS.md CHANGELOG.md GIT_RULES.md README.md \
  .github/workflows/guard.yml scripts/release.sh scripts/setup-hooks.sh scripts/version.sh \
  .githooks/commit-msg .githooks/pre-commit .githooks/pre-push; do
  if [[ -f "$f" ]]; then ok "scaffold has $f"; else bad "scaffold missing $f"; fi
done
if [[ ! -f package.json ]]; then ok "scaffold has no package.json"; else bad "unexpected package.json"; fi
if grep -q '{{PROJECT_NAME}}' README.md; then bad "README placeholder left"; else ok "README placeholder replaced"; fi
contains "README names the project" "^# proj$" "$(cat README.md)"
if [[ -x scripts/release.sh && -x scripts/setup-hooks.sh && -x .githooks/pre-commit ]]; then
  ok "scaffold scripts and hooks are executable"
else
  bad "scaffold files not executable"
fi
check "scaffold hook symlink" "$(readlink .git/hooks/pre-commit)" "../../.githooks/pre-commit"
if diff -q .github/workflows/guard.yml "$ROOT/skills/strict-git-repo/templates/.github/workflows/guard.yml" >/dev/null; then
  ok "scaffolded workflow matches template"
else
  bad "scaffolded workflow differs"
fi
if diff -q scripts/version.sh "$ROOT/skills/strict-git-repo/templates/scripts/version.sh" >/dev/null; then
  ok "scaffolded version.sh matches template"
else
  bad "scaffolded version.sh differs"
fi
run_release patch "first"
check_rc "release works in a scaffolded repo" 0 "$rc"
check "scaffolded release VERSION" "$(repo_version)" 0.0.1
contains "scaffolded CHANGELOG entry" "^## v0.0.1 - " "$(cat CHANGELOG.md)"

# ---------------------------------------------------------------- root vs templates
cd "$ROOT" || exit 1
for f in .gitattributes .githooks/commit-msg .githooks/pre-commit .githooks/pre-push \
  .github/workflows/guard.yml AGENTS.md GIT_RULES.md \
  scripts/release.sh scripts/setup-hooks.sh scripts/version.sh; do
  if diff -q "$f" "skills/strict-git-repo/templates/$f" >/dev/null; then
    ok "template in sync: $f"
  else
    bad "template out of sync: $f"
  fi
done
if grep -qF '{{PROJECT_NAME}}' skills/strict-git-repo/templates/README.md; then
  ok "template README keeps the placeholder"
else
  bad "template README placeholder missing"
fi
if grep -qF '{{PROJECT_NAME}}' README.md; then bad "root README has the placeholder"; else ok "root README is concrete"; fi
check "template VERSION" "$(tr -d '[:space:]' < skills/strict-git-repo/templates/VERSION)" 0.0.0
check "skill VERSION matches VERSION" \
  "$(tr -d '[:space:]' < skills/strict-git-repo/VERSION)" "$(tr -d '[:space:]' < VERSION)"
if grep -q '^## v' skills/strict-git-repo/templates/CHANGELOG.md; then
  bad "template CHANGELOG has release entries"
else
  ok "template CHANGELOG is a skeleton"
fi
missing=0
while IFS= read -r line; do
  [[ -n "$line" ]] || continue
  grep -qxF "$line" .gitignore || missing=1
done < skills/strict-git-repo/templates/gitignore
if [[ "$missing" -eq 0 ]]; then ok "root .gitignore covers the template entries"; else bad "root .gitignore drops template entries"; fi

# ---------------------------------------------------------------- README version pins
# On a release tag, every version this project pins in a README install example
# must be the released one. release.sh never edits the READMEs, so a pin left
# behind ships a stale install command.
if [[ "${GITHUB_REF:-}" == refs/tags/v* ]]; then
  released="${GITHUB_REF#refs/tags/v}"
  for f in README.md README.zh-CN.md; do
    [[ -f "$f" ]] || continue
    stale="$(grep -oE 'strict-git-repo[@#]v?[0-9]+\.[0-9]+\.[0-9]+' "$f" \
      | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | sort -u | grep -vxF "$released" || true)"
    if [[ -z "$stale" ]]; then
      ok "$f pins v$released"
    else
      bad "$f pins $(tr '\n' ' ' <<<"$stale")but the tag is v$released"
    fi
  done
fi

# ---------------------------------------------------------------- syntax
if grep -q 'version_gt()' .github/workflows/guard.yml; then
  bad "guard still defines version_gt inline"
else
  ok "guard uses the shared version helpers"
fi
check "package.json version matches VERSION" \
  "$(node -p 'require("./package.json").version')" "$(tr -d '[:space:]' < VERSION)"

for f in scripts/release.sh scripts/setup-hooks.sh scripts/version.sh .githooks/commit-msg .githooks/pre-commit .githooks/pre-push tests/run.sh; do
  if bash -n "$f"; then ok "syntax: $f"; else bad "syntax: $f"; fi
done
if command -v ruby >/dev/null 2>&1; then
  if ruby -ryaml -e 'YAML.load_file(ARGV[0])' .github/workflows/guard.yml; then
    ok "workflow parses as YAML"
  else
    bad "workflow YAML parse"
  fi
else
  printf 'ok - workflow YAML parse (skipped: ruby not installed)\n'
fi

printf '\npassed: %d  failed: %d\n' "$pass" "$fail"
[[ "$fail" -eq 0 ]]
