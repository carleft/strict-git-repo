import { existsSync } from "node:fs";
import path from "node:path";
import { gitAt, hasGitIdentity } from "./guard-checks.mjs";
import { auditHistory } from "./doctor/history.mjs";
import { auditLocal } from "./doctor/local.mjs";
import { auditRemote } from "./doctor/remote.mjs";
import { error, printDoctorReport } from "./ui.mjs";

function git(cwd, args) {
  return gitAt(cwd, args, { allowFail: true });
}

export function repoSlug(cwd) {
  const remote = git(cwd, ["remote", "get-url", "origin"]);
  if (remote.status !== 0) return null;
  const url = remote.stdout.trim().replace(/\/+$/, "");
  const match = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  return match ? `${match[1]}/${match[2]}` : null;
}

export function mainBranch(cwd) {
  const remote = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (remote.status === 0) return remote.stdout.trim().replace(/^origin\//, "");
  for (const branch of ["main", "master"]) {
    if (git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0) return branch;
  }
  const current = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return current.status === 0 ? current.stdout.trim() : "main";
}

function summarize(checks) {
  const summary = { pass: 0, warn: 0, fail: 0, miss: 0, info: 0, skip: 0 };
  for (const item of checks) {
    const key = String(item.status || "").toLowerCase();
    if (key in summary) summary[key] += 1;
  }
  return summary;
}

function byId(checks) {
  return Object.fromEntries(checks.map((item) => [item.id, item]));
}

function initialCommitFiles(cwd, items) {
  const top = git(cwd, ["rev-parse", "--show-toplevel"]);
  const root = top.status === 0 && top.stdout.trim() ? top.stdout.trim() : cwd;
  const files = ["AGENTS.md", ".githooks"];
  if (items.agentToolGuard?.status === "PASS" && existsSync(path.join(root, ".claude/settings.json"))) {
    files.push(".claude/settings.json");
  }
  if (existsSync(path.join(root, ".github/workflows/git-guard.yml"))) {
    files.push(".github/workflows/git-guard.yml");
  }
  return files;
}

function nextStep(checks, { cwd = process.cwd(), hasCommits = true, hasIdentity = true } = {}) {
  const items = byId(checks);
  const missingCore = ["agentInstructions", "localHooks"]
    .filter((id) => items[id]?.status === "MISS");
  if (missingCore.length > 0) {
    return "run `npx strict-git-repo init` to set up solo Git workflow guardrails.";
  }
  if (items.agentToolGuard?.status === "MISS") {
    return "run `npx strict-git-repo init --claude-hooks` to add Claude Code Bash hooks.";
  }
  if (!hasCommits) {
    const files = initialCommitFiles(cwd, items).join(" ");
    const commitCmd = `git add ${files} && git commit -m "chore: initialize repository"`;
    return hasIdentity
      ? `create the initial commit: \`${commitCmd}\`.`
      : `configure git user.name and user.email, then create the initial commit: \`${commitCmd}\`.`;
  }
  const guardrailsActive = ["agentInstructions", "localHooks"]
    .every((id) => items[id]?.status === "PASS")
    && items.agentToolGuard?.status !== "MISS";
  const hasFailure = checks.some((item) => item.status === "FAIL");
  const olderLegacyWarning = ["versionHygiene", "releaseTags"]
    .some((id) => items[id]?.status === "WARN" && items[id].older);
  if (guardrailsActive && !hasFailure) {
    if (items.branchWorkflow?.status === "WARN") {
      return "branch off main for changes: `git switch -c feat/<name>`.";
    }
    if (olderLegacyWarning) {
      return "local guardrails are active; older history issues will age out over time.";
    }
  }
  if (items.versionHygiene?.status === "FAIL") {
    return "stop hand-editing version fields; use `npx strict-git-repo release` for version bumps.";
  }
  if (items.commitMessages?.status === "FAIL") {
    return "use Conventional Commits: `type(scope): summary`.";
  }
  if (items.branchWorkflow?.status === "WARN") {
    return "branch off main for changes: `git switch -c feat/<name>`.";
  }
  if (items.releaseTags?.status === "FAIL") {
    return "point release tags at `chore(release): vX.Y.Z` commits on the main branch.";
  }
  if (items.branchProtection?.status === "WARN") {
    return "branch protection is optional for a solo repo; local guardrails are already in place.";
  }
  return "none.";
}

function repoName(cwd) {
  try {
    const top = git(cwd, ["rev-parse", "--show-toplevel"]);
    if (top.status === 0) return path.basename(top.stdout.trim());
  } catch {
    // Fall through to the directory name.
  }
  return path.basename(cwd);
}

function emit(report, json) {
  if (json) console.log(JSON.stringify(report, null, 2));
  else if (report.ok) printDoctorReport(report);
  else error(report.error || "doctor failed");
  return report;
}

export function runDoctor({
  cwd = process.cwd(),
  branch = null,
  commits = 30,
  json = false,
  offline = false,
  strict = false,
  since = null,
} = {}) {
  const limit = Number.isFinite(commits) && commits >= 0 ? Math.floor(commits) : 30;
  let inside = false;
  try {
    const probe = git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    inside = probe.status === 0 && probe.stdout.trim() === "true";
  } catch (error) {
    return emit({
      ok: false,
      error: error.message,
      exitCode: 0,
    }, json);
  }
  if (!inside) {
    return emit({
      ok: false,
      error: `${cwd} is not a git repository`,
      path: cwd,
      exitCode: 0,
    }, json);
  }

  try {
    const branchName = branch || mainBranch(cwd);
    const history = auditHistory({ cwd, branch: branchName, limit, since });
    if (history.error) {
      return emit({ ok: false, error: history.error, exitCode: 1 }, json);
    }
    const local = auditLocal({ cwd, branch: history.branch || branchName });
    const slug = repoSlug(cwd);
    const remote = auditRemote({
      cwd,
      slug,
      branch: history.branch || branchName,
      offline,
    });
    const groups = [
      { title: "Git History", checks: history.checks },
      { title: "Local & Agent Guardrails", checks: local.checks },
      { title: "Remote GitHub", checks: remote.checks },
    ];
    const checks = groups.flatMap((group) => group.checks);
    const summary = summarize(checks);
    const report = {
      ok: true,
      repo: slug,
      name: repoName(cwd),
      branch: history.branch || branchName,
      commits: limit,
      examined: history.examined ?? 0,
      since: since || null,
      offline: Boolean(offline),
      groups,
      summary,
      nextStep: nextStep(checks, { cwd, hasCommits: history.hasCommits !== false, hasIdentity: hasGitIdentity(cwd) }),
      exitCode: strict && summary.fail > 0 ? 1 : 0,
    };
    return emit(report, json);
  } catch (caught) {
    return emit({
      ok: false,
      error: caught.message,
      exitCode: 0,
    }, json);
  }
}
