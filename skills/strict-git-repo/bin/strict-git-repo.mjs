#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { confirm, isInteractive, text } from "../lib/prompt.mjs";
import { renderGuardWorkflow } from "../lib/guard-template.mjs";
import { runChecks } from "../lib/guard-checks.mjs";
import {
  configureBranchProtection,
  mainBranch,
  manualChecklist,
  repoSlug,
  runDoctor,
} from "../lib/doctor.mjs";
import { getDefaults, init, migrate, planInit, planMigrate, preflight } from "../lib/scaffold.mjs";
import { planRelease, release } from "../lib/release.mjs";
import { blank, error, section } from "../lib/ui.mjs";

const HELP = `strict-git-repo — server-side git guardrails for coding agents

Usage:
  strict-git-repo init [dir] [options]
  strict-git-repo check [options]
  strict-git-repo release [patch|minor|major|x.y.z] [options]
  strict-git-repo doctor [--json]
  strict-git-repo migrate [dir] [options]

init writes exactly three files:
  .github/workflows/guard.yml
  .github/CODEOWNERS
  AGENTS.md (one managed block; the rest of the file is preserved)

init options:
  --owner <@handle>       CODEOWNERS owner (default: GitHub remote owner)
  --branch <name>         main branch (default: remote default, main, or master)
  --force                 replace a differing guard.yml
  --dry-run               show the plan without writing
  --quick, --yes          use detected defaults without prompts
  --protect               configure GitHub branch protection without asking

check options:
  --base <ref>            inspect BASE..HEAD (default: HEAD^..HEAD)
  --range <a..b>          inspect an explicit revision range
  --pr-title <title>      validate a pull request title
  --tag <name>            validate a release tag
  --json                  print machine-readable output

release options:
  --dry-run               show version files without changing them
  --no-tag                create the release commit without a tag

migrate options:
  --dry-run               show files to remove and write
  --force                 remove legacy files that no longer look generated

doctor:
  Read-only. Reports ENFORCED, NOT-ENFORCED, or UNKNOWN for branch protection,
  CODEOWNERS, and the guard workflow. Exits non-zero when anything is NOT-ENFORCED.

Requires Node 18+ and Git. gh is optional; init uses it only for branch protection.
`;

const argv = process.argv.slice(2);
const command = argv[0];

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

function parseDirAndOptions(start) {
  let dir = null;
  const options = {};
  for (let index = start; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg.startsWith("-")) {
      if (arg === "--quick" || arg === "--yes") options.quick = true;
      else if (arg === "--owner") {
        options.owner = valueAfter(arg, index);
        index += 1;
      } else if (arg === "--branch") {
        options.branch = valueAfter(arg, index);
        index += 1;
      } else if (arg === "--force") options.force = true;
      else if (arg === "--dry-run") options.dryRun = true;
      else if (arg === "--protect") options.protect = true;
      else if (arg === "-h" || arg === "--help") {
        console.log(HELP);
        process.exit(0);
      } else die(`unknown option "${arg}"`);
    } else if (!dir) {
      dir = arg;
    } else {
      die(`unexpected argument "${arg}"`);
    }
  }
  return { dir, options };
}

function printPlan(plan) {
  console.log(`target  ${plan.target}`);
  console.log(`branch  ${plan.branch}`);
  console.log(`owner   ${plan.owner}`);
  for (const file of plan.files) console.log(`  ${file.status.padEnd(9)} ${file.path}`);
  for (const entry of plan.removals ?? []) console.log(`  ${"remove".padEnd(9)} ${entry.path}`);
}

async function askOwner(fallback) {
  return text({
    message: "CODEOWNERS owner",
    initial: fallback,
    required: true,
    hint: "A GitHub user or team, for example @carleft or @acme/maintainers.",
    validate: (value) => (/^@[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(value)
      ? null
      : "Use @handle or @org/team."),
  });
}

async function commandInit() {
  const { dir, options } = parseDirAndOptions(1);
  const targetArg = dir ?? ".";
  const interactive = isInteractive();
  const pre = preflight(targetArg);
  if (pre.problems.length) {
    for (const problem of pre.problems) error(problem.message);
    process.exit(1);
  }
  if (pre.legacy.length > 0) {
    die(`legacy files detected (${pre.legacy.map((entry) => entry.path).join(", ")}); run strict-git-repo migrate --dry-run first`);
  }
  const defaults = getDefaults(targetArg);
  let owner = options.owner ?? defaults.owner;
  if (!options.owner && interactive && owner === "@owner") {
    owner = await askOwner("@");
  }
  const plan = planInit(targetArg, {
    owner,
    branch: options.branch ?? defaults.branch,
    force: options.force,
  });
  if (plan.conflicts.length > 0 && !options.force) {
    die(`existing guard.yml differs; review it, then pass --force to replace: ${plan.conflicts.join(", ")}`);
  }
  if (options.dryRun) {
    printPlan(plan);
    if (owner === "@owner") console.log("warning: CODEOWNERS uses @owner; doctor will report it as a placeholder");
    return 0;
  }
  if (interactive && !options.quick) {
    blank();
    section("Plan");
    printPlan(plan);
    blank();
    const write = await confirm({ message: "Write these files?", initial: true });
    if (!write) {
      console.log("cancelled; nothing was written");
      return 0;
    }
  }
  const result = init(targetArg, { owner, branch: plan.branch, force: options.force });
  console.log(`configured ${result.target}`);
  for (const file of result.files) console.log(`  ${file.status.padEnd(9)} ${file.path}`);
  if (owner === "@owner") {
    console.log("warning: CODEOWNERS uses @owner; replace it before relying on CODEOWNERS review");
  }
  blank();
  const doctor = runDoctor({ cwd: result.target, branch: plan.branch });
  const slug = repoSlug(result.target);
  if (doctor.branchProtection.status !== "ENFORCED") {
    blank();
    let configure = options.protect === true;
    if (!configure && interactive && slug && doctor.branchProtection.status === "NOT-ENFORCED") {
      configure = await confirm({
        message: "Configure GitHub branch protection now? This writes to the remote.",
        initial: false,
      });
    }
    if (configure) {
      const done = configureBranchProtection(slug, plan.branch);
      if (!done.ok) {
        console.error(`branch protection failed: ${done.message}`);
        for (const line of manualChecklist(slug, plan.branch)) console.error(line);
        return 1;
      }
      console.log("branch protection updated; re-running doctor");
      blank();
      const after = runDoctor({ cwd: result.target, branch: plan.branch });
      return after.exitCode;
    }
    for (const line of manualChecklist(slug, plan.branch)) console.log(line);
  }
  return 0;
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
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else {
      die(`unknown option "${arg}"`);
    }
  }
  const cwd = process.cwd();
  let base = options.base;
  let head = "HEAD";
  if (options.range) {
    const [from, to] = options.range.split("..");
    if (!from || !to) die("--range must look like BASE..HEAD");
    base = from;
    head = to;
  }
  const env = {
    ...process.env,
    EVENT: options.tag ? "tag" : options.prTitle ? "pull_request" : "push",
    REF_TYPE: options.tag ? "tag" : "",
    TAG: options.tag,
    PR_TITLE: options.prTitle,
    BASE_SHA: base,
    HEAD_SHA: head,
    MAIN_BRANCH: mainBranch(cwd),
  };
  const failures = runChecks({ cwd, env, canonicalGuard: renderGuardWorkflow() });
  if (options.json) {
    console.log(JSON.stringify({ ok: failures.length === 0, failures }, null, 2));
  } else if (failures.length === 0) {
    console.log("check: ok");
  } else {
    for (const failure of failures) console.error(`check: ${failure.rule}: ${failure.message}`);
  }
  return failures.length === 0 ? 0 : 1;
}

function commandRelease() {
  let bump = "patch";
  const options = {};
  const positional = [];
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--no-tag") options.noTag = true;
    else if (arg === "-h" || arg === "--help") {
      console.log(HELP);
      process.exit(0);
    } else if (arg.startsWith("-")) die(`unknown option "${arg}"`);
    else positional.push(arg);
  }
  if (positional.length > 1) die("release takes one bump: patch, minor, major, or x.y.z");
  if (positional[0]) bump = positional[0];
  const plan = planRelease({ cwd: process.cwd(), bump });
  console.log(`release ${plan.current ?? "0.0.0"} -> ${plan.next} on ${plan.branch || "detached HEAD"}`);
  for (const rule of plan.rules) console.log(`  version ${rule.path}`);
  if (options.dryRun) {
    console.log("dry run; nothing was written");
    return 0;
  }
  const result = release({ cwd: process.cwd(), bump, noTag: options.noTag });
  console.log(`committed chore(release): v${result.next}`);
  if (!options.noTag) console.log(`tagged v${result.next}`);
  console.log("not pushed; review the commit, then push the branch and tag yourself");
  return 0;
}

function commandDoctor() {
  const json = argv.includes("--json");
  const unknown = argv.filter((arg) => arg !== "doctor" && arg !== "--json");
  if (unknown.length > 0) die(`unknown option "${unknown[0]}"`);
  const result = runDoctor({ cwd: process.cwd(), json });
  return result.exitCode;
}

function commandMigrate() {
  const { dir, options } = parseDirAndOptions(1);
  const targetArg = dir ?? ".";
  const plan = planMigrate(targetArg, options);
  if (plan.conflicts.length > 0) {
    die(`existing guard.yml differs; review it, then pass --force: ${plan.conflicts.join(", ")}`);
  }
  if (options.dryRun) {
    printPlan(plan);
    console.log("dry run; nothing was written");
    return 0;
  }
  const result = migrate(targetArg, options);
  printPlan(result);
  console.log("migrated; run strict-git-repo doctor, then commit the three files");
  return 0;
}

if (!command || command === "-h" || command === "--help") {
  console.log(HELP);
  process.exit(0);
}

if (command === "-V" || command === "--version") {
  console.log(toolVersion());
  process.exit(0);
}

try {
  let code;
  if (command === "init") code = await commandInit();
  else if (command === "check") code = commandCheck();
  else if (command === "release") code = commandRelease();
  else if (command === "doctor") code = commandDoctor();
  else if (command === "migrate") code = commandMigrate();
  else die(`unknown command "${command}" (try: strict-git-repo --help)`);
  process.exit(code ?? 0);
} catch (caught) {
  if (process.stdout.isTTY) process.stdout.write("\x1b[?25h");
  error(caught.message);
  process.exit(1);
}
