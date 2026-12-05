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
  if grep -qF -- "$2" <<<"$3"; then ok "$1"; else bad "$1: $3"; fi
}
contains_re() { # desc regex text
  if grep -qE -- "$2" <<<"$3"; then ok "$1"; else bad "$1: $3"; fi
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
  printf 'MAIN_BRANCH=main\nALLOW_DIRECT_PUSH=true\nMERGE_STRATEGY=squash\n' > .strict-git-repo.conf
  printf '# Changelog\n\n<!-- releases -->\n' > CHANGELOG.md
  printf '{\n  "name": "t",\n  "version": "%s"\n}\n' "$v" > package.json
  printf '{\n  "name": "t",\n  "version": "%s",\n  "lockfileVersion": 3,\n  "packages": {\n    "": {\n      "version": "%s"\n    }\n  }\n}\n' "$v" "$v" > package-lock.json
  printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"package-lock.json","type":"json","pointers":[["version"],["packages","","version"]]}]}\n' > .version-sync.json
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
printf 'npx t@1.0.0 init\nnpm install -g github:me/t#v1.0.0\nSee t@0.9.0 and other@3.4.5.\n' > README.md
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"package-lock.json","type":"json","pointers":[["version"],["packages","","version"]]},{"path":"README.md","type":"npm-pin","names":["t"]}]}\n' > .version-sync.json
git tag v1.0.0
git -c user.name=tests -c user.email=tests@example.com commit -q --allow-empty -m "feat: add release notes"
git -c user.name=tests -c user.email=tests@example.com commit -q --allow-empty -m "fix: tighten validation"
git add README.md
git add .version-sync.json
git commit -qm "docs: pin install examples"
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
contains_re "CHANGELOG entry added" "^## v1.0.1 - " "$(cat CHANGELOG.md)"
contains "CHANGELOG lists features" "### Features" "$(cat CHANGELOG.md)"
contains "CHANGELOG keeps hand-written notes" "first release" "$(cat CHANGELOG.md)"
contains "README npx pin updated" "npx t@1.0.1 init" "$(cat README.md)"
contains "README git pin updated" "github:me/t#v1.0.1" "$(cat README.md)"
contains "README unrelated version untouched" "other@3.4.5" "$(cat README.md)"

if command -v expect >/dev/null 2>&1; then
  release_repo "$WORK/rel-review-pause" 1.0.0
  out="$(expect <<'EOF' 2>&1
set timeout 15
log_user 0
spawn bash scripts/release.sh patch "review pause"
expect "Press Enter to create the release commit"
puts "PROMPT=ok"
send -- "\r"
expect eof
catch wait result
puts "EXIT=[lindex $result 3]"
EOF
)"; rc=$?
  check_rc "interactive release waits for review" 0 "$rc"
  contains "interactive release shows the review prompt" "PROMPT=ok" "$out"
  check "interactive release commits after review" "$(git log -1 --format=%s)" "chore(release): v1.0.1"

  release_repo "$WORK/rel-review-skip" 1.0.0
  out="$(expect <<'EOF' 2>&1
set timeout 15
log_user 1
spawn env RELEASE_REVIEW=0 bash scripts/release.sh patch "skip review"
expect eof
catch wait result
puts "EXIT=[lindex $result 3]"
EOF
)"; rc=$?
  check_rc "RELEASE_REVIEW=0 skips the pause" 0 "$rc"
  if grep -q "Press Enter to create the release commit" <<<"$out"; then
    bad "RELEASE_REVIEW=0 still prompted"
  else
    ok "RELEASE_REVIEW=0 skips the prompt"
  fi
else
  printf 'ok - interactive release review (skipped: expect not installed)\n'
fi

release_repo "$WORK/rel-scoped" 1.0.0
printf '{\n  "name": "@acme/cli",\n  "version": "1.0.0"\n}\n' > package.json
printf 'npx @acme/cli@1.0.0 init\nnpm i -g github:acme/cli#v1.0.0\n' > README.md
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"package-lock.json","type":"json","pointers":[["version"],["packages","","version"]]},{"path":"README.md","type":"npm-pin","names":["@acme/cli","acme/cli"]}]}\n' > .version-sync.json
git add package.json README.md
git add .version-sync.json
git commit -qm "docs: pin scoped install examples"
run_release patch "scoped release"
check_rc "scoped release succeeds" 0 "$rc"
contains "scoped npx pin updated" "npx @acme/cli@1.0.1 init" "$(cat README.md)"
contains "scoped GitHub shorthand pin updated" "github:acme/cli#v1.0.1" "$(cat README.md)"

# ---------------------------------------------------------------- version sync adapters
changelog_repo() { # dir
  local dir="$1"
  mkdir -p "$dir"
  cd "$dir" || exit 1
  cp -R "$ROOT/scripts" .
  git init -q -b main
  git -c user.name=tests -c user.email=tests@example.com commit -q --allow-empty -m "chore: init"
  git tag v1.0.0
}

changelog_repo "$WORK/changelog"
for subject in "feat(api): add login" "fix: handle empty config" "perf: faster lookup" "docs: update readme" "feat!: drop node 18"; do
  git -c user.name=tests -c user.email=tests@example.com commit -q --allow-empty -m "$subject"
done
out="$(bash scripts/changelog.sh v1.0.0 HEAD 1.1.0 2>&1)"; rc=$?
check_rc "changelog generates" 0 "$rc"
contains "changelog groups features" "### Features" "$out"
contains "changelog includes scope" "**api:** add login" "$out"
contains "changelog groups fixes" "### Bug Fixes" "$out"
contains "changelog groups performance" "### Performance Improvements" "$out"
contains "changelog flags breaking changes" "### ⚠ BREAKING CHANGES" "$out"
if grep -q "update readme" <<<"$out"; then bad "changelog includes docs noise"; else ok "changelog omits docs-only commits"; fi
out="$(bash scripts/changelog.sh HEAD HEAD 1.2.0 2>&1)"
contains "changelog handles an empty range" "- Release v1.2.0" "$out"

git -c user.name=tests -c user.email=tests@example.com commit -q --allow-empty -m "bad message"
out="$(bash scripts/check-commits.sh v1.0.0..HEAD 2>&1)"; rc=$?
check_rc "commit check rejects a bad subject" 1 "$rc"
contains "commit check names the bad subject" "bad message" "$out"
git reset -q --hard HEAD~1
out="$(bash scripts/check-commits.sh v1.0.0..HEAD 2>&1)"; rc=$?
check_rc "commit check accepts valid subjects" 0 "$rc"
contains "commit check reports a count" "commit(s) OK" "$out"
out="$(bash scripts/check-commits.sh definitely-not-a-ref..HEAD 2>&1)"; rc=$?
check_rc "commit check rejects an invalid range" 2 "$rc"
contains "commit check explains an invalid range" "cannot read revision range" "$out"
git -c user.name=tests -c user.email=tests@example.com commit -q --allow-empty -m "feat(api,v2): invalid scope"
out="$(bash scripts/check-commits.sh v1.0.0..HEAD 2>&1)"; rc=$?
check_rc "commit check rejects comma in scope" 1 "$rc"
git reset -q --hard HEAD~1

sync_repo() { # dir version
  local dir="$1" v="$2"
  mkdir -p "$dir"
  cd "$dir" || exit 1
  cp -R "$ROOT/scripts" .
  printf '%s\n' "$v" > VERSION
  printf 'MAIN_BRANCH=main\nALLOW_DIRECT_PUSH=true\nMERGE_STRATEGY=squash\n' > .strict-git-repo.conf
  printf '# Changelog\n\n<!-- releases -->\n' > CHANGELOG.md
  git init -q -b main
}

sync_repo "$WORK/sync-poly" 1.0.0
printf '{"name":"acme","version":"1.0.0"}\n' > package.json
printf '[project]\nname = "acme"\nversion = "1.0.0"\n' > pyproject.toml
printf '<project>\n  <groupId>com.acme</groupId>\n  <version>1.0.0</version>\n</project>\n' > pom.xml
printf 'name: acme\nversion: 1.0.0+7\n' > pubspec.yaml
printf 'apiVersion: v2\nname: acme\nversion: 1.0.0\n' > Chart.yaml
printf '[metadata]\nname = acme\nversion = 1.0.0\n' > setup.cfg
printf 'version = "1.0.0"\ngroup = "com.acme"\n' > build.gradle
printf 'npx acme@1.0.0 init\nnpm i -g github:me/acme#v1.0.0\nother@3.4.5\n' > README.md
cat > .version-sync.json <<'EOF'
{"files":[
  {"path":"VERSION","type":"plain"},
  {"path":"package.json","type":"json"},
  {"path":"pyproject.toml","type":"toml"},
  {"path":"pom.xml","type":"xml","depth":1},
  {"path":"pubspec.yaml","type":"yaml"},
  {"path":"Chart.yaml","type":"yaml"},
  {"path":"setup.cfg","type":"ini"},
  {"path":"build.gradle","type":"gradle"},
  {"path":"README.md","type":"npm-pin","names":["acme"]}
]}
EOF
git add -A
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: init polyglot"
out="$(bash scripts/sync-version.sh --check 2.0.0 2>&1)"; rc=$?
check_rc "sync check reports drift" 1 "$rc"
contains "sync check names a file" "drift: package.json" "$out"
out="$(bash scripts/sync-version.sh --write 2.0.0 2>&1)"; rc=$?
check_rc "sync write succeeds" 0 "$rc"
check "sync json" "$(node -p 'require("./package.json").version')" 2.0.0
contains "sync toml" 'version = "2.0.0"' "$(cat pyproject.toml)"
contains "sync xml keeps depth" "<version>2.0.0</version>" "$(cat pom.xml)"
contains "sync yaml keeps build suffix" "version: 2.0.0+7" "$(cat pubspec.yaml)"
contains "sync helm chart" $'name: acme\nversion: 2.0.0' "$(cat Chart.yaml)"
contains "sync ini" "version = 2.0.0" "$(cat setup.cfg)"
contains "sync gradle" 'version = "2.0.0"' "$(cat build.gradle)"
contains "sync npm pin" "npx acme@2.0.0 init" "$(cat README.md)"
contains "sync leaves unrelated versions" "other@3.4.5" "$(cat README.md)"
out="$(bash scripts/sync-version.sh --check 2.0.0 2>&1)"; rc=$?
check_rc "sync is idempotent" 0 "$rc"

sync_repo "$WORK/sync-authoritative" 1.0.0
printf '{\n  "name": "t",\n  "version": "1.0.0"\n}\n' > package.json
printf '{"files":[{"path":"VERSION","type":"plain"}]}\n' > .version-sync.json
git add -A
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: manifest omits package.json"
bash scripts/sync-version.sh --write 2.0.0 >/dev/null
check "manifest is authoritative for VERSION" "$(tr -d '[:space:]' < VERSION)" 2.0.0
check "undeclared files are untouched" "$(node -p 'require("./package.json").version')" 1.0.0

sync_repo "$WORK/sync-missing" 1.0.0
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"}]}\n' > .version-sync.json
git add -A
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: declare a missing file"
out="$(bash scripts/sync-version.sh --check 2.0.0 2>&1)"; rc=$?
check_rc "missing declared file fails check" 1 "$rc"
contains "missing declared file explains the fix" "package.json is missing" "$out"
out="$(bash scripts/sync-version.sh --write 2.0.0 2>&1)"; rc=$?
check_rc "missing declared file fails write" 1 "$rc"
check "missing declared file leaves VERSION intact" "$(tr -d '[:space:]' < VERSION)" 1.0.0

sync_repo "$WORK/sync-duplicate" 1.0.0
printf '{"name":"t","version":"1.0.0"}\n' > package.json
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"package.json","type":"json"}]}\n' > .version-sync.json
git add -A
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: duplicate manifest entry"
out="$(bash scripts/sync-version.sh --check 2.0.0 2>&1)"; rc=$?
check_rc "duplicate manifest path fails" 1 "$rc"
contains "duplicate manifest path explains the fix" "duplicate manifest path: package.json" "$out"
check "duplicate manifest path leaves VERSION intact" "$(tr -d '[:space:]' < VERSION)" 1.0.0

sync_repo "$WORK/sync-null-entry" 1.0.0
printf '{"files":[null,{"path":"VERSION","type":"plain"}]}\n' > .version-sync.json
out="$(bash scripts/sync-version.sh --check 2.0.0 2>&1)"; rc=$?
check_rc "null manifest entry fails cleanly" 1 "$rc"
contains "null manifest entry reports the bad entry" "invalid manifest entry: null" "$out"
check "null manifest entry leaves VERSION intact" "$(tr -d '[:space:]' < VERSION)" 1.0.0

sync_repo "$WORK/sync-marker" 1.0.0
printf 'Install v1.0.0 <!-- x-sync-version -->\nOther 9.9.9 untouched\n<!-- x-sync-version-start -->\nimage: app:1.0.0\n<!-- x-sync-version-end -->\n' > docs.md
cat > .version-sync.json <<'EOF'
{"files":[
  {"path":"VERSION","type":"plain"},
  {"path":"docs.md","type":"marker"}
]}
EOF
git add -A
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: add marker docs"
bash scripts/sync-version.sh --write 1.1.0 >/dev/null
contains "marker updates inline version" "Install v1.1.0" "$(cat docs.md)"
contains "marker updates block version" "image: app:1.1.0" "$(cat docs.md)"
contains "marker keeps the annotation" "x-sync-version" "$(cat docs.md)"
bash scripts/sync-version.sh --write 1.2.0 >/dev/null
contains "marker re-runs on later releases" "Install v1.2.0" "$(cat docs.md)"
contains "marker still updates blocks later" "image: app:1.2.0" "$(cat docs.md)"
contains "marker leaves unannotated versions" "Other 9.9.9 untouched" "$(cat docs.md)"
printf 'no marker here 1.0.0\n' > docs.md
out="$(bash scripts/sync-version.sh --write 1.3.0 2>&1)"; rc=$?
check_rc "marker without annotation is rejected" 1 "$rc"
contains "marker rejection explains the fix" "x-sync-version" "$out"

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
printf '{\n  "name": "t"\n}\n' > package.json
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

release_repo "$WORK/rel-syncfail" 1.0.0
printf '{\n  "name": "t",\n  "version": "1.0.0",\n  "broken": true,\n}\n' > package.json
git add -A
git commit -qm "chore: break package.json"
run_release patch
check_rc "release fails when version sync fails" 1 "$rc"
contains "sync failure names the file" "package.json" "$out"
check "sync failure leaves VERSION intact" "$(repo_version)" 1.0.0
check "sync failure leaves no tag" "$(git tag -l)" ""
check "sync failure leaves tree clean" "$(git status --porcelain)" ""

release_repo "$WORK/rel-missing-manifest" 1.0.0
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"missing.json","type":"json"}]}\n' > .version-sync.json
git add .version-sync.json
git commit -qm "chore: declare a missing version file"
run_release patch
check_rc "release fails when a declared file is missing" 1 "$rc"
contains "release names the missing declared file" "missing.json is missing" "$out"
check "missing declared file leaves release VERSION intact" "$(repo_version)" 1.0.0
check "missing declared file leaves no tag" "$(git tag -l)" ""
check "missing declared file leaves tree clean" "$(git status --porcelain)" ""

release_repo "$WORK/rel-duplicate-manifest" 1.0.0
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"package.json","type":"json"}]}\n' > .version-sync.json
git add .version-sync.json
git commit -qm "chore: duplicate a manifest entry"
run_release patch
check_rc "release rejects a duplicate manifest path" 1 "$rc"
contains "release explains the duplicate path" "duplicate manifest path: package.json" "$out"
check "duplicate manifest release remains on VERSION" "$(repo_version)" 1.0.0
check "duplicate manifest release creates no tag" "$(git tag -l)" ""
check "duplicate manifest release leaves tree clean" "$(git status --porcelain)" ""

release_repo "$WORK/rel-changelog-manifest" 1.0.0
cat > CHANGELOG.md <<'EOF'
# Changelog

Current v1.0.0 <!-- x-sync-version -->

<!-- releases -->
EOF
printf '{"files":[{"path":"VERSION","type":"plain"},{"path":"package.json","type":"json"},{"path":"CHANGELOG.md","type":"marker"}]}\n' > .version-sync.json
git add CHANGELOG.md .version-sync.json
git commit -qm "docs: declare the changelog version marker"
run_release patch "changelog manifest release"
check_rc "release deduplicates a declared CHANGELOG" 0 "$rc"
contains "declared CHANGELOG marker is updated" "Current v1.0.1" "$(cat CHANGELOG.md)"
contains "declared CHANGELOG gets the release entry" "## v1.0.1" "$(cat CHANGELOG.md)"
check "declared CHANGELOG release leaves tree clean" "$(git status --porcelain)" ""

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

release_repo "$WORK/rel-custom-main" 1.0.0 remote
git branch -m master
sed -i.bak 's/^MAIN_BRANCH=main$/MAIN_BRANCH=master/' .strict-git-repo.conf
rm -f .strict-git-repo.conf.bak
git add .strict-git-repo.conf
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: configure master release branch"
git push -q origin master
git remote set-head origin master
run_release patch "master release"
check_rc "release honors configured master branch" 0 "$rc"
check "release returns to configured master" "$(git branch --show-current)" master
check "master release tag points at master" "$(git rev-parse v1.0.1^{commit})" "$(git rev-parse master)"

release_repo "$WORK/rel-pr-only" 1.0.0 remote
printf 'MAIN_BRANCH=main\nALLOW_DIRECT_PUSH=false\nMERGE_STRATEGY=squash\n' > .strict-git-repo.conf
git add .strict-git-repo.conf
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: require release pull requests"
git push -q origin main
run_release patch "PR only"
check_rc "PR-only policy creates release branch" 0 "$rc"
check "PR-only release does not tag early" "$(git tag -l)" ""
check "PR-only release leaves local release branch" "$(git branch --show-current)" release/v1.0.1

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

worktree_repo="$WORK/worktree-repo"
hooks_repo "$worktree_repo"
printf 'source\n' > app.js
git add -A
git -c user.name=tests -c user.email=tests@example.com commit -qm "chore: add hooks"
git worktree add -q "$WORK/worktree-linked" -b linked
cd "$WORK/worktree-linked" || exit 1
out="$(bash scripts/setup-hooks.sh 2>&1)"; rc=$?
check_rc "setup-hooks works in a linked worktree" 0 "$rc"
common_dir="$(cd "$(git rev-parse --git-common-dir)" && pwd -P)"
if [[ -L "$common_dir/hooks/pre-commit" ]]; then ok "linked worktree installs hooks"; else bad "linked worktree hooks missing"; fi
if [[ "$(readlink "$common_dir/hooks/pre-commit")" == "$(pwd -P)/.githooks/pre-commit" ]]; then
  ok "linked worktree hook uses the worktree source"
else
  bad "linked worktree hook has the wrong target"
fi

# ---------------------------------------------------------------- scaffolder
proj="$WORK/proj"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$proj" 2>&1)"; rc=$?
check_rc "scaffold init succeeds" 0 "$rc"
cd "$proj" || exit 1
check "scaffold branch is main" "$(git rev-parse --abbrev-ref HEAD)" main
check "scaffold has one commit" "$(git rev-list --count HEAD)" 1
check "scaffold initial commit subject" "$(git log -1 --format=%s)" "chore: initialize project"
check "scaffold has no tag" "$(git tag -l)" ""
check "scaffold VERSION" "$(repo_version)" 0.0.0
check "scaffold workflow default" "$(sed -n 's/^WORKFLOW=//p' .strict-git-repo.conf)" trunk
check "scaffold main-branch policy" "$(sed -n 's/^MAIN_BRANCH=//p' .strict-git-repo.conf)" main
check "scaffold direct-push default" "$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' .strict-git-repo.conf)" true
contains "scaffold rules name the workflow" "Trunk-Based + Release Tags" "$(cat GIT_RULES.md)"
for f in .gitignore .gitattributes AGENTS.md CHANGELOG.md GIT_RULES.md .strict-git-repo.conf \
  .github/workflows/guard.yml scripts/release.sh scripts/setup-hooks.sh scripts/version.sh \
  .githooks/commit-msg .githooks/pre-commit .githooks/pre-push; do
  if [[ -f "$f" ]]; then ok "scaffold has $f"; else bad "scaffold missing $f"; fi
done
if [[ ! -f package.json ]]; then ok "scaffold has no package.json"; else bad "unexpected package.json"; fi
if [[ ! -f README.md ]]; then ok "scaffold does not generate README.md"; else bad "scaffold generated README.md"; fi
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

empty_clone="$WORK/empty-clone"
mkdir -p "$empty_clone"
git -C "$empty_clone" init -q -b master
git -C "$empty_clone" remote add origin https://example.invalid/empty-clone.git
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$empty_clone" 2>&1)"; rc=$?
check_rc "scaffold init accepts an empty Git clone" 0 "$rc"
check "empty clone branch preserves its unborn branch" "$(git -C "$empty_clone" rev-parse --abbrev-ref HEAD)" master
check "empty clone remote is preserved" "$(git -C "$empty_clone" remote get-url origin)" https://example.invalid/empty-clone.git
check "empty clone gets initial commit" "$(git -C "$empty_clone" rev-list --count HEAD)" 1

existing_project="$WORK/existing-project"
mkdir -p "$existing_project"
printf '# Existing App\n' > "$existing_project/README.md"
printf 'node_modules/\n' > "$existing_project/.gitignore"
printf '{"name":"existing-app","version":"2.4.1"}\n' > "$existing_project/package.json"
printf 'keep this source\n' > "$existing_project/app.js"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$existing_project" 2>&1)"; rc=$?
check_rc "scaffold initializes a non-Git project" 0 "$rc"
check "existing project files preserved" "$(cat "$existing_project/app.js")" "keep this source"
check "existing README preserved" "$(cat "$existing_project/README.md")" "# Existing App"
check "existing gitignore preserved" "$(cat "$existing_project/.gitignore")" "node_modules/"
check "existing project version reused" "$(tr -d '[:space:]' < "$existing_project/VERSION")" 2.4.1
check "existing project gets first commit" "$(git -C "$existing_project" log -1 --format=%s)" "chore: initialize project"
check "existing project first commit contains source" "$(git -C "$existing_project" show HEAD:app.js)" "keep this source"

node_project="$WORK/node-project-without-ignore"
mkdir -p "$node_project/node_modules/pkg"
printf '{"name":"node-app","version":"1.0.0"}\n' > "$node_project/package.json"
printf 'module.exports = 1;\n' > "$node_project/node_modules/pkg/index.js"
printf 'keep this node source\n' > "$node_project/app.js"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$node_project" --quick 2>&1)"; rc=$?
check_rc "scaffold initializes a non-Git Node project without .gitignore" 0 "$rc"
if git -C "$node_project" ls-files --error-unmatch node_modules/pkg/index.js >/dev/null 2>&1; then
  bad "scaffold committed node_modules"
else
  ok "scaffold leaves node_modules untracked"
fi
check "scaffold .gitignore ignores node_modules" "$(grep -F 'node_modules/' "$node_project/.gitignore")" "node_modules/"

legacy_lock="$WORK/legacy-lock"
mkdir -p "$legacy_lock"
printf '{"name":"legacy","version":"1.0.0","lockfileVersion":1}\n' > "$legacy_lock/package.json"
printf '{"name":"legacy","version":"1.0.0","lockfileVersion":1}\n' > "$legacy_lock/package-lock.json"
printf 'legacy source\n' > "$legacy_lock/app.js"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$legacy_lock" --quick 2>&1)"; rc=$?
check_rc "scaffold accepts a legacy npm lockfile" 0 "$rc"
out="$(cd "$legacy_lock" && bash scripts/sync-version.sh --write 1.0.1 2>&1)"; rc=$?
check_rc "legacy npm lockfile syncs" 0 "$rc"
check "legacy npm lockfile root version synced" "$(cd "$legacy_lock" && node -p 'require("./package-lock.json").version')" 1.0.1
if grep -q '"packages"' "$legacy_lock/.version-sync.json"; then
  bad "legacy npm lockfile manifest declares packages pointer"
else
  ok "legacy npm lockfile manifest omits packages pointer"
fi

versioned_repo="$WORK/versioned-repo"
mkdir -p "$versioned_repo"
git -C "$versioned_repo" init -q -b master
printf 'release source\n' > "$versioned_repo/app.js"
git -C "$versioned_repo" add app.js
git -C "$versioned_repo" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add app"
git -C "$versioned_repo" tag -a v1.8.0 -m v1.8.0
git -C "$versioned_repo" remote add origin https://example.invalid/versioned.git
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$versioned_repo" 2>&1)"; rc=$?
check_rc "scaffold configures an existing Git repository" 0 "$rc"
check "existing master branch is preserved" "$(git -C "$versioned_repo" branch --show-current)" master
check "existing history preserved" "$(git -C "$versioned_repo" rev-list --count HEAD)" 2
check "existing repository gets config commit" "$(git -C "$versioned_repo" log -1 --format=%s)" "chore: configure strict-git-repo"
check "existing tag is preserved" "$(git -C "$versioned_repo" tag -l)" v1.8.0
check "existing remote is preserved" "$(git -C "$versioned_repo" remote get-url origin)" https://example.invalid/versioned.git
check "tag version becomes baseline" "$(tr -d '[:space:]' < "$versioned_repo/VERSION")" 1.8.0
check "existing app source remains unchanged" "$(git -C "$versioned_repo" show HEAD:app.js)" "release source"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$versioned_repo" 2>&1)"; rc=$?
check_rc "re-running init succeeds" 0 "$rc"
check "re-running init creates no duplicate commit" "$(git -C "$versioned_repo" rev-list --count HEAD)" 2
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$versioned_repo" --pull-request-only --merge-strategy rebase 2>&1)"; rc=$?
check_rc "re-running init updates selected policy" 0 "$rc"
check "policy update creates one commit" "$(git -C "$versioned_repo" log -1 --format=%s)" "chore: configure strict-git-repo"
check "policy update records direct-push setting" "$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' "$versioned_repo/.strict-git-repo.conf")" false
check "policy update records merge strategy" "$(sed -n 's/^MERGE_STRATEGY=//p' "$versioned_repo/.strict-git-repo.conf")" rebase
check "policy override becomes custom workflow" "$(sed -n 's/^WORKFLOW=//p' "$versioned_repo/.strict-git-repo.conf")" custom
if git -C "$versioned_repo" commit --allow-empty -m "feat: forbidden direct commit" >/dev/null 2>&1; then
  bad "PR-only policy rejects direct commit"
else
  ok "PR-only policy rejects direct commit"
fi
check "rejected direct commit leaves history unchanged" "$(git -C "$versioned_repo" log -1 --format=%s)" "chore: configure strict-git-repo"
check "policy update renders merge strategy" "$(grep -F 'Pull requests use the `rebase` merge strategy' "$versioned_repo/GIT_RULES.md")" '- Pull requests use the `rebase` merge strategy when applicable.'

branch_selection="$WORK/branch-selection"
mkdir -p "$branch_selection"
git -C "$branch_selection" init -q -b main
printf 'main history\n' > "$branch_selection/main.txt"
git -C "$branch_selection" add main.txt
git -C "$branch_selection" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add main branch"
git -C "$branch_selection" checkout -qb release/production
printf 'release history\n' > "$branch_selection/release.txt"
git -C "$branch_selection" add release.txt
git -C "$branch_selection" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add release branch"
git -C "$branch_selection" checkout -q main
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$branch_selection" --branch release/production --version 3.2.1 --merge-strategy merge 2>&1)"; rc=$?
check_rc "explicit existing release branch is selected" 0 "$rc"
check "selected branch is not renamed" "$(git -C "$branch_selection" branch --show-current)" release/production
check "selected branch policy is recorded" "$(sed -n 's/^MAIN_BRANCH=//p' "$branch_selection/.strict-git-repo.conf")" release/production
check "explicit version baseline is recorded" "$(tr -d '[:space:]' < "$branch_selection/VERSION")" 3.2.1

missing_branch="$WORK/missing-branch"
mkdir -p "$missing_branch"
git -C "$missing_branch" init -q -b main
printf 'tracked\n' > "$missing_branch/app.js"
git -C "$missing_branch" add app.js
git -C "$missing_branch" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add app"
missing_head="$(git -C "$missing_branch" rev-parse HEAD)"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$missing_branch" --branch haha --version 1.0.0 2>&1)"; rc=$?
check_rc "missing branch without creation is rejected" 1 "$rc"
contains "missing branch rejection is explicit" "does not exist" "$out"
check "missing branch rejection preserves history" "$(git -C "$missing_branch" rev-parse HEAD)" "$missing_head"
if ! git -C "$missing_branch" show-ref --verify --quiet refs/heads/haha; then ok "missing branch rejection creates no branch"; else bad "rejected branch was created"; fi

out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$missing_branch" --branch haha --create-branch --version 1.0.0 2>&1)"; rc=$?
check_rc "missing branch can be created explicitly" 0 "$rc"
check "created release branch is selected" "$(git -C "$missing_branch" branch --show-current)" haha
check "created release branch starts at previous HEAD" "$(git -C "$missing_branch" rev-parse HEAD^)" "$missing_head"
check "created release branch is recorded" "$(sed -n 's/^MAIN_BRANCH=//p' "$missing_branch/.strict-git-repo.conf")" haha

github_flow="$WORK/github-flow"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$github_flow" --workflow github-flow 2>&1)"; rc=$?
check_rc "GitHub Flow workflow initializes" 0 "$rc"
check "GitHub Flow workflow is recorded" "$(sed -n 's/^WORKFLOW=//p' "$github_flow/.strict-git-repo.conf")" github-flow
check "GitHub Flow disables direct push" "$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' "$github_flow/.strict-git-repo.conf")" false
contains "GitHub Flow rules name the workflow" "GitHub Flow + Release Tags" "$(cat "$github_flow/GIT_RULES.md")"
if git -C "$github_flow" commit --allow-empty -m "feat: forbidden direct commit" >/dev/null 2>&1; then
  bad "GitHub Flow rejects direct commit"
else
  ok "GitHub Flow rejects direct commit"
fi

custom_flow="$WORK/custom-flow"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$custom_flow" --workflow custom --allow-direct-push --merge-strategy rebase 2>&1)"; rc=$?
check_rc "Custom workflow initializes" 0 "$rc"
check "Custom workflow is recorded" "$(sed -n 's/^WORKFLOW=//p' "$custom_flow/.strict-git-repo.conf")" custom
check "Custom workflow keeps merge strategy" "$(sed -n 's/^MERGE_STRATEGY=//p' "$custom_flow/.strict-git-repo.conf")" rebase
contains "Custom rules name the workflow" "Custom" "$(cat "$custom_flow/GIT_RULES.md")"

override_flow="$WORK/override-flow"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$override_flow" --workflow github-flow --allow-direct-push 2>&1)"; rc=$?
check_rc "preset override initializes" 0 "$rc"
check "preset override becomes custom" "$(sed -n 's/^WORKFLOW=//p' "$override_flow/.strict-git-repo.conf")" custom
check "preset override keeps explicit push policy" "$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' "$override_flow/.strict-git-repo.conf")" true
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$override_flow" 2>&1)"; rc=$?
check_rc "re-running Custom keeps its workflow" 0 "$rc"
check "re-run preserves Custom workflow" "$(sed -n 's/^WORKFLOW=//p' "$override_flow/.strict-git-repo.conf")" custom
check "re-run preserves Custom push policy" "$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' "$override_flow/.strict-git-repo.conf")" true

interactive_flow="$WORK/interactive-flow"
mkdir -p "$interactive_flow"
if command -v expect >/dev/null 2>&1; then
  out="$(expect <<EOF 2>&1
set timeout 15
log_user 0
spawn node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$interactive_flow"
expect "Choose a development workflow"
after 100
send -- "\\033\\[B"
after 100
send -- "\\r"
expect "Customize this workflow?"
send -- "n"
after 100
send -- "\\r"
expect "Submit"
after 100
send -- "\\r"
expect eof
catch wait result
puts "EXIT=[lindex \$result 3]"
EOF
)"; rc=$?
  check_rc "interactive selector accepts arrow keys" 0 "$rc"
  contains "interactive selector exits cleanly" "EXIT=0" "$out"
  check "interactive selector chooses GitHub Flow" "$(sed -n 's/^WORKFLOW=//p' "$interactive_flow/.strict-git-repo.conf")" github-flow
else
  printf 'ok - interactive selector (skipped: expect not installed)\n'
fi

customize_flow="$WORK/customize-flow"
mkdir -p "$customize_flow"
if command -v expect >/dev/null 2>&1; then
  out="$(expect <<EOF 2>&1
set timeout 20
log_user 0
spawn node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$customize_flow"
expect "Choose a development workflow"
after 100
send -- "\\r"
expect "Customize this workflow?"
after 100
send -- "\\033\\[B"
after 100
send -- "\\r"
expect "Release main branch"
after 100
send -- "\\r"
expect "Initial version baseline"
after 100
send -- "\\r"
expect "Allow direct pushes"
after 100
send -- "\\r"
expect "PR merge strategy"
after 100
send -- "\\r"
expect "Submit"
after 100
send -- "\\r"
expect eof
catch wait result
puts "EXIT=[lindex \$result 3]"
EOF
)"; rc=$?
  check_rc "interactive customize flow completes" 0 "$rc"
  contains "interactive customize exits cleanly" "EXIT=0" "$out"
  check "interactive customize creates config" "$(sed -n 's/^MAIN_BRANCH=//p' "$customize_flow/.strict-git-repo.conf")" main
  if ! grep -q "unsettled top-level await" <<<"$out"; then ok "interactive customize resumes text input"; else bad "interactive customize left readline unsettled"; fi
else
  printf 'ok - interactive customize flow (skipped: expect not installed)\n'
fi

if command -v expect >/dev/null 2>&1; then
  version_retry="$WORK/version-retry"
  mkdir -p "$version_retry"
  git -C "$version_retry" init -q -b main
  printf '0.0.0\n' > "$version_retry/VERSION"
  printf '{"name":"t","version":"0.0.0"}\n' > "$version_retry/package.json"
  git -C "$version_retry" add -A
  git -C "$version_retry" -c user.name=tests -c user.email=tests@example.com commit -qm "chore: init"
  out="$(expect <<EOF 2>&1
set timeout 20
log_user 0
spawn node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$version_retry" --customize --workflow trunk
expect "Release main branch"
send -- "\r"
expect "Initial version baseline"
send -- "1.3.5\r"
expect "does not match project version 0.0.0"
send -- "\\025"
send -- "0.0.0\r"
expect "Allow direct pushes"
send -- "\r"
expect "PR merge strategy"
send -- "\r"
expect "Submit"
send -- "\r"
expect eof
catch wait result
puts "EXIT=[lindex \$result 3]"
EOF
)"; rc=$?
  check_rc "interactive version mismatch can be corrected" 0 "$rc"
  contains "interactive version correction exits cleanly" "EXIT=0" "$out"
  check "interactive version correction keeps the chosen version" "$(tr -d '[:space:]' < "$version_retry/VERSION")" 0.0.0
  check "interactive version correction creates config commit" "$(git -C "$version_retry" log -1 --format=%s)" "chore: configure strict-git-repo"
else
  printf 'ok - interactive version correction (skipped: expect not installed)\n'
fi

if command -v expect >/dev/null 2>&1; then
  retry_dir="$WORK/retry-failure"
  node_bin="$(command -v node)"
  out="$(expect <<EOF 2>&1
set timeout 20
log_user 0
spawn env PATH=/nonexistent "$node_bin" "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$retry_dir" --workflow trunk
expect "Submit"
send -- "\r"
expect "git is not installed"
expect "Fix the issue above and retry initialization?"
send -- "y"
expect "git is not installed"
expect "Fix the issue above and retry initialization?"
send -- "n"
expect eof
catch wait result
puts "EXIT=[lindex \$result 3]"
EOF
)"; rc=$?
  check_rc "interactive init failure can retry or cancel" 0 "$rc"
  contains "interactive init failure exits cleanly on cancel" "EXIT=0" "$out"
  if [[ ! -e "$retry_dir/.git" && ! -e "$retry_dir/VERSION" ]]; then
    ok "interactive init failure writes nothing"
  else
    bad "interactive init failure wrote files"
  fi
else
  printf 'ok - interactive init failure retry (skipped: expect not installed)\n'
fi

if command -v expect >/dev/null 2>&1; then
  review_edit="$WORK/review-edit"
  mkdir -p "$review_edit"
  out="$(expect <<EOF 2>&1
set timeout 20
log_user 0
spawn node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$review_edit" --workflow trunk
expect "Submit"
send -- "\\033\\[A"
send -- "\\033\\[A"
send -- "\\033\\[A"
send -- "\r"
expect "Initial version baseline"
send -- "1.2.3\r"
expect "Submit"
send -- "\r"
expect eof
catch wait result
puts "EXIT=[lindex \$result 3]"
EOF
)"; rc=$?
  check_rc "review settings can be edited before init" 0 "$rc"
  contains "review settings edit exits cleanly" "EXIT=0" "$out"
  check "review settings edit applies VERSION" "$(tr -d '[:space:]' < "$review_edit/VERSION")" 1.2.3
  check "review settings edit creates config commit" "$(git -C "$review_edit" log -1 --format=%s)" "chore: initialize project"
else
  printf 'ok - review settings edit (skipped: expect not installed)\n'
fi

if command -v expect >/dev/null 2>&1; then
  pretty_flow="$WORK/pretty-flow"
  mkdir -p "$pretty_flow"
  out="$(expect <<EOF 2>&1
set timeout 15
log_user 1
spawn env -u NO_COLOR TERM=xterm-256color node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$pretty_flow"
expect "Choose a development workflow"
after 100
send -- "\\r"
expect "Customize this workflow?"
after 100
send -- "n"
after 100
send -- "\\r"
expect "Submit"
after 100
send -- "\\r"
expect eof
catch wait result
puts "EXIT=[lindex \$result 3]"
exit
EOF
)"; rc=$?
  check_rc "styled wizard completes" 0 "$rc"
  contains_re "styled wizard renders color" $'\x1b\\[36m' "$out"
  contains "styled wizard renders tree guide" "Choose a development workflow" "$out"
  contains "styled wizard renders completion" "Repository configured" "$out"
else
  printf 'ok - styled wizard (skipped: expect not installed)\n'
fi

unknown_baseline="$WORK/unknown-baseline"
mkdir -p "$unknown_baseline"
git -C "$unknown_baseline" init -q -b main
printf 'tracked\n' > "$unknown_baseline/app.js"
git -C "$unknown_baseline" add app.js
git -C "$unknown_baseline" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add app"
baseline_head="$(git -C "$unknown_baseline" rev-parse HEAD)"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$unknown_baseline" 2>&1)"; rc=$?
check_rc "unknown version baseline is rejected" 1 "$rc"
contains "baseline rejection is explicit" "cannot determine a version baseline" "$out"
check "unknown baseline leaves history unchanged" "$(git -C "$unknown_baseline" rev-parse HEAD)" "$baseline_head"
if [[ ! -e "$unknown_baseline/VERSION" ]]; then ok "unknown baseline writes no VERSION"; else bad "unknown baseline wrote VERSION"; fi

force_upgrade="$WORK/force-upgrade"
mkdir -p "$force_upgrade"
printf 'app source\n' > "$force_upgrade/app.js"
node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$force_upgrade" --version 1.0.0 --quick >/dev/null 2>&1
printf 'stale local rules\n' > "$force_upgrade/GIT_RULES.md"
printf 'my changelog notes\n' > "$force_upgrade/CHANGELOG.md"
printf 'custom agent rules\n' > "$force_upgrade/AGENTS.md"
printf '{"files":[{"path":"VERSION","type":"plain"}],"custom":true}\n' > "$force_upgrade/.version-sync.json"
git -C "$force_upgrade" add -A
git -C "$force_upgrade" -c user.name=tests -c user.email=tests@example.com commit -qm "chore: customize rules"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$force_upgrade" 2>&1)"; rc=$?
check_rc "differing rule files are still rejected by default" 1 "$rc"
contains "conflict suggests --force" "--force" "$out"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$force_upgrade" --force 2>&1)"; rc=$?
check_rc "--force upgrades generated rule files" 0 "$rc"
contains "force rewrites GIT_RULES" "Trunk-Based + Release Tags" "$(cat "$force_upgrade/GIT_RULES.md")"
contains "force preserves CHANGELOG" "my changelog notes" "$(cat "$force_upgrade/CHANGELOG.md")"
contains "force preserves AGENTS.md" "custom agent rules" "$(cat "$force_upgrade/AGENTS.md")"
contains "force preserves version manifest" '"custom":true' "$(cat "$force_upgrade/.version-sync.json")"

user_version="$WORK/user-version"
mkdir -p "$user_version"
git -C "$user_version" init -q -b main
printf 'source\n' > "$user_version/app.js"
printf '2.0.0\n' > "$user_version/VERSION"
git -C "$user_version" add -A
git -C "$user_version" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add versioned app"
printf '2.0.1\n' > "$user_version/VERSION"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$user_version" --version 2.0.1 2>&1)"; rc=$?
check_rc "init does not commit a manual VERSION change" 1 "$rc"
contains "manual VERSION rejection explains clean tree" "commit or stash" "$out"
check "manual VERSION remains local" "$(tr -d '[:space:]' < "$user_version/VERSION")" 2.0.1

conflicting_repo="$WORK/conflicting-repo"
mkdir -p "$conflicting_repo"
git -C "$conflicting_repo" init -q -b main
printf 'tracked\n' > "$conflicting_repo/app.js"
git -C "$conflicting_repo" add app.js
git -C "$conflicting_repo" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add app"
mkdir -p "$conflicting_repo/scripts"
printf 'user-owned release script\n' > "$conflicting_repo/scripts/release.sh"
git -C "$conflicting_repo" add scripts/release.sh
git -C "$conflicting_repo" -c user.name=tests -c user.email=tests@example.com commit -qm "chore: add local release script"
conflict_head="$(git -C "$conflicting_repo" rev-parse HEAD)"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$conflicting_repo" --version 1.0.0 2>&1)"; rc=$?
check_rc "conflicting governance file is rejected" 1 "$rc"
contains "conflict lists release script" "scripts/release.sh" "$out"
check "conflict leaves history unchanged" "$(git -C "$conflicting_repo" rev-parse HEAD)" "$conflict_head"
if [[ ! -e "$conflicting_repo/VERSION" ]]; then ok "conflict writes no VERSION"; else bad "conflict wrote VERSION"; fi

dirty_repo="$WORK/dirty-repo"
mkdir -p "$dirty_repo"
git -C "$dirty_repo" init -q -b main
printf 'tracked\n' > "$dirty_repo/app.js"
git -C "$dirty_repo" add app.js
git -C "$dirty_repo" -c user.name=tests -c user.email=tests@example.com commit -qm "feat: add app"
printf 'uncommitted\n' >> "$dirty_repo/app.js"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$dirty_repo" 2>&1)"; rc=$?
check_rc "dirty Git repository is rejected" 1 "$rc"
contains "dirty repository rejection explains next step" "commit or stash" "$out"
check "dirty source remains unchanged" "$(cat "$dirty_repo/app.js")" $'tracked\nuncommitted'

run_release patch "first"
check_rc "release works in a scaffolded repo" 0 "$rc"
check "scaffolded release VERSION" "$(repo_version)" 0.0.1
contains_re "scaffolded CHANGELOG entry" "^## v0.0.1 - " "$(cat CHANGELOG.md)"

dry_new="$WORK/dry-new"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$dry_new" --dry-run 2>&1)"; rc=$?
check_rc "dry run on a new directory succeeds" 0 "$rc"
contains "dry run lists planned files" ".githooks/pre-commit" "$out"
if [[ ! -e "$dry_new" ]]; then ok "dry run writes nothing"; else bad "dry run created the directory"; fi

dry_repo="$WORK/dry-repo"
node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$dry_repo" --quick >/dev/null 2>&1
dry_head="$(git -C "$dry_repo" rev-parse HEAD)"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$dry_repo" --dry-run 2>&1)"; rc=$?
check_rc "dry run on a configured repo succeeds" 0 "$rc"
contains "dry run reports unchanged files" "unchanged" "$out"
contains "dry run lists existing rules" "GIT_RULES.md" "$out"
check "dry run creates no commit" "$(git -C "$dry_repo" rev-parse HEAD)" "$dry_head"

printf 'stale rules\n' > "$dry_repo/GIT_RULES.md"
git -C "$dry_repo" add -A
git -C "$dry_repo" -c user.name=tests -c user.email=tests@example.com commit -qm "chore: stale rules"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$dry_repo" --dry-run 2>&1)"; rc=$?
check_rc "dry run reports conflicts" 1 "$rc"
contains "dry run lists the conflicting file" "GIT_RULES.md" "$out"
contains "dry run explains the conflict" "conflict" "$out"
check "dry run leaves conflicting content intact" "$(cat "$dry_repo/GIT_RULES.md")" "stale rules"

bare_dir="$WORK/bare-invocation"
mkdir -p "$bare_dir"
out="$(cd "$bare_dir" && node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" 2>&1)"; rc=$?
check_rc "no arguments prints help" 0 "$rc"
contains "help shows the init usage" "strict-git-repo init [dir] [options]" "$out"
if [[ ! -e "$bare_dir/.git" && ! -e "$bare_dir/VERSION" ]]; then ok "no arguments writes nothing"; else bad "no arguments wrote files"; fi

unknown_dir="$WORK/unknown-command"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" frobnicate "$unknown_dir" 2>&1)"; rc=$?
check_rc "unknown command is rejected" 1 "$rc"
contains "unknown command suggests init" "strict-git-repo init" "$out"
if [[ ! -e "$unknown_dir" ]]; then ok "unknown command writes nothing"; else bad "unknown command created a directory"; fi

init_dir="$WORK/init-command"
out="$(node "$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" init "$init_dir" --quick 2>&1)"; rc=$?
check_rc "init command initializes a directory" 0 "$rc"
check "init command creates a commit" "$(git -C "$init_dir" log -1 --format=%s)" "chore: initialize project"

# ---------------------------------------------------------------- root vs templates
cd "$ROOT" || exit 1
for f in .gitattributes .githooks/commit-msg .githooks/pre-commit .githooks/pre-push \
  .github/workflows/guard.yml AGENTS.md GIT_RULES.md scripts/changelog.sh scripts/check-commits.sh \
  scripts/release.sh scripts/setup-hooks.sh scripts/sync-version.mjs scripts/sync-version.sh scripts/version.sh; do
  if [[ "$f" == "GIT_RULES.md" ]]; then
    rendered="$(sed -e 's/{{MAIN_BRANCH}}/main/g' \
      -e 's/{{WORKFLOW_NAME}}/Trunk-Based + Release Tags/g' \
      -e 's/{{DIRECT_PUSH}}/Direct commits and pushes are allowed./g' \
      -e 's/{{MERGE_STRATEGY}}/squash/g' "skills/strict-git-repo/templates/$f")"
    if [[ "$rendered" == "$(cat "$f")" ]]; then ok "template in sync: $f"; else bad "template out of sync: $f"; fi
  elif diff -q "$f" "skills/strict-git-repo/templates/$f" >/dev/null; then
    ok "template in sync: $f"
  else
    bad "template out of sync: $f"
  fi
done
if [[ ! -e skills/strict-git-repo/templates/README.md ]]; then
  ok "template does not generate README.md"
else
  bad "README template still exists"
fi
if grep -qF '{{PROJECT_NAME}}' README.md; then bad "root README has the placeholder"; else ok "root README is concrete"; fi
check "root config workflow" "$(sed -n 's/^WORKFLOW=//p' .strict-git-repo.conf)" trunk
check "root config main branch" "$(sed -n 's/^MAIN_BRANCH=//p' .strict-git-repo.conf)" main
check "root config direct-push policy" "$(sed -n 's/^ALLOW_DIRECT_PUSH=//p' .strict-git-repo.conf)" true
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
# must be the released one. The version manifest updates declared pins; this
# catches any pin the manifest missed.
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
