#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { confirm, isInteractive, select, text } from "../lib/prompt.mjs";
import {
  getBranchState,
  getInitDefaults,
  init,
  isVersion,
  MERGE_STRATEGIES,
  planInit,
  preflight,
  resolveWorkflow,
  versionBaselineError,
  WORKFLOW_NAMES,
  WORKFLOW_PRESETS,
} from "../lib/scaffold.mjs";
import { blank, clearScreen, error, intro, kv, outro, section, success } from "../lib/ui.mjs";

const HELP = `strict-git-repo — configure a Git repo with strict versioning

Usage:
  strict-git-repo init [dir] [options]

Without [dir], the current directory is configured in place. Existing project files are preserved.

Options:
  --quick, --yes          use recommended defaults without prompts
  --customize             ask about repository workflow settings
  --workflow <name>       trunk, github-flow, or custom
  --branch <name>         select the release main branch
  --create-branch         create the selected branch when it does not exist
  --version <x.y.z>       set the initial version baseline
  --allow-direct-push     allow direct pushes to the release branch
  --pull-request-only     require PRs by policy (GitHub protection is separate)
  --merge-strategy <name> select squash, merge, or rebase
  --force                 replace generated rule files when they differ
  --dry-run               show what would change without writing anything
  -h, --help              show this help
  -V, --version           show the tool version

Managed files include:
  - Trunk-Based or GitHub Flow, with release tags on one main branch
  - VERSION as the single source of truth
  - Conventional Commits, release-only version and tag guards
  - a GitHub Actions guard workflow, plus AGENTS.md and GIT_RULES.md
`;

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

const argv = process.argv.slice(2);
const command = argv[0];

if (!command || command === "-h" || command === "--help") {
  console.log(HELP);
  process.exit(0);
}

if (command === "-V" || command === "--version") {
  console.log(toolVersion());
  process.exit(0);
}

if (command !== "init") {
  die(`unknown command "${command}" (try: strict-git-repo init [dir])`);
}

let dir = null;
const options = { mode: null };

function valueAfter(flag, index) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) die(`${flag} requires a value`);
  return value;
}

for (let i = 1; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === "-h" || arg === "--help") {
    console.log(HELP);
    process.exit(0);
  } else if (arg.startsWith("-")) {
    if (arg === "--quick" || arg === "--yes") options.mode = "quick";
    else if (arg === "--customize") options.mode = "customize";
    else if (arg === "--workflow") {
      options.workflow = valueAfter(arg, i);
      if (!WORKFLOW_NAMES.includes(options.workflow)) die("workflow must be trunk, github-flow, or custom");
      i += 1;
    } else if (arg === "--branch") {
      options.mainBranch = valueAfter(arg, i);
      i += 1;
    } else if (arg === "--create-branch") options.createBranch = true;
    else if (arg === "--version") {
      options.initialVersion = valueAfter(arg, i);
      i += 1;
    } else if (arg === "--allow-direct-push") options.allowDirectPush = true;
    else if (arg === "--pull-request-only") options.allowDirectPush = false;
    else if (arg === "--merge-strategy") {
      options.mergeStrategy = valueAfter(arg, i);
      if (!MERGE_STRATEGIES.includes(options.mergeStrategy)) die("merge strategy must be squash, merge, or rebase");
      i += 1;
    } else if (arg === "--force") {
      options.force = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else die(`unknown option "${arg}"`);
  } else if (!dir) {
    dir = arg;
  } else {
    die(`unexpected argument "${arg}"`);
  }
}

try {
  const targetArg = dir ?? ".";
  const interactive = isInteractive();
  const pre = preflight(targetArg);
  if (pre.problems.length) {
    if (interactive) {
      blank();
      section("Preflight");
      for (const problem of pre.problems) {
        kv("Blocked", problem.message);
        for (const file of (problem.paths ?? []).slice(0, 10)) kv("File", file);
        if ((problem.paths?.length ?? 0) > 10) kv("File", `...and ${problem.paths.length - 10} more`);
      }
      blank();
      outro("Nothing was written. Fix the items above, then retry.");
    } else {
      for (const problem of pre.problems) {
        error(problem.message);
        for (const file of problem.paths ?? []) console.error(`  ${file}`);
      }
    }
    process.exit(1);
  }

  const defaults = getInitDefaults(targetArg, options.mainBranch);
  const hasOptionOverrides = Object.keys(options)
    .some((key) => key !== "mode" && key !== "force" && key !== "dryRun");
  const explicitQuick = options.mode === "quick";
  let mode = options.mode ?? (interactive && !hasOptionOverrides ? null : "quick");

  if (mode === "customize" && !interactive) {
    die("--customize requires an interactive terminal; use explicit options with --quick instead");
  }

  const askVersion = (label, fallback, branch) => text({
    message: label,
    initial: fallback,
    required: true,
    hint: "Stable MAJOR.MINOR.PATCH, for example 0.0.0 or 1.2.3.",
    validate: (value) => {
      if (!isVersion(value)) return "Use MAJOR.MINOR.PATCH without leading zeros.";
      return versionBaselineError(targetArg, branch, value);
    },
  });
  const chooseWorkflow = () => select({
    message: "Choose a development workflow",
    initial: 0,
    options: WORKFLOW_NAMES.map((value) => ({
      value,
      label: WORKFLOW_PRESETS[value].label,
      hint: WORKFLOW_PRESETS[value].hint,
      recommended: value === "trunk",
    })),
  });

  const askBranch = async (prompt, fallback, useCliOptions = true) => {
    if (useCliOptions && options.mainBranch !== undefined && !getBranchState(targetArg, options.mainBranch).valid) {
      die(`invalid main branch name: ${options.mainBranch}`);
    }
    while (true) {
      const branch = (useCliOptions && options.mainBranch) ?? await text({
        message: prompt,
        initial: fallback,
        validate: (value) => (getBranchState(targetArg, value).valid
          ? null
          : "Use a valid Git branch name, for example main or release/production."),
      });
      const state = getBranchState(targetArg, branch);
      if (!defaults.hasCommits || state.exists) return { branch, create: false };
      if (useCliOptions && options.createBranch) return { branch, create: true };
      const source = defaults.currentBranch ?? "HEAD";
      const create = await confirm({
        message: `Branch ${branch} does not exist. Create it from ${source}?`,
        initial: true,
      });
      if (create) return { branch, create: true };
      if (useCliOptions && options.mainBranch) {
        die(`branch ${branch} does not exist; pass --create-branch or choose an existing branch`);
      }
    }
  };
  const branchPromptText = () => {
    const branchChoices = defaults.branches.length ? `Known branches: ${defaults.branches.join(", ")}. ` : "";
    return defaults.branches.length
      ? `${branchChoices}Release main branch (existing or new; do not rename)`
      : "Release main branch (new repositories only)";
  };
  const askMergeStrategy = (current) => select({
    message: "PR merge strategy",
    initial: Math.max(0, MERGE_STRATEGIES.indexOf(current)),
    options: MERGE_STRATEGIES.map((value) => ({
      value,
      label: value,
      hint: value === "squash"
        ? "Linear history; each PR becomes one commit."
        : value === "merge"
          ? "Preserve branch commits with a merge commit."
          : "Replay PR commits without a merge commit.",
    })),
  });

  if (interactive) {
    intro("strict-git-repo", toolVersion(), "Git workflow, without the guesswork.");
  }

  let workflow = options.workflow ?? defaults.workflow;
  if (mode === null) {
    workflow = await chooseWorkflow();
    if (workflow === "custom") mode = "customize";
    else mode = await confirm({ message: "Customize this workflow?", initial: false }) ? "customize" : "quick";
  } else if (mode === "customize" && options.workflow === undefined) {
    workflow = await chooseWorkflow();
  }
  if (!WORKFLOW_NAMES.includes(workflow)) {
    die("workflow must be trunk, github-flow, or custom");
  }

  const policy = resolveWorkflow(
    {
      workflow: options.workflow ?? workflow,
      allowDirectPush: options.allowDirectPush,
      mergeStrategy: options.mergeStrategy,
    },
    defaults.config,
  );
  const config = {
    workflow,
    mainBranch: options.mainBranch ?? defaults.mainBranch,
    createBranch: options.createBranch ?? false,
    initialVersion: options.initialVersion ?? defaults.initialVersion,
    allowDirectPush: policy.allowDirectPush,
    mergeStrategy: policy.mergeStrategy,
    force: options.force === true,
  };

  if (mode === "customize") {
    config.workflow = workflow;
    if (workflow !== "custom") {
      const selectedPreset = WORKFLOW_PRESETS[workflow];
      config.allowDirectPush = options.allowDirectPush ?? selectedPreset.allowDirectPush;
      config.mergeStrategy = options.mergeStrategy ?? selectedPreset.mergeStrategy;
    }
    const branch = await askBranch(branchPromptText(), config.mainBranch);
    config.mainBranch = branch.branch;
    config.createBranch = branch.create;
    const branchDefaults = getInitDefaults(targetArg, config.mainBranch);
    if (options.initialVersion === undefined) config.initialVersion = branchDefaults.initialVersion;
    if (!branchDefaults.versionDetected && options.initialVersion === undefined) {
      config.initialVersion = await askVersion(
        "Initial version baseline (MAJOR.MINOR.PATCH)",
        "",
        config.mainBranch,
      );
    } else if (options.initialVersion === undefined) {
      config.initialVersion = await askVersion(
        "Initial version baseline",
        config.initialVersion ?? "0.0.0",
        config.mainBranch,
      );
    }
    if (options.allowDirectPush === undefined) {
      config.allowDirectPush = await confirm({
        message: "Allow direct pushes to the release branch?",
        initial: config.allowDirectPush,
      });
    }
    if (options.mergeStrategy === undefined) {
      config.mergeStrategy = await askMergeStrategy(config.mergeStrategy);
    }
  }
  config.workflow = resolveWorkflow({
    workflow: config.workflow,
    allowDirectPush: config.allowDirectPush,
    mergeStrategy: config.mergeStrategy,
  }).workflow;
  if (mode !== "customize" && config.initialVersion === null && interactive && !explicitQuick) {
    config.initialVersion = await askVersion(
      "Initial version baseline (MAJOR.MINOR.PATCH)",
      "",
      config.mainBranch,
    );
  }
  if (config.initialVersion !== undefined && config.initialVersion !== null && !isVersion(config.initialVersion)) {
    die(`initial version must be MAJOR.MINOR.PATCH; got ${config.initialVersion}`);
  }

  if (options.dryRun) {
    const plan = planInit(targetArg, config);
    if (interactive) {
      blank();
      section("Dry run");
      kv("Branch", plan.branch);
      kv("VERSION", `${plan.version}${plan.version === "0.0.0" ? " (unreleased)" : ""}`);
      if (plan.currentBranch && plan.currentBranch !== plan.branch) {
        kv("Note", `previewed ${plan.currentBranch}; the real run checks out ${plan.branch} first`);
      }
      for (const file of plan.files) kv(file.status, file.path);
      for (const file of plan.conflicts) kv("conflict", file);
      blank();
      outro(plan.conflicts.length
        ? "Resolve the conflicts above, or pass --force to replace generated files. Nothing was written."
        : "Nothing was written. Remove --dry-run to apply.");
    } else {
      console.log(`dry run ${plan.target}`);
      console.log(`  branch ${plan.branch}`);
      console.log(`  VERSION ${plan.version}`);
      if (plan.currentBranch && plan.currentBranch !== plan.branch) {
        console.log(`  note previewed ${plan.currentBranch}; the real run checks out ${plan.branch} first`);
      }
      for (const file of plan.files) console.log(`  ${file.status.padEnd(9)} ${file.path}`);
      for (const file of plan.conflicts) console.log(`  conflict  ${file}`);
      if (plan.conflicts.length) console.log("  resolve the conflicts or pass --force");
    }
    process.exit(plan.conflicts.length ? 1 : 0);
  }

  if (interactive && !explicitQuick) {
    const reviewOptions = () => [
      {
        value: "workflow",
        label: `${"Workflow".padEnd(15)}${WORKFLOW_PRESETS[config.workflow].label}`,
        hint: "Enter to edit the development workflow.",
      },
      {
        value: "branch",
        label: `${"Release branch".padEnd(15)}${config.mainBranch}`,
        hint: "Enter to edit the release branch.",
      },
      {
        value: "version",
        label: `${"VERSION".padEnd(15)}${config.initialVersion ?? "detect from project"}`,
        hint: "Enter to edit the version baseline.",
      },
      {
        value: "push",
        label: `${"Direct pushes".padEnd(15)}${config.allowDirectPush ? "allowed" : "pull requests only"}`,
        hint: "Enter to edit the direct-push policy.",
      },
      {
        value: "merge",
        label: `${"Merge strategy".padEnd(15)}${config.mergeStrategy}`,
        hint: "Enter to edit the merge strategy.",
      },
      {
        value: "submit",
        label: "Submit",
        hint: "Enter to write the files and create the first commit.",
      },
    ];
    const showReview = () => {
      clearScreen();
      intro("strict-git-repo", toolVersion(), "Git workflow, without the guesswork.");
      const options = reviewOptions();
      return select({
        message: "Review",
        initial: options.length - 1,
        options,
        quiet: true,
      });
    };
    while (true) {
      const action = await showReview();
      if (action === "submit") {
        clearScreen();
        intro("strict-git-repo", toolVersion(), "Git workflow, without the guesswork.");
        break;
      }
      clearScreen();
      intro("strict-git-repo", toolVersion(), "Git workflow, without the guesswork.");
      if (action === "workflow") {
        const selected = await chooseWorkflow();
        config.workflow = selected;
        if (selected !== "custom") {
          const preset = WORKFLOW_PRESETS[selected];
          config.allowDirectPush = preset.allowDirectPush;
          config.mergeStrategy = preset.mergeStrategy;
        }
      } else if (action === "branch") {
        const branch = await askBranch(branchPromptText(), config.mainBranch, false);
        config.mainBranch = branch.branch;
        config.createBranch = branch.create;
        const branchDefaults = getInitDefaults(targetArg, config.mainBranch);
        if (branchDefaults.versionDetected) config.initialVersion = branchDefaults.initialVersion;
        if (config.initialVersion === null) {
          config.initialVersion = await askVersion(
            "Initial version baseline (MAJOR.MINOR.PATCH)",
            "",
            config.mainBranch,
          );
        }
      } else if (action === "version") {
        const branchDefaults = getInitDefaults(targetArg, config.mainBranch);
        config.initialVersion = await askVersion(
          "Initial version baseline",
          config.initialVersion ?? branchDefaults.initialVersion ?? "0.0.0",
          config.mainBranch,
        );
      } else if (action === "push") {
        config.allowDirectPush = await confirm({
          message: "Allow direct pushes to the release branch?",
          initial: config.allowDirectPush,
        });
      } else if (action === "merge") {
        config.mergeStrategy = await askMergeStrategy(config.mergeStrategy);
      }
      config.workflow = resolveWorkflow({
        workflow: config.workflow,
        allowDirectPush: config.allowDirectPush,
        mergeStrategy: config.mergeStrategy,
      }).workflow;
    }
  }

  const inPlace = dir === null || dir === ".";
  let result;
  while (true) {
    try {
      result = init(targetArg, config);
      break;
    } catch (initError) {
      if (!interactive) throw initError;
      if (initError.code === "conflicts" && !config.force) {
        blank();
        section("Conflicts");
        for (const file of initError.conflicts) kv("Replace", file);
        blank();
        const replace = await confirm({ message: "Replace these generated files?", initial: false });
        if (!replace) {
          outro("Cancelled. Nothing was written.");
          process.exit(0);
        }
        config.force = true;
        continue;
      }
      if (initError.code === "version") {
        error(initError.message);
        const branchDefaults = getInitDefaults(targetArg, config.mainBranch);
        config.initialVersion = await askVersion(
          "Initial version baseline",
          branchDefaults.initialVersion ?? config.initialVersion ?? "0.0.0",
          config.mainBranch,
        );
        continue;
      }
      error(initError.message);
      const retry = await confirm({
        message: "Fix the issue above and retry initialization?",
        initial: true,
      });
      if (!retry) {
        outro("Cancelled. Review the error above, then retry when ready.");
        process.exit(0);
      }
    }
  }
  const remote = spawnSync("git", ["remote", "get-url", "origin"], {
    cwd: result.target,
    encoding: "utf8",
  });
  const nextSteps = [];
  if (!inPlace) nextSteps.push(["Enter", `cd ${dir}`]);
  if (result.commits) {
    nextSteps.push(remote.status === 0
      ? ["Push", `git push -u origin ${result.branch}`]
      : ["Publish", "gh repo create <name> --private --source=. --remote=origin --push"]);
    if (result.version === "0.0.0") nextSteps.push(["Release", 'scripts/release.sh minor "first release"']);
  }

  if (!interactive) {
    console.log(`configured ${result.target}`);
    console.log(`  workflow ${WORKFLOW_PRESETS[result.config.workflow].label}`);
    console.log(`  branch ${result.branch}`);
    if (result.commits) console.log(`  commit ${result.subject}`);
    else console.log("  no new commit needed");
    console.log(`  VERSION ${result.version}${result.version === "0.0.0" ? " (unreleased)" : ""}`);
    console.log(`  direct push ${result.config.allowDirectPush ? "allowed" : "disabled by policy"}`);
    console.log(`  PR merge strategy ${result.config.mergeStrategy}`);
    if (!result.config.allowDirectPush) console.log("  note: configure branch protection on your Git host to enforce PR-only changes");
    console.log("");
    console.log("next:");
    for (const [label, command] of nextSteps) console.log(`  ${label.toLowerCase()}: ${command}`);
  } else {
    blank();
    success(`Repository configured ${result.target}`);
    kv("Workflow", WORKFLOW_PRESETS[result.config.workflow].label);
    kv("Branch", result.branch);
    kv("VERSION", `${result.version}${result.version === "0.0.0" ? " (unreleased)" : ""}`);
    if (result.commits) kv("Commit", result.subject);
    if (!result.config.allowDirectPush) kv("Policy", "pull requests only; enable branch protection on your host");
    blank();
    section("Next steps");
    for (const [label, command] of nextSteps) kv(label, command);
    outro("Done. Review GIT_RULES.md before the first release.");
  }
} catch (error) {
  if (process.stdout.isTTY) process.stdout.write("\x1b[?25h");
  die(error.message);
}
