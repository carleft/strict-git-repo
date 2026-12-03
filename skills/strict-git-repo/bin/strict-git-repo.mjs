#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { init } from "../lib/scaffold.mjs";

function toolVersion() {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8"));
    return pkg.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

const HELP = `strict-git-repo — scaffold an empty Git repo with strict versioning

Usage:
  strict-git-repo init [dir] [--initial-version <x.y.z>]

Without [dir], the current directory is initialized and must be empty.

Options:
  -h, --help              show this help
  -V, --version           show the tool version

The generated repo has:
  - GitHub Flow: short-lived branches, PRs, squash merge
  - VERSION as the single source of truth
  - Conventional Commits, release-only version and tag guards
  - a GitHub Actions guard workflow, plus AGENTS.md and GIT_RULES.md
`;

function die(message) {
  console.error(`strict-git-repo: ${message}`);
  process.exit(1);
}

const argv = process.argv.slice(2);
const command = argv[0];

if (!command || command === "help" || command === "-h" || command === "--help") {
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
let initialVersion = "0.0.0";

for (let i = 1; i < argv.length; i += 1) {
  const arg = argv[i];
  if (arg === "-h" || arg === "--help") {
    console.log(HELP);
    process.exit(0);
  } else if (arg === "--initial-version") {
    initialVersion = argv[++i];
    if (!initialVersion) die("--initial-version requires a value");
  } else if (arg.startsWith("--initial-version=")) {
    initialVersion = arg.slice("--initial-version=".length);
  } else if (arg.startsWith("-")) {
    die(`unknown option "${arg}"`);
  } else if (!dir) {
    dir = arg;
  } else {
    die(`unexpected argument "${arg}"`);
  }
}

if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(initialVersion)) {
  die(`invalid version "${initialVersion}" (expected MAJOR.MINOR.PATCH without leading zeros)`);
}

try {
  const inPlace = dir === null || dir === ".";
  const result = init(dir ?? ".", { initialVersion });
  console.log(`created ${result.target}`);
  console.log(`  branch ${result.branch}, ${result.commits} commit`);
  console.log(`  VERSION ${result.version}${result.version === "0.0.0" ? " (unreleased)" : ""}`);
  if (result.warning) console.log(`  warning: ${result.warning}`);
  console.log("");
  console.log("next:");
  if (!inPlace) console.log(`  cd ${dir}`);
  console.log("  gh repo create <name> --private --source=. --remote=origin --push");
  console.log('  scripts/release.sh minor "first release"');
} catch (error) {
  die(error.message);
}
