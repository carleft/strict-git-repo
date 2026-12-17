import { spawnSync } from "node:child_process";
import {
  compareVersions,
  isVersion,
  readVersionFromContent,
  ruleForPath,
} from "./version-files.mjs";

const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([A-Za-z0-9._/-]+\))?!?: .+/;
const MERGE_SUBJECT = /^Merge\b/;
const RELEASE_EXTRA_FILES = new Set(["CHANGELOG.md"]);
const VERSION_RULE = "version-release-only";

export function gitAt(cwd, args, { allowFail = false, maxBuffer = 20 * 1024 * 1024 } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer });
  if (result.error) throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function gitConfigValue(cwd, key, { includeLocal = true } = {}) {
  const scopes = includeLocal ? [[]] : [["--global"], ["--system"]];
  for (const scope of scopes) {
    const result = gitAt(cwd, ["config", ...scope, "--get", key], { allowFail: true });
    if (result.status === 0 && result.stdout.trim()) return result.stdout.trim();
  }
  return "";
}

export function hasGitIdentity(cwd, { includeLocal = true } = {}) {
  const authorName = process.env.GIT_AUTHOR_NAME?.trim() || gitConfigValue(cwd, "user.name", { includeLocal });
  const authorEmail = process.env.GIT_AUTHOR_EMAIL?.trim() || gitConfigValue(cwd, "user.email", { includeLocal });
  const committerName = process.env.GIT_COMMITTER_NAME?.trim() || gitConfigValue(cwd, "user.name", { includeLocal });
  const committerEmail = process.env.GIT_COMMITTER_EMAIL?.trim() || gitConfigValue(cwd, "user.email", { includeLocal });
  return Boolean(authorName && authorEmail && committerName && committerEmail);
}

function makeGit(cwd) {
  return (args, options) => gitAt(cwd, args, options);
}

export function versionRule(file) {
  return ruleForPath(file);
}

export function readVersion(content, rule) {
  return readVersionFromContent(content, rule);
}

export function isConventionalSubject(subject, { allowMerge = false } = {}) {
  if (typeof subject !== "string") return false;
  const text = subject.trim();
  if (!text) return false;
  if (MERGE_SUBJECT.test(text)) return allowMerge;
  return CONVENTIONAL.test(text);
}

export function isReleaseSubject(subject) {
  if (typeof subject !== "string") return null;
  const match = subject.trim().match(/^chore\(release\): v(\S+)$/);
  if (!match || !isVersion(match[1])) return null;
  return match[1];
}

function pointerValue(data, pointer) {
  let value = data;
  for (const key of pointer) {
    if (value === null || typeof value !== "object" || !(key in value)) return undefined;
    value = value[key];
  }
  return value;
}

function parseJson(content) {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`invalid JSON (${error.message})`);
  }
}

function jsonDifference(before, after, pointer = []) {
  if (before === after) return null;
  if (before === null || after === null || typeof before !== "object" || typeof after !== "object") {
    const label = pointer.join(".") || "(root)";
    return `${label}: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`;
  }
  if (Array.isArray(before) !== Array.isArray(after)) {
    return `${pointer.join(".") || "(root)"}: type changed`;
  }
  const beforeKeys = Object.keys(before);
  const afterKeys = Object.keys(after);
  if (beforeKeys.length === afterKeys.length
    && beforeKeys.every((key) => key in after)
    && beforeKeys.some((key, index) => key !== afterKeys[index])) {
    return `${pointer.join(".") || "(root)"}: key order changed`;
  }
  const keys = new Set([...beforeKeys, ...afterKeys]);
  for (const key of keys) {
    const difference = jsonDifference(before[key], after[key], [...pointer, key]);
    if (difference) return difference;
  }
  return null;
}

function replacePointer(data, pointer, value) {
  let target = data;
  for (const key of pointer.slice(0, -1)) {
    if (target === null || typeof target !== "object" || !(key in target)) return false;
    target = target[key];
  }
  const key = pointer[pointer.length - 1];
  if (target === null || typeof target !== "object" || !(key in target)) return false;
  target[key] = value;
  return true;
}

function deletePointer(data, pointer) {
  let target = data;
  for (const key of pointer.slice(0, -1)) {
    if (target === null || typeof target !== "object" || !(key in target)) return false;
    target = target[key];
  }
  const key = pointer[pointer.length - 1];
  if (target === null || typeof target !== "object" || !(key in target)) return false;
  delete target[key];
  return true;
}

function jsonVersionOnly(beforeContent, afterContent, pointers) {
  const before = parseJson(beforeContent);
  const after = parseJson(afterContent);
  for (const pointer of pointers) {
    const beforeValue = pointerValue(before, pointer);
    const afterValue = pointerValue(after, pointer);
    if (beforeValue === undefined && afterValue === undefined) continue;
    if (beforeValue === undefined) {
      if (!deletePointer(after, pointer)) return `version field ${pointer.join(".")} was added`;
      continue;
    }
    if (!replacePointer(after, pointer, beforeValue)) {
      return `version field ${pointer.join(".")} was removed`;
    }
  }
  return jsonDifference(before, after);
}

function tomlSection(content, section) {
  const lines = content.split(/\r?\n/);
  const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const header = new RegExp(`^\\s*\\[${escaped}\\]\\s*(?:#.*)?$`);
  const start = lines.findIndex((line) => header.test(line));
  if (start === -1) throw new Error(`cannot find [${section}]`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^\s*\[/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return { lines, start, end };
}

function tomlVersionOnly(beforeContent, afterContent, section) {
  const normalized = (content) => {
    const { lines, start, end } = tomlSection(content, section);
    for (let index = start + 1; index < end; index += 1) {
      const match = lines[index].match(/^(\s*version\s*=\s*)(?:"[^"]+"|'[^']+')(\s*(?:#.*)?)$/);
      if (!match) continue;
      lines[index] = `${match[1]}<version>${match[2]}`;
      return lines.join("\n");
    }
    throw new Error(`cannot find version in [${section}]`);
  };
  if (normalized(beforeContent) === normalized(afterContent)) return null;
  return `[${section}] changed more than the version field`;
}

function clip(text) {
  const value = String(text);
  return value.length > 180 ? `${value.slice(0, 177)}...` : value;
}

function parseVersionContent(content, rule) {
  if (content == null) return { missing: true, version: null, error: null };
  try {
    return { missing: false, version: readVersion(content, rule), error: null };
  } catch (error) {
    return { missing: false, version: null, error: error.message };
  }
}

function versionDelta(beforeContent, afterContent, rule) {
  const before = parseVersionContent(beforeContent, rule);
  const after = parseVersionContent(afterContent, rule);
  const sameError = Boolean(before.error && after.error && before.error === after.error);
  const changed = !sameError && (
    before.missing !== after.missing
    || before.version !== after.version
    || Boolean(before.error) !== Boolean(after.error)
  );
  let extra = null;
  if (beforeContent != null && afterContent != null && (rule.type === "json" || rule.type === "toml")) {
    try {
      extra = rule.type === "json"
        ? jsonVersionOnly(beforeContent, afterContent, rule.pointers ?? [["version"]])
        : tomlVersionOnly(beforeContent, afterContent, rule.section);
    } catch (error) {
      extra = error.message;
    }
  }
  return {
    changed,
    before: before.version,
    after: after.version,
    extra,
    error: sameError ? null : (before.error || after.error),
  };
}

function showFile(git, spec) {
  const shown = git(["show", spec], { allowFail: true });
  return shown.status === 0 ? shown.stdout : null;
}

function parseNameStatus(text) {
  const parts = text.split("\0");
  const entries = [];
  for (let index = 0; index < parts.length - 1; index += 2) {
    const status = parts[index];
    const file = parts[index + 1];
    if (!status || !file) continue;
    entries.push({ status, file });
  }
  return entries;
}

function parentsOf(git, commit) {
  const result = git(["rev-list", "--parents", "-n", "1", commit], { allowFail: true });
  if (result.status !== 0) return [];
  return result.stdout.trim().split(/\s+/).filter(Boolean).slice(1);
}

function snapshotPaths(git, commit) {
  const listed = git(["ls-tree", "--full-tree", "-r", "--name-only", "-z", commit], { allowFail: true });
  if (listed.status !== 0) return [];
  return listed.stdout.split("\0").filter((file) => file && versionRule(file));
}

function stagedPaths(git) {
  const listed = git(["ls-files", "-z"], { allowFail: true });
  if (listed.status !== 0) return [];
  return [...new Set(listed.stdout.split("\0").filter((file) => file && versionRule(file)))];
}

function snapshotFromFiles(files, readContent) {
  const values = [];
  const details = [];
  for (const file of files) {
    const content = readContent(file);
    if (content == null) continue;
    try {
      const value = readVersion(content, versionRule(file));
      values.push(value);
      details.push(`${file}=${value}`);
    } catch (error) {
      return { error: `${file}: ${error.message}`, version: null, hasFiles: files.length > 0 };
    }
  }
  const distinct = new Set(values);
  if (distinct.size > 1) {
    return { error: `version fields disagree: ${details.join(", ")}`, version: null, hasFiles: files.length > 0 };
  }
  return { version: values[0] ?? null, error: null, hasFiles: files.length > 0 };
}

function snapshotAt(git, commit) {
  const files = snapshotPaths(git, commit);
  return snapshotFromFiles(files, (file) => showFile(git, `${commit}:${file}`));
}

function stagedSnapshot(git) {
  const files = stagedPaths(git);
  return snapshotFromFiles(files, (file) => showFile(git, `:0:${file}`));
}

function diffAgainstParent(git, commit) {
  const result = git(
    ["diff-tree", "--root", "--no-commit-id", "--no-renames", "--name-status", "-r", "-z", commit],
    { allowFail: true },
  );
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    return { error: detail || "git diff-tree failed", entries: [] };
  }
  return { error: null, entries: parseNameStatus(result.stdout) };
}

function rangeText(before, after) {
  if (before && after) return ` (${before} -> ${after})`;
  if (after) return ` (${after})`;
  if (before) return ` (${before} -> none)`;
  return "";
}

function pushIssue(issues, file, message, kind) {
  issues.push({ rule: VERSION_RULE, file, message: clip(message), kind });
}

function assessFileChange({
  previous,
  current,
  rule,
  parentVersion,
  parentHasVersionFiles = Boolean(parentVersion),
  release,
  label,
  file,
  issues,
  changedVersionFiles,
}) {
  const deleted = previous != null && current == null;
  const added = previous == null && current != null;
  const parsedPrevious = previous == null ? null : parseVersionContent(previous, rule);
  const parsedCurrent = current == null ? null : parseVersionContent(current, rule);
  const delta = !deleted && !added && previous != null
    ? versionDelta(previous, current, rule)
    : {
      changed: deleted || added,
      before: parsedPrevious?.version ?? null,
      after: parsedCurrent?.version ?? null,
      extra: null,
      error: parsedCurrent?.error || parsedPrevious?.error || null,
    };
  const initialVersionFile = !release && added && !parentHasVersionFiles && !delta.error;
  const projectVersionChanged = deleted || (added
    ? !(initialVersionFile || (parentVersion && delta.after === parentVersion))
    : delta.changed);
  if (projectVersionChanged) changedVersionFiles.push(file);
  const prefix = label ? `${label} ` : "";
  if (!release) {
    if (deleted) {
      pushIssue(issues, file, `${prefix}deletes ${file} outside a release commit`, "delete");
    } else if (projectVersionChanged) {
      const detail = delta.error ? `: ${delta.error}` : rangeText(delta.before, delta.after);
      pushIssue(
        issues,
        file,
        `${prefix}changes ${file} version outside a release commit${detail}`,
        "hand-edit",
      );
    }
    return;
  }
  if (added && (rule.type === "json" || rule.type === "toml")) {
    pushIssue(
      issues,
      file,
      `${prefix}adds ${file}; a release may only change an existing version field`,
      "add",
    );
  }
  if (!added && !deleted && delta.extra) {
    pushIssue(
      issues,
      file,
      `${prefix}changes ${file} outside its version field: ${delta.extra}`,
      "extra",
    );
  }
}

export function checkCommitVersionChange(cwd, sha) {
  const git = makeGit(cwd);
  const resolved = git(["rev-parse", "--verify", "--quiet", `${sha}^{commit}`], { allowFail: true });
  if (resolved.status !== 0) {
    return {
      changedVersionFiles: [],
      issues: [{ rule: VERSION_RULE, file: null, message: `cannot resolve ${sha}`, kind: "snapshot" }],
    };
  }
  const commit = resolved.stdout.trim();
  const subject = git(["log", "-1", "--format=%s", commit], { allowFail: true }).stdout.trim();
  const releaseVersion = isReleaseSubject(subject);
  const parents = parentsOf(git, commit);
  const changedVersionFiles = [];
  const issues = [];
  if (parents.length === 0 && !releaseVersion) return { changedVersionFiles, issues };

  const diff = diffAgainstParent(git, commit);
  if (diff.error) {
    pushIssue(issues, null, `${commit.slice(0, 7)}: ${diff.error}`, "snapshot");
    return { changedVersionFiles, issues };
  }
  const parent = parents[0] ?? null;
  const parentSnapshot = parent ? snapshotAt(git, parent) : { version: null, error: null, hasFiles: false };
  const label = commit.slice(0, 7);
  for (const entry of diff.entries) {
    const rule = versionRule(entry.file);
    if (!rule) continue;
    const deleted = entry.status.startsWith("D");
    assessFileChange({
      previous: parent ? showFile(git, `${parent}:${entry.file}`) : null,
      current: deleted ? null : showFile(git, `${commit}:${entry.file}`),
      rule,
      parentVersion: parentSnapshot.version,
      parentHasVersionFiles: parentSnapshot.hasFiles,
      release: Boolean(releaseVersion),
      label,
      file: entry.file,
      issues,
      changedVersionFiles,
    });
  }
  if (releaseVersion) {
    for (const entry of diff.entries) {
      if (versionRule(entry.file) || RELEASE_EXTRA_FILES.has(entry.file)) continue;
      pushIssue(
        issues,
        entry.file,
        `${label} may only change version files and CHANGELOG.md; found ${entry.file}`,
        "unrelated",
      );
    }
    const next = snapshotAt(git, commit);
    if (next.error) pushIssue(issues, null, `${label}: ${next.error}`, "snapshot");
    else if (!next.version) {
      pushIssue(issues, null, `${label} is a release commit but has no version field`, "snapshot");
    } else if (releaseVersion !== next.version) {
      pushIssue(
        issues,
        null,
        `${label} release subject v${releaseVersion} does not match version fields (${next.version})`,
        "subject",
      );
    }
    if (parentSnapshot.error) pushIssue(issues, null, `${label}: parent ${parentSnapshot.error}`, "snapshot");
    if (parentSnapshot.version && next.version && compareVersions(next.version, parentSnapshot.version) <= 0) {
      pushIssue(
        issues,
        null,
        `${label} must increase the version (${parentSnapshot.version} -> ${next.version})`,
        "regression",
      );
    }
  } else if (parent) {
    const next = snapshotAt(git, commit);
    if (next.error && next.error !== parentSnapshot.error && next.error.startsWith("version fields disagree")) {
      pushIssue(issues, null, `${label}: ${next.error}`, "snapshot");
    }
  }
  return { changedVersionFiles: [...new Set(changedVersionFiles)], issues };
}

export function checkStagedVersionChanges(cwd, { allowRelease = false } = {}) {
  const git = makeGit(cwd);
  const inside = git(["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    return {
      changedVersionFiles: [],
      issues: [{ rule: VERSION_RULE, file: null, message: "not a git repository", kind: "snapshot" }],
    };
  }
  const top = git(["rev-parse", "--show-toplevel"], { allowFail: true });
  const repoGit = top.status === 0 && top.stdout.trim() ? makeGit(top.stdout.trim()) : git;
  const head = repoGit(["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true });
  if (head.status !== 0) return { changedVersionFiles: [], issues: [] };
  const diff = repoGit(["diff", "--cached", "--name-status", "--no-renames", "-z"], { allowFail: true });
  if (diff.status !== 0) {
    const detail = (diff.stderr || diff.stdout || "").trim();
    return {
      changedVersionFiles: [],
      issues: [{
        rule: VERSION_RULE,
        file: null,
        message: `cannot read the staged diff${detail ? `: ${detail}` : ""}`,
        kind: "snapshot",
      }],
    };
  }
  const parentSnapshot = snapshotAt(repoGit, "HEAD");
  const changedVersionFiles = [];
  const issues = [];
  let touchedVersionFiles = false;
  for (const entry of parseNameStatus(diff.stdout)) {
    const rule = versionRule(entry.file);
    if (!rule) continue;
    touchedVersionFiles = true;
    assessFileChange({
      previous: showFile(repoGit, `HEAD:${entry.file}`),
      current: entry.status.startsWith("D") ? null : showFile(repoGit, `:0:${entry.file}`),
      rule,
      parentVersion: parentSnapshot.version,
      parentHasVersionFiles: parentSnapshot.hasFiles,
      release: allowRelease,
      label: "",
      file: entry.file,
      issues,
      changedVersionFiles,
    });
  }
  if (!allowRelease && touchedVersionFiles) {
    const next = stagedSnapshot(repoGit);
    if (next.error && next.error !== parentSnapshot.error && next.error.startsWith("version fields disagree")) {
      pushIssue(issues, null, next.error, "snapshot");
    }
  }
  return { changedVersionFiles: [...new Set(changedVersionFiles)], issues };
}

function resolveCommit(git, ref) {
  if (!ref || /^0+$/.test(ref)) return null;
  const result = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFail: true });
  return result.status === 0 ? result.stdout.trim() : null;
}

function detectMainBranch(git, preferred) {
  if (preferred) return preferred;
  const remote = git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
  if (remote.status === 0) return remote.stdout.trim().replace(/^origin\//, "");
  for (const branch of ["main", "master"]) {
    if (git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true }).status === 0) {
      return branch;
    }
  }
  const current = git(["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  if (current.status === 0) return current.stdout.trim();
  return "main";
}

function mainRefs(git, branch) {
  const refs = [];
  if (git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true }).status === 0) {
    refs.push(`refs/heads/${branch}`);
  }
  if (git(["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`], { allowFail: true }).status === 0) {
    refs.push(`refs/remotes/origin/${branch}`);
  }
  return refs;
}

function isAncestor(git, ancestor, descendant) {
  return git(["merge-base", "--is-ancestor", ancestor, descendant], { allowFail: true }).status === 0;
}

export function checkTag(cwd, tag, { mainBranch: mainBranchName } = {}) {
  const git = makeGit(cwd);
  const failures = [];
  const add = (message, { commit = null, severity = "fail" } = {}) => {
    const failure = { rule: "tag-release-ancestor", message, severity };
    if (commit) failure.commit = commit;
    failures.push(failure);
  };
  if (typeof tag !== "string" || !tag.startsWith("v") || !isVersion(tag.slice(1))) {
    add(`tag ${tag} is not vMAJOR.MINOR.PATCH`);
    return { ok: false, failures };
  }
  const version = tag.slice(1);
  const commit = resolveCommit(git, tag);
  if (!commit) {
    add(`cannot resolve tag ${tag}`);
    return { ok: false, failures };
  }
  const subject = git(["log", "-1", "--format=%s", commit], { allowFail: true }).stdout.trim();
  if (isReleaseSubject(subject) !== version) {
    add(`tag ${tag} points at "${subject}", not "chore(release): v${version}"`, { commit });
  } else {
    const change = checkCommitVersionChange(cwd, commit);
    for (const issue of change.issues) add(issue.message, { commit });
  }
  const snapshot = snapshotAt(git, commit);
  if (snapshot.error) add(`${commit.slice(0, 7)}: ${snapshot.error}`, { commit });
  else if (snapshot.version !== version) {
    add(`tag ${tag} does not match version fields (${snapshot.version ?? "none"})`, { commit });
  }
  const branch = detectMainBranch(git, mainBranchName);
  const refs = mainRefs(git, branch);
  if (refs.length === 0) {
    add(`cannot find ${branch} to verify tag ancestry`, { commit, severity: "warn" });
  } else if (!refs.some((ref) => isAncestor(git, commit, ref))) {
    add(`tag ${tag} is not reachable from ${branch}`, { commit, severity: "warn" });
  }
  const seen = new Set();
  const unique = failures.filter((failure) => {
    if (seen.has(failure.message)) return false;
    seen.add(failure.message);
    return true;
  });
  return { ok: unique.length === 0, failures: unique };
}

function listRange(git, base, head) {
  if (!base) {
    const listed = git(["rev-list", head], { allowFail: true });
    if (listed.status !== 0) return [];
    return listed.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  }
  if (base === head) return [];
  const listed = git(["rev-list", `${base}..${head}`], { allowFail: true });
  if (listed.status !== 0) return null;
  return listed.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

function resolveRange(git, { base, head, before, event }) {
  const headCommit = resolveCommit(git, head || "HEAD");
  if (!headCommit) return { empty: true, commits: [], headCommit: null, baseCommit: null };
  const zeroBase = base && /^0+$/.test(base);
  const zeroBefore = before && /^0+$/.test(before);
  let baseCommit = null;
  if (base && !zeroBase) {
    baseCommit = resolveCommit(git, base);
    if (!baseCommit) return { error: `cannot resolve base ${base}` };
    if (event === "pull_request" || event === "pull_request_target") {
      const merged = git(["merge-base", baseCommit, headCommit], { allowFail: true });
      if (merged.status === 0) baseCommit = merged.stdout.trim();
    }
  } else if (before && !zeroBefore) {
    baseCommit = resolveCommit(git, before);
    if (!baseCommit) return { error: `cannot resolve ${before}` };
  } else if (!base && !before) {
    baseCommit = resolveCommit(git, `${headCommit}^`);
  }
  const commits = listRange(git, zeroBefore ? null : baseCommit, headCommit);
  if (commits == null) return { error: `cannot list commits from ${base || before || "HEAD"} to ${head || "HEAD"}` };
  return { commits, headCommit, baseCommit: zeroBefore ? null : baseCommit };
}

function hasCompliantRelease(cwd, git, commits, version) {
  for (const commit of commits) {
    const subject = git(["log", "-1", "--format=%s", commit], { allowFail: true }).stdout.trim();
    if (isReleaseSubject(subject) !== version) continue;
    if (checkCommitVersionChange(cwd, commit).issues.length === 0) return true;
  }
  return false;
}

export function runChecks({
  cwd = process.cwd(),
  base,
  head,
  prTitle,
  tag,
  mainBranch: mainBranchName,
  env,
} = {}) {
  const explicit = base !== undefined || head !== undefined || prTitle !== undefined || tag !== undefined;
  const source = env ?? (explicit ? {} : process.env);
  const resolvedTag = tag !== undefined
    ? tag
    : ((source.REF_TYPE === "tag" || source.EVENT === "tag") && source.TAG ? source.TAG : null);
  const resolvedTitle = prTitle !== undefined ? prTitle : (source.PR_TITLE || null);
  const resolvedHead = head !== undefined ? head : (source.HEAD_SHA || "HEAD");
  const resolvedBase = base !== undefined ? base : (source.BASE_SHA || null);
  const resolvedBefore = base !== undefined || source.BASE_SHA ? null : (source.BEFORE_SHA || null);
  const resolvedMain = mainBranchName !== undefined ? mainBranchName : (source.MAIN_BRANCH || null);
  const event = source.EVENT || "";
  const git = makeGit(cwd);
  const failures = [];
  const add = (rule, message, commit) => {
    const failure = { rule, message };
    if (commit) failure.commit = commit;
    failures.push(failure);
  };
  const inside = git(["rev-parse", "--is-inside-work-tree"], { allowFail: true });
  if (inside.status !== 0 || inside.stdout.trim() !== "true") {
    add(VERSION_RULE, "not a git repository");
    return { ok: false, failures };
  }

  if (resolvedTag) {
    // >>> strict-git-repo check:tag-release-ancestor
    const result = checkTag(cwd, resolvedTag, { mainBranch: resolvedMain });
    for (const failure of result.failures) add(failure.rule, failure.message, failure.commit);
    // <<< strict-git-repo check:tag-release-ancestor
    return { ok: failures.length === 0, failures };
  }

  const range = resolveRange(git, {
    base: resolvedBase,
    head: resolvedHead,
    before: resolvedBefore,
    event,
  });
  if (range.error) {
    add(VERSION_RULE, range.error);
    return { ok: false, failures };
  }
  if (range.empty) return { ok: true, failures };
  const commits = range.commits;

  // >>> strict-git-repo check:conventional-commits
  for (const commit of commits) {
    const subject = git(["log", "-1", "--format=%s", commit], { allowFail: true }).stdout.trim();
    const allowMerge = parentsOf(git, commit).length > 1;
    if (!isConventionalSubject(subject, { allowMerge })) {
      add("conventional-commits", `${commit.slice(0, 7)} is not a Conventional Commit: ${subject}`, commit);
    }
  }
  if (resolvedTitle && !isConventionalSubject(resolvedTitle)) {
    add("conventional-commits", `PR title is not a Conventional Commit: ${resolvedTitle}`);
  }
  // <<< strict-git-repo check:conventional-commits

  // >>> strict-git-repo check:version-release-only
  let released = null;
  for (const commit of commits) {
    const change = checkCommitVersionChange(cwd, commit);
    for (const issue of change.issues) add(issue.rule, issue.message, commit);
    const subject = git(["log", "-1", "--format=%s", commit], { allowFail: true }).stdout.trim();
    const releaseVersion = isReleaseSubject(subject);
    if (releaseVersion && change.issues.length === 0) released = releaseVersion;
  }
  if (range.baseCommit && range.headCommit && range.baseCommit !== range.headCommit) {
    const before = snapshotAt(git, range.baseCommit);
    const after = snapshotAt(git, range.headCommit);
    if (before.error) add(VERSION_RULE, `cannot read the base version: ${before.error}`);
    else if (after.error) add(VERSION_RULE, `cannot read the resulting version: ${after.error}`);
    else if (before.version && !after.version) {
      add(VERSION_RULE, `version fields disappeared (${before.version} -> none)`);
    } else if (before.version && after.version && compareVersions(after.version, before.version) < 0) {
      add(VERSION_RULE, `version regressed from ${before.version} to ${after.version}`);
    } else if (before.version && after.version && before.version !== after.version
      && !hasCompliantRelease(cwd, git, commits, after.version)) {
      add(VERSION_RULE, `version increased from ${before.version} to ${after.version} without a compliant release commit`);
    }
  }
  if (resolvedTitle) {
    if (released && resolvedTitle !== `chore(release): v${released}`) {
      add(VERSION_RULE, `a version change needs the PR title "chore(release): v${released}"`);
    }
    if (!released && isReleaseSubject(resolvedTitle)) {
      add(VERSION_RULE, "a release PR title must change a version field");
    }
  }
  // <<< strict-git-repo check:version-release-only

  return { ok: failures.length === 0, failures };
}

function main() {
  const result = runChecks();
  if (result.ok) {
    console.log("guard: ok");
    return;
  }
  for (const failure of result.failures) console.error(`guard: ${failure.rule}: ${failure.message}`);
  process.exit(1);
}

if (process.env.STRICT_GIT_REPO_GUARD_RUN === "1") {
  try {
    main();
  } catch (error) {
    console.error(`guard: ${error.message}`);
    process.exit(1);
  }
}
