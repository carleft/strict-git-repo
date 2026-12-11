import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const ENV_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const VERSION_TAG = /^v\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

const COMMIT_VALUE_OPTIONS = new Set([
  "-m", "--message", "-F", "--file", "-C", "--reuse-message", "-c",
  "--reedit-message", "-t", "--template", "--author", "--date", "--cleanup",
  "--trailer", "--fixup", "--squash", "--pathspec-from-file",
]);

const PUSH_VALUE_OPTIONS = new Set([
  "-o", "--push-option", "--repo", "--receive-pack", "--exec",
  "--recurse-submodules", "--server-option",
]);

const TAG_VALUE_OPTIONS = new Set([
  "-m", "--message", "-F", "--file", "-u", "--local-user", "--cleanup",
  "--format", "--sort", "--contains", "--no-contains", "--merged",
  "--no-merged", "--points-at", "--trailer",
]);

function commandName(value) {
  return value.split(/[\\/]/).pop().replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
}

function tokenize(command) {
  const segments = [];
  let tokens = [];
  let current = "";
  let hasToken = false;
  let quoted = false;
  let index = 0;

  const pushToken = () => {
    if (!hasToken) return;
    tokens.push({ value: current, quoted });
    current = "";
    hasToken = false;
    quoted = false;
  };
  const pushSegment = () => {
    pushToken();
    if (tokens.length > 0) segments.push(tokens);
    tokens = [];
  };

  while (index < command.length) {
    const char = command[index];
    if (char === "'" || char === "\"") {
      const quote = char;
      quoted = true;
      hasToken = true;
      index += 1;
      while (index < command.length && command[index] !== quote) {
        if (quote === "\"" && command[index] === "\\" && index + 1 < command.length) {
          current += command[index + 1];
          index += 2;
        } else {
          current += command[index];
          index += 1;
        }
      }
      if (index < command.length) index += 1;
      continue;
    }
    if (char === "\\" && index + 1 < command.length) {
      hasToken = true;
      current += command[index + 1];
      index += 2;
      continue;
    }
    if (/\s/.test(char)) {
      pushToken();
      if (char === "\n") pushSegment();
      index += 1;
      continue;
    }
    if (char === "#" && !hasToken) {
      while (index < command.length && command[index] !== "\n") index += 1;
      pushSegment();
      index += 1;
      continue;
    }
    if (char === "|" || char === ";") {
      pushToken();
      pushSegment();
      index += char === "|" && command[index + 1] === "|" ? 2 : 1;
      continue;
    }
    if (char === "&") {
      if (current.endsWith(">") || current.endsWith("<")) {
        current += char;
        hasToken = true;
        index += 1;
        continue;
      }
      pushToken();
      pushSegment();
      index += command[index + 1] === "&" ? 2 : 1;
      continue;
    }
    hasToken = true;
    current += char;
    index += 1;
  }
  pushSegment();
  return segments;
}

function parseSegment(tokens) {
  const env = {};
  let exported = false;
  let sawEnv = false;
  let index = 0;

  while (index < tokens.length) {
    const value = tokens[index].value;
    if (value === "export") {
      exported = true;
      index += 1;
      continue;
    }
    if (value === "env") {
      sawEnv = true;
      index += 1;
      continue;
    }
    if (sawEnv && value.startsWith("-") && !value.includes("=")) {
      index += ["-u", "--unset", "-C", "--chdir", "-S", "--split-string"].includes(value) ? 2 : 1;
      continue;
    }
    if (["command", "builtin", "exec", "nohup", "time"].includes(value)) {
      index += 1;
      continue;
    }
    const match = value.match(ENV_ASSIGNMENT);
    if (match) {
      env[match[1]] = match[2];
      index += 1;
      continue;
    }
    break;
  }
  return { env, exported, words: tokens.slice(index) };
}

function scanOptions(words, valueOptions) {
  const flags = [];
  const positionals = [];
  let endOfOptions = false;
  for (let index = 0; index < words.length; index += 1) {
    const value = words[index].value;
    if (endOfOptions) {
      positionals.push(value);
      continue;
    }
    if (value === "--") {
      endOfOptions = true;
      continue;
    }
    if (value.startsWith("-") && value !== "-") {
      flags.push(value);
      if (valueOptions.has(value)) index += 1;
      continue;
    }
    positionals.push(value);
  }
  return { flags, positionals };
}

function parseGit(words) {
  const options = [];
  let index = 1;
  while (index < words.length) {
    const value = words[index].value;
    if (["-C", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env", "-c"].includes(value)) {
      options.push({ flag: value, value: words[index + 1]?.value ?? null });
      index += 2;
      continue;
    }
    if (value.startsWith("-c") && value.length > 2) {
      options.push({ flag: "-c", value: value.slice(2) });
      index += 1;
      continue;
    }
    if (/^--(?:git-dir|work-tree|namespace|exec-path|config-env)=/.test(value)) {
      const split = value.indexOf("=");
      options.push({ flag: value.slice(0, split), value: value.slice(split + 1) });
      index += 1;
      continue;
    }
    if (value.startsWith("-")) {
      index += 1;
      continue;
    }
    break;
  }
  return { subcommand: words[index]?.value ?? null, args: words.slice(index + 1), options };
}

function hookEnvBypass(env) {
  if (env.HUSKY === "0" || env.LEFTHOOK === "0") return true;
  return env.STRICT_GIT_REPO_RELEASE !== undefined && /^(1|true|yes)$/i.test(env.STRICT_GIT_REPO_RELEASE);
}

function hooksPathConfigWrite(args) {
  const readFlags = new Set([
    "--get", "--get-all", "--get-regexp", "--list", "-l", "--show-origin",
    "--show-scope", "--name-only", "--null", "-z",
  ]);
  if (args.some((value) => readFlags.has(value))) return false;
  const keyIndex = args.findIndex((value) => /^core\.hookspath$/i.test(value));
  if (keyIndex === -1) return false;
  const values = args.slice(keyIndex + 1).filter((value) => !value.startsWith("-"));
  if (values.length > 0) return true;
  return args.some((value) => ["--unset", "--unset-all", "--remove-section"].includes(value));
}

function hooksPathBypass(parsed) {
  for (const option of parsed.options) {
    if (option.flag === "-c" || option.flag === "--config-env") {
      if (/^core\.hookspath\s*=/i.test(option.value ?? "")) return true;
    }
  }
  if (parsed.subcommand === "config") {
    return hooksPathConfigWrite(parsed.args.map((word) => word.value));
  }
  return false;
}

function shortFlagIncludes(flag, letter) {
  return /^-[A-Za-z]+$/.test(flag) && flag.length > 2 && flag.slice(1).includes(letter);
}

function commitShortNoVerify(flag) {
  if (flag === "-n") return true;
  if (!/^-[A-Za-z]+$/.test(flag) || flag.length <= 2) return false;
  const valueShorts = new Set(["m", "F", "C", "c", "t", "u"]);
  for (const ch of flag.slice(1)) {
    if (ch === "n") return true;
    if (valueShorts.has(ch)) return false;
  }
  return false;
}

function nextBranchFromSegment(segment, currentBranch) {
  if (segment.words.length === 0 || commandName(segment.words[0].value) !== "git") {
    return currentBranch;
  }
  const parsed = parseGit(segment.words);
  const args = parsed.args.map((word) => word.value);
  if (parsed.subcommand === "switch") {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === "-c" || arg === "-C" || arg === "--create" || arg === "--force-create") {
        return args[i + 1] ?? currentBranch;
      }
      if (arg === "--detach" || arg === "-d") return null;
      if (arg === "--") return args[i + 1] ?? currentBranch;
      if (!arg.startsWith("-")) return arg;
    }
  }
  if (parsed.subcommand === "checkout") {
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === "-b" || arg === "-B") return args[i + 1] ?? currentBranch;
      if (arg === "--detach" || arg === "-d") return null;
      if (arg === "--") return currentBranch;
      if (!arg.startsWith("-")) return arg;
    }
  }
  return currentBranch;
}

function forcePushFlag(flag) {
  return (
    flag === "-f" ||
    flag === "--force" ||
    flag === "--force-with-lease" ||
    flag.startsWith("--force-with-lease=") ||
    shortFlagIncludes(flag, "f")
  );
}

function mainTarget(ref, mainBranch, branch) {
  let target = ref.replace(/^\+/, "");
  const colon = target.indexOf(":");
  if (colon !== -1) target = target.slice(colon + 1);
  if (target === "HEAD") target = branch;
  return (
    target === mainBranch ||
    target === `refs/heads/${mainBranch}` ||
    target === `heads/${mainBranch}`
  );
}

function isVersionTag(value) {
  return VERSION_TAG.test(value.replace(/^refs\/tags\//, ""));
}

function tagListingFlag(flag) {
  return (
    flag === "-l" ||
    flag === "--list" ||
    flag === "-n" ||
    /^-n\d+$/.test(flag) ||
    flag === "-v" ||
    flag === "--verify" ||
    flag === "--column" ||
    flag === "--contains" ||
    flag === "--no-contains" ||
    flag === "--merged" ||
    flag === "--no-merged" ||
    flag === "--points-at" ||
    flag === "--sort" ||
    flag === "--format" ||
    flag.startsWith("--sort=") ||
    flag.startsWith("--format=")
  );
}

function blocked(rule, reason, recovery) {
  return { allow: false, rule, reason, recovery };
}

function evaluateSegment(segment, { branch, mainBranch }) {
  const env = segment.env;
  if (segment.exported || segment.words.length > 0) {
    if (hookEnvBypass(env)) {
      return blocked(
        "hook-bypass",
        "Attempted to disable Git hooks or spoof STRICT_GIT_REPO_RELEASE.",
        "Do not disable Git hooks or spoof STRICT_GIT_REPO_RELEASE. Follow the repo workflow or run `npx strict-git-repo release` for releases.",
      );
    }
  }
  if (segment.words.length === 0) return { allow: true };

  const name = commandName(segment.words[0].value);
  if (["bash", "sh", "zsh", "dash", "ksh"].includes(name)) {
    const cIndex = segment.words.findIndex(
      (word, index) => index > 0 && (word.value === "-c" || /^-[A-Za-z]*c[A-Za-z]*$/.test(word.value)),
    );
    if (cIndex !== -1 && segment.words[cIndex + 1]) {
      return evaluateBashCommand(segment.words[cIndex + 1].value, { branch, mainBranch });
    }
    return { allow: true };
  }
  if (name !== "git") return { allow: true };

  const parsed = parseGit(segment.words);
  const subcommand = parsed.subcommand;

  if (subcommand === "commit") {
    const { flags } = scanOptions(parsed.args, COMMIT_VALUE_OPTIONS);
    if (flags.includes("--no-verify") || flags.some(commitShortNoVerify)) {
      return blocked(
        "no-verify",
        "`git commit` tried to skip hooks with --no-verify or -n.",
        "Remove --no-verify and fix the hook failure instead of bypassing it.",
      );
    }
  }
  if (subcommand === "push") {
    const { flags } = scanOptions(parsed.args, PUSH_VALUE_OPTIONS);
    if (flags.includes("--no-verify")) {
      return blocked(
        "no-verify",
        "`git push` tried to skip hooks with --no-verify.",
        "Remove --no-verify and fix the hook failure instead of bypassing it.",
      );
    }
  }

  if (hooksPathBypass(parsed)) {
    return blocked(
      "hook-bypass",
      "Attempted to disable Git hooks or spoof STRICT_GIT_REPO_RELEASE.",
      "Do not disable Git hooks or spoof STRICT_GIT_REPO_RELEASE. Follow the repo workflow or run `npx strict-git-repo release` for releases.",
    );
  }

  if (subcommand === "push") {
    const { flags, positionals } = scanOptions(parsed.args, PUSH_VALUE_OPTIONS);
    const repoOption = flags.some((flag) => flag === "--repo" || flag.startsWith("--repo="));
    const refs = repoOption ? positionals : positionals.slice(1);
    const force =
      flags.some(forcePushFlag) ||
      flags.includes("--mirror") ||
      refs.some((ref) => ref.startsWith("+"));
    if (force) {
      const targets = refs.length > 0 ? refs : branch ? [branch] : [];
      const pushesAll = flags.some((flag) => ["--all", "--branches", "--mirror"].includes(flag));
      if (pushesAll || targets.some((target) => mainTarget(target, mainBranch, branch))) {
        return blocked(
          "force-push-main",
          `Force-push to '${mainBranch}' would rewrite protected history.`,
          `Never force-push to '${mainBranch}'. Push to a feature branch and open a pull request instead.`,
        );
      }
    }
  }

  if (subcommand === "commit" && branch === mainBranch) {
    return blocked(
      "direct-commit-main",
      `Committing on '${mainBranch}' bypasses the short-lived branch workflow.`,
      `Blocked: do not commit directly on '${mainBranch}'. Create a short-lived branch first:\n  git switch -c feat/<short-description>`,
    );
  }

  if (subcommand === "tag") {
    const { flags, positionals } = scanOptions(parsed.args, TAG_VALUE_OPTIONS);
    if (!flags.some(tagListingFlag) && positionals.some(isVersionTag)) {
      return blocked(
        "manual-tag",
        "Manual release tag creation or movement bypasses the release workflow.",
        "Do not create or move release tags manually. Use `npx strict-git-repo release patch|minor|major`.",
      );
    }
  }

  return { allow: true };
}

export function evaluateBashCommand(command, { branch = null, mainBranch = "main" } = {}) {
  if (typeof command !== "string" || command.trim() === "") return { allow: true };
  const main = mainBranch || "main";
  const segments = tokenize(command);
  const exportedEnv = {};
  let activeBranch = branch;
  for (const tokens of segments) {
    const segment = parseSegment(tokens);
    if (segment.exported) Object.assign(exportedEnv, segment.env);
    const decision = evaluateSegment(
      { ...segment, env: { ...exportedEnv, ...segment.env } },
      { branch: activeBranch, mainBranch: main },
    );
    if (!decision.allow) return decision;
    activeBranch = nextBranchFromSegment(segment, activeBranch);
  }
  return { allow: true };
}

function git(cwd, args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.error ? { error: result.error, status: 1, stdout: "", stderr: "" } : result;
}

function detectBranch(cwd) {
  const result = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
}

function detectMainBranch(cwd, fallback) {
  const remote = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (remote.status === 0 && remote.stdout.trim()) {
    return remote.stdout.trim().replace(/^origin\//, "");
  }
  for (const name of [fallback, "main", "master"]) {
    if (!name) continue;
    const local = git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${name}`]);
    if (local.status === 0) return name;
  }
  const config = git(cwd, ["config", "--get", "init.defaultBranch"]);
  if (config.status === 0 && config.stdout.trim()) return config.stdout.trim();
  return fallback;
}

export function runAgentGuard({ stdinText, cwd, mainBranch } = {}) {
  let input = stdinText;
  if (input === undefined) {
    try {
      input = readFileSync(0, "utf8");
    } catch {
      return { exitCode: 0, decision: { allow: true } };
    }
  }
  if (typeof input !== "string" || input.trim() === "") {
    return { exitCode: 0, decision: { allow: true } };
  }

  let payload;
  try {
    payload = JSON.parse(input);
  } catch {
    return { exitCode: 0, decision: { allow: true } };
  }
  if (!payload || typeof payload !== "object") {
    return { exitCode: 0, decision: { allow: true } };
  }
  if (payload.tool_name !== undefined && payload.tool_name !== "Bash") {
    return { exitCode: 0, decision: { allow: true } };
  }
  const command = payload.tool_input?.command;
  if (typeof command !== "string" || command.trim() === "") {
    return { exitCode: 0, decision: { allow: true } };
  }

  const workdir = payload.cwd || cwd || process.cwd();
  const repo = git(workdir, ["rev-parse", "--show-toplevel"]);
  if (repo.status !== 0) return { exitCode: 0, decision: { allow: true } };

  const main = mainBranch || detectMainBranch(workdir, "main");
  let decision;
  try {
    decision = evaluateBashCommand(command, { branch: detectBranch(workdir), mainBranch: main });
  } catch {
    return { exitCode: 0, decision: { allow: true } };
  }
  if (!decision.allow) {
    process.stderr.write(
      `strict-git-repo [${decision.rule}]: ${decision.reason}\nNext step: ${decision.recovery}\n`,
    );
    return { exitCode: 2, decision };
  }
  return { exitCode: 0, decision };
}
