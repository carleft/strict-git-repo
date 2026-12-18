import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { gitAt as git, hasGitIdentity } from "./git.mjs";
import {
  AGENTS_BEGIN,
  AGENTS_END,
  renderAgentsBlock,
  renderClaudeSettings,
  renderCodexHooks,
  renderCursorHooks,
  renderCiWorkflow,
  renderHookShim,
} from "./guard-template.mjs";

const HOOK_MODE = 0o755;
const GIT_HOOKS = ["pre-commit", "commit-msg", "pre-push"];
export const INITIAL_COMMIT_MESSAGE = "chore: initialize repository";

function pathExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function isDirectoryPath(target) {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function findExistingAncestor(target) {
  let current = target;
  while (!pathExists(current)) {
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
  return current;
}

function inspectRepository(target) {
  const state = {
    isRepository: false,
    hasCommits: false,
    currentBranch: null,
    branches: [],
    remoteDefaultBranch: null,
  };
  if (!pathExists(target)) {
    const ancestor = findExistingAncestor(target);
    if (!ancestor) return state;
    if (!isDirectoryPath(ancestor)) {
      throw new Error(`parent path is not a directory: ${ancestor}`);
    }
    const top = git(ancestor, ["rev-parse", "--show-toplevel"], { allowFail: true });
    if (top.status === 0) {
      const root = realpathSync(path.resolve(top.stdout.trim()));
      throw new Error(`directory is inside another Git repository: ${root}`);
    }
    return state;
  }
  if (!isDirectoryPath(target)) return state;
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

export function preflight(targetArg) {
  const target = path.resolve(process.cwd(), targetArg);
  const problems = [];
  if (pathExists(target) && !isDirectoryPath(target)) {
    return { target, repo: null, problems: [{ message: `target is not a directory: ${target}` }] };
  }
  let repo;
  try {
    repo = inspectRepository(target);
  } catch (error) {
    problems.push({ message: error.message });
    return { target, repo: null, problems };
  }
  if (pathExists(path.join(target, ".git")) && !repo.isRepository) {
    problems.push({ message: ".git exists but this directory is not a valid Git repository" });
  }
  return { target, repo, problems };
}

function chooseMainBranch(repo) {
  if (!repo?.isRepository) return "main";
  if (!repo.hasCommits) return repo.currentBranch ?? repo.remoteDefaultBranch ?? "main";
  return [repo.remoteDefaultBranch, "main", "master", repo.currentBranch]
    .find((name) => name && repo.branches.includes(name)) ?? "main";
}

export function getDefaults(targetArg) {
  const { target, repo, problems } = preflight(targetArg);
  if (problems.length) throw new Error(problems.map((problem) => problem.message).join("; "));
  return { target, repo, branch: chooseMainBranch(repo) };
}

function mergeBlock(existing, block, begin, end) {
  const start = existing.indexOf(begin);
  const finish = start === -1 ? -1 : existing.indexOf(end, start + begin.length);
  if (start !== -1 && finish !== -1) {
    const before = existing.slice(0, start);
    let after = existing.slice(finish + end.length);
    const prefix = before && !before.endsWith("\n") ? `${before}\n` : before;
    if (block.endsWith("\n") && after.startsWith("\n")) after = after.slice(1);
    return `${prefix}${block}${after}`;
  }
  if (start !== -1) {
    throw new Error(`${begin} has no matching ${end}; fix the managed block and retry`);
  }
  if (!existing.trim()) return block;
  return `${existing.replace(/\s+$/, "")}\n\n${block}`;
}

function inspectExisting(file) {
  try {
    const stat = lstatSync(file);
    if (stat.isSymbolicLink() || !stat.isFile()) return { kind: "special" };
    return { kind: "file", content: readFileSync(file, "utf8") };
  } catch (error) {
    if (error.code === "ENOENT") return { kind: "missing" };
    throw error;
  }
}

function isManagedHook(content) {
  return content.includes("# Managed by strict-git-repo");
}

function isManagedWorkflow(content) {
  return content.includes("# Managed by strict-git-repo") && content.includes("name: git-guard");
}

function planTextFile(target, relative, content, { force = false, mode, managed } = {}) {
  const existing = inspectExisting(path.join(target, relative));
  const action = { path: relative, content };
  if (mode) action.mode = mode;
  if (existing.kind === "missing") return { ...action, status: "new" };
  if (existing.kind === "special") {
    if (force) throw new Error(`${relative} is not a regular file; remove it and retry`);
    return { ...action, status: "conflict" };
  }
  if (existing.content === content) return { ...action, status: "unchanged" };
  if ((managed && managed(existing.content)) || force) return { ...action, status: "update" };
  return { ...action, status: "conflict" };
}

function planAgents(target, branch, force) {
  const relative = "AGENTS.md";
  const block = renderAgentsBlock({ branch });
  const existing = inspectExisting(path.join(target, relative));
  if (existing.kind === "special") {
    if (force) throw new Error(`${relative} is not a regular file; remove it and retry`);
    return { path: relative, status: "conflict", content: block };
  }
  if (existing.kind === "missing") return { path: relative, status: "new", content: block };
  const content = mergeBlock(existing.content, block, AGENTS_BEGIN, AGENTS_END);
  return { path: relative, status: content === existing.content ? "unchanged" : "update", content };
}

function planJsonHookFile(target, relative, render) {
  const existing = inspectExisting(path.join(target, relative));
  if (existing.kind === "special") {
    throw new Error(`${relative} is not a regular file; remove it and retry`);
  }
  const content = render(existing.kind === "file" ? existing.content : null);
  if (existing.kind === "missing") return { path: relative, status: "new", content };
  return { path: relative, status: existing.content === content ? "unchanged" : "update", content };
}

function planHooksPath(target, repo, force = false) {
  const action = { type: "config", key: "core.hooksPath", value: ".githooks", path: "core.hooksPath" };
  if (!repo?.isRepository) return { ...action, status: "new" };
  const current = git(target, ["config", "--local", "--get", "core.hooksPath"], { allowFail: true });
  const value = current.status === 0 ? current.stdout.trim() : "";
  if (value === ".githooks") return { ...action, status: "unchanged" };
  if (value) {
    if (force) return { ...action, status: "update", current: value };
    return {
      ...action,
      status: "conflict",
      current: value,
      message: `core.hooksPath is currently "${value}" (expected ".githooks")`,
    };
  }
  return { ...action, status: "update" };
}

function initGitRepository(target, branch) {
  git(target, ["init", "-q"]);
  git(target, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
}

function validateBranch(target, branch) {
  if (typeof branch !== "string" || branch.length === 0 || branch.startsWith("-")) {
    throw new Error(`invalid main branch name: ${branch || "(empty)"}`);
  }
  const cwd = pathExists(target) && isDirectoryPath(target) ? target : process.cwd();
  if (git(cwd, ["check-ref-format", "--branch", branch], { allowFail: true }).status !== 0) {
    throw new Error(`invalid main branch name: ${branch}`);
  }
}

function planInitialCommit(target, repo, actions, commit) {
  if (repo?.hasCommits) return null;
  const files = actions.filter((action) => !action.type).map((action) => action.path);
  if (commit === false) {
    return {
      type: "git-commit",
      message: INITIAL_COMMIT_MESSAGE,
      files,
      status: "skipped",
      reason: "--no-commit",
    };
  }
  const configCwd = pathExists(target) && isDirectoryPath(target)
    ? target
    : (findExistingAncestor(target) || process.cwd());
  if (!hasGitIdentity(configCwd, { includeLocal: Boolean(repo?.isRepository) })) {
    return {
      type: "git-commit",
      message: INITIAL_COMMIT_MESSAGE,
      files,
      status: "skipped",
      reason: "git user.name and user.email are not configured",
    };
  }
  return {
    type: "git-commit",
    message: INITIAL_COMMIT_MESSAGE,
    files,
    status: "new",
  };
}

export function planInit({
  target,
  branch,
  claudeHooks = false,
  codexHooks = false,
  cursorHooks = false,
  githubCi = false,
  force = false,
  commit = true,
} = {}) {
  if (!target) throw new Error("init target is required");
  const pre = preflight(target);
  if (pre.problems.length) {
    throw new Error(pre.problems.map((problem) => problem.message).join("; "));
  }
  const resolvedBranch = branch ?? chooseMainBranch(pre.repo);
  validateBranch(pre.target, resolvedBranch);
  const replace = force === true;
  const actions = [];
  if (!pre.repo?.isRepository) {
    actions.push({
      type: "git-init",
      branch: resolvedBranch,
      path: ".git",
      status: "new",
    });
  }
  actions.push(
    planAgents(pre.target, resolvedBranch, replace),
    ...GIT_HOOKS.map((name) => planTextFile(
      pre.target,
      `.githooks/${name}`,
      renderHookShim(name),
      { force: replace, mode: HOOK_MODE, managed: isManagedHook },
    )),
  );
  if (claudeHooks === true || codexHooks === true || cursorHooks === true) {
    actions.push(planTextFile(
      pre.target,
      ".githooks/strict-git-repo-agent-guard",
      renderHookShim("agent-guard"),
      { force: replace, mode: HOOK_MODE, managed: isManagedHook },
    ));
  }
  if (claudeHooks === true) {
    actions.push(planJsonHookFile(pre.target, ".claude/settings.json", renderClaudeSettings));
  }
  if (codexHooks === true) {
    actions.push(planJsonHookFile(pre.target, ".codex/hooks.json", renderCodexHooks));
  }
  if (cursorHooks === true) {
    actions.push(planJsonHookFile(pre.target, ".cursor/hooks.json", renderCursorHooks));
  }
  if (githubCi === true) {
    actions.push(planTextFile(
      pre.target,
      ".github/workflows/git-guard.yml",
      renderCiWorkflow({ branch: resolvedBranch }),
      { force: replace, managed: isManagedWorkflow },
    ));
  }
  actions.push(planHooksPath(pre.target, pre.repo, replace));
  const commitAction = planInitialCommit(pre.target, pre.repo, actions, commit);
  if (commitAction) actions.push(commitAction);
  return {
    target: pre.target,
    branch: resolvedBranch,
    claudeHooks: claudeHooks === true,
    codexHooks: codexHooks === true,
    cursorHooks: cursorHooks === true,
    githubCi: githubCi === true,
    actions,
    conflicts: actions.filter((action) => action.status === "conflict").map((action) => action.path),
    repo: pre.repo,
  };
}

function applyAction(plan, action) {
  if (
    action.type === "git-init"
    || action.type === "config"
    || action.type === "git-commit"
    || action.status === "unchanged"
    || action.status === "conflict"
  ) {
    if (action.mode && action.status === "unchanged") {
      chmodSync(path.join(plan.target, action.path), action.mode);
    }
    return;
  }
  const destination = path.join(plan.target, action.path);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, action.content);
  if (action.mode) chmodSync(destination, action.mode);
}

export function init(options = {}) {
  const plan = planInit(options);
  if (plan.conflicts.length > 0) {
    const details = plan.actions
      .filter((action) => action.status === "conflict")
      .map((action) => action.message ?? action.path);
    const error = new Error(
      `existing files differ: ${details.join(", ")}; pass --force to replace them`,
    );
    error.code = "conflicts";
    error.conflicts = plan.conflicts;
    throw error;
  }
  if (options.dryRun) {
    return {
      target: plan.target,
      branch: plan.branch,
      actions: plan.actions,
      gitInitialized: false,
      hooksPathConfigured: false,
      initialCommitCreated: false,
      initialCommitMessage: null,
      initialCommitSkippedReason: null,
      conflicts: plan.conflicts,
    };
  }
  mkdirSync(plan.target, { recursive: true });
  const gitInitAction = plan.actions.find((action) => action.type === "git-init");
  let gitInitialized = false;
  if (gitInitAction) {
    initGitRepository(plan.target, gitInitAction.branch);
    gitInitialized = true;
  }
  for (const action of plan.actions) applyAction(plan, action);
  git(plan.target, ["config", "core.hooksPath", ".githooks"]);

  let initialCommitCreated = false;
  let initialCommitMessage = null;
  let initialCommitSkippedReason = null;
  const commitAction = plan.actions.find((action) => action.type === "git-commit");
  if (commitAction) {
    if (commitAction.status === "new" && commitAction.files?.length > 0) {
      git(plan.target, ["add", "--", ...commitAction.files]);
      const committed = git(
        plan.target,
        ["commit", "-m", commitAction.message, "--", ...commitAction.files],
        { allowFail: true },
      );
      if (committed.status === 0) {
        initialCommitCreated = true;
        initialCommitMessage = commitAction.message;
      } else {
        const detail = (committed.stderr || committed.stdout || "").trim().split("\n")[0];
        initialCommitSkippedReason = detail || "git commit failed";
      }
    } else if (commitAction.status === "skipped" && commitAction.reason !== "--no-commit") {
      initialCommitSkippedReason = commitAction.reason;
    }
  }

  return {
    target: plan.target,
    branch: plan.branch,
    actions: plan.actions,
    gitInitialized,
    hooksPathConfigured: true,
    initialCommitCreated,
    initialCommitMessage,
    initialCommitSkippedReason,
    conflicts: plan.conflicts,
  };
}
