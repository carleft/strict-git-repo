import { spawnSync } from "node:child_process";
import {
  bumpVersion,
  compareVersions,
  isVersion,
  readVersionSnapshot,
  writeVersionFiles,
} from "./version-files.mjs";
import {
  collectReleaseCommits,
  hasChangelogVersion,
  renderChangelogSection,
  updateChangelog,
} from "./changelog.mjs";

function git(cwd, args, { allowFail = false, env } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", ...(env ? { env } : {}) });
  if (result.error) throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

export function planRelease({ cwd = process.cwd(), bump = "patch", changelog = true, date } = {}) {
  const repo = git(cwd, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (repo.status !== 0) throw new Error("not a Git repository");
  const branch = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  if (branch.status !== 0) throw new Error("cannot release from a detached HEAD; check out a branch first");
  const status = git(cwd, ["status", "--porcelain"]);
  if (status.stdout.trim()) throw new Error("working tree is not clean; commit or stash first");
  const snapshot = readVersionSnapshot(cwd);
  if (snapshot.error) throw new Error(snapshot.error);
  const current = snapshot.version ?? "0.0.0";
  const next = bumpVersion(current, bump);
  if (!isVersion(next)) throw new Error(`next version is not MAJOR.MINOR.PATCH: ${next}`);
  if (snapshot.version && compareVersions(next, current) <= 0) {
    throw new Error(`next version ${next} must be greater than ${current}`);
  }
  const rules = snapshot.rules.length > 0 ? snapshot.rules : [{ path: "VERSION", type: "plain" }];
  const plan = { cwd, current: snapshot.version, next, rules, branch: branch.stdout.trim() };
  if (changelog) {
    if (hasChangelogVersion(cwd, next)) {
      throw new Error(`CHANGELOG.md already contains a section for v${next}`);
    }
    const commits = collectReleaseCommits(cwd);
    plan.commitsCount = commits.length;
    plan.changelogPreview = renderChangelogSection({ version: next, date, commits });
  }
  return plan;
}

export function release(options = {}) {
  const { dryRun = false, noTag = false, noChangelog = false, date } = options;
  const plan = planRelease({
    cwd: options.cwd ?? process.cwd(),
    bump: options.bump ?? "patch",
    changelog: !noChangelog,
    date,
  });
  if (dryRun) return plan;
  if (!noTag) {
    const existing = git(plan.cwd, ["rev-parse", "--verify", "--quiet", `refs/tags/v${plan.next}`], { allowFail: true });
    if (existing.status === 0) throw new Error(`tag v${plan.next} already exists`);
  }
  const changed = writeVersionFiles(plan.cwd, plan.next, plan.rules);
  if (changed.length === 0) throw new Error("version files did not change");
  const changelogUpdate = noChangelog
    ? null
    : updateChangelog(plan.cwd, { version: plan.next, date });
  const staged = changelogUpdate ? [...changed, changelogUpdate.path] : changed;
  git(plan.cwd, ["add", "--", ...staged]);
  const commit = git(plan.cwd, ["commit", "-m", `chore(release): v${plan.next}`], {
    allowFail: true,
    env: { ...process.env, STRICT_GIT_REPO_RELEASE: "1" },
  });
  if (commit.status !== 0) {
    throw new Error(`release commit failed: ${(commit.stderr || commit.stdout || "").trim()}`);
  }
  if (!noTag) {
    const tag = git(plan.cwd, ["tag", "-a", `v${plan.next}`, "-m", `v${plan.next}`], { allowFail: true });
    if (tag.status !== 0) {
      throw new Error(`release commit exists, but tagging failed: ${(tag.stderr || tag.stdout || "").trim()}`);
    }
  }
  return { ...plan, changed, changelog: changelogUpdate };
}
