import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import {
  CODEOWNERS_NOTE,
  renderAgentsBlock,
  renderCodeowners,
  renderGuardWorkflow,
} from "./guard-template.mjs";

export const LEGACY_FILES = [
  { path: ".githooks/commit-msg", marker: "commit-msg: subject must follow" },
  { path: ".githooks/pre-commit", marker: "pre-commit: VERSION changed" },
  { path: ".githooks/pre-push", marker: "pre-push: pushing tag" },
  { path: "scripts/changelog.sh", marker: "Render a CHANGELOG body" },
  { path: "scripts/check-commits.sh", marker: "Validate commit subjects" },
  { path: "scripts/release.sh", marker: "sync-version.sh" },
  { path: "scripts/setup-hooks.sh", marker: "setup-hooks: not a git repository" },
  { path: "scripts/sync-version.mjs", marker: "const CONFIG_FILE = \".version-sync.json\"" },
  { path: "scripts/sync-version.sh", marker: "sync-version.mjs" },
  { path: "scripts/version.sh", marker: "version_gt()" },
  { path: "GIT_RULES.md", marker: "Git, commit, and release rules for this repository" },
  { path: ".version-sync.json", marker: "\"files\"" },
  { path: ".strict-git-repo.conf", marker: "MAIN_BRANCH=" },
];

const AGENTS_BEGIN = "<!-- strict-git-repo:begin -->";
const AGENTS_END = "<!-- strict-git-repo:end -->";
const CODEOWNERS_BEGIN = "# strict-git-repo:begin";
const CODEOWNERS_END = "# strict-git-repo:end";

function pathExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function git(target, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd: target, encoding: "utf8" });
  if (result.error) {
    if (allowFail) return { status: 1, stdout: "", stderr: result.error.message };
    throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function inspectRepository(target) {
  const state = {
    isRepository: false,
    hasCommits: false,
    currentBranch: null,
    branches: [],
    remoteDefaultBranch: null,
  };
  if (!pathExists(target) || !statSync(target).isDirectory()) return state;
  const top = git(target, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (top.status !== 0) return state;
  const root = realpathSync(path.resolve(top.stdout.trim()));
  if (root !== realpathSync(target)) {
    throw new Error(`directory is inside another Git repository: ${root}`);
  }
  state.isRepository = true;
  const remoteHead = git(target, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
  const current = git(target, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  state.currentBranch = current.status === 0 ? current.stdout.trim() : null;
  if (remoteHead.status === 0) state.remoteDefaultBranch = remoteHead.stdout.trim().replace(/^origin\//, "");
  state.branches = git(target, ["branch", "--format=%(refname:short)"], { allowFail: true }).stdout
    .split("\n").map((name) => name.trim()).filter(Boolean);
  state.hasCommits = git(target, ["rev-parse", "--verify", "HEAD"], { allowFail: true }).status === 0;
  return state;
}

export function detectLegacy(target) {
  if (!pathExists(target) || !statSync(target).isDirectory()) return [];
  const found = [];
  for (const entry of LEGACY_FILES) {
    const file = path.join(target, entry.path);
    if (!pathExists(file)) continue;
    if (!lstatSync(file).isFile() || lstatSync(file).isSymbolicLink()) {
      found.push({ path: entry.path, generated: false });
      continue;
    }
    const content = readFileSync(file, "utf8");
    found.push({ path: entry.path, generated: content.includes(entry.marker) });
  }
  return found;
}

export function preflight(targetArg) {
  const target = path.resolve(process.cwd(), targetArg);
  const problems = [];
  if (pathExists(target) && !statSync(target).isDirectory()) {
    return { target, repo: null, problems: [{ message: `target is not a directory: ${target}` }], legacy: [] };
  }
  let repo;
  try {
    repo = inspectRepository(target);
  } catch (error) {
    problems.push({ message: error.message });
    return { target, repo: null, problems, legacy: [] };
  }
  if (pathExists(path.join(target, ".git")) && !repo.isRepository) {
    problems.push({ message: ".git exists but this directory is not a valid Git repository" });
  }
  return { target, repo, problems, legacy: detectLegacy(target) };
}

function detectOwner(target) {
  const remote = git(target, ["remote", "get-url", "origin"], { allowFail: true });
  if (remote.status !== 0) return null;
  const url = remote.stdout.trim();
  const match = url.match(/github\.com[:/]([^/]+)\//);
  return match ? `@${match[1]}` : null;
}

function chooseMainBranch(repo) {
  if (!repo.isRepository) return "main";
  if (!repo.hasCommits) return repo.currentBranch ?? repo.remoteDefaultBranch ?? "main";
  return [repo.remoteDefaultBranch, "main", "master", repo.currentBranch]
    .find((name) => name && repo.branches.includes(name)) ?? "main";
}

export function getDefaults(targetArg) {
  const { target, repo, problems } = preflight(targetArg);
  if (problems.length) throw new Error(problems.map((problem) => problem.message).join("; "));
  return {
    target,
    repo,
    branch: chooseMainBranch(repo),
    owner: detectOwner(target) ?? "@owner",
  };
}

function normalizeOwner(value) {
  const owner = String(value ?? "").trim();
  if (!/^@[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(owner)) {
    throw new Error(`owner must look like @handle or @org/team; got ${owner || "(empty)"}`);
  }
  return owner;
}

function mergeBlock(existing, block, begin, end, dropLines = []) {
  if (!existing) return block;
  let source = existing;
  if (dropLines.length > 0) {
    source = source
      .split("\n")
      .filter((line) => !dropLines.includes(line))
      .join("\n")
      .replace(/^\n+/, "");
  }
  if (!source.trim()) return block;
  const start = source.indexOf(begin);
  const finish = start === -1 ? -1 : source.indexOf(end, start + begin.length);
  if (start !== -1 && finish !== -1) {
    const before = source.slice(0, start);
    const after = source.slice(finish + end.length);
    return `${before && !before.endsWith("\n") ? `${before}\n` : before}${block}${after}`;
  }
  if (start !== -1) {
    throw new Error(`${begin} has no matching ${end}; fix the managed block and retry`);
  }
  return `${source.replace(/\s+$/, "")}\n\n${block}`;
}

function readIfExists(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

function filePlan(target, relative, content, { force = false } = {}) {
  const destination = path.join(target, relative);
  const existing = readIfExists(destination);
  if (existing === null) return { path: relative, status: "new", content };
  if (existing === content) return { path: relative, status: "unchanged", content };
  if (force) return { path: relative, status: "update", content };
  return { path: relative, status: "conflict", content };
}

function mergeFilePlan(target, relative, block, begin, end, options = {}) {
  const destination = path.join(target, relative);
  const existing = readIfExists(destination);
  if (existing === null) return { path: relative, status: "new", content: block };
  const next = mergeBlock(existing, block, begin, end, options.dropLines);
  return { path: relative, status: next === existing ? "unchanged" : "update", content: next };
}

export function planInit(dirArg, options = {}) {
  const target = path.resolve(process.cwd(), dirArg);
  if (pathExists(target) && !statSync(target).isDirectory()) {
    throw new Error(`target is not a directory: ${target}`);
  }
  const pre = preflight(dirArg);
  if (pre.problems.length) {
    const error = new Error(pre.problems.map((problem) => problem.message).join("; "));
    error.problems = pre.problems;
    throw error;
  }
  if (pre.legacy.length > 0 && !options.allowLegacy) {
    const error = new Error(
      `legacy strict-git-repo files are present (${pre.legacy.map((entry) => entry.path).join(", ")}); `
      + "run strict-git-repo migrate --dry-run first",
    );
    error.code = "legacy";
    error.legacy = pre.legacy;
    throw error;
  }
  const branch = options.branch ?? chooseMainBranch(pre.repo);
  const checkCwd = pathExists(target) ? target : process.cwd();
  if (typeof branch !== "string" || branch.length === 0
    || git(checkCwd, ["check-ref-format", "--branch", branch], { allowFail: true }).status !== 0) {
    throw new Error(`invalid main branch name: ${branch}`);
  }
  const owner = normalizeOwner(options.owner ?? detectOwner(target) ?? "@owner");
  const files = [
    filePlan(target, ".github/workflows/guard.yml", renderGuardWorkflow(), { force: options.force === true }),
    mergeFilePlan(
      target,
      ".github/CODEOWNERS",
      renderCodeowners(owner),
      CODEOWNERS_BEGIN,
      CODEOWNERS_END,
      { dropLines: [CODEOWNERS_NOTE] },
    ),
    mergeFilePlan(target, "AGENTS.md", renderAgentsBlock(), AGENTS_BEGIN, AGENTS_END),
  ];
  return {
    target,
    branch,
    owner,
    files,
    conflicts: files.filter((file) => file.status === "conflict").map((file) => file.path),
    legacy: pre.legacy,
    repo: pre.repo,
  };
}

function writePlan(plan) {
  mkdirSync(plan.target, { recursive: true });
  if (!plan.repo.isRepository) {
    const init = spawnSync("git", ["init", "-b", plan.branch], { cwd: plan.target, encoding: "utf8" });
    if (init.status !== 0) throw new Error(`git init failed: ${(init.stderr || init.stdout || "").trim()}`);
  }
  for (const file of plan.files) {
    if (file.status === "unchanged") continue;
    const destination = path.join(plan.target, file.path);
    mkdirSync(path.dirname(destination), { recursive: true });
    writeFileSync(destination, file.content);
  }
}

export function init(dirArg, options = {}) {
  const plan = planInit(dirArg, options);
  if (plan.conflicts.length > 0) {
    const error = new Error(
      `existing managed files differ: ${plan.conflicts.join(", ")}; pass --force to replace guard.yml`,
    );
    error.code = "conflicts";
    error.conflicts = plan.conflicts;
    throw error;
  }
  writePlan(plan);
  return plan;
}

export function planMigrate(dirArg, options = {}) {
  const target = path.resolve(process.cwd(), dirArg);
  const guardPath = path.join(target, ".github/workflows/guard.yml");
  const guardContent = existsSync(guardPath) ? readFileSync(guardPath, "utf8") : "";
  const legacyGuard = guardContent.includes("name: guard")
    && (guardContent.includes(".strict-git-repo.conf") || guardContent.includes("scripts/version.sh"));
  const plan = planInit(dirArg, {
    ...options,
    allowLegacy: true,
    force: options.force === true || legacyGuard,
  });
  const removals = plan.legacy;
  if (removals.some((entry) => !entry.generated) && !options.force) {
    const error = new Error(
      `some legacy files no longer look generated: ${removals.filter((entry) => !entry.generated).map((entry) => entry.path).join(", ")}; `
      + "review them, then pass --force to remove",
    );
    error.code = "legacy-conflict";
    error.conflicts = removals.filter((entry) => !entry.generated).map((entry) => entry.path);
    throw error;
  }
  return { ...plan, removals };
}

function removeEmptyParents(target, file) {
  let directory = path.dirname(path.join(target, file));
  while (directory.startsWith(`${target}${path.sep}`)) {
    try {
      if (readdirSync(directory).length > 0) return;
      rmdirSync(directory);
    } catch {
      return;
    }
    directory = path.dirname(directory);
  }
}

export function migrate(dirArg, options = {}) {
  const plan = planMigrate(dirArg, options);
  if (plan.conflicts.length > 0) {
    const error = new Error(
      `existing managed files differ: ${plan.conflicts.join(", ")}; pass --force to replace guard.yml`,
    );
    error.code = "conflicts";
    error.conflicts = plan.conflicts;
    throw error;
  }
  if (options.dryRun) return plan;
  writePlan(plan);
  for (const entry of plan.removals) {
    const file = path.join(plan.target, entry.path);
    if (pathExists(file)) rmSync(file, { force: true });
    removeEmptyParents(plan.target, entry.path);
  }
  return plan;
}
