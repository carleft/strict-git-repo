import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CONVENTIONAL = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([A-Za-z0-9._/-]+\))?!?: .+/;
const EXEMPT = /^(Merge |Revert |fixup!|squash!|amend!)/;
const REQUIRED_RULES = [
  "strict-git-repo:rule conventional-commits",
  "strict-git-repo:rule version-release-only",
  "strict-git-repo:rule tag-release-ancestor",
  "strict-git-repo:rule guard-integrity",
];
const CODEOWNED_FILES = [".github/workflows/guard.yml", ".github/CODEOWNERS", "AGENTS.md"];

function isVersion(value) {
  return typeof value === "string" && SEMVER.test(value);
}

function compareVersions(left, right) {
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

function makeGit(cwd) {
  return (args, { allowFail = false } = {}) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (result.error) throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
    if (result.status !== 0 && !allowFail) {
      const detail = (result.stderr || result.stdout || "").trim();
      throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
    }
    return result;
  };
}

function versionRule(file) {
  if (file === "VERSION" || /^skills\/[^/]+\/VERSION$/.test(file)) {
    return { path: file, type: "plain" };
  }
  if (file === "package.json") return { path: file, type: "json", pointers: [["version"]] };
  if (file === "package-lock.json") {
    return { path: file, type: "json", pointers: [["version"], ["packages", "", "version"]] };
  }
  if (file === "pyproject.toml") return { path: file, type: "toml", section: "project" };
  if (file === "Cargo.toml") return { path: file, type: "toml", section: "package" };
  return null;
}

function pointerValue(data, pointer) {
  let value = data;
  for (const key of pointer) {
    if (value === null || typeof value !== "object" || !(key in value)) return undefined;
    value = value[key];
  }
  return value;
}

function parseJsonVersion(content, pointers) {
  const data = JSON.parse(content);
  const values = [];
  for (const pointer of pointers) {
    const value = pointerValue(data, pointer);
    if (value === undefined) continue;
    if (typeof value !== "string" || !isVersion(value)) {
      throw new Error(`${pointer.join(".")} is not MAJOR.MINOR.PATCH`);
    }
    values.push(value);
  }
  if (values.length === 0) throw new Error("no version field");
  const distinct = new Set(values);
  if (distinct.size > 1) throw new Error(`version fields disagree: ${[...distinct].join(", ")}`);
  return values[0];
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

function parseTomlVersion(content, section) {
  const { lines, start, end } = tomlSection(content, section);
  const line = lines.slice(start + 1, end).find((candidate) => /^\s*version\s*=/.test(candidate));
  if (!line) throw new Error(`cannot find version in [${section}]`);
  const match = line.match(/^\s*version\s*=\s*(?:"([^"]+)"|'([^']+)')\s*(?:#.*)?$/);
  if (!match) throw new Error(`version in [${section}] is not a quoted string`);
  const value = match[1] ?? match[2];
  if (!isVersion(value)) throw new Error(`version in [${section}] is not MAJOR.MINOR.PATCH`);
  return value;
}

function readVersion(content, rule) {
  if (rule.type === "plain") {
    const value = content.trim();
    if (!isVersion(value)) throw new Error("is not MAJOR.MINOR.PATCH");
    return value;
  }
  if (rule.type === "json") return parseJsonVersion(content, rule.pointers);
  if (rule.type === "toml") return parseTomlVersion(content, rule.section);
  throw new Error(`unsupported version adapter: ${rule.type}`);
}

function codeownersMatch(pattern, file) {
  if (pattern === "*") return true;
  let value = pattern;
  if (value.startsWith("!")) return false;
  const anchored = value.startsWith("/");
  if (anchored) value = value.slice(1);
  const directory = value.endsWith("/");
  if (directory) value = value.slice(0, -1);
  let expression = "";
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    if (char === "*") {
      if (value[index + 1] === "*") {
        expression += ".*";
        index += 1;
      } else {
        expression += "[^/]*";
      }
    } else if (char === "?") {
      expression += "[^/]";
    } else {
      expression += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
  }
  const prefix = anchored ? "^" : "(?:^|.*/)";
  const suffix = directory ? "(?:/.*)?$" : "$";
  return new RegExp(`${prefix}${expression}${suffix}`).test(file);
}

function findCodeowners(root) {
  for (const candidate of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    const file = path.join(root, candidate);
    if (existsSync(file)) return file;
  }
  return null;
}

function checkCodeowners(root, failures) {
  const file = findCodeowners(root);
  if (!file) {
    failures.push({ rule: "guard-integrity", message: "CODEOWNERS is missing" });
    return;
  }
  const lines = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/));
  for (const required of CODEOWNED_FILES) {
    let owners = [];
    for (const [pattern, ...rest] of lines) {
      if (codeownersMatch(pattern, required)) owners = rest;
    }
    if (owners.length === 0) {
      failures.push({ rule: "guard-integrity", message: `CODEOWNERS does not cover ${required}` });
      continue;
    }
    if (owners.some((owner) => owner === "@owner" || owner === "@your-handle" || owner === "@<owner>")) {
      failures.push({ rule: "guard-integrity", message: `CODEOWNERS still uses a placeholder owner for ${required}` });
    }
  }
}

function checkGuardFiles(root, canonicalGuard, failures) {
  const guardPath = path.join(root, ".github/workflows/guard.yml");
  if (!existsSync(guardPath)) {
    failures.push({ rule: "guard-integrity", message: ".github/workflows/guard.yml is missing" });
  } else {
    const guard = readFileSync(guardPath, "utf8");
    for (const marker of REQUIRED_RULES) {
      if (!guard.includes(marker)) {
        failures.push({ rule: "guard-integrity", message: `guard.yml lost the "${marker}" rule` });
      }
    }
    if (canonicalGuard !== undefined && guard !== canonicalGuard) {
      failures.push({ rule: "guard-integrity", message: "guard.yml does not match the pinned guard template" });
    }
  }
  const agentsPath = path.join(root, "AGENTS.md");
  if (!existsSync(agentsPath)) {
    failures.push({ rule: "guard-integrity", message: "AGENTS.md is missing" });
  } else {
    const agents = readFileSync(agentsPath, "utf8");
    if (!agents.includes("<!-- strict-git-repo:begin -->") || !agents.includes("<!-- strict-git-repo:end -->")) {
      failures.push({ rule: "guard-integrity", message: "AGENTS.md is missing the strict-git-repo managed block" });
    }
  }
  checkCodeowners(root, failures);
}

export function guardFileFailures({ cwd = process.cwd(), canonicalGuard } = {}) {
  const failures = [];
  checkGuardFiles(cwd, canonicalGuard, failures);
  return failures;
}

function checkConventional(subject) {
  if (!subject || EXEMPT.test(subject)) return true;
  return CONVENTIONAL.test(subject);
}

function mainBranch(git, env) {
  if (env.MAIN_BRANCH) return env.MAIN_BRANCH;
  const remote = git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
  if (remote.status === 0) return remote.stdout.trim().replace(/^origin\//, "");
  return "main";
}

function runChecks({ cwd = process.cwd(), env = process.env, canonicalGuard } = {}) {
  const git = makeGit(cwd);
  const failures = [];
  const add = (rule, message) => failures.push({ rule, message });

  // >>> strict-git-repo check:guard-integrity
  checkGuardFiles(cwd, canonicalGuard, failures);
  // <<< strict-git-repo check:guard-integrity

  const headResult = env.HEAD_SHA
    ? { status: 0, stdout: env.HEAD_SHA }
    : git(["rev-parse", "--verify", "--quiet", "HEAD"], { allowFail: true });
  if (headResult.status !== 0) return failures;
  const head = headResult.stdout.trim();
  const refType = env.REF_TYPE || (env.TAG ? "tag" : "");

  if (refType === "tag" && env.TAG) {
    // >>> strict-git-repo check:tag-release-ancestor
    if (!env.TAG.startsWith("v") || !isVersion(env.TAG.slice(1))) {
      add("tag-release-ancestor", `tag ${env.TAG} is not vMAJOR.MINOR.PATCH`);
    } else {
      const tag = env.TAG;
      const version = tag.slice(1);
      const tagCommit = git(["rev-parse", `${tag}^{commit}`]).stdout.trim();
      const subject = git(["log", "-1", "--format=%s", tagCommit]).stdout.trim();
      if (subject !== `chore(release): v${version}`) {
        add("tag-release-ancestor", `tag ${tag} points at "${subject}", not "chore(release): v${version}"`);
      }
      const snapshot = snapshotAt(git, tagCommit);
      if (snapshot.error) add("tag-release-ancestor", snapshot.error);
      else if (snapshot.version !== version) {
        add("tag-release-ancestor", `tag ${tag} does not match version fields (${snapshot.version ?? "none"})`);
      }
      const main = mainBranch(git, env);
      const mainRef = git(["show-ref", "--verify", "--quiet", `refs/remotes/origin/${main}`], { allowFail: true }).status === 0
        ? `origin/${main}`
        : main;
      if (git(["rev-parse", "--verify", "--quiet", mainRef], { allowFail: true }).status !== 0) {
        add("tag-release-ancestor", `cannot find ${mainRef} to verify tag ancestry`);
      } else if (git(["merge-base", "--is-ancestor", tagCommit, mainRef], { allowFail: true }).status !== 0) {
        add("tag-release-ancestor", `tag ${tag} is not reachable from ${main}`);
      }
    }
    // <<< strict-git-repo check:tag-release-ancestor
  } else {
    let base = env.BASE_SHA || null;
    if (env.EVENT === "pull_request" && base && head) {
      const merged = git(["merge-base", base, head], { allowFail: true });
      if (merged.status === 0) base = merged.stdout.trim();
    }
    if (!base && env.BEFORE_SHA && !/^0+$/.test(env.BEFORE_SHA)) base = env.BEFORE_SHA;
    if (!base && !env.BEFORE_SHA && !env.BASE_SHA) {
      const previous = git(["rev-parse", "--verify", "--quiet", "HEAD^"], { allowFail: true });
      if (previous.status === 0) base = previous.stdout.trim();
    }
    const commits = base
      ? git(["rev-list", "--no-merges", `${base}..${head}`]).stdout.split("\n").map((line) => line.trim()).filter(Boolean)
      : [head];

    // >>> strict-git-repo check:conventional-commits
    for (const commit of commits) {
      const subject = git(["log", "-1", "--format=%s", commit]).stdout.trim();
      if (!checkConventional(subject)) {
        add("conventional-commits", `${commit.slice(0, 7)} is not a Conventional Commit: ${subject}`);
      }
    }
    if (env.PR_TITLE && !checkConventional(env.PR_TITLE)) {
      add("conventional-commits", `PR title is not a Conventional Commit: ${env.PR_TITLE}`);
    }
    // <<< strict-git-repo check:conventional-commits

    let released = null;
    // >>> strict-git-repo check:version-release-only
    for (const commit of commits) {
      const parent = git(["rev-parse", "--verify", "--quiet", `${commit}^`], { allowFail: true });
      const parentCommit = parent.status === 0 ? parent.stdout.trim() : null;
      if (!parentCommit) {
        const subject = git(["log", "-1", "--format=%s", commit]).stdout.trim();
        if (subject.startsWith("chore(release): v")) {
          const snapshot = snapshotAt(git, commit);
          if (snapshot.error) {
            add("version-release-only", `${commit.slice(0, 7)}: ${snapshot.error}`);
          } else if (!snapshot.version) {
            add("version-release-only", `${commit.slice(0, 7)} is a release commit but has no version field`);
          } else {
            if (subject !== `chore(release): v${snapshot.version}`) {
              add("version-release-only", `${commit.slice(0, 7)} changes the version outside a matching release commit`);
            }
            released = snapshot.version;
          }
        }
        continue;
      }
      const changed = git(["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", commit])
        .stdout.split("\n").map((line) => line.trim()).filter(Boolean);
      const touched = changed.filter((file) => versionRule(file));
      if (touched.length === 0) continue;
      const subject = git(["log", "-1", "--format=%s", commit]).stdout.trim();
      const next = snapshotAt(git, commit);
      const before = parentCommit ? snapshotAt(git, parentCommit) : null;
      if (next.error) {
        if (before?.error === next.error) continue;
        add("version-release-only", `${commit.slice(0, 7)} changes ${touched.join(", ")}: ${next.error}`);
        continue;
      }
      if (!next.version) {
        add("version-release-only", `${commit.slice(0, 7)} changes ${touched.join(", ")} but no version can be read`);
        continue;
      }
      if (before?.version === next.version) continue;
      const expected = `chore(release): v${next.version}`;
      if (subject !== expected) {
        add("version-release-only", `${commit.slice(0, 7)} changes ${touched.join(", ")} outside a release commit`);
      }
      if (before?.version && compareVersions(next.version, before.version) <= 0) {
        add("version-release-only", `${commit.slice(0, 7)} must increase the version (${before.version} -> ${next.version})`);
      }
      released = next.version;
    }
    // <<< strict-git-repo check:version-release-only

    if (env.PR_TITLE) {
      if (released && env.PR_TITLE !== `chore(release): v${released}`) {
        add("version-release-only", `a version change needs the PR title "chore(release): v${released}"`);
      }
      if (!released && env.PR_TITLE.startsWith("chore(release):")) {
        add("version-release-only", "a release PR title must change a version field");
      }
    }
  }

  return failures;
}

function snapshotPaths(git, commit) {
  const files = git(["ls-tree", "-r", "--name-only", commit]).stdout
    .split("\n").map((line) => line.trim()).filter(Boolean);
  return files.filter((file) => versionRule(file));
}

function snapshotAt(git, commit) {
  const files = snapshotPaths(git, commit);
  const values = [];
  const details = [];
  for (const file of files) {
    const shown = git(["show", `${commit}:${file}`], { allowFail: true });
    if (shown.status !== 0) continue;
    try {
      const value = readVersion(shown.stdout, versionRule(file));
      values.push(value);
      details.push(`${file}=${value}`);
    } catch (error) {
      return { error: `${file}: ${error.message}` };
    }
  }
  const distinct = new Set(values);
  if (distinct.size > 1) return { error: `version fields disagree: ${details.join(", ")}` };
  return { version: values[0] ?? null };
}

function main() {
  const failures = runChecks();
  if (failures.length === 0) {
    console.log("guard: ok");
    return;
  }
  for (const failure of failures) console.error(`guard: ${failure.rule}: ${failure.message}`);
  process.exit(1);
}

export { runChecks };

if (process.env.STRICT_GIT_REPO_GUARD_RUN === "1") {
  try {
    main();
  } catch (error) {
    console.error(`guard: ${error.message}`);
    process.exit(1);
  }
}
