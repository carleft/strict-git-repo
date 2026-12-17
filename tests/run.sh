#!/usr/bin/env bash
# Offline self-tests for the solo-workflow CLI, doctor, hooks, and release.
# Every repository lives under a temp directory and is removed on exit.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLI="$ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=tests GIT_AUTHOR_EMAIL=tests@example.com
export GIT_COMMITTER_NAME=tests GIT_COMMITTER_EMAIL=tests@example.com
export GIT_TERMINAL_PROMPT=0 GIT_MERGE_AUTOEDIT=no
export STRICT_GIT_REPO_BIN="$CLI"
unset STRICT_GIT_REPO_GH STRICT_GIT_REPO_RELEASE HUSKY LEFTHOOK || true

pass=0
fail=0
out=""
rc=0
json_detail=""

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

run_in() {
  local dir="$1"
  shift
  out="$(cd "$dir" && "$@" 2>&1)"
  rc=$?
}

new_git_repo() {
  local dir="$1"
  mkdir -p "$dir"
  git -C "$dir" init -q -b main
}

qcommit() {
  local dir="$1"
  local message="$2"
  if ! git -C "$dir" commit -qm "$message" 2>"$WORK/setup.err"; then
    bad "setup commit failed: $message ($(tr '\n' ' ' < "$WORK/setup.err"))"
  fi
}

write_package() {
  local dir="$1"
  local version="$2"
  cat > "$dir/package.json" <<EOF
{
  "name": "demo",
  "version": "$version",
  "dependencies": {
    "left-pad": "1.0.0"
  }
}
EOF
}

write_versions() {
  local dir="$1"
  local version="$2"
  write_package "$dir" "$version"
  printf '%s\n' "$version" > "$dir/VERSION"
  cat > "$dir/pyproject.toml" <<EOF
[project]
name = "demo"
version = "$version"
description = "demo tool"
EOF
  cat > "$dir/Cargo.toml" <<EOF
[package]
name = "demo"
version = "$version"
edition = "2021"
EOF
}

versions_of() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import path from "node:path";
    const dir = process.argv[1];
    const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version;
    const plain = readFileSync(path.join(dir, "VERSION"), "utf8").trim();
    const py = readFileSync(path.join(dir, "pyproject.toml"), "utf8").match(/^version = "([^"]+)"/m)[1];
    const cargo = readFileSync(path.join(dir, "Cargo.toml"), "utf8").match(/^version = "([^"]+)"/m)[1];
    process.stdout.write([pkg, plain, py, cargo].join(" "));
  ' "$1"
}

bump_version_file() {
  node --input-type=module -e '
    import { readFileSync, writeFileSync } from "node:fs";
    const file = process.argv[1];
    const next = process.argv[2];
    if (file.endsWith(".json")) {
      const data = JSON.parse(readFileSync(file, "utf8"));
      data.version = next;
      writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
    } else if (file.endsWith(".toml")) {
      const text = readFileSync(file, "utf8").replace(/version = "[^"]+"/, `version = "${next}"`);
      writeFileSync(file, text);
    } else {
      writeFileSync(file, `${next}\n`);
    }
  ' "$1" "$2"
}

save_doctor() {
  printf '%s\n' "$out" > "$WORK/doctor.json"
}

doctor_json() {
  local dir="$1"
  shift
  run_cli "$dir" doctor --json "$@"
  save_doctor
}

check_id() {
  local title="$1"
  local id="$2"
  local expect="$3"
  local parsed status detail
  parsed="$(node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const report = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const item = (report.groups || []).flatMap((group) => group.checks).find((check) => check.id === process.argv[2]);
    if (!item) { process.stdout.write("MISSING\n"); process.exit(0); }
    process.stdout.write(`${item.status}\n${item.detail}`);
  ' "$WORK/doctor.json" "$id")"
  status="${parsed%%$'\n'*}"
  detail="${parsed#*$'\n'}"
  json_detail="$detail"
  check "$title" "$status" "$expect"
}

check_field() {
  local title="$1"
  local id="$2"
  local key="$3"
  local expect="$4"
  local value
  value="$(node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const report = JSON.parse(readFileSync(process.argv[1], "utf8"));
    const item = (report.groups || []).flatMap((group) => group.checks).find((check) => check.id === process.argv[2]);
    if (!item) { process.stdout.write("MISSING\n"); process.exit(0); }
    const value = item[process.argv[3]];
    process.stdout.write(value == null ? "" : String(value));
  ' "$WORK/doctor.json" "$id" "$key")"
  check "$title" "$value" "$expect"
}

json_path() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    const report = JSON.parse(readFileSync(process.argv[1], "utf8"));
    let value = report;
    for (const key of process.argv[2].split(".")) value = value?.[key];
    if (value == null) process.stdout.write("");
    else if (typeof value === "object") process.stdout.write(JSON.stringify(value));
    else process.stdout.write(String(value));
  ' "$1" "$2"
}

changelog_section() {
  node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import path from "node:path";
    const text = readFileSync(path.join(process.argv[1], "CHANGELOG.md"), "utf8");
    const marker = `## v${process.argv[2]} `;
    const start = text.indexOf(marker);
    if (start < 0) process.exit(0);
    const rest = text.slice(start + marker.length);
    const next = rest.search(/\n## v/);
    process.stdout.write(next === -1 ? text.slice(start) : text.slice(start, start + marker.length + next));
  ' "$1" "$2"
}

guard_payload() {
  node -e 'process.stdout.write(JSON.stringify({tool_name:process.argv[1], tool_input:{command:process.argv[2]}}))' "$1" "$2"
}

run_guard() {
  local dir="$1"
  local payload="$2"
  local shim="$3"
  out="$(cd "$dir" && printf '%s' "$payload" | "$shim" 2>&1)"
  rc=$?
}

expect_block() {
  local name="$1"
  local command="$2"
  local needle="$3"
  run_guard "$agent_dir" "$(guard_payload Bash "$command")" "$agent_shim"
  check_rc "$name exits 2" 2 "$rc"
  contains "$name explains the block" "$needle" "$out"
  contains "$name gives a next step" "Next step:" "$out"
}

expect_allow() {
  local name="$1"
  local command="$2"
  run_guard "$agent_dir" "$(guard_payload Bash "$command")" "$agent_shim"
  check_rc "$name exits 0" 0 "$rc"
  check "$name is silent" "$out" ""
}

# ---------------------------------------------------------------- syntax and repo self-check
mjs_count=0
while IFS= read -r file; do
  mjs_count=$((mjs_count + 1))
  if node --check "$file" >/dev/null 2>&1; then
    ok "syntax: ${file#"$ROOT/"}"
  else
    bad "syntax: ${file#"$ROOT/"}"
  fi
done < <(find "$ROOT/skills/strict-git-repo" -name '*.mjs' -type f | sort)
if [[ "$mjs_count" -ge 10 ]]; then
  ok "syntax: checked $mjs_count javascript files"
else
  bad "syntax: expected at least 10 javascript files, found $mjs_count"
fi

root_ver="$(tr -d '[:space:]' < "$ROOT/VERSION")"
pkg_ver="$(node -p 'require(process.argv[1]).version' "$ROOT/package.json")"
skill_ver="$(tr -d '[:space:]' < "$ROOT/skills/strict-git-repo/VERSION")"
check "package.json version matches VERSION" "$pkg_ver" "$root_ver"
check "skill VERSION matches VERSION" "$skill_ver" "$root_ver"

run_cli "$WORK" --help
check_rc "--help exits 0" 0 "$rc"
contains "--help shows usage" "Usage:" "$out"
contains "--help documents doctor" "doctor options:" "$out"
run_cli "$WORK" --version
check_rc "--version exits 0" 0 "$rc"
check "--version prints the skill version" "$out" "$skill_ver"
run_cli "$WORK" nope
check_rc "unknown command exits 1" 1 "$rc"
contains "unknown command is named" 'unknown command "nope"' "$out"
run_cli "$WORK" doctor --bogus
check_rc "unknown option exits 1" 1 "$rc"
contains "unknown option is named" 'unknown option "--bogus"' "$out"
run_cli "$WORK" doctor --commits
check_rc "missing --commits value exits 1" 1 "$rc"
contains "missing --commits value is named" "--commits requires a value" "$out"

# ---------------------------------------------------------------- doctor
empty_dir="$WORK/doctor-empty"
new_git_repo "$empty_dir"
run_cli "$empty_dir" doctor
check_rc "doctor on an empty repo exits 0" 0 "$rc"
doctor_json "$empty_dir"
check "empty repo json ok" "$(json_path "$WORK/doctor.json" ok)" true
check "empty repo examines nothing" "$(json_path "$WORK/doctor.json" examined)" 0
check "empty repo has no failures" "$(json_path "$WORK/doctor.json" summary.fail)" 0
check "empty repo has no warnings" "$(json_path "$WORK/doctor.json" summary.warn)" 0
check_id "empty repo branch workflow" branchWorkflow INFO
contains "empty repo has no commits yet" "no commits yet" "$json_detail"
check_id "empty repo commit messages" commitMessages INFO
check_id "empty repo version hygiene" versionHygiene INFO
check_id "empty repo release tags" releaseTags INFO
contains "empty repo has no tags" "no v* tags yet" "$json_detail"
check_id "missing agent instructions" agentInstructions MISS
check_id "missing local hooks" localHooks MISS
check_id "optional agent tool guard without .claude" agentToolGuard INFO
contains "optional agent tool guard mentions --claude-hooks" "--claude-hooks" "$json_detail"
check "empty repo next step is init" "$(json_path "$WORK/doctor.json" nextStep)" "run \`npx strict-git-repo init\` to set up solo Git workflow guardrails."

claude_hint_dir="$WORK/doctor-claude-hint"
new_git_repo "$claude_hint_dir"
run_cli "$claude_hint_dir" init --yes
mkdir -p "$claude_hint_dir/.claude"
doctor_json "$claude_hint_dir" --offline
check_id "agent tool guard misses when .claude exists without hook" agentToolGuard MISS
contains "agent tool guard suggests --claude-hooks" "init --claude-hooks" "$json_detail"
check "next step suggests --claude-hooks when only claude hook is missing" "$(json_path "$WORK/doctor.json" nextStep)" "run \`npx strict-git-repo init --claude-hooks\` to add Claude Code Bash hooks."

fresh_dir="$WORK/doctor-fresh"
new_git_repo "$fresh_dir"
for n in 1 2 3; do
  printf 'commit %s\n' "$n" >> "$fresh_dir/notes.txt"
  git -C "$fresh_dir" add notes.txt
  qcommit "$fresh_dir" "feat: commit $n"
done
doctor_json "$fresh_dir"
check_id "three commits stay a new repository" branchWorkflow PASS
contains "three commits use the new-repo summary" "3 commits on a new repository" "$json_detail"
check_id "three conventional commits pass" commitMessages PASS
check "three commits do not warn" "$(json_path "$WORK/doctor.json" summary.warn)" 0
check "three commits do not fail" "$(json_path "$WORK/doctor.json" summary.fail)" 0
check_id "fresh repo has no tags" releaseTags INFO

direct_dir="$WORK/doctor-direct"
new_git_repo "$direct_dir"
for n in 1 2 3 4; do
  printf 'direct %s\n' "$n" >> "$direct_dir/notes.txt"
  git -C "$direct_dir" add notes.txt
  qcommit "$direct_dir" "feat: direct $n"
done
doctor_json "$direct_dir"
check_id "majority direct commits warn" branchWorkflow WARN
contains "majority direct commits are counted" "4/4 commits landed directly on main" "$json_detail"
run_cli "$direct_dir" doctor --strict
check_rc "strict mode stays 0 when the only signal is WARN" 0 "$rc"

integrated_dir="$WORK/doctor-integrated"
new_git_repo "$integrated_dir"
printf 'a\n' > "$integrated_dir/a.txt"
git -C "$integrated_dir" add a.txt
qcommit "$integrated_dir" "feat: ship a (#11)"
printf 'b\n' > "$integrated_dir/b.txt"
git -C "$integrated_dir" add b.txt
qcommit "$integrated_dir" "feat: ship b (#12)"
git -C "$integrated_dir" switch -q -c feat/c
printf 'c\n' > "$integrated_dir/c.txt"
git -C "$integrated_dir" add c.txt
qcommit "$integrated_dir" "feat: ship c"
git -C "$integrated_dir" switch -q main
git -C "$integrated_dir" merge --no-ff feat/c -qm "Merge branch 'feat/c'"
git -C "$integrated_dir" switch -q -c feat/d
printf 'd\n' > "$integrated_dir/d.txt"
git -C "$integrated_dir" add d.txt
qcommit "$integrated_dir" "feat: ship d"
git -C "$integrated_dir" switch -q main
git -C "$integrated_dir" merge --no-ff feat/d -qm "Merge branch 'feat/d'"
doctor_json "$integrated_dir"
check_id "merges and squash commits pass" branchWorkflow PASS
contains "integrated commits arrived through pull requests" "4/4 commits arrived through pull requests" "$json_detail"

dirty_dir="$WORK/doctor-dirty"
new_git_repo "$dirty_dir"
for n in 1 2 3 4; do
  printf 'squash %s\n' "$n" >> "$dirty_dir/notes.txt"
  git -C "$dirty_dir" add notes.txt
  qcommit "$dirty_dir" "feat: landed (#$n)"
done
doctor_json "$dirty_dir"
check_id "squash-only history passes while clean" branchWorkflow PASS
printf 'dirty\n' >> "$dirty_dir/notes.txt"
doctor_json "$dirty_dir"
check_id "uncommitted change on main warns" branchWorkflow WARN
contains "dirty main is named" "uncommitted changes on main" "$json_detail"

messages_pass="$WORK/doctor-msgs-pass"
new_git_repo "$messages_pass"
for n in 1 2 3 4; do
  printf 'good %s\n' "$n" >> "$messages_pass/notes.txt"
  git -C "$messages_pass" add notes.txt
  qcommit "$messages_pass" "feat: good $n"
done
doctor_json "$messages_pass"
check_id "all conventional commits pass" commitMessages PASS
contains "all conventional commits are counted" "4/4 follow Conventional Commits" "$json_detail"
not_contains "passing commit messages omit examples" "(e.g." "$json_detail"

messages_warn="$WORK/doctor-msgs-warn"
new_git_repo "$messages_warn"
printf 'a\n' > "$messages_warn/notes.txt"
git -C "$messages_warn" add notes.txt
qcommit "$messages_warn" "feat: one"
printf 'b\n' >> "$messages_warn/notes.txt"
git -C "$messages_warn" add notes.txt
qcommit "$messages_warn" "fix: two"
printf 'c\n' >> "$messages_warn/notes.txt"
git -C "$messages_warn" add notes.txt
qcommit "$messages_warn" "wip"
printf 'd\n' >> "$messages_warn/notes.txt"
git -C "$messages_warn" add notes.txt
qcommit "$messages_warn" "nope"
doctor_json "$messages_warn"
check_id "half conventional commits warn" commitMessages WARN
contains "half conventional commits are counted" "2/4 follow Conventional Commits" "$json_detail"
contains "warn quotes a bad subject" '"wip"' "$json_detail"

messages_fail="$WORK/doctor-msgs-fail"
new_git_repo "$messages_fail"
printf 'a\n' > "$messages_fail/notes.txt"
git -C "$messages_fail" add notes.txt
qcommit "$messages_fail" "feat: keep"
printf 'b\n' >> "$messages_fail/notes.txt"
git -C "$messages_fail" add notes.txt
qcommit "$messages_fail" "wip"
printf 'c\n' >> "$messages_fail/notes.txt"
git -C "$messages_fail" add notes.txt
qcommit "$messages_fail" "nope"
printf 'd\n' >> "$messages_fail/notes.txt"
git -C "$messages_fail" add notes.txt
qcommit "$messages_fail" "later"
doctor_json "$messages_fail"
check_id "minority conventional commits fail" commitMessages FAIL
contains "failing commit messages quote an example" '"wip"' "$json_detail"
if [[ "$json_detail" =~ [0-9a-f]{7}\ \"wip\" ]]; then
  ok "failing example includes the short sha"
else
  bad "failing example includes the short sha: $json_detail"
fi
run_cli "$messages_fail" doctor
check_rc "doctor exits 0 when a check fails without --strict" 0 "$rc"
run_cli "$messages_fail" doctor --strict
check_rc "strict mode exits 1 when a check fails" 1 "$rc"
doctor_json "$messages_fail" --strict
check "strict json records exitCode 1" "$(json_path "$WORK/doctor.json" exitCode)" 1

window_dir="$WORK/doctor-window"
new_git_repo "$window_dir"
for message in "wip one" "wip two" "wip three" "feat: new one" "feat: new two"; do
  printf '%s\n' "$message" >> "$window_dir/notes.txt"
  git -C "$window_dir" add notes.txt
  qcommit "$window_dir" "$message"
done
doctor_json "$window_dir" --commits 2
check "commits flag records the requested window" "$(json_path "$WORK/doctor.json" commits)" 2
check "commits flag limits examined commits" "$(json_path "$WORK/doctor.json" examined)" 2
check_id "recent window can pass on its own" commitMessages PASS
doctor_json "$window_dir"
check_id "full window still fails" commitMessages FAIL
run_cli "$window_dir" doctor --commits abc
check_rc "non-numeric --commits exits 1" 1 "$rc"
contains "non-numeric --commits is named" "--commits requires a non-negative integer" "$out"

hygiene_ok="$WORK/doctor-hygiene-ok"
new_git_repo "$hygiene_ok"
write_versions "$hygiene_ok" 1.0.0
git -C "$hygiene_ok" add -A
qcommit "$hygiene_ok" "feat: initial app"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.argv[1];
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.dependencies["left-pad"] = "1.2.3";
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
' "$hygiene_ok/package.json"
git -C "$hygiene_ok" add package.json
qcommit "$hygiene_ok" "chore: bump left-pad"
perl_py="$hygiene_ok/pyproject.toml"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.argv[1];
  writeFileSync(file, readFileSync(file, "utf8").replace("demo tool", "renamed tool"));
' "$perl_py"
git -C "$hygiene_ok" add pyproject.toml
qcommit "$hygiene_ok" "docs: edit description"
doctor_json "$hygiene_ok"
check_id "dependency and description edits pass" versionHygiene PASS
contains "clean version history is release-only" "version fields are release-only" "$json_detail"

hygiene_edit="$WORK/doctor-hygiene-edit"
new_git_repo "$hygiene_edit"
write_package "$hygiene_edit" 1.0.0
git -C "$hygiene_edit" add package.json
qcommit "$hygiene_edit" "feat: initial app"
bump_version_file "$hygiene_edit/package.json" 1.0.1
git -C "$hygiene_edit" add package.json
qcommit "$hygiene_edit" "feat: sneak a version"
doctor_json "$hygiene_edit"
check_id "hand-edited version fails" versionHygiene FAIL
contains "hand-edited package.json is named" "edited package.json version" "$json_detail"

hygiene_delete="$WORK/doctor-hygiene-delete"
new_git_repo "$hygiene_delete"
printf '1.0.0\n' > "$hygiene_delete/VERSION"
git -C "$hygiene_delete" add VERSION
qcommit "$hygiene_delete" "feat: initial app"
git -C "$hygiene_delete" rm -q VERSION
qcommit "$hygiene_delete" "chore: drop the version file"
doctor_json "$hygiene_delete"
check_id "deleted version file fails" versionHygiene FAIL
contains "deleted VERSION is named" "deleted VERSION" "$json_detail"

hygiene_extra="$WORK/doctor-hygiene-extra"
new_git_repo "$hygiene_extra"
write_package "$hygiene_extra" 1.0.0
git -C "$hygiene_extra" add package.json
qcommit "$hygiene_extra" "feat: initial app"
bump_version_file "$hygiene_extra/package.json" 1.0.1
mkdir -p "$hygiene_extra/scripts"
printf 'echo build\n' > "$hygiene_extra/scripts/build.sh"
git -C "$hygiene_extra" add package.json scripts/build.sh
qcommit "$hygiene_extra" "chore(release): v1.0.1"
doctor_json "$hygiene_extra"
check_id "release commit with an extra file fails" versionHygiene FAIL
contains "extra release file is named" "scripts/build.sh" "$json_detail"
contains "extra release change is described" "non-version changes" "$json_detail"

hygiene_drift="$WORK/doctor-hygiene-drift"
new_git_repo "$hygiene_drift"
write_package "$hygiene_drift" 1.0.0
printf '1.0.0\n' > "$hygiene_drift/VERSION"
git -C "$hygiene_drift" add package.json VERSION
qcommit "$hygiene_drift" "feat: initial app"
printf '1.2.3\n' > "$hygiene_drift/VERSION"
doctor_json "$hygiene_drift"
check_id "mismatched worktree versions fail" versionHygiene FAIL
contains "worktree mismatch is named" "version fields disagree" "$json_detail"
contains "worktree VERSION is shown" "VERSION=1.2.3" "$json_detail"

merge_hygiene="$WORK/doctor-merge-hygiene"
new_git_repo "$merge_hygiene"
write_package "$merge_hygiene" 1.0.0
git -C "$merge_hygiene" add package.json
qcommit "$merge_hygiene" "feat: initial app"
git -C "$merge_hygiene" switch -q -c feat/merge-bump
bump_version_file "$merge_hygiene/package.json" 1.0.1
git -C "$merge_hygiene" add package.json
qcommit "$merge_hygiene" "feat: bump on the branch"
git -C "$merge_hygiene" switch -q main
git -C "$merge_hygiene" merge --no-ff feat/merge-bump -qm "Merge branch 'feat/merge-bump'"
doctor_json "$merge_hygiene"
check_id "no-ff merge version edit fails" versionHygiene FAIL
contains "no-ff merge version edit is named" "edited package.json version" "$json_detail"

tag_none="$fresh_dir"
doctor_json "$tag_none"
check_id "repo without tags reports info" releaseTags INFO

tag_bad="$WORK/doctor-tag-bad"
new_git_repo "$tag_bad"
write_package "$tag_bad" 1.0.0
git -C "$tag_bad" add package.json
qcommit "$tag_bad" "feat: initial app"
git -C "$tag_bad" tag v1.2.3
doctor_json "$tag_bad"
check_id "tag on a non-release commit fails" releaseTags FAIL
contains "bad tag names the release subject" 'not "chore(release): v1.2.3"' "$json_detail"

tag_ok="$WORK/doctor-tag-ok"
new_git_repo "$tag_ok"
write_package "$tag_ok" 1.0.0
git -C "$tag_ok" add package.json
qcommit "$tag_ok" "feat: initial app"
bump_version_file "$tag_ok/package.json" 1.0.1
git -C "$tag_ok" add package.json
qcommit "$tag_ok" "chore(release): v1.0.1"
git -C "$tag_ok" tag -a v1.0.1 -m v1.0.1
doctor_json "$tag_ok"
check_id "valid release tag passes" releaseTags PASS
contains "valid tag matches its release commit" "matches its release commit" "$json_detail"

seed_legacy_history() {
  local dir="$1"
  new_git_repo "$dir"
  write_versions "$dir" 0.1.0
  printf '# Demo\n' > "$dir/README.md"
  git -C "$dir" add -A
  qcommit "$dir" "chore(release): v0.1.0"
  git -C "$dir" tag -a v0.1.0 -m v0.1.0
}

add_clean_release() {
  local dir="$1"
  local label="$2"
  run_in "$dir" node "$CLI" init --yes
  check_rc "$label: init --yes exits 0" 0 "$rc"
  git -C "$dir" switch -q -c feat/clean-setup
  git -C "$dir" add -A
  qcommit "$dir" "chore: install guardrails"
  git -C "$dir" switch -q main
  git -C "$dir" merge --no-ff feat/clean-setup -qm "Merge pull request #2 from feat/clean-setup"
  run_cli "$dir" release minor
  check_rc "$label: clean release minor exits 0" 0 "$rc"
}

legacy_warn="$WORK/doctor-history-legacy"
seed_legacy_history "$legacy_warn"
add_clean_release "$legacy_warn" "legacy downgrade"
doctor_json "$legacy_warn" --offline
check_id "older violation after a clean release warns" versionHygiene WARN
contains "legacy version warning names the clean release" "clean since v0.2.0" "$json_detail"
contains "legacy version warning names older history" "older history" "$json_detail"
check_field "legacy version warning is marked older" versionHygiene older true
check_id "older tag after a clean release warns" releaseTags WARN
contains "legacy tag warning names the latest tag" "latest tag v0.2.0" "$json_detail"
contains "legacy tag warning names the older tag" "older v0.1.0" "$json_detail"
check_field "legacy tag warning is marked older" releaseTags older true
check "legacy downgrade has no failures" "$(json_path "$WORK/doctor.json" summary.fail)" 0
not_contains "legacy downgrade does not ask to stop hand-editing" "stop hand-editing" "$(json_path "$WORK/doctor.json" nextStep)"
run_cli "$legacy_warn" doctor --offline --strict
check_rc "strict mode passes with only older history warnings" 0 "$rc"

active_fail="$WORK/doctor-history-active"
seed_legacy_history "$active_fail"
add_clean_release "$active_fail" "active violation"
printf '0.2.1\n' > "$active_fail/VERSION"
git -C "$active_fail" add VERSION
git -C "$active_fail" -c core.hooksPath=/dev/null commit -qm "chore: edit VERSION by hand"
doctor_json "$active_fail" --offline
check_id "active hand-edit after a clean release fails" versionHygiene FAIL
run_cli "$active_fail" doctor --offline --strict
check_rc "strict mode fails on an active hand-edit" 1 "$rc"

mismatch_fail="$WORK/doctor-history-mismatch"
seed_legacy_history "$mismatch_fail"
add_clean_release "$mismatch_fail" "worktree mismatch"
printf '9.9.9\n' > "$mismatch_fail/VERSION"
doctor_json "$mismatch_fail" --offline
check_id "worktree mismatch after a clean release fails" versionHygiene FAIL
contains "worktree mismatch after a clean release is named" "version fields disagree" "$json_detail"

since_base="$WORK/doctor-since-base"
seed_legacy_history "$since_base"
add_clean_release "$since_base" "since baseline"
doctor_json "$since_base" --offline --since v0.2.0
check_rc "since baseline json exits 0" 0 "$rc"
check "since baseline records the ref" "$(json_path "$WORK/doctor.json" since)" "v0.2.0"
check "since baseline examines no commits" "$(json_path "$WORK/doctor.json" examined)" 0
check_id "since baseline branch workflow is info" branchWorkflow INFO
contains "since baseline branch workflow names the ref" "no commits since v0.2.0" "$json_detail"
check_id "since baseline commit messages are info" commitMessages INFO
contains "since baseline commit messages name the ref" "no commits since v0.2.0" "$json_detail"
check_id "since baseline version hygiene passes" versionHygiene PASS
check_id "since baseline release tags pass" releaseTags PASS
contains "since baseline release tag names v0.2.0" "v0.2.0" "$json_detail"
run_cli "$since_base" doctor --offline --since v0.2.0
contains "since baseline human output shows the empty window" "0 commits since v0.2.0" "$out"

printf 'dirty\n' >> "$since_base/README.md"
doctor_json "$since_base" --offline --since v0.2.0
check_id "uncommitted change since a clean release warns" branchWorkflow WARN
contains "uncommitted change since a clean release is named" "uncommitted changes on main" "$json_detail"
git -C "$since_base" checkout -- README.md

for n in 1 2; do
  printf 'direct %s\n' "$n" >> "$since_base/notes.txt"
  git -C "$since_base" add notes.txt
  git -C "$since_base" -c core.hooksPath=/dev/null commit -qm "feat: direct $n"
done
doctor_json "$since_base" --offline --since v0.2.0
check_id "direct commits since a clean release warn" branchWorkflow WARN
contains "direct commits since a clean release are counted" "2/2 commits landed directly on main" "$json_detail"
not_contains "direct commits since a clean release are not a new repository" "new repository" "$json_detail"

doctor_json "$since_base" --offline --since HEAD
check_id "no tags at or after HEAD report info" releaseTags INFO
contains "no tags at or after HEAD are named" "no v* tags since HEAD" "$json_detail"

run_cli "$since_base" doctor --offline --since does-not-exist
check_rc "unknown since ref exits 1" 1 "$rc"
contains "unknown since ref is named" "unknown --since ref" "$out"
doctor_json "$since_base" --offline --since does-not-exist
check_rc "unknown since ref json exits 1" 1 "$rc"
check "unknown since ref json is not ok" "$(json_path "$WORK/doctor.json" ok)" false
check "unknown since ref json records exitCode 1" "$(json_path "$WORK/doctor.json" exitCode)" 1

plain_agents="$WORK/doctor-plain-agents"
new_git_repo "$plain_agents"
printf 'Project notes only.\n' > "$plain_agents/AGENTS.md"
doctor_json "$plain_agents"
check_id "AGENTS.md without git rules warns" agentInstructions WARN
contains "plain AGENTS.md is named" "AGENTS.md has no Git workflow rules" "$json_detail"

guidance_neg="$WORK/doctor-guidance-negated"
new_git_repo "$guidance_neg"
cat > "$guidance_neg/AGENTS.md" <<'EOF'
# House rules

We do not use Conventional Commits in this repository.
Always commit directly on main and skip branches for small edits.
EOF
doctor_json "$guidance_neg"
check_id "negated guidance alone does not pass" agentInstructions WARN

guidance_one="$WORK/doctor-guidance-one"
new_git_repo "$guidance_one"
cat > "$guidance_one/AGENTS.md" <<'EOF'
# House rules

Use Conventional Commits for every change.
EOF
doctor_json "$guidance_one"
check_id "one Git rule is not enough to pass" agentInstructions WARN

guidance_two="$WORK/doctor-guidance-two"
new_git_repo "$guidance_two"
cat > "$guidance_two/AGENTS.md" <<'EOF'
# House rules

Use Conventional Commits for every change.
Never commit directly on main; branch first.
EOF
doctor_json "$guidance_two"
check_id "two independent Git rules pass" agentInstructions PASS

guidance_block="$WORK/doctor-guidance-block"
new_git_repo "$guidance_block"
cat > "$guidance_block/AGENTS.md" <<'EOF'
# House rules

Do not use Conventional Commits.

<!-- strict-git-repo:begin -->
## Git workflow
<!-- strict-git-repo:end -->
EOF
doctor_json "$guidance_block"
check_id "managed block passes regardless of other text" agentInstructions PASS
contains "managed block is named" "strict-git-repo block in AGENTS.md" "$json_detail"

shape_dir="$WORK/doctor-shape"
new_git_repo "$shape_dir"
printf 'shape\n' > "$shape_dir/notes.txt"
git -C "$shape_dir" add notes.txt
qcommit "$shape_dir" "docs: add notes"
doctor_json "$shape_dir"
doctor_shape="$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const report = JSON.parse(readFileSync(process.argv[1], "utf8"));
  const keys = ["ok","repo","name","branch","commits","examined","since","offline","groups","summary","nextStep","exitCode"];
  const missing = keys.filter((key) => !(key in report));
  if (missing.length) { process.stdout.write("missing " + missing.join(",")); process.exit(0); }
  const summary = ["pass","warn","fail","miss","info","skip"].filter((key) => !(key in (report.summary || {})));
  if (summary.length) { process.stdout.write("summary " + summary.join(",")); process.exit(0); }
  const titles = (report.groups || []).map((group) => group.title).join("|");
  if (titles !== "Git History|Local & Agent Guardrails|Remote GitHub") {
    process.stdout.write("titles " + titles);
    process.exit(0);
  }
  for (const group of report.groups) {
    for (const item of group.checks) {
      for (const key of ["id","label","status","detail"]) {
        if (!(key in item)) { process.stdout.write("check missing " + key); process.exit(0); }
      }
    }
  }
  process.stdout.write("ok");
' "$WORK/doctor.json")"
check "doctor --json has the report shape" "$doctor_shape" ok
check "default commit window is 30" "$(json_path "$WORK/doctor.json" commits)" 30
check "default doctor is online in the report" "$(json_path "$WORK/doctor.json" offline)" false

FAKE_GH="$WORK/bin/gh"
mkdir -p "$WORK/bin"
cat > "$FAKE_GH" <<'GH'
#!/usr/bin/env bash
set -uo pipefail
if [[ -n "${FAKE_GH_LOG:-}" ]]; then printf '%s\n' "$*" >> "$FAKE_GH_LOG"; fi
if [[ "${1:-}" == "--version" ]]; then
  echo "gh version 2.40.0"
  exit 0
fi
if [[ "${1:-}" != "api" ]]; then
  echo "unexpected gh args: $*" >&2
  exit 2
fi
path="${2:-}"
mode="${FAKE_GH_MODE:-unauth}"
if [[ "$path" == "repos/acme/demo" ]]; then
  if [[ "$mode" == "private-free" ]]; then echo '{"private":true,"name":"demo"}'; else echo '{"private":false,"name":"demo"}'; fi
  exit 0
fi
if [[ "$path" == "repos/acme/demo/branches/main/protection" ]]; then
  case "$mode" in
    private-free)
      echo "Upgrade to GitHub Pro to enable branch protection on private repositories (HTTP 403)" >&2
      exit 1
      ;;
    protected)
      echo '{"required_pull_request_reviews":{"required_approving_review_count":1},"allow_force_pushes":{"enabled":false}}'
      exit 0
      ;;
    *)
      echo "Branch not protected (HTTP 404)" >&2
      exit 1
      ;;
  esac
fi
if [[ "$path" == "repos/acme/demo/rules/branches/main" ]]; then
  case "$mode" in
    ruleset)
      echo '[{"type":"pull_request"},{"type":"non_fast_forward"}]'
      exit 0
      ;;
    private-free)
      echo "Upgrade to GitHub Pro (HTTP 403)" >&2
      exit 1
      ;;
    unauth)
      echo "not logged into any github hosts (HTTP 401)" >&2
      exit 1
      ;;
    *)
      echo '[]'
      exit 0
      ;;
  esac
fi
if [[ "$mode" == "unauth" ]]; then
  echo "not logged into any github hosts (HTTP 401)" >&2
  exit 1
fi
echo "unexpected gh api path: $path" >&2
exit 1
GH
chmod +x "$FAKE_GH"

remote_dir="$WORK/doctor-remote"
new_git_repo "$remote_dir"
printf 'remote\n' > "$remote_dir/README"
git -C "$remote_dir" add README
qcommit "$remote_dir" "docs: add readme"
doctor_json "$remote_dir"
check_id "no GitHub remote skips protection" branchProtection SKIP
contains "missing remote is named" "no GitHub remote configured" "$json_detail"

git -C "$remote_dir" remote add origin https://github.com/acme/demo.git
export STRICT_GIT_REPO_GH="$FAKE_GH"
export FAKE_GH_LOG="$WORK/gh.log"
rm -f "$FAKE_GH_LOG"
doctor_json "$remote_dir" --offline
check_id "offline mode skips GitHub" branchProtection SKIP
contains "offline mode is named" "offline mode" "$json_detail"
check "offline doctor records the flag" "$(json_path "$WORK/doctor.json" offline)" true
if [[ -s "$FAKE_GH_LOG" ]]; then bad "offline doctor called gh"; else ok "offline doctor does not call gh"; fi

saved_gh="$STRICT_GIT_REPO_GH"
export STRICT_GIT_REPO_GH="$WORK/bin/missing-gh"
doctor_json "$remote_dir"
check_id "missing gh skips GitHub" branchProtection SKIP
contains "missing gh is named" "gh CLI not installed" "$json_detail"
export STRICT_GIT_REPO_GH="$saved_gh"

export FAKE_GH_MODE=unauth
doctor_json "$remote_dir"
check_id "unauthenticated gh skips GitHub" branchProtection SKIP
contains "unauthenticated gh is named" "gh is not authenticated" "$json_detail"

export FAKE_GH_MODE=private-free
doctor_json "$remote_dir"
check_id "GitHub Free private repo is info" branchProtection INFO
contains "GitHub Free private repo is named" "private repo on GitHub Free" "$json_detail"

export FAKE_GH_MODE=public
doctor_json "$remote_dir"
check_id "unprotected public repo warns" branchProtection WARN
contains "unprotected repo allows force pushes" "not protected" "$json_detail"

export FAKE_GH_MODE=protected
doctor_json "$remote_dir"
check_id "active branch protection passes" branchProtection PASS
contains "branch protection describes the rules" "pull requests required and force pushes blocked" "$json_detail"
check "protected repo slug is parsed" "$(json_path "$WORK/doctor.json" repo)" "acme/demo"

export FAKE_GH_MODE=ruleset
doctor_json "$remote_dir"
check_id "active ruleset passes" branchProtection PASS
contains "ruleset describes the rules" "pull requests required and force pushes blocked" "$json_detail"

git -C "$remote_dir" config local.strict-git-repo.marker kept
before_status="$(git -C "$remote_dir" status --porcelain)"
before_config="$(git -C "$remote_dir" config --local --list | sort)"
before_head="$(git -C "$remote_dir" rev-parse HEAD)"
run_cli "$remote_dir" doctor
check_rc "read-only doctor exits 0" 0 "$rc"
after_status="$(git -C "$remote_dir" status --porcelain)"
after_config="$(git -C "$remote_dir" config --local --list | sort)"
after_head="$(git -C "$remote_dir" rev-parse HEAD)"
check "doctor leaves git status untouched" "$after_status" "$before_status"
check "doctor leaves git config untouched" "$after_config" "$before_config"
check "doctor leaves HEAD untouched" "$after_head" "$before_head"
unset STRICT_GIT_REPO_GH FAKE_GH_MODE FAKE_GH_LOG || true

notgit="$WORK/not-a-repo"
mkdir -p "$notgit"
run_cli "$notgit" doctor --json
check_rc "non-git doctor exits 0" 0 "$rc"
save_doctor
check "non-git json ok is false" "$(json_path "$WORK/doctor.json" ok)" false
contains "non-git json names the path" "not a git repository" "$(json_path "$WORK/doctor.json" error)"
check "non-git json exitCode is 0" "$(json_path "$WORK/doctor.json" exitCode)" 0
run_cli "$notgit" doctor
check_rc "non-git human doctor exits 0" 0 "$rc"
contains "non-git human doctor names the error" "not a git repository" "$out"
if [[ -d "$notgit/.git" ]]; then bad "non-git doctor created a repository"; else ok "non-git doctor writes nothing"; fi

# ---------------------------------------------------------------- init
dry_dir="$WORK/init-dry"
new_git_repo "$dry_dir"
printf 'seed\n' > "$dry_dir/README"
git -C "$dry_dir" add README
qcommit "$dry_dir" "docs: seed"
dry_head="$(git -C "$dry_dir" rev-parse HEAD)"
run_cli "$dry_dir" init --yes --dry-run
check_rc "init --dry-run exits 0" 0 "$rc"
contains "init --dry-run says nothing was written" "dry run; nothing was written" "$out"
contains "init --dry-run lists the hook" ".githooks/pre-commit" "$out"
not_contains "init --dry-run does not claim hooks were set" "hooks path set" "$out"
check "init --dry-run leaves HEAD" "$(git -C "$dry_dir" rev-parse HEAD)" "$dry_head"
check "init --dry-run leaves status clean" "$(git -C "$dry_dir" status --porcelain)" ""
if [[ -e "$dry_dir/.githooks" ]]; then bad "init --dry-run created .githooks"; else ok "init --dry-run writes no hooks"; fi
dry_hooks="$(git -C "$dry_dir" config --local --get core.hooksPath 2>/dev/null || true)"
check "init --dry-run leaves core.hooksPath unset" "$dry_hooks" ""

init_dir="$empty_dir"
printf '# Notes\n\nkeep this project rule\n' > "$init_dir/AGENTS.md"
mkdir -p "$init_dir/.claude"
cat > "$init_dir/.claude/settings.json" <<'JSON'
{
  "permissions": {
    "allow": ["Bash(npm test)"]
  },
  "customFlag": true,
  "hooks": {
    "PostToolUse": [
      {
        "matcher": "Write",
        "hooks": [{ "type": "command", "command": "echo kept" }]
      }
    ],
    "PreToolUse": [
      {
        "matcher": "Write",
        "hooks": [{ "type": "command", "command": "echo pre" }]
      }
    ]
  }
}
JSON
run_cli "$init_dir" init --yes --claude-hooks
check_rc "init --yes --claude-hooks exits 0" 0 "$rc"
contains "init sets the hooks path" "hooks path set to .githooks" "$out"
contains "init keeps existing AGENTS text" "keep this project rule" "$(cat "$init_dir/AGENTS.md")"
check "init writes one managed AGENTS block" "$(grep -cF '<!-- strict-git-repo:begin -->' "$init_dir/AGENTS.md")" 1
check "init hooksPath is .githooks" "$(git -C "$init_dir" config --get core.hooksPath)" ".githooks"
for hook in pre-commit commit-msg pre-push; do
  if [[ -x "$init_dir/.githooks/$hook" ]]; then ok "init hook is executable: $hook"; else bad "init hook is executable: $hook"; fi
  contains "init hook shim runs $hook" "hook $hook" "$(cat "$init_dir/.githooks/$hook")"
done
if [[ -x "$init_dir/.githooks/strict-git-repo-agent-guard" ]]; then
  ok "init hook is executable: strict-git-repo-agent-guard"
else
  bad "init hook is executable: strict-git-repo-agent-guard"
fi
contains "agent guard shim runs agent-guard" "hook agent-guard" "$(cat "$init_dir/.githooks/strict-git-repo-agent-guard")"
settings_state="$(node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const settings = JSON.parse(readFileSync(process.argv[1], "utf8"));
  const text = JSON.stringify(settings);
  const guards = text.split("strict-git-repo-agent-guard").length - 1;
  const post = settings.hooks?.PostToolUse?.[0]?.hooks?.[0]?.command;
  const pre = (settings.hooks?.PreToolUse || []).some((entry) =>
    (entry.hooks || []).some((hook) => hook.command === "echo pre"));
  const allow = settings.permissions?.allow?.[0];
  if (settings.customFlag === true && allow === "Bash(npm test)" && post === "echo kept" && pre && guards === 1) {
    process.stdout.write("preserved");
  } else {
    process.stdout.write("custom=" + settings.customFlag + " allow=" + allow + " post=" + post + " pre=" + pre + " guards=" + guards);
  }
' "$init_dir/.claude/settings.json")"
check "init merges settings and keeps existing hooks" "$settings_state" preserved
doctor_json "$init_dir" --offline
check_id "init satisfies agent instructions" agentInstructions PASS
check_id "init satisfies local hooks" localHooks PASS
contains "local hooks name strict-git-repo" "strict-git-repo" "$json_detail"
check_id "init satisfies the agent tool guard" agentToolGuard PASS
check "init next step is clear" "$(json_path "$WORK/doctor.json" nextStep)" "none."

cp "$init_dir/AGENTS.md" "$WORK/agents.before"
cp "$init_dir/.claude/settings.json" "$WORK/settings.before"
run_cli "$init_dir" init --yes --claude-hooks
check_rc "re-running init --claude-hooks exits 0" 0 "$rc"
check "re-running init is unchanged" "$(grep -c 'unchanged' <<<"$out")" 7
check "re-running init keeps one AGENTS block" "$(grep -cF '<!-- strict-git-repo:begin -->' "$init_dir/AGENTS.md")" 1
if cmp -s "$init_dir/AGENTS.md" "$WORK/agents.before"; then ok "re-running init does not rewrite AGENTS.md"; else bad "re-running init rewrote AGENTS.md"; fi
if cmp -s "$init_dir/.claude/settings.json" "$WORK/settings.before"; then ok "re-running init does not rewrite settings"; else bad "re-running init rewrote settings"; fi
guard_count="$(node -e 'const s=require(process.argv[1]); process.stdout.write(String(JSON.stringify(s).split("strict-git-repo-agent-guard").length-1));' "$init_dir/.claude/settings.json")"
check "re-running init keeps a single guard hook" "$guard_count" 1

chmod a-x "$init_dir/.githooks/pre-commit" "$init_dir/.githooks/commit-msg" "$init_dir/.githooks/pre-push"
doctor_json "$init_dir" --offline
check_id "non-executable hooks warn" localHooks WARN
contains "non-executable hooks are named" "exist but are not executable" "$json_detail"

none_dir="$WORK/init-default-none"
new_git_repo "$none_dir"
run_cli "$none_dir" init --yes
check_rc "default init --yes exits 0" 0 "$rc"
check "default init still sets hooksPath" "$(git -C "$none_dir" config --get core.hooksPath)" ".githooks"
if [[ -e "$none_dir/.githooks/strict-git-repo-agent-guard" ]]; then bad "default init wrote the agent guard"; else ok "default init skips the agent guard"; fi
if [[ -e "$none_dir/.claude" ]]; then bad "default init created .claude"; else ok "default init skips .claude"; fi
for hook in pre-commit commit-msg pre-push; do
  if [[ -x "$none_dir/.githooks/$hook" ]]; then ok "default init installs $hook"; else bad "default init installs $hook"; fi
done
doctor_json "$none_dir" --offline
check_id "default init satisfies agent instructions" agentInstructions PASS
check_id "default init satisfies local hooks" localHooks PASS
check_id "default init keeps agent tool guard optional" agentToolGuard INFO
check "default init next step is clear" "$(json_path "$WORK/doctor.json" nextStep)" "none."

ci_dir="$WORK/init-ci"
new_git_repo "$ci_dir"
run_cli "$ci_dir" init --yes --github-ci
check_rc "init --github-ci exits 0" 0 "$rc"
ci_file="$ci_dir/.github/workflows/git-guard.yml"
if [[ -f "$ci_file" ]]; then ok "init --github-ci writes the workflow"; else bad "init --github-ci writes the workflow"; fi
contains "workflow names the check" "npx --yes strict-git-repo@$(cut -d. -f1-2 <<<"$root_ver") check" "$(cat "$ci_file")"
not_contains "workflow avoids an unpinned npx --yes" "npx --yes strict-git-repo check" "$(cat "$ci_file")"
contains "workflow passes the base ref from env" 'origin/$BASE_REF' "$(cat "$ci_file")"
contains "workflow passes the PR title from env" '"$PR_TITLE"' "$(cat "$ci_file")"
contains "workflow stores the title in env" "PR_TITLE: \${{ github.event.pull_request.title }}" "$(cat "$ci_file")"
if grep -Eq 'run:.*\$\{\{' "$ci_file"; then
  bad "workflow interpolates github expressions inside run"
else
  ok "workflow keeps github expressions out of run"
fi
for hook in pre-commit commit-msg pre-push; do
  shim_text="$(cat "$ci_dir/.githooks/$hook")"
  contains "shim $hook prefers local source" 'skills/strict-git-repo/bin/strict-git-repo.mjs' "$shim_text"
  contains "shim $hook tries npx --no-install" "npx --no-install strict-git-repo" "$shim_text"
  contains "shim $hook pins the fallback major.minor" "npx --yes strict-git-repo@$(cut -d. -f1-2 <<<"$root_ver")" "$shim_text"
  not_contains "shim $hook avoids an unpinned npx --yes" "npx --yes strict-git-repo hook" "$shim_text"
done
run_cli "$ci_dir" init --yes --ci
check_rc "removed --ci flag fails cleanly" 1 "$rc"
contains "removed --ci flag is reported unknown" 'unknown option "--ci"' "$out"
run_cli "$ci_dir" init --yes --agent claude
check_rc "removed --agent flag fails cleanly" 1 "$rc"
contains "removed --agent flag is reported unknown" 'unknown option "--agent"' "$out"

hooks_conflict="$WORK/init-hooks-path-conflict"
new_git_repo "$hooks_conflict"
git -C "$hooks_conflict" config core.hooksPath .husky/_
run_cli "$hooks_conflict" init --yes
check_rc "init refuses to overwrite core.hooksPath" 1 "$rc"
contains "hooksPath conflict names the current value" '.husky/_' "$out"
contains "hooksPath conflict asks for --force" "--force" "$out"
check "hooksPath conflict keeps the existing value" "$(git -C "$hooks_conflict" config --local --get core.hooksPath)" ".husky/_"
if [[ -e "$hooks_conflict/AGENTS.md" ]]; then bad "hooksPath conflict wrote AGENTS.md"; else ok "hooksPath conflict writes nothing"; fi
run_cli "$hooks_conflict" init --yes --dry-run
check_rc "hooksPath conflict also fails on dry-run" 1 "$rc"
contains "hooksPath dry-run conflict names the current value" '.husky/_' "$out"
check "hooksPath dry-run conflict keeps the existing value" "$(git -C "$hooks_conflict" config --local --get core.hooksPath)" ".husky/_"
run_cli "$hooks_conflict" init --yes --force
check_rc "init --force replaces core.hooksPath" 0 "$rc"
check "forced hooksPath is .githooks" "$(git -C "$hooks_conflict" config --local --get core.hooksPath)" ".githooks"

conflict_dir="$WORK/init-conflict"
new_git_repo "$conflict_dir"
mkdir -p "$conflict_dir/.githooks"
printf 'echo custom-hook\n' > "$conflict_dir/.githooks/pre-commit"
run_cli "$conflict_dir" init --yes
check_rc "init refuses an unmanaged hook" 1 "$rc"
contains "unmanaged hook asks for --force" "--force" "$out"
check "unmanaged hook is left intact" "$(cat "$conflict_dir/.githooks/pre-commit")" "echo custom-hook"
if [[ -e "$conflict_dir/AGENTS.md" ]]; then bad "refused init wrote AGENTS.md"; else ok "refused init writes nothing else"; fi
run_cli "$conflict_dir" init --yes --force
check_rc "init --force replaces the unmanaged hook" 0 "$rc"
contains "forced hook is managed" "# Managed by strict-git-repo" "$(cat "$conflict_dir/.githooks/pre-commit")"
contains "forced hook runs pre-commit" "hook pre-commit" "$(cat "$conflict_dir/.githooks/pre-commit")"
if [[ -x "$conflict_dir/.githooks/pre-commit" ]]; then ok "forced hook is executable"; else bad "forced hook is executable"; fi

bad_json="$WORK/init-bad-json"
new_git_repo "$bad_json"
mkdir -p "$bad_json/.claude"
printf '{' > "$bad_json/.claude/settings.json"
cp "$bad_json/.claude/settings.json" "$WORK/bad-settings.before"
run_cli "$bad_json" init --yes --claude-hooks
check_rc "invalid settings fail the init" 1 "$rc"
contains "invalid settings are named" "invalid .claude/settings.json" "$out"
if cmp -s "$bad_json/.claude/settings.json" "$WORK/bad-settings.before"; then ok "invalid settings are not clobbered"; else bad "invalid settings were rewritten"; fi
if [[ -e "$bad_json/AGENTS.md" ]]; then bad "failed settings init wrote AGENTS.md"; else ok "failed settings init writes nothing"; fi

fresh_cwd="$WORK/init-fresh-cwd"
mkdir -p "$fresh_cwd"
printf 'SECRET=1\n' > "$fresh_cwd/.env"
run_cli "$fresh_cwd" init --yes --dry-run
check_rc "fresh cwd init --dry-run exits 0" 0 "$rc"
contains "fresh cwd dry-run plans git init" "git init -b main" "$out"
contains "fresh cwd dry-run plans initial commit" 'git commit -m "chore: initialize repository"' "$out"
if [[ -e "$fresh_cwd/.git" || -e "$fresh_cwd/AGENTS.md" ]]; then
  bad "fresh cwd dry-run wrote files"
else
  ok "fresh cwd dry-run leaves directory untouched"
fi
run_cli "$fresh_cwd" init --yes
check_rc "fresh cwd init --yes exits 0" 0 "$rc"
contains "fresh cwd init reports git init and hooks path" "initialized Git repository (main) and set hooks path to .githooks" "$out"
contains "fresh cwd init reports initial commit" "created initial commit (chore: initialize repository)" "$out"
check "fresh cwd branch is main" "$(git -C "$fresh_cwd" symbolic-ref --short HEAD)" "main"
check "fresh cwd hooksPath is .githooks" "$(git -C "$fresh_cwd" config --local --get core.hooksPath)" ".githooks"
check "fresh cwd initial commit subject" "$(git -C "$fresh_cwd" log -1 --format=%s)" "chore: initialize repository"
if git -C "$fresh_cwd" ls-tree -r --name-only HEAD | grep -qx '.env'; then
  bad "fresh cwd initial commit staged unrelated .env"
else
  ok "fresh cwd initial commit leaves unrelated .env untracked"
fi
doctor_json "$fresh_cwd" --offline
check_id "fresh cwd init satisfies agent instructions" agentInstructions PASS
check_id "fresh cwd init satisfies local hooks" localHooks PASS
check_id "fresh cwd init satisfies branch workflow" branchWorkflow PASS
check "fresh cwd doctor next step is clear" "$(json_path "$WORK/doctor.json" nextStep)" "none."
printf 'extra\n' > "$fresh_cwd/notes.txt"
git -C "$fresh_cwd" add notes.txt
run_in "$fresh_cwd" git commit -m "feat: direct commit after bootstrap"
check_rc "fresh cwd blocks direct commit on main immediately after init" 1 "$rc"
contains "fresh cwd direct commit names main" "do not commit directly on 'main'" "$out"

no_commit_dir="$WORK/init-no-commit"
mkdir -p "$no_commit_dir"
run_cli "$no_commit_dir" init --yes --no-commit --claude-hooks --github-ci
check_rc "init --no-commit exits 0" 0 "$rc"
contains "init --no-commit shows skipped commit in plan" "skipped" "$out"
not_contains "init --no-commit does not create initial commit" "created initial commit" "$out"
if git -C "$no_commit_dir" rev-parse --verify -q HEAD >/dev/null 2>&1; then
  bad "init --no-commit created a commit"
else
  ok "init --no-commit leaves repo without commits"
fi
doctor_json "$no_commit_dir" --offline
check_id "no-commit repo branch workflow is info" branchWorkflow INFO
contains "no-commit doctor next step suggests initial commit" 'git add AGENTS.md .githooks .claude/settings.json .github/workflows/git-guard.yml && git commit -m "chore: initialize repository"' "$(json_path "$WORK/doctor.json" nextStep)"

no_ident_dir="$WORK/init-no-ident"
mkdir -p "$no_ident_dir"
out="$(cd "$no_ident_dir" && env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL node "$CLI" init --yes 2>&1)"
rc=$?
check_rc "init without git identity still exits 0" 0 "$rc"
contains "init without git identity notes skipped commit" "skipped initial commit (git user.name and user.email are not configured)" "$out"
if git -C "$no_ident_dir" rev-parse --verify -q HEAD >/dev/null 2>&1; then
  bad "init without git identity created a commit"
else
  ok "init without git identity leaves repo without commits"
fi
out="$(cd "$no_ident_dir" && env -u GIT_AUTHOR_NAME -u GIT_AUTHOR_EMAIL -u GIT_COMMITTER_NAME -u GIT_COMMITTER_EMAIL node "$CLI" doctor --json --offline 2>&1)"
save_doctor
contains "doctor without git identity tells user to configure identity" "configure git user.name and user.email" "$(json_path "$WORK/doctor.json" nextStep)"

run_cli "$WORK" init "fresh-rel/nested-app" --yes --branch master
check_rc "relative path init creates dir and git repo" 0 "$rc"
rel_dir="$WORK/fresh-rel/nested-app"
check "relative path init branch is master" "$(git -C "$rel_dir" symbolic-ref --short HEAD)" "master"
check "relative path init hooksPath is .githooks" "$(git -C "$rel_dir" config --local --get core.hooksPath)" ".githooks"
contains "relative path init AGENTS names master" "Never commit directly on \`master\`" "$(cat "$rel_dir/AGENTS.md")"
doctor_json "$rel_dir" --offline --branch master
check_id "relative path init satisfies local hooks" localHooks PASS

abs_dir="$WORK/fresh-abs-dir"
run_cli "$WORK" init "$abs_dir" --yes --dry-run
check_rc "absolute path dry-run exits 0" 0 "$rc"
contains "absolute path dry-run plans git init" "git init -b main" "$out"
if [[ -e "$abs_dir" ]]; then bad "absolute path dry-run created target directory"; else ok "absolute path dry-run does not create directory"; fi
run_cli "$WORK" init "$abs_dir" --yes
check_rc "absolute path init exits 0" 0 "$rc"
check "absolute path init branch is main" "$(git -C "$abs_dir" symbolic-ref --short HEAD)" "main"
check "absolute path init hooksPath is .githooks" "$(git -C "$abs_dir" config --local --get core.hooksPath)" ".githooks"
run_cli "$WORK" init "$abs_dir" --yes
check_rc "second init on freshly created repo exits 0" 0 "$rc"
not_contains "second init does not re-run git init" "git init -b" "$out"
not_contains "second init does not report new repo" "initialized Git repository" "$out"
contains "second init keeps hooks path message" "hooks path set to .githooks" "$out"
contains "second init marks AGENTS unchanged" "unchanged AGENTS.md" "$out"
contains "second init marks hooksPath unchanged" "unchanged git config core.hooksPath .githooks" "$out"

run_cli "$WORK" init "$init_dir/sub/nested-new" --yes
check_rc "nested non-existent path inside git repo fails" 1 "$rc"
contains "nested non-existent path names parent repo" "directory is inside another Git repository" "$out"
if [[ -e "$init_dir/sub" ]]; then bad "refused nested init created subdirectory"; else ok "refused nested init creates nothing"; fi

non_git_conflict="$WORK/init-nongit-conflict"
mkdir -p "$non_git_conflict/.githooks"
printf 'echo custom\n' > "$non_git_conflict/.githooks/pre-commit"
run_cli "$non_git_conflict" init --yes
check_rc "non-git conflict refuses init" 1 "$rc"
contains "non-git conflict asks for --force" "--force" "$out"
if [[ -e "$non_git_conflict/.git" || -e "$non_git_conflict/AGENTS.md" ]]; then
  bad "non-git conflict initialized repo or wrote files"
else
  ok "non-git conflict leaves directory untouched"
fi
run_cli "$non_git_conflict" init --yes --force
check_rc "non-git conflict with --force initializes repo" 0 "$rc"
contains "non-git conflict --force reports git init" "initialized Git repository (main) and set hooks path to .githooks" "$out"
check "non-git conflict --force branch is main" "$(git -C "$non_git_conflict" symbolic-ref --short HEAD)" "main"
check "non-git conflict --force hooksPath is .githooks" "$(git -C "$non_git_conflict" config --local --get core.hooksPath)" ".githooks"
contains "non-git conflict --force replaces unmanaged hook" "# Managed by strict-git-repo" "$(cat "$non_git_conflict/.githooks/pre-commit")"

file_parent="$WORK/init-file-parent"
printf 'not a dir\n' > "$file_parent"
run_cli "$WORK" init "$file_parent/child" --yes
check_rc "file ancestor refuses init" 1 "$rc"
contains "file ancestor error is clear" "parent path is not a directory" "$out"

# ---------------------------------------------------------------- self-hosted hook shims
self_host_dir="$WORK/self-host"
self_host_tools="$WORK/self-host-tools"
new_git_repo "$self_host_dir"
mkdir -p "$self_host_dir/skills" "$self_host_dir/work/nested" "$self_host_tools"
ln -s "$ROOT/skills/strict-git-repo" "$self_host_dir/skills/strict-git-repo"
for tool in node git sh dirname; do
  ln -s "$(command -v "$tool")" "$self_host_tools/$tool"
done
for fallback in strict-git-repo npx; do
  printf '#!/bin/sh\necho "unexpected fallback: %s" >&2\nexit 99\n' "$fallback" > "$self_host_tools/$fallback"
  chmod +x "$self_host_tools/$fallback"
done
run_cli "$self_host_dir" init --yes --claude-hooks --no-commit
check_rc "self-host init exits 0" 0 "$rc"
printf 'seed\n' > "$self_host_dir/README"
git -C "$self_host_dir" add README
run_in "$self_host_dir" git commit -m "feat: bootstrap"
check_rc "self-host bootstrap commit succeeds" 0 "$rc"

run_self_host() {
  local dir="$1"
  shift
  out="$(cd "$dir" && env -u STRICT_GIT_REPO_BIN PATH="$self_host_tools" "$@" 2>&1)"
  rc=$?
}

run_self_host_guard() {
  local dir="$1"
  local payload="$2"
  local shim="$3"
  out="$(cd "$dir" && printf '%s' "$payload" | env -u STRICT_GIT_REPO_BIN PATH="$self_host_tools" "$shim" 2>&1)"
  rc=$?
}

run_self_host "$self_host_dir/work/nested" "$self_host_dir/.githooks/pre-commit"
check_rc "self-host pre-commit blocks main from a subdirectory" 1 "$rc"
contains "self-host pre-commit executes the local source CLI" "do not commit directly on 'main'" "$out"
not_contains "self-host pre-commit skips fallback CLIs" "unexpected fallback" "$out"

git -C "$self_host_dir" switch -q -c feat/self-host
printf 'change\n' >> "$self_host_dir/README"
git -C "$self_host_dir" add README
run_self_host "$self_host_dir/work/nested" "$self_host_dir/.githooks/pre-commit"
check_rc "self-host pre-commit passes on a feature branch from a subdirectory" 0 "$rc"
check "self-host pre-commit is silent on success" "$out" ""

self_host_guard="$self_host_dir/.githooks/strict-git-repo-agent-guard"
run_self_host_guard "$self_host_dir/work/nested" "$(guard_payload Bash 'git status')" "$self_host_guard"
check_rc "self-host agent guard allows git status from a subdirectory" 0 "$rc"
check "self-host agent guard allow is silent" "$out" ""

run_self_host_guard "$self_host_dir/work/nested" "$(guard_payload Bash 'git commit --no-verify')" "$self_host_guard"
check_rc "self-host agent guard blocks --no-verify from a subdirectory" 2 "$rc"
contains "self-host agent guard executes the local source CLI" "--no-verify" "$out"
contains "self-host agent guard gives a next step" "Next step:" "$out"
not_contains "self-host agent guard skips fallback CLIs" "unexpected fallback" "$out"

# ---------------------------------------------------------------- real git hooks
boot_dir="$WORK/hook-bootstrap"
new_git_repo "$boot_dir"
run_cli "$boot_dir" init --yes --no-commit
printf 'hello\n' > "$boot_dir/README"
git -C "$boot_dir" add README
run_in "$boot_dir" git commit -m "feat: bootstrap"
check_rc "bootstrap commit on main succeeds" 0 "$rc"
check "bootstrap commit landed" "$(git -C "$boot_dir" log -1 --format=%s)" "feat: bootstrap"
printf 'more\n' >> "$boot_dir/README"
git -C "$boot_dir" add README
run_in "$boot_dir" git commit -m "feat: more"
check_rc "direct commit on main is blocked" 1 "$rc"
contains "direct commit offers git switch" "git switch -c" "$out"
check "blocked direct commit does not land" "$(git -C "$boot_dir" log -1 --format=%s)" "feat: bootstrap"
git -C "$boot_dir" reset -q --hard

msg_dir="$WORK/hook-msg"
new_git_repo "$msg_dir"
run_cli "$msg_dir" init --yes --no-commit
printf 'base\n' > "$msg_dir/README"
git -C "$msg_dir" add README
run_in "$msg_dir" git commit -m "feat: bootstrap"
git -C "$msg_dir" switch -q -c feat/msg
printf 'work\n' > "$msg_dir/work.txt"
git -C "$msg_dir" add work.txt
run_in "$msg_dir" git commit -m "wip"
check_rc "commit-msg blocks wip" 1 "$rc"
contains "wip is named" 'not a Conventional Commit: "wip"' "$out"
run_in "$msg_dir" git commit -m "fixup! foo"
check_rc "commit-msg blocks fixup!" 1 "$rc"
contains "fixup! is named" 'not a Conventional Commit: "fixup! foo"' "$out"
check "rejected subjects do not land" "$(git -C "$msg_dir" log -1 --format=%s)" "feat: bootstrap"
run_in "$msg_dir" git commit -m "feat: ok"
check_rc "conventional commit passes" 0 "$rc"
check "conventional commit lands" "$(git -C "$msg_dir" log -1 --format=%s)" "feat: ok"

ver_dir="$WORK/hook-version"
new_git_repo "$ver_dir"
run_cli "$ver_dir" init --yes --no-commit
write_versions "$ver_dir" 1.0.0
git -C "$ver_dir" add -A
run_in "$ver_dir" git commit -m "feat: bootstrap"
git -C "$ver_dir" switch -q -c feat/versions
for file in package.json pyproject.toml Cargo.toml VERSION; do
  bump_version_file "$ver_dir/$file" 1.0.1
  git -C "$ver_dir" add -- "$file"
  before="$(git -C "$ver_dir" rev-parse HEAD)"
  run_in "$ver_dir" git commit -m "feat: bump $file"
  check_rc "pre-commit blocks $file" 1 "$rc"
  contains "pre-commit names $file" "$file" "$out"
  contains "pre-commit calls $file a hand edit" "outside a release commit" "$out"
  check "blocked $file commit does not land" "$(git -C "$ver_dir" rev-parse HEAD)" "$before"
  git -C "$ver_dir" checkout -q HEAD -- "$file"
done
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.argv[1];
  const data = JSON.parse(readFileSync(file, "utf8"));
  data.dependencies["left-pad"] = "1.2.3";
  writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
' "$ver_dir/package.json"
git -C "$ver_dir" add package.json
run_in "$ver_dir" git commit -m "chore: bump left-pad"
check_rc "dependency-only package.json edit passes" 0 "$rc"
check "dependency edit keeps the package version" "$(node -p 'require(process.argv[1]).version' "$ver_dir/package.json")" 1.0.0

init_ver_dir="$WORK/hook-initial-version"
mkdir -p "$init_ver_dir"
run_cli "$init_ver_dir" init --yes
check_rc "initial-version repo init exits 0" 0 "$rc"
check "initial-version root commit without version files succeeds" "$(git -C "$init_ver_dir" log -1 --format=%s)" "chore: initialize repository"
git -C "$init_ver_dir" switch -q -c feat/prompt-proxy

cat > "$init_ver_dir/Cargo.toml" <<'EOF'
[package]
name = "x"
version = "not-semver"
edition = "2021"
EOF
git -C "$init_ver_dir" add Cargo.toml
before="$(git -C "$init_ver_dir" rev-parse HEAD)"
run_in "$init_ver_dir" git commit -m "feat: add broken cargo"
check_rc "initial invalid Cargo.toml version is blocked" 1 "$rc"
contains "initial invalid Cargo.toml names semver error" "not MAJOR.MINOR.PATCH" "$out"
check "blocked invalid Cargo.toml does not land" "$(git -C "$init_ver_dir" rev-parse HEAD)" "$before"

cat > "$init_ver_dir/Cargo.toml" <<'EOF'
[package]
name = "x"
version = "0.1.0"
edition = "2021"
EOF
write_package "$init_ver_dir" 0.2.0
git -C "$init_ver_dir" add Cargo.toml package.json
run_in "$init_ver_dir" git commit -m "feat: add disagreeing manifests"
check_rc "initial disagreeing manifests are blocked" 1 "$rc"
contains "initial disagreeing manifests report disagreement" "version fields disagree" "$out"
check "blocked disagreeing manifests do not land" "$(git -C "$init_ver_dir" rev-parse HEAD)" "$before"
git -C "$init_ver_dir" reset -q HEAD -- package.json
rm -f "$init_ver_dir/package.json"

run_in "$init_ver_dir" env STRICT_GIT_REPO_RELEASE=1 git commit -m "chore(release): v0.1.0"
check_rc "release commit adding Cargo.toml stays blocked" 1 "$rc"
contains "release commit adding Cargo.toml explains existing-only rule" "only change an existing version field" "$out"
check "blocked release add does not land" "$(git -C "$init_ver_dir" rev-parse HEAD)" "$before"

run_in "$init_ver_dir" git commit -m "feat: add x"
check_rc "initial Cargo.toml introduction on feature branch succeeds" 0 "$rc"
check "initial Cargo.toml commit landed" "$(git -C "$init_ver_dir" log -1 --format=%s)" "feat: add x"
run_cli "$init_ver_dir" check --base main --pr-title "feat: add x"
check_rc "check accepts initial Cargo.toml introduction PR" 0 "$rc"

write_package "$init_ver_dir" 0.1.0
git -C "$init_ver_dir" add package.json
run_in "$init_ver_dir" git commit -m "feat: add matching package.json"
check_rc "adding matching package.json after initial version succeeds" 0 "$rc"

cat > "$init_ver_dir/pyproject.toml" <<'EOF'
[project]
name = "x"
version = "0.2.0"
EOF
git -C "$init_ver_dir" add pyproject.toml
before="$(git -C "$init_ver_dir" rev-parse HEAD)"
run_in "$init_ver_dir" git commit -m "feat: add mismatched pyproject.toml"
check_rc "adding mismatched pyproject.toml after version exists is blocked" 1 "$rc"
contains "mismatched pyproject.toml is called a hand edit" "outside a release commit" "$out"
check "blocked mismatched pyproject.toml does not land" "$(git -C "$init_ver_dir" rev-parse HEAD)" "$before"
git -C "$init_ver_dir" reset -q HEAD -- pyproject.toml
rm -f "$init_ver_dir/pyproject.toml"

bump_version_file "$init_ver_dir/Cargo.toml" 0.1.1
git -C "$init_ver_dir" add Cargo.toml
run_in "$init_ver_dir" git commit -m "feat: bump cargo manually"
check_rc "hand-editing Cargo.toml after initial introduction is blocked" 1 "$rc"
contains "hand-edited Cargo.toml is called a hand edit" "outside a release commit" "$out"
git -C "$init_ver_dir" checkout -q HEAD -- Cargo.toml

git -C "$init_ver_dir" rm -q Cargo.toml
run_in "$init_ver_dir" git commit -m "chore: remove cargo"
check_rc "deleting Cargo.toml outside a release commit is blocked" 1 "$rc"
contains "deleted Cargo.toml is named" "deletes Cargo.toml outside a release commit" "$out"
git -C "$init_ver_dir" reset -q HEAD -- Cargo.toml
git -C "$init_ver_dir" checkout -q HEAD -- Cargo.toml

run_cli "$init_ver_dir" check --base main --pr-title "feat: add x"
check_rc "check accepts branch with initial Cargo.toml and matching package.json" 0 "$rc"

git -C "$init_ver_dir" switch -q main
run_in "$init_ver_dir" git merge --no-ff feat/prompt-proxy -m "Merge branch 'feat/prompt-proxy'"
check_rc "merging initial-version branch into main succeeds" 0 "$rc"
doctor_json "$init_ver_dir" --offline --strict
check_rc "doctor --strict passes after initial Cargo.toml merge" 0 "$rc"
check_id "doctor version hygiene passes after initial Cargo.toml merge" versionHygiene PASS

run_cli "$init_ver_dir" release patch
check_rc "release patch after initial Cargo.toml introduction succeeds" 0 "$rc"
check "release patch bumped Cargo.toml to 0.1.1" "$(grep -E '^version = ' "$init_ver_dir/Cargo.toml")" 'version = "0.1.1"'
check "release patch bumped package.json to 0.1.1" "$(node -p 'require(process.argv[1]).version' "$init_ver_dir/package.json")" 0.1.1
run_cli "$init_ver_dir" check --tag v0.1.1
check_rc "check --tag accepts release after initial Cargo.toml" 0 "$rc"
doctor_json "$init_ver_dir" --offline --strict
check_rc "doctor --strict passes after release" 0 "$rc"
check_id "doctor version hygiene passes after release" versionHygiene PASS
check_id "doctor release tags pass after release" releaseTags PASS

cat > "$init_ver_dir/pyproject.toml" <<'EOF'
[project]
name = "x"
version = "0.1.2"
EOF
bump_version_file "$init_ver_dir/Cargo.toml" 0.1.2
bump_version_file "$init_ver_dir/package.json" 0.1.2
git -C "$init_ver_dir" add Cargo.toml package.json pyproject.toml
before="$(git -C "$init_ver_dir" rev-parse HEAD)"
run_in "$init_ver_dir" env STRICT_GIT_REPO_RELEASE=1 git commit -m "chore(release): v0.1.2"
check_rc "release commit adding pyproject.toml when version exists is blocked" 1 "$rc"
contains "release commit adding pyproject.toml explains existing-only rule" "only change an existing version field" "$out"
check "blocked release commit adding pyproject.toml does not land" "$(git -C "$init_ver_dir" rev-parse HEAD)" "$before"
git -C "$init_ver_dir" reset -q --hard HEAD
rm -f "$init_ver_dir/pyproject.toml"

bump_version_file "$init_ver_dir/Cargo.toml" 0.1.0
bump_version_file "$init_ver_dir/package.json" 0.1.0
git -C "$init_ver_dir" add Cargo.toml package.json
run_in "$init_ver_dir" env STRICT_GIT_REPO_RELEASE=1 git commit -m "chore(release): v0.1.0"
check_rc "release commit regressing version stays blocked" 1 "$rc"
contains "regressing release commit explains increase rule" "must increase" "$out"
git -C "$init_ver_dir" reset -q --hard HEAD

init_pkg_dir="$WORK/hook-initial-pkg"
mkdir -p "$init_pkg_dir"
run_cli "$init_pkg_dir" init --yes
git -C "$init_pkg_dir" switch -q -c feat/add-pkg
write_package "$init_pkg_dir" 0.1.0
git -C "$init_pkg_dir" add package.json
run_in "$init_pkg_dir" git commit -m "feat: add package.json"
check_rc "initial package.json introduction on feature branch succeeds" 0 "$rc"
run_cli "$init_pkg_dir" check --base main --pr-title "feat: add package.json"
check_rc "check accepts initial package.json introduction PR" 0 "$rc"
git -C "$init_pkg_dir" switch -q -c feat/sneak-after-init
bump_version_file "$init_pkg_dir/package.json" 0.2.0
git -C "$init_pkg_dir" add package.json
git -C "$init_pkg_dir" -c core.hooksPath=/dev/null commit -qm "feat: sneak bump after init"
run_cli "$init_pkg_dir" check --base main --pr-title "feat: sneak bump after init"
check_rc "check rejects manual bump after initial introduction in same PR" 1 "$rc"
contains "check names manual bump after initial introduction" "outside a release commit" "$out"
git -C "$init_pkg_dir" switch -q main
git -C "$init_pkg_dir" merge -q --ff-only feat/add-pkg
doctor_json "$init_pkg_dir" --offline --strict
check_rc "doctor --strict passes on ff-merged initial package.json commit" 0 "$rc"
check_id "doctor version hygiene passes on single-parent initial package.json" versionHygiene PASS

init_rel_plain="$WORK/hook-initial-release-plain"
mkdir -p "$init_rel_plain"
run_cli "$init_rel_plain" init --yes
run_cli "$init_rel_plain" release patch
check_rc "release patch from versionless repo creates VERSION" 0 "$rc"
check "versionless release writes 0.0.1 to VERSION" "$(tr -d '[:space:]' < "$init_rel_plain/VERSION")" 0.0.1
run_cli "$init_rel_plain" check --tag v0.0.1
check_rc "check --tag accepts versionless initial plain release" 0 "$rc"
doctor_json "$init_rel_plain" --offline --strict
check_rc "doctor --strict passes after versionless initial plain release" 0 "$rc"
check_id "doctor version hygiene passes after versionless plain release" versionHygiene PASS
check_id "doctor release tags pass after versionless plain release" releaseTags PASS

merge_dir="$WORK/hook-merge"
new_git_repo "$merge_dir"
run_cli "$merge_dir" init --yes --no-commit
write_package "$merge_dir" 1.0.0
printf 'base\n' > "$merge_dir/README"
git -C "$merge_dir" add -A
run_in "$merge_dir" git commit -m "feat: bootstrap"
git -C "$merge_dir" switch -q -c feat/merge1
printf 'merged\n' > "$merge_dir/merged.txt"
git -C "$merge_dir" add merged.txt
run_in "$merge_dir" git commit -m "feat: prepare merge"
git -C "$merge_dir" switch -q main
run_in "$merge_dir" git merge --no-ff feat/merge1 -m "Merge branch 'feat/merge1'"
check_rc "no-ff merge commit on main succeeds" 0 "$rc"
check "merge commit subject landed" "$(git -C "$merge_dir" log -1 --format=%s)" "Merge branch 'feat/merge1'"
merge_head="$(git -C "$merge_dir" rev-parse HEAD)"
git -C "$merge_dir" switch -q -c feat/merge2
printf 'more\n' > "$merge_dir/more.txt"
git -C "$merge_dir" add more.txt
run_in "$merge_dir" git commit -m "feat: more merge"
git -C "$merge_dir" switch -q main
git -C "$merge_dir" merge --no-ff --no-commit feat/merge2 >/dev/null 2>&1
bump_version_file "$merge_dir/package.json" 9.9.9
git -C "$merge_dir" add package.json
run_in "$merge_dir" git commit -m "Merge branch 'feat/merge2'"
check_rc "merge-time version edit is blocked" 1 "$rc"
contains "merge-time version edit is a hand edit" "outside a release commit" "$out"
check "blocked merge leaves HEAD" "$(git -C "$merge_dir" rev-parse HEAD)" "$merge_head"
git -C "$merge_dir" merge --abort >/dev/null

rel_msg_dir="$WORK/hook-release-msg"
new_git_repo "$rel_msg_dir"
run_cli "$rel_msg_dir" init --yes --no-commit
write_versions "$rel_msg_dir" 1.0.0
git -C "$rel_msg_dir" add -A
run_in "$rel_msg_dir" git commit -m "feat: bootstrap"
git -C "$rel_msg_dir" switch -q -c feat/release
for file in package.json pyproject.toml Cargo.toml VERSION; do
  bump_version_file "$rel_msg_dir/$file" 1.0.1
done
printf 'notes\n' > "$rel_msg_dir/notes.txt"
git -C "$rel_msg_dir" add package.json pyproject.toml Cargo.toml VERSION notes.txt
before="$(git -C "$rel_msg_dir" rev-parse HEAD)"
run_in "$rel_msg_dir" env STRICT_GIT_REPO_RELEASE=1 git commit -m "chore(release): v1.0.1"
check_rc "release commit with an extra file is blocked" 1 "$rc"
contains "extra file is blocked by commit-msg" "[commit-msg]" "$out"
contains "extra file is named" "notes.txt" "$out"
contains "release commits are limited to version files" "may only change version files" "$out"
check "rejected release commit does not land" "$(git -C "$rel_msg_dir" rev-parse HEAD)" "$before"

push_dir="$WORK/hook-push"
push_remote="$WORK/push-remote.git"
new_git_repo "$push_dir"
git init -q --bare -b main "$push_remote"
run_cli "$push_dir" init --yes --no-commit
write_versions "$push_dir" 1.0.0
printf 'hello\n' > "$push_dir/README"
git -C "$push_dir" add -A
run_in "$push_dir" git commit -m "feat: bootstrap"
git -C "$push_dir" remote add origin "$push_remote"
run_in "$push_dir" git push origin main
check_rc "initial push of main succeeds" 0 "$rc"
git -C "$push_dir" switch -q -c feat/push
printf 'side\n' > "$push_dir/side.txt"
git -C "$push_dir" add side.txt
run_in "$push_dir" git commit -m "feat: side work"
git -C "$push_dir" switch -q main
run_in "$push_dir" git merge --no-ff feat/push -m "Merge branch 'feat/push'"
run_in "$push_dir" git push origin main
check_rc "fast-forward push to main succeeds" 0 "$rc"
local_main="$(git -C "$push_dir" rev-parse HEAD)"
remote_main="$(git -C "$push_dir" ls-remote origin refs/heads/main | awk '{print $1}')"
check "fast-forward push updates the remote" "$remote_main" "$local_main"
git -C "$push_dir" reset -q --hard HEAD~1
run_in "$push_dir" git push --force origin main
check_rc "force-push of main is blocked" 1 "$rc"
contains "force-push is named" "force-push to 'main' is not allowed" "$out"
check "blocked force-push leaves the remote" "$(git -C "$push_dir" ls-remote origin refs/heads/main | awk '{print $1}')" "$local_main"
git -C "$push_dir" reset -q --hard origin/main
run_in "$push_dir" git push origin --delete main
check_rc "deleting main is blocked" 1 "$rc"
contains "deleting main is named" "deleting 'main' is not allowed" "$out"
check "blocked delete leaves the remote" "$(git -C "$push_dir" ls-remote origin refs/heads/main | awk '{print $1}')" "$local_main"
git -C "$push_dir" tag v9.9.9
run_in "$push_dir" git push origin v9.9.9
check_rc "non-release tag push is blocked" 1 "$rc"
contains "non-release tag is named" "tag v9.9.9 points at" "$out"
if [[ -n "$(git -C "$push_dir" ls-remote origin refs/tags/v9.9.9)" ]]; then
  bad "blocked tag was published"
else
  ok "blocked tag stays local"
fi
git -C "$push_dir" tag -d v9.9.9 >/dev/null
run_cli "$push_dir" release patch
check_rc "release on the hooked repo succeeds" 0 "$rc"
run_in "$push_dir" git push origin v1.0.1
check_rc "valid release tag push succeeds" 0 "$rc"
if [[ -n "$(git -C "$push_dir" ls-remote origin refs/tags/v1.0.1)" ]]; then
  ok "valid release tag is published"
else
  bad "valid release tag was not published"
fi

# ---------------------------------------------------------------- agent guard
agent_dir="$WORK/agent-guard"
new_git_repo "$agent_dir"
run_cli "$agent_dir" init --yes --claude-hooks --no-commit
printf 'agent\n' > "$agent_dir/README"
git -C "$agent_dir" add README
run_in "$agent_dir" git commit -m "feat: bootstrap"
agent_shim="$agent_dir/.githooks/strict-git-repo-agent-guard"
git -C "$agent_dir" switch -q -c feat/agent
expect_block "commit --no-verify" "git commit --no-verify" "--no-verify"
expect_block "commit -n" "git commit -n" "--no-verify"
expect_block "commit -an" "git commit -an" "--no-verify"
expect_block "HUSKY=0" "HUSKY=0 git commit" "disable Git hooks"
expect_block "STRICT_GIT_REPO_RELEASE=1" "STRICT_GIT_REPO_RELEASE=1 git commit" "STRICT_GIT_REPO_RELEASE"
expect_block "hooksPath override" "git -c core.hooksPath=/tmp commit" "disable Git hooks"
expect_block "hooksPath config" "git config core.hooksPath /tmp" "disable Git hooks"
expect_block "force-push main" "git push --force origin main" "Force-push to 'main'"
expect_block "manual tag" "git tag v1.2.3" "npx strict-git-repo release"
expect_block "manual pre-release tag" "git tag v1.2.3-rc.1" "npx strict-git-repo release"
expect_block "bash -c no-verify" "bash -c \"git commit --no-verify -m 'fix: x'\"" "--no-verify"
expect_block "switch to main then commit" "git switch main && git commit" "do not commit directly on 'main'"
expect_allow "message mentions --no-verify" "git commit -m \"feat: explain --no-verify\""
expect_allow "push dry-run of a feature branch" "git push -n origin feat/x"
expect_allow "ordinary push of main" "git push origin main"
expect_block "env -S command string" "env -S \"git commit --no-verify -m 'fix: x'\"" "--no-verify"
expect_block "env --split-string command string" "env --split-string \"git commit --no-verify -m 'fix: x'\"" "--no-verify"
expect_block "env --split-string= command string" "env --split-string=\"git commit --no-verify -m 'fix: x'\"" "--no-verify"
expect_block "GIT_CONFIG_COUNT hooksPath" "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp git commit" "disable Git hooks"
expect_block "GIT_CONFIG_KEY hooksPath without count" "GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp git commit" "disable Git hooks"
expect_block "GIT_CONFIG_PARAMETERS hooksPath" "GIT_CONFIG_PARAMETERS='core.hooksPath=/tmp' git commit" "disable Git hooks"
expect_block "GIT_CONFIG_PARAMETERS alias" "GIT_CONFIG_PARAMETERS='alias.ci=commit --no-verify' git ci" "disable Git hooks"
expect_block "subshell commit" "(git commit --no-verify -m 'fix: x')" "--no-verify"
expect_block "command substitution" "echo \$(git commit --no-verify -m 'fix: x')" "--no-verify"
expect_block "backtick substitution" "echo \`git commit --no-verify -m 'fix: x'\`" "--no-verify"
expect_block "eval command" "eval \"git commit --no-verify -m 'fix: x'\"" "--no-verify"
expect_block "temporary alias commit" "git -c alias.ci='commit --no-verify' ci" "disable Git hooks"
expect_block "temporary alias push" "git -c alias.p='push --force origin main' p" "disable Git hooks"
expect_block "config-env alias" "git --config-env=alias.ci=CI_ALIAS ci" "disable Git hooks"
expect_block "push delete main" "git push -d origin main" "Deleting 'main'"
expect_block "push --delete main" "git push --delete origin main" "Deleting 'main'"
expect_block "push empty source main" "git push origin :main" "Deleting 'main'"
expect_block "push empty full ref main" "git push origin :refs/heads/main" "Deleting 'main'"
expect_block "push empty source main without a remote" "git push :main" "Deleting 'main'"
expect_allow "push delete feature branch" "git push -d origin feat/old"
expect_allow "push empty source feature branch" "git push origin :feat/old"
expect_allow "tag listing" "git tag -l"
git -C "$agent_dir" switch -q main
expect_block "commit on main" "git commit" "do not commit directly on 'main'"
expect_allow "switch -c then commit" "git switch -c feat/ok && git commit -m \"feat: ok\""
run_guard "$agent_dir" "$(guard_payload Edit 'git commit --no-verify')" "$agent_shim"
check_rc "non-Bash tool is allowed" 0 "$rc"
check "non-Bash tool is silent" "$out" ""
out="$(cd "$agent_dir" && printf '%s' '{' | "$agent_shim" 2>&1)"
rc=$?
check_rc "malformed JSON is allowed" 0 "$rc"
check "malformed JSON is silent" "$out" ""
mkdir -p "$notgit"
run_guard "$notgit" "$(guard_payload Bash 'git commit --no-verify')" "$agent_shim"
check_rc "non-git cwd is allowed" 0 "$rc"
check "non-git cwd is silent" "$out" ""

# ---------------------------------------------------------------- check
toml_dir="$WORK/toml-multiline"
new_git_repo "$toml_dir"
cat > "$toml_dir/pyproject.toml" <<'EOF'
[project]
name = "demo"
classifiers = [
  "[demo] first",
  "[demo] second",
]
description = """
[not-a-section]
still the description
"""
version = "1.0.0"
EOF
git -C "$toml_dir" add pyproject.toml
qcommit "$toml_dir" "feat: add pyproject"
node --input-type=module -e '
  import { readFileSync, writeFileSync } from "node:fs";
  const file = process.argv[1];
  writeFileSync(file, readFileSync(file, "utf8").replace("demo", "renamed"));
' "$toml_dir/pyproject.toml"
git -C "$toml_dir" add pyproject.toml
qcommit "$toml_dir" "docs: rename description"
doctor_json "$toml_dir"
check_id "TOML multiline arrays and strings keep the section open" versionHygiene PASS
run_cli "$toml_dir" release patch
check_rc "TOML multiline release succeeds" 0 "$rc"
check "TOML multiline release bumps the version" "$(grep -E '^version = ' "$toml_dir/pyproject.toml")" 'version = "1.0.1"'
check "TOML multiline arrays are preserved" "$(grep -cF '"[demo] first"' "$toml_dir/pyproject.toml")" 1
check "TOML multiline strings are preserved" "$(grep -cF '[not-a-section]' "$toml_dir/pyproject.toml")" 1

cargo_ws="$WORK/cargo-workspace"
new_git_repo "$cargo_ws"
cat > "$cargo_ws/Cargo.toml" <<'EOF'
[workspace]
members = ["crates/demo"]

[workspace.package]
version = "1.2.3"
edition = "2021"
EOF
write_package "$cargo_ws" 1.2.3
git -C "$cargo_ws" add Cargo.toml package.json
qcommit "$cargo_ws" "feat: add workspace"
doctor_json "$cargo_ws"
check_id "Cargo workspace package version is tracked" versionHygiene PASS
run_cli "$cargo_ws" release patch
check_rc "Cargo workspace release succeeds" 0 "$rc"
check "Cargo workspace version is bumped" "$(grep -E '^version = ' "$cargo_ws/Cargo.toml")" 'version = "1.2.4"'
check "Cargo workspace release bumps package.json" "$(node -p 'require(process.argv[1]).version' "$cargo_ws/package.json")" 1.2.4

inherited_check="$(node --input-type=module -e '
  import { readVersionFromContent, replaceVersionInContent } from "./skills/strict-git-repo/lib/version-files.mjs";
  const rule = { path: "Cargo.toml", type: "toml", section: "package", fallbackSection: "workspace.package" };
  const inherited = "[package]\nname = \"demo\"\nversion.workspace = true\n";
  const inline = "[package]\nname = \"demo\"\nversion = { workspace = true }\n";
  const root = "[workspace]\nmembers = []\n\n[workspace.package]\nversion = \"2.0.0\"\n";
  const read = (text) => readVersionFromContent(text, rule);
  const wrote = replaceVersionInContent(inherited, rule, "3.0.0");
  process.stdout.write([
    read(inherited),
    read(inline),
    read(root),
    wrote === inherited ? "unchanged" : "changed",
  ].map((value) => (value === null ? "null" : String(value))).join(" "));
')"
check "Cargo workspace inheritance is skipped safely" "$inherited_check" "null null 2.0.0 unchanged"

check_ok="$WORK/check-ok"
new_git_repo "$check_ok"
write_package "$check_ok" 1.0.0
git -C "$check_ok" add package.json
qcommit "$check_ok" "feat: initial app"
printf 'notes\n' > "$check_ok/notes.txt"
git -C "$check_ok" add notes.txt
qcommit "$check_ok" "docs: add notes"
run_cli "$check_ok" check --base HEAD~1
check_rc "check accepts a valid range" 0 "$rc"
contains "check reports ok" "check: ok" "$out"
run_cli "$check_ok" check --range HEAD~1..HEAD
check_rc "check accepts an explicit range" 0 "$rc"
run_cli "$check_ok" check
check_rc "check defaults to HEAD^..HEAD" 0 "$rc"
run_cli "$check_ok" check --json --base HEAD~1
check_rc "check --json exits 0 for a valid range" 0 "$rc"
check_json="$(node -e '
  const report = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const keys = Object.keys(report).sort().join(",");
  const failures = Array.isArray(report.failures) ? report.failures.length : "no";
  process.stdout.write(report.ok === true && keys === "failures,ok" && failures === 0 ? "ok" : keys + " " + failures);
' <<<"$out")"
check "check --json is { ok, failures }" "$check_json" ok
run_cli "$check_ok" check --base HEAD~1 --pr-title "update stuff"
check_rc "check rejects a non-Conventional PR title" 1 "$rc"
contains "bad PR title is named" "PR title is not a Conventional Commit" "$out"
run_cli "$check_ok" check --base HEAD~1 --pr-title "docs: add notes"
check_rc "check accepts a Conventional PR title" 0 "$rc"
run_cli "$check_ok" check --base HEAD~1 --range HEAD~1..HEAD
check_rc "check rejects both --base and --range" 1 "$rc"
contains "mixed range flags are named" "pass either --base or --range" "$out"

check_bad="$WORK/check-bad"
new_git_repo "$check_bad"
printf 'bad\n' > "$check_bad/README"
git -C "$check_bad" add README
qcommit "$check_bad" "feat: initial app"
git -C "$check_bad" commit --allow-empty -qm "wip"
run_cli "$check_bad" check --base HEAD~1
check_rc "check rejects a non-Conventional commit" 1 "$rc"
contains "bad commit is named" "not a Conventional Commit" "$out"

check_hand="$WORK/check-hand"
new_git_repo "$check_hand"
write_package "$check_hand" 1.0.0
git -C "$check_hand" add package.json
qcommit "$check_hand" "feat: initial app"
bump_version_file "$check_hand/package.json" 1.0.1
git -C "$check_hand" add package.json
qcommit "$check_hand" "feat: bump version"
run_cli "$check_hand" check --base HEAD~1
check_rc "check rejects a hand-edited version" 1 "$rc"
contains "hand-edited version is named" "outside a release commit" "$out"

check_reg="$WORK/check-regression"
new_git_repo "$check_reg"
write_package "$check_reg" 1.0.1
git -C "$check_reg" add package.json
qcommit "$check_reg" "feat: initial app"
bump_version_file "$check_reg/package.json" 1.0.0
git -C "$check_reg" add package.json
qcommit "$check_reg" "chore(release): v1.0.0"
run_cli "$check_reg" check --base HEAD~1
check_rc "check rejects a version regression" 1 "$rc"
contains "version regression is named" "regressed from 1.0.1 to 1.0.0" "$out"

check_extra="$WORK/check-extra"
new_git_repo "$check_extra"
write_package "$check_extra" 1.0.0
git -C "$check_extra" add package.json
qcommit "$check_extra" "feat: initial app"
bump_version_file "$check_extra/package.json" 1.0.1
mkdir -p "$check_extra/scripts"
printf 'echo build\n' > "$check_extra/scripts/build.sh"
git -C "$check_extra" add package.json scripts/build.sh
qcommit "$check_extra" "chore(release): v1.0.1"
run_cli "$check_extra" check --base HEAD~1
check_rc "check rejects a release commit with an extra script" 1 "$rc"
contains "extra script is named" "scripts/build.sh" "$out"
run_cli "$check_extra" check --json --base HEAD~1
check_rc "check --json exits 1 on failure" 1 "$rc"
fail_json="$(node -e '
  const report = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  const item = report.failures && report.failures[0];
  process.stdout.write(report.ok === false && item && item.rule && item.message ? "ok" : "bad");
' <<<"$out")"
check "check --json failures include rule and message" "$fail_json" ok

check_multi="$WORK/check-multi-release"
new_git_repo "$check_multi"
write_package "$check_multi" 1.0.0
git -C "$check_multi" add package.json
qcommit "$check_multi" "feat: initial app"
for version in 1.0.1 1.0.2; do
  bump_version_file "$check_multi/package.json" "$version"
  git -C "$check_multi" add package.json
  qcommit "$check_multi" "chore(release): v$version"
done
run_cli "$check_multi" check --base HEAD~2 --pr-title "chore(release): v1.0.2"
check_rc "check keeps the newest release in a multi-release PR" 0 "$rc"
contains "multi-release PR reports ok" "check: ok" "$out"
run_cli "$check_multi" check --base HEAD~2 --pr-title "chore(release): v1.0.1"
check_rc "check rejects the older release title" 1 "$rc"
contains "older release title is named" 'chore(release): v1.0.2' "$out"

check_merge="$WORK/check-merge-version"
new_git_repo "$check_merge"
write_package "$check_merge" 1.0.0
git -C "$check_merge" add package.json
qcommit "$check_merge" "feat: initial app"
git -C "$check_merge" switch -q -c feat/merge-version
bump_version_file "$check_merge/package.json" 1.0.1
git -C "$check_merge" add package.json
qcommit "$check_merge" "feat: bump on branch"
git -C "$check_merge" switch -q main
git -C "$check_merge" merge --no-ff feat/merge-version -qm "Merge branch 'feat/merge-version'"
run_cli "$check_merge" check --base HEAD~1
check_rc "check rejects a no-ff merge version edit" 1 "$rc"
contains "no-ff merge check names the version edit" "outside a release commit" "$out"

run_cli "$tag_bad" check --tag v1.2.3
check_rc "check --tag rejects a non-release tag" 1 "$rc"
contains "check names the bad tag" 'not "chore(release): v1.2.3"' "$out"
run_cli "$tag_ok" check --tag v1.0.1
check_rc "check --tag accepts a release tag" 0 "$rc"
contains "check accepts the release tag" "check: ok" "$out"
run_cli "$tag_ok" check --tag v1.0.1 --json
tag_json="$(node -e '
  const report = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  process.stdout.write(report.ok === true && Array.isArray(report.failures) && report.failures.length === 0 ? "ok" : "bad");
' <<<"$out")"
check "check --tag --json reports ok" "$tag_json" ok

# ---------------------------------------------------------------- release and changelog
release_dir="$WORK/release"
new_git_repo "$release_dir"
run_cli "$release_dir" init --yes --no-commit
write_versions "$release_dir" 1.0.0
cat > "$release_dir/CHANGELOG.md" <<'EOF'
# Changelog

## v0.9.0 (2020-01-01)

### Features

- legacy seed
EOF
git -C "$release_dir" add -A
run_in "$release_dir" git commit -m "feat: initial app"
git -C "$release_dir" switch -q -c feat/fix-crash
printf 'fix\n' > "$release_dir/fix.txt"
git -C "$release_dir" add fix.txt
run_in "$release_dir" git commit -m "fix(parser): stop crash"
git -C "$release_dir" switch -q main
run_in "$release_dir" git merge --no-ff feat/fix-crash -m "Merge branch 'feat/fix-crash'"
git -C "$release_dir" switch -q -c feat/docs
printf 'docs\n' > "$release_dir/docs.txt"
git -C "$release_dir" add docs.txt
run_in "$release_dir" git commit -m "docs: update readme"
git -C "$release_dir" switch -q main
run_in "$release_dir" git merge --no-ff feat/docs -m "Merge branch 'feat/docs'"
git -C "$release_dir" switch -q -c feat/break
printf 'break\n' > "$release_dir/break.txt"
git -C "$release_dir" add break.txt
run_in "$release_dir" git commit -m "feat!: drop legacy api"
git -C "$release_dir" switch -q main
run_in "$release_dir" git merge --no-ff feat/break -m "Merge branch 'feat/break'"
release_head="$(git -C "$release_dir" rev-parse HEAD)"
run_cli "$release_dir" release patch --dry-run
check_rc "release --dry-run exits 0" 0 "$rc"
contains "release --dry-run shows the bump" "1.0.0 -> 1.0.1" "$out"
contains "release --dry-run shows the commit" "chore(release): v1.0.1" "$out"
contains "release --dry-run previews breaking changes" "### Breaking Changes" "$out"
contains "release --dry-run previews features" "### Features" "$out"
contains "release --dry-run previews fixes" "### Fixes" "$out"
contains "release --dry-run previews other" "### Other" "$out"
contains "release --dry-run writes nothing" "dry run; nothing was written" "$out"
check "release --dry-run leaves HEAD" "$(git -C "$release_dir" rev-parse HEAD)" "$release_head"
check "release --dry-run leaves versions" "$(versions_of "$release_dir")" "1.0.0 1.0.0 1.0.0 1.0.0"
check "release --dry-run leaves the tree clean" "$(git -C "$release_dir" status --porcelain)" ""
if git -C "$release_dir" rev-parse --verify -q refs/tags/v1.0.1 >/dev/null; then
  bad "release --dry-run created a tag"
else
  ok "release --dry-run creates no tag"
fi

run_cli "$release_dir" release patch
check_rc "release patch exits 0" 0 "$rc"
contains "release patch names the commit" "chore(release): v1.0.1" "$out"
contains "release patch names the tag" "tagged v1.0.1" "$out"
contains "release patch is not pushed" "not pushed" "$out"
check "release patch updates every version file" "$(versions_of "$release_dir")" "1.0.1 1.0.1 1.0.1 1.0.1"
check "release patch commit subject" "$(git -C "$release_dir" log -1 --format=%s)" "chore(release): v1.0.1"
check "release patch tag is annotated" "$(git -C "$release_dir" cat-file -t v1.0.1)" tag
check "release patch leaves a clean tree" "$(git -C "$release_dir" status --porcelain)" ""
patch_log="$(cat "$release_dir/CHANGELOG.md")"
contains "changelog keeps the title" "# Changelog" "$patch_log"
contains "changelog prepends the new version" "## v1.0.1 (" "$patch_log"
contains "changelog keeps the old section" "legacy seed" "$patch_log"
order="$(node -e '
  const text = require("node:fs").readFileSync(process.argv[1], "utf8");
  const next = text.indexOf("## v1.0.1 ");
  const prev = text.indexOf("## v0.9.0 ");
  process.stdout.write(next !== -1 && prev !== -1 && next < prev ? "prepended" : "out of order");
' "$release_dir/CHANGELOG.md")"
check "changelog prepends above the existing section" "$order" prepended
patch_section="$(changelog_section "$release_dir" 1.0.1)"
contains "patch section has breaking changes" "### Breaking Changes" "$patch_section"
contains "patch section has features" "### Features" "$patch_section"
contains "patch section has fixes" "### Fixes" "$patch_section"
contains "patch section has other" "### Other" "$patch_section"
contains "patch section quotes the breaking summary" "drop legacy api" "$patch_section"
contains "patch section quotes the feature" "initial app" "$patch_section"
contains "patch section quotes the scoped fix" "**parser**: stop crash" "$patch_section"
contains "patch section quotes the docs commit" "update readme" "$patch_section"

git -C "$release_dir" switch -q -c fix/more
printf 'mend\n' > "$release_dir/mend.txt"
git -C "$release_dir" add mend.txt
run_in "$release_dir" git commit -m "fix: mend the gate"
git -C "$release_dir" switch -q main
run_in "$release_dir" git merge --no-ff fix/more -m "Merge branch 'fix/more'"
run_cli "$release_dir" release minor
check_rc "release minor exits 0" 0 "$rc"
check "release minor updates every version file" "$(versions_of "$release_dir")" "1.1.0 1.1.0 1.1.0 1.1.0"
check "release minor commit subject" "$(git -C "$release_dir" log -1 --format=%s)" "chore(release): v1.1.0"
check "release minor tag is annotated" "$(git -C "$release_dir" cat-file -t v1.1.0)" tag
minor_section="$(changelog_section "$release_dir" 1.1.0)"
contains "minor section keeps the fix" "mend the gate" "$minor_section"
contains "minor section has a fixes heading" "### Fixes" "$minor_section"
not_contains "minor section omits breaking changes" "### Breaking Changes" "$minor_section"
not_contains "minor section omits features" "### Features" "$minor_section"
not_contains "minor section omits other" "### Other" "$minor_section"

run_cli "$release_dir" release major
check_rc "release major exits 0" 0 "$rc"
check "release major updates every version file" "$(versions_of "$release_dir")" "2.0.0 2.0.0 2.0.0 2.0.0"
check "release major commit subject" "$(git -C "$release_dir" log -1 --format=%s)" "chore(release): v2.0.0"
major_section="$(changelog_section "$release_dir" 2.0.0)"
contains "empty release says maintenance" "- Maintenance release" "$major_section"
not_contains "empty release omits section headings" "### " "$major_section"

run_cli "$release_dir" release 3.2.1
check_rc "release explicit version exits 0" 0 "$rc"
check "explicit release updates every version file" "$(versions_of "$release_dir")" "3.2.1 3.2.1 3.2.1 3.2.1"
check "explicit release commit subject" "$(git -C "$release_dir" log -1 --format=%s)" "chore(release): v3.2.1"
check "explicit release tag is annotated" "$(git -C "$release_dir" cat-file -t v3.2.1)" tag
held="$(versions_of "$release_dir")"
run_cli "$release_dir" release 1.0.0
check_rc "release rejects a lower version" 1 "$rc"
contains "lower version is named" "must be greater than 3.2.1" "$out"
check "rejected lower version writes nothing" "$(versions_of "$release_dir")" "$held"

printf 'dirt\n' > "$release_dir/dirt.txt"
run_cli "$release_dir" release patch
check_rc "release rejects a dirty tree" 1 "$rc"
contains "dirty tree is named" "not clean" "$out"
check "dirty release writes nothing" "$(versions_of "$release_dir")" "$held"
rm -f "$release_dir/dirt.txt"
git -C "$release_dir" switch -q --detach
run_cli "$release_dir" release patch
check_rc "release rejects a detached HEAD" 1 "$rc"
contains "detached HEAD is named" "detached HEAD" "$out"
check "detached release writes nothing" "$(versions_of "$release_dir")" "$held"
git -C "$release_dir" switch -q main

dup_dir="$WORK/release-dup"
new_git_repo "$dup_dir"
run_cli "$dup_dir" init --yes --no-commit
write_versions "$dup_dir" 1.0.0
cat > "$dup_dir/CHANGELOG.md" <<'EOF'
# Changelog

## v1.0.1 (2020-01-01)

### Features

- already here
EOF
git -C "$dup_dir" add -A
run_in "$dup_dir" git commit -m "feat: initial app"
dup_head="$(git -C "$dup_dir" rev-parse HEAD)"
cp "$dup_dir/CHANGELOG.md" "$WORK/changelog.before"
run_cli "$dup_dir" release patch
check_rc "duplicate changelog heading is rejected" 1 "$rc"
contains "duplicate changelog heading is named" "already contains a section for v1.0.1" "$out"
check "duplicate heading leaves HEAD" "$(git -C "$dup_dir" rev-parse HEAD)" "$dup_head"
check "duplicate heading leaves versions" "$(versions_of "$dup_dir")" "1.0.0 1.0.0 1.0.0 1.0.0"
if cmp -s "$dup_dir/CHANGELOG.md" "$WORK/changelog.before"; then ok "duplicate heading leaves CHANGELOG.md"; else bad "duplicate heading rewrote CHANGELOG.md"; fi
check "duplicate heading leaves the tree clean" "$(git -C "$dup_dir" status --porcelain)" ""

no_log_dir="$WORK/release-no-log"
new_git_repo "$no_log_dir"
run_cli "$no_log_dir" init --yes --no-commit
write_versions "$no_log_dir" 1.0.0
git -C "$no_log_dir" add -A
run_in "$no_log_dir" git commit -m "feat: initial app"
run_cli "$no_log_dir" release patch --no-changelog
check_rc "release --no-changelog exits 0" 0 "$rc"
check "no-changelog updates versions" "$(versions_of "$no_log_dir")" "1.0.1 1.0.1 1.0.1 1.0.1"
check "no-changelog still tags" "$(git -C "$no_log_dir" cat-file -t v1.0.1)" tag
if [[ -e "$no_log_dir/CHANGELOG.md" ]]; then bad "no-changelog created CHANGELOG.md"; else ok "no-changelog skips CHANGELOG.md"; fi
if git -C "$no_log_dir" show --name-only --pretty=format: HEAD | grep -qx 'CHANGELOG.md'; then
  bad "no-changelog commit includes CHANGELOG.md"
else
  ok "no-changelog commit omits CHANGELOG.md"
fi

no_tag_dir="$WORK/release-no-tag"
new_git_repo "$no_tag_dir"
run_cli "$no_tag_dir" init --yes --no-commit
write_versions "$no_tag_dir" 1.0.0
git -C "$no_tag_dir" add -A
run_in "$no_tag_dir" git commit -m "feat: initial app"
run_cli "$no_tag_dir" release patch --no-tag
check_rc "release --no-tag exits 0" 0 "$rc"
not_contains "no-tag does not announce a tag" "tagged v1.0.1" "$out"
check "no-tag still commits" "$(git -C "$no_tag_dir" log -1 --format=%s)" "chore(release): v1.0.1"
check "no-tag updates versions" "$(versions_of "$no_tag_dir")" "1.0.1 1.0.1 1.0.1 1.0.1"
if [[ -f "$no_tag_dir/CHANGELOG.md" ]]; then ok "no-tag still writes CHANGELOG.md"; else bad "no-tag still writes CHANGELOG.md"; fi
if git -C "$no_tag_dir" rev-parse --verify -q refs/tags/v1.0.1 >/dev/null; then
  bad "no-tag created a tag"
else
  ok "no-tag creates no tag"
fi

rollback_dir="$WORK/release-rollback"
new_git_repo "$rollback_dir"
write_versions "$rollback_dir" 1.0.0
git -C "$rollback_dir" add -A
qcommit "$rollback_dir" "feat: initial app"
cat > "$rollback_dir/.git/hooks/pre-commit" <<'HOOK'
#!/usr/bin/env sh
exit 1
HOOK
chmod +x "$rollback_dir/.git/hooks/pre-commit"
rollback_head="$(git -C "$rollback_dir" rev-parse HEAD)"
run_cli "$rollback_dir" release patch
check_rc "release commit failure exits 1" 1 "$rc"
contains "release commit failure is named" "release commit failed" "$out"
check "release failure keeps HEAD" "$(git -C "$rollback_dir" rev-parse HEAD)" "$rollback_head"
check "release failure restores version files" "$(versions_of "$rollback_dir")" "1.0.0 1.0.0 1.0.0 1.0.0"
check "release failure unstages everything" "$(git -C "$rollback_dir" diff --cached --name-only)" ""
check "release failure leaves the tree clean" "$(git -C "$rollback_dir" status --porcelain)" ""
if [[ -e "$rollback_dir/CHANGELOG.md" ]]; then bad "release failure kept a new CHANGELOG.md"; else ok "release failure deletes a new CHANGELOG.md"; fi
if git -C "$rollback_dir" rev-parse --verify -q refs/tags/v1.0.1 >/dev/null; then
  bad "release failure created a tag"
else
  ok "release failure creates no tag"
fi

rollback_log_dir="$WORK/release-rollback-log"
new_git_repo "$rollback_log_dir"
write_versions "$rollback_log_dir" 1.0.0
cat > "$rollback_log_dir/CHANGELOG.md" <<'EOF'
# Changelog

## v0.9.0 (2020-01-01)

- legacy seed
EOF
git -C "$rollback_log_dir" add -A
qcommit "$rollback_log_dir" "feat: initial app"
cp "$rollback_log_dir/CHANGELOG.md" "$WORK/rollback-changelog.before"
cat > "$rollback_log_dir/.git/hooks/pre-commit" <<'HOOK'
#!/usr/bin/env sh
exit 1
HOOK
chmod +x "$rollback_log_dir/.git/hooks/pre-commit"
run_cli "$rollback_log_dir" release patch
check_rc "release with an existing changelog fails cleanly" 1 "$rc"
if cmp -s "$rollback_log_dir/CHANGELOG.md" "$WORK/rollback-changelog.before"; then
  ok "release failure restores the existing CHANGELOG.md"
else
  bad "release failure rewrote the existing CHANGELOG.md"
fi
check "release failure with a changelog restores versions" "$(versions_of "$rollback_log_dir")" "1.0.0 1.0.0 1.0.0 1.0.0"
check "release failure with a changelog leaves the tree clean" "$(git -C "$rollback_log_dir" status --porcelain)" ""

printf '\npassed: %d  failed: %d  elapsed: %ds\n' "$pass" "$fail" "$SECONDS"
[[ "$fail" -eq 0 ]]
