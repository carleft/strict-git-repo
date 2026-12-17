import { spawnSync } from "node:child_process";

export function gitAt(cwd, args, {
  allowFail = false,
  maxBuffer = 20 * 1024 * 1024,
  env,
  input,
} = {}) {
  const options = { cwd, encoding: "utf8", maxBuffer };
  if (env) options.env = env;
  if (input !== undefined) options.input = input;
  const result = spawnSync("git", args, options);
  if (result.error) {
    if (allowFail) {
      return { status: 1, stdout: "", stderr: result.error.message, error: result.error };
    }
    throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

export function makeGit(cwd, defaults = {}) {
  return (args, options) => gitAt(cwd, args, { ...defaults, ...options });
}

export function gitConfigValue(cwd, key, { includeLocal = true } = {}) {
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

export function detectMainBranch(cwd, { preferred = null, fallback = "main" } = {}) {
  if (preferred) return preferred;
  const remote = gitAt(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
  if (remote.status === 0 && remote.stdout.trim()) {
    return remote.stdout.trim().replace(/^origin\//, "");
  }
  for (const branch of ["main", "master"]) {
    if (gitAt(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true }).status === 0) {
      return branch;
    }
  }
  const current = gitAt(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  if (current.status === 0 && current.stdout.trim()) return current.stdout.trim();
  const config = gitAt(cwd, ["config", "--get", "init.defaultBranch"], { allowFail: true });
  if (config.status === 0 && config.stdout.trim()) return config.stdout.trim();
  return fallback || "main";
}

export function parseNameStatus(text) {
  const parts = text.split("\0");
  const entries = [];
  for (let index = 0; index + 1 < parts.length; index += 2) {
    const status = parts[index];
    const file = parts[index + 1];
    if (!status || !file) continue;
    entries.push({ status, file });
  }
  return entries;
}
