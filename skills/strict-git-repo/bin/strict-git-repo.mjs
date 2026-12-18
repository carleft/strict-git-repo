#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { confirm, isInteractive } from "../lib/prompt.mjs";
import { runChecks } from "../lib/guard-checks.mjs";
import { mainBranch, runDoctor } from "../lib/doctor.mjs";
import { getDefaults, init, planInit, preflight } from "../lib/scaffold.mjs";
import { planRelease, release } from "../lib/release.mjs";
import { blank, error, kv, section, style, success } from "../lib/ui.mjs";

const HELP = `strict-git-repo — solo Git workflow guardrails for you and your coding agent

Usage:
  strict-git-repo doctor [dir] [options]
  strict-git-repo init [dir] [options]
  strict-git-repo check [options]
  strict-git-repo release [patch|minor|major|x.y.z] [options]
  strict-git-repo hook <pre-commit|commit-msg|pre-push|agent-guard>

doctor is read-only. It reports Git history, local guardrails, and optional
GitHub branch protection without changing the repository.

doctor options:
  --commits <n>           commits to scan (default: 30)
  --since <ref>           only audit commits and tags after <ref>
  --branch <name>         main branch to audit
  --json                  print machine-readable output
  --offline               skip GitHub checks
  --strict                exit 1 when a check fails

init writes a small solo workflow and sets git config core.hooksPath .githooks.
If core.hooksPath already points somewhere else, init reports the current value
as a conflict; pass --force to replace it.
If the target directory does not exist or is not a Git repository yet, init
creates the directory and runs git init -b <branch>. On a repository with no
commits yet, init commits the scaffold files when git user.name and user.email
are configured:
  AGENTS.md                          one managed block; other content stays
  .githooks/pre-commit
  .githooks/commit-msg
  .githooks/pre-push
  .githooks/strict-git-repo-agent-guard   with --claude-hooks, --codex-hooks, or --cursor-hooks
  .claude/settings.json                   merged; only with --claude-hooks
  .codex/hooks.json                       merged; only with --codex-hooks
  .cursor/hooks.json                      merged; only with --cursor-hooks
  .github/workflows/git-guard.yml         only with --github-ci

init options:
  --branch <name>         main branch (default: remote default, main, or master)
  --claude-hooks          add Claude Code PreToolUse Bash hooks (.claude/settings.json)
  --codex-hooks           add Codex CLI PreToolUse Bash hooks (.codex/hooks.json)
  --cursor-hooks          add Cursor beforeShellExecution hooks (.cursor/hooks.json)
  --github-ci             add a GitHub Actions pull_request workflow (.github/workflows/git-guard.yml)
  --no-commit             skip creating the initial commit on a new repository
  --dry-run               show the plan without writing
  --force                 replace a differing unmanaged hook, workflow, or core.hooksPath
  --quick, --yes          apply detected defaults without prompts

check options:
  --base <ref>            inspect BASE..HEAD (default: HEAD^..HEAD)
  --range <a..b>          inspect an explicit revision range
  --pr-title <title>      validate a pull request title
  --tag <name>            validate a release tag
  --branch <name>         main branch used by tag checks
  --json                  print machine-readable output

release options:
  --dry-run               show the version bump and changelog preview
  --no-tag                create the release commit without a tag
  --no-changelog          skip CHANGELOG.md

hook is the entry point used by .githooks and the agent tool guard.

Requires Node 18+ and Git.
`;

const argv = process.argv.slice(2);
const command = argv[0];
const HOOKS = new Set(["pre-commit", "commit-msg", "pre-push", "agent-guard"]);
const STATUS_STYLE = {
  new: style.green,
  update: style.yellow,
  unchanged: style.gray,
  conflict: style.red,
  skipped: style.gray,
};

function die(message) {
  error(message);
  process.exit(1);
}

function toolVersion() {
  try {
    return readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
  } catch {
    return "unknown";
  }
}

function valueAfter(flag, index) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) die(`${flag} requires a value`);
  return value;
}

function actionLabel(action) {
  if (action.type === "git-init") return `git init -b ${action.branch}`;
  if (action.type === "config") {
    const current = action.current ? ` (currently ${action.current})` : "";
    return `git config ${action.key} ${action.value}${current}`;
  }
  if (action.type === "git-commit") {
    const base = `git commit -m "${action.message}"`;
    return action.reason ? `${base} (${action.reason})` : base;
  }
  return action.path;
}

function printPlan(plan) {
  section("Init");
  kv("target", plan.target);
  kv("branch", plan.branch);
  kv("claude hooks", plan.claudeHooks ? "on" : "off");
  kv("codex hooks", plan.codexHooks ? "on" : "off");
  kv("cursor hooks", plan.cursorHooks ? "on" : "off");
  kv("github ci", plan.githubCi ? "on" : "off");
  blank();
  for (const action of plan.actions) {
    const paint = STATUS_STYLE[action.status] || ((text) => text);
    console.log(`  ${paint(action.status.padEnd(10))}${actionLabel(action)}`);
  }
}

function parseInitArgs(start) {
  let dir = null;
  const options = {};
  for (let index = start; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--quick" || arg === "--yes") options.quick = true;
    else if (arg === "--branch") {
      options.branch = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--claude-hooks") options.claudeHooks = true;
    else if (arg === "--codex-hooks") options.codexHooks = true;
    else if (arg === "--cursor-hooks") options.cursorHooks = true;
    else if (arg === "--github-ci") options.githubCi = true;
    else if (arg === "--no-commit") options.commit = false;
    else if (arg === "--force") options.force = true;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (arg.startsWith("-")) die(`unknown option "${arg}"`);
    else if (!dir) dir = arg;
    else die(`unexpected argument "${arg}"`);
  }
  return { dir, options };
}

async function commandInit() {
  const { dir, options } = parseInitArgs(1);
  const targetArg = dir ?? ".";
  const pre = preflight(targetArg);
  if (pre.problems.length) {
    for (const problem of pre.problems) error(problem.message);
    return 1;
  }
  const defaults = getDefaults(targetArg);
  const plan = planInit({
    target: defaults.target,
    branch: options.branch ?? defaults.branch,
    claudeHooks: options.claudeHooks === true,
    codexHooks: options.codexHooks === true,
    cursorHooks: options.cursorHooks === true,
    githubCi: options.githubCi === true,
    force: options.force === true,
    commit: options.commit !== false,
  });
  printPlan(plan);
  if (plan.conflicts.length > 0) {
    const details = plan.actions
      .filter((action) => action.status === "conflict")
      .map((action) => action.message ?? action.path);
    die(`existing files differ: ${details.join(", ")}; pass --force to replace them`);
  }
  if (options.dryRun) {
    blank();
    console.log("dry run; nothing was written");
    return 0;
  }
  if (isInteractive() && !options.quick) {
    blank();
    const willCommit = plan.actions.some((action) => action.type === "git-commit" && action.status === "new");
    const message = plan.repo?.isRepository
      ? (willCommit ? "Write these files and create the initial commit?" : "Write these files?")
      : (willCommit ? "Initialize Git repository, write these files, and create the initial commit?" : "Initialize Git repository and write these files?");
    const write = await confirm({ message, initial: true });
    if (!write) {
      console.log("cancelled; nothing was written");
      return 0;
    }
  }
  const result = init({
    target: defaults.target,
    branch: plan.branch,
    claudeHooks: plan.claudeHooks,
    codexHooks: plan.codexHooks,
    cursorHooks: plan.cursorHooks,
    githubCi: plan.githubCi,
    force: options.force === true,
    commit: options.commit !== false,
  });
  blank();
  success(
    result.gitInitialized
      ? `initialized Git repository (${result.branch}) and set hooks path to .githooks`
      : "hooks path set to .githooks",
  );
  if (result.initialCommitCreated) {
    success(`created initial commit (${result.initialCommitMessage})`);
  } else if (result.initialCommitSkippedReason) {
    console.log(`  ${style.yellow("note")}      skipped initial commit (${result.initialCommitSkippedReason})`);
  }
  blank();
  const doctor = runDoctor({ cwd: result.target, offline: true });
  return doctor.exitCode;
}

function commandCheck() {
  const options = {};
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--base") {
      options.base = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--range") {
      options.range = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--pr-title") {
      options.prTitle = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--tag") {
      options.tag = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--branch") {
      options.branch = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--json") options.json = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else die(`unknown option "${arg}"`);
  }
  if (options.base && options.range) die("pass either --base or --range");
  let base = options.base;
  let head;
  if (options.range) {
    if (options.range.includes("...")) die("--range must look like BASE..HEAD");
    const parts = options.range.split("..");
    if (parts.length !== 2 || !parts[0] || !parts[1]) die("--range must look like BASE..HEAD");
    [base, head] = parts;
  }
  const result = runChecks({
    cwd: process.cwd(),
    base,
    head,
    prTitle: options.prTitle,
    tag: options.tag,
    mainBranch: options.branch,
    env: {},
  });
  if (options.json) {
    console.log(JSON.stringify({ ok: result.ok, failures: result.failures }, null, 2));
  } else if (result.ok) {
    console.log("check: ok");
  } else {
    for (const failure of result.failures) console.error(`check: ${failure.rule}: ${failure.message}`);
  }
  return result.ok ? 0 : 1;
}

function commandRelease() {
  let bump = "patch";
  const options = {};
  const positional = [];
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--no-tag") options.noTag = true;
    else if (arg === "--no-changelog") options.noChangelog = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (arg.startsWith("-")) die(`unknown option "${arg}"`);
    else positional.push(arg);
  }
  if (positional.length > 1) die("release takes one bump: patch, minor, major, or x.y.z");
  if (positional[0]) bump = positional[0];
  const cwd = process.cwd();
  if (options.dryRun) {
    const plan = planRelease({ cwd, bump, changelog: !options.noChangelog });
    section("Release");
    kv("bump", `${plan.current ?? "0.0.0"} -> ${plan.next}`);
    kv("branch", plan.branch);
    kv("commit", `chore(release): v${plan.next}`);
    kv("tag", options.noTag ? "skipped" : `v${plan.next}`);
    for (const rule of plan.rules) console.log(`  version ${rule.path}`);
    if (plan.changelogPreview) {
      blank();
      section("Changelog");
      console.log(plan.changelogPreview.trimEnd());
    }
    blank();
    console.log("dry run; nothing was written");
    return 0;
  }
  const result = release({
    cwd,
    bump,
    noTag: options.noTag === true,
    noChangelog: options.noChangelog === true,
  });
  const files = [...(result.changed ?? [])];
  if (result.changelog?.path && !files.includes(result.changelog.path)) files.push(result.changelog.path);
  success(`chore(release): v${result.next}`);
  if (!options.noTag) console.log(`tagged v${result.next}`);
  console.log(`updated ${files.join(", ")}`);
  console.log("not pushed; review the commit, then push the branch and tag yourself");
  return 0;
}

function commandDoctor() {
  let dir = null;
  let branch = null;
  let commits = 30;
  let json = false;
  let offline = false;
  let strict = false;
  let since = null;
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") json = true;
    else if (arg === "--offline") offline = true;
    else if (arg === "--strict") strict = true;
    else if (arg === "--commits") {
      const value = valueAfter(arg, index);
      index += 1;
      if (!/^\d+$/.test(value)) die("--commits requires a non-negative integer");
      commits = Number(value);
    } else if (arg === "--branch") {
      branch = valueAfter(arg, index);
      index += 1;
    } else if (arg === "--since") {
      since = valueAfter(arg, index);
      index += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (arg.startsWith("-")) die(`unknown option "${arg}"`);
    else if (!dir) dir = arg;
    else die(`unexpected argument "${arg}"`);
  }
  const result = runDoctor({
    cwd: dir ? path.resolve(dir) : process.cwd(),
    branch,
    commits,
    json,
    offline,
    strict,
    since,
  });
  return result.exitCode;
}

async function commandHook() {
  const name = argv[1];
  if (!HOOKS.has(name)) {
    die(`unknown hook "${name ?? ""}"; expected pre-commit, commit-msg, pre-push, or agent-guard`);
  }
  const { runHook } = await import("../lib/hooks.mjs");
  const cwd = process.cwd();
  let options;
  if (name === "agent-guard") {
    options = { cwd };
  } else {
    const branch = mainBranch(cwd);
    options = name === "commit-msg"
      ? { cwd, msgFile: argv[2], mainBranch: branch }
      : name === "pre-push"
        ? { cwd, remote: argv[2], url: argv[3], mainBranch: branch }
        : { cwd, mainBranch: branch };
  }
  const result = runHook(name, options);
  return result.exitCode ?? 1;
}

if (!command || command === "-h" || command === "--help") {
  console.log(HELP);
  process.exit(0);
}

if (command === "-v" || command === "-V" || command === "--version") {
  console.log(toolVersion());
  process.exit(0);
}

try {
  let code;
  if (command === "init") code = await commandInit();
  else if (command === "check") code = commandCheck();
  else if (command === "release") code = commandRelease();
  else if (command === "doctor") code = commandDoctor();
  else if (command === "hook") code = await commandHook();
  else die(`unknown command "${command}" (try: strict-git-repo --help)`);
  process.exit(code ?? 0);
} catch (caught) {
  if (process.stdout.isTTY) process.stdout.write("\x1b[?25h");
  error(caught.message);
  process.exit(1);
}
