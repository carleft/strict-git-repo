import { readFileSync } from "node:fs";
import {
  RELEASE_EXTRA_FILES,
  checkStagedVersionChanges,
  checkTag,
  isConventionalSubject,
  isReleaseSubject,
  readVersion,
  versionRule,
} from "./guard-checks.mjs";
import { detectMainBranch, makeGit, parseNameStatus } from "./git.mjs";
import { isSensitiveFile } from "./sensitive-files.mjs";
import { compareVersions } from "./version-files.mjs";
import { runAgentGuard } from "./agent-guard.mjs";

const ZERO = /^0+$/;
const RELEASE_ENV = /^(1|true|yes)$/i;
const VERSION_TAG = /^refs\/tags\/(v\d+\.\d+\.\d+)$/;

function blocked(rule, message) {
  return { ok: false, exitCode: 1, rule, message };
}

function versionFilesInList(text) {
  return [...new Set(text.split("\0").filter((file) => file && versionRule(file)))];
}

function readVersionSet(git, files, readContent) {
  const values = [];
  const details = [];
  for (const file of files) {
    const content = readContent(file);
    if (content == null) return { version: null, error: `cannot read ${file}` };
    try {
      const value = readVersion(content, versionRule(file));
      if (value == null) continue;
      values.push(value);
      details.push(`${file}=${value}`);
    } catch (error) {
      return { version: null, error: `${file}: ${error.message}` };
    }
  }
  const distinct = new Set(values);
  if (distinct.size > 1) {
    return { version: null, error: `version fields disagree: ${details.join(", ")}` };
  }
  return { version: values[0] ?? null, error: null };
}

function stagedVersionSnapshot(git) {
  const listed = git(["ls-files", "-z"]);
  if (listed.status !== 0) return { version: null, error: "cannot list tracked files" };
  const files = versionFilesInList(listed.stdout);
  if (files.length === 0) return { version: null, error: "release commit has no version files" };
  return readVersionSet(git, files, (file) => {
    const shown = git(["show", `:0:${file}`]);
    return shown.status === 0 ? shown.stdout : null;
  });
}

function headVersionSnapshot(git) {
  const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (head.status !== 0) return { exists: false, version: null, error: null };
  const listed = git(["ls-tree", "-r", "--name-only", "-z", "HEAD"]);
  if (listed.status !== 0) return { exists: true, version: null, error: "cannot list files at HEAD" };
  const files = versionFilesInList(listed.stdout);
  return { exists: true, ...readVersionSet(git, files, (file) => {
    const shown = git(["show", `HEAD:${file}`]);
    return shown.status === 0 ? shown.stdout : null;
  }) };
}

function isMergeInProgress(git) {
  return git(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).status === 0;
}

function stagedSensitiveFiles(git) {
  const diff = git(["diff", "--cached", "--name-status", "--no-renames", "-z"]);
  if (diff.status !== 0) return [];
  const hits = [];
  for (const entry of parseNameStatus(diff.stdout)) {
    if (entry.status === "D") continue;
    if (isSensitiveFile(entry.file)) hits.push(entry.file);
  }
  return hits;
}

export function runPreCommit({
  cwd = process.cwd(),
  mainBranch: mainOverride = null,
  env = process.env,
} = {}) {
  const git = makeGit(cwd, { allowFail: true });
  const main = mainOverride || detectMainBranch(cwd);
  const isRelease = RELEASE_ENV.test(String(env?.STRICT_GIT_REPO_RELEASE ?? ""));

  const sensitive = stagedSensitiveFiles(git);
  if (sensitive.length > 0) {
    return blocked(
      "sensitive-files",
      `strict-git-repo [pre-commit]: refusing to commit sensitive file(s): ${sensitive.join(", ")}\n`
        + `Next step: run \`git restore --staged ${sensitive[0]}\`, add it to .gitignore, or rename test fixtures to *.example / *.sample.`,
    );
  }

  const head = git(["rev-parse", "--verify", "--quiet", "HEAD"]);
  if (head.status !== 0) return { ok: true, exitCode: 0 };

  const isMerge = isMergeInProgress(git);
  const branch = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
  const currentBranch = branch.status === 0 ? branch.stdout.trim() : null;

  if (!isRelease && !isMerge && currentBranch === main) {
    return blocked(
      "direct-commit-main",
      `strict-git-repo [pre-commit]: do not commit directly on '${main}'.\n`
        + "Next step: git switch -c feat/<short-name> && git commit ...",
    );
  }

  const { issues } = checkStagedVersionChanges(cwd, { allowRelease: isRelease });
  if (issues.length > 0) {
    return blocked(
      "version-release-only",
      `strict-git-repo [pre-commit]: ${issues.map((issue) => issue.message).join("; ")}\n`
        + "Next step: revert manual version edits and use `npx strict-git-repo release patch|minor|major`.",
    );
  }

  return { ok: true, exitCode: 0 };
}

function readCommitMessage(msgFile, message) {
  if (typeof message === "string") return message;
  if (typeof msgFile === "string" && msgFile) {
    try {
      return readFileSync(msgFile, "utf8");
    } catch {
      return "";
    }
  }
  return "";
}

function subjectOf(raw) {
  for (const line of String(raw).split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith("#")) continue;
    return text;
  }
  return "";
}

export function runCommitMsg({
  cwd = process.cwd(),
  msgFile = null,
  message = null,
  mainBranch: mainOverride = null,
  env = process.env,
} = {}) {
  void env;
  const git = makeGit(cwd, { allowFail: true });
  const subject = subjectOf(readCommitMessage(msgFile, message));
  if (!subject) {
    return blocked(
      "empty-commit-message",
      "strict-git-repo [commit-msg]: empty commit message.\n"
        + "Next step: write a subject like `feat: add login` or `fix(cli): handle empty repo`.",
    );
  }

  const isMerge = isMergeInProgress(git);
  if (!isConventionalSubject(subject, { allowMerge: isMerge })) {
    return blocked(
      "conventional-commits",
      `strict-git-repo [commit-msg]: subject is not a Conventional Commit: "${subject}"\n`
        + "Next step: use `<type>(<scope>): <summary>` (e.g. `feat: add login` or `fix(cli): handle empty repo`).",
    );
  }

  const releaseVersion = isReleaseSubject(subject);
  if (!releaseVersion) return { ok: true, exitCode: 0 };

  void mainOverride;
  const diff = git(["diff", "--cached", "--name-status", "--no-renames", "-z"]);
  if (diff.status !== 0) {
    return blocked(
      "version-release-only",
      "strict-git-repo [commit-msg]: cannot inspect the staged changes for a release commit.\n"
        + "Next step: retry after checking `git status`.",
    );
  }
  for (const entry of parseNameStatus(diff.stdout)) {
    if (versionRule(entry.file) || RELEASE_EXTRA_FILES.has(entry.file)) continue;
    return blocked(
      "version-release-only",
      "strict-git-repo [commit-msg]: release commit may only change version files "
        + `and CHANGELOG.md; found ${entry.file}\n`
        + "Next step: revert unrelated changes and use `npx strict-git-repo release patch|minor|major`.",
    );
  }

  const staged = checkStagedVersionChanges(cwd, { allowRelease: true });
  if (staged.issues.length > 0) {
    return blocked(
      "version-release-only",
      `strict-git-repo [commit-msg]: ${staged.issues.map((issue) => issue.message).join("; ")}\n`
        + "Next step: revert manual version edits and use `npx strict-git-repo release patch|minor|major`.",
    );
  }

  const versions = stagedVersionSnapshot(git);
  if (versions.error) {
    return blocked(
      "version-release-only",
      `strict-git-repo [commit-msg]: ${versions.error}.\n`
        + "Next step: stage matching version fields and use `npx strict-git-repo release patch|minor|major`.",
    );
  }
  if (versions.version !== releaseVersion) {
    return blocked(
      "version-release-only",
      `strict-git-repo [commit-msg]: release subject v${releaseVersion} does not match `
        + `version fields (${versions.version}).\n`
        + "Next step: stage the matching version fields or use `npx strict-git-repo release patch|minor|major`.",
    );
  }

  const head = headVersionSnapshot(git);
  if (head.exists && !head.error && head.version
    && compareVersions(releaseVersion, head.version) <= 0) {
    return blocked(
      "version-release-only",
      `strict-git-repo [commit-msg]: release version must increase `
        + `(${head.version} -> ${releaseVersion}).\n`
        + "Next step: use `npx strict-git-repo release patch|minor|major`.",
    );
  }

  return { ok: true, exitCode: 0 };
}

export function runPrePush({
  cwd = process.cwd(),
  remote = null,
  url = null,
  stdinText,
  mainBranch: mainOverride = null,
} = {}) {
  void remote;
  void url;
  let input = stdinText;
  if (input === undefined) {
    try {
      input = readFileSync(0, "utf8");
    } catch {
      return { ok: true, exitCode: 0 };
    }
  }
  if (typeof input !== "string" || input.trim() === "") return { ok: true, exitCode: 0 };

  const git = makeGit(cwd, { allowFail: true });
  const main = mainOverride || detectMainBranch(cwd);

  for (const line of input.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [localRef, localSha, remoteRef, remoteSha] = line.trim().split(/\s+/);
    if (!localRef || !localSha || !remoteRef || !remoteSha) continue;

    if (remoteRef === `refs/heads/${main}`) {
      if (ZERO.test(localSha)) {
        return blocked(
          "delete-main",
          `strict-git-repo [pre-push]: deleting '${main}' is not allowed.\n`
            + `Next step: keep '${main}' and push a feature branch instead.`,
        );
      }
      if (!ZERO.test(remoteSha)) {
        const exists = git(["cat-file", "-e", `${remoteSha}^{commit}`]).status === 0;
        if (exists && git(["merge-base", "--is-ancestor", remoteSha, localSha]).status !== 0) {
          return blocked(
            "force-push-main",
            `strict-git-repo [pre-push]: force-push to '${main}' is not allowed.\n`
              + "Next step: push a feature branch and merge it normally.",
          );
        }
      }
    }

    const tag = remoteRef.match(VERSION_TAG);
    if (tag && !ZERO.test(localSha)) {
      const result = checkTag(cwd, tag[1], { mainBranch: main });
      if (!result.ok) {
        return blocked(
          "tag-release-ancestor",
          `strict-git-repo [pre-push]: ${result.failures.map((failure) => failure.message).join("; ")}\n`
            + "Next step: Use `npx strict-git-repo release patch|minor|major` to create release tags.",
        );
      }
    }
  }

  return { ok: true, exitCode: 0 };
}

export function runHook(name, options = {}) {
  let result;
  if (name === "pre-commit") {
    result = runPreCommit(options);
  } else if (name === "commit-msg") {
    result = runCommitMsg(options);
  } else if (name === "pre-push") {
    result = runPrePush(options);
  } else if (name === "agent-guard") {
    const guarded = runAgentGuard(options);
    return { ok: guarded.exitCode === 0, exitCode: guarded.exitCode, decision: guarded.decision };
  } else {
    process.stderr.write(
      `strict-git-repo [hook]: unknown hook "${String(name)}".\n`
        + "Next step: use pre-commit, commit-msg, pre-push, or agent-guard.\n",
    );
    return { ok: false, exitCode: 1 };
  }
  if (!result.ok && result.message && !options.silent) {
    process.stderr.write(`${result.message}\n`);
  }
  return result;
}
