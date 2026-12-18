import { readFileSync } from "node:fs";
import { detectMainBranch as detectRepoMainBranch, gitAt } from "./git.mjs";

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
    if (char === "(" || char === ")") {
      pushToken();
      pushSegment();
      index += 1;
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

function findCommandSubstitutionEnd(text, start) {
  let depth = 1;
  let index = start + 1;
  let single = false;
  let double = false;
  while (index < text.length) {
    const char = text[index];
    if (single) {
      if (char === "'") single = false;
      index += 1;
      continue;
    }
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "'" && !double) {
      single = true;
      index += 1;
      continue;
    }
    if (char === '"') {
      double = !double;
      index += 1;
      continue;
    }
    if (char === "`") {
      index += 1;
      while (index < text.length) {
        if (text[index] === "\\") {
          index += 2;
          continue;
        }
        if (text[index] === "`") {
          index += 1;
          break;
        }
        index += 1;
      }
      continue;
    }
    if (char === "$" && text[index + 1] === "(") {
      const nested = findCommandSubstitutionEnd(text, index + 1);
      if (nested === -1) return -1;
      index = nested;
      continue;
    }
    if (!double && char === "(") {
      depth += 1;
      index += 1;
      continue;
    }
    if (!double && char === ")") {
      depth -= 1;
      index += 1;
      if (depth === 0) return index;
      continue;
    }
    index += 1;
  }
  return -1;
}

function extractSubstitutions(command) {
  let sanitized = "";
  const substitutions = [];
  let index = 0;
  let single = false;
  let double = false;
  while (index < command.length) {
    const char = command[index];
    if (single) {
      sanitized += char;
      if (char === "'") single = false;
      index += 1;
      continue;
    }
    if (char === "\\") {
      sanitized += command.slice(index, index + 2);
      index += 2;
      continue;
    }
    if (char === "'" && !double) {
      single = true;
      sanitized += char;
      index += 1;
      continue;
    }
    if (char === '"') {
      double = !double;
      sanitized += char;
      index += 1;
      continue;
    }
    if (char === "`") {
      let cursor = index + 1;
      let inner = "";
      while (cursor < command.length) {
        if (command[cursor] === "\\" && cursor + 1 < command.length) {
          const next = command[cursor + 1];
          if (next === "`" || next === "\\" || next === "$") {
            inner += next;
          } else {
            inner += command[cursor] + next;
          }
          cursor += 2;
          continue;
        }
        if (command[cursor] === "`") break;
        inner += command[cursor];
        cursor += 1;
      }
      if (cursor < command.length) {
        substitutions.push(inner);
        sanitized += '""';
        index = cursor + 1;
        continue;
      }
      sanitized += char;
      index += 1;
      continue;
    }
    if (char === "$" && command[index + 1] === "(") {
      const end = findCommandSubstitutionEnd(command, index + 1);
      if (end !== -1) {
        substitutions.push(command.slice(index + 2, end - 1));
        sanitized += '""';
        index = end;
        continue;
      }
    }
    sanitized += char;
    index += 1;
  }
  return { command: sanitized, substitutions };
}

function shellQuote(value) {
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseSegment(tokens) {
  const env = {};
  const splitStrings = [];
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
    if (sawEnv) {
      if (value === "--") {
        index += 1;
        continue;
      }
      if (value === "-S" || value === "--split-string" || /^-[A-Za-z]*S$/.test(value)) {
        const argument = tokens[index + 1]?.value;
        if (argument !== undefined) splitStrings.push(argument);
        index += 2;
        continue;
      }
      if (value.startsWith("--split-string=")) {
        splitStrings.push(value.slice("--split-string=".length));
        index += 1;
        continue;
      }
      if (value.startsWith("-S") && value.length > 2) {
        splitStrings.push(value.slice(2));
        index += 1;
        continue;
      }
      if (["-u", "--unset", "-C", "--chdir"].includes(value)) {
        index += 2;
        continue;
      }
      if (value.startsWith("--unset=") || value.startsWith("--chdir=")) {
        index += 1;
        continue;
      }
      if (value.startsWith("-") && value !== "-") {
        index += 1;
        continue;
      }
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
  return { env, exported, splitStrings, words: tokens.slice(index) };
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
  if (env.STRICT_GIT_REPO_RELEASE !== undefined && /^(1|true|yes)$/i.test(env.STRICT_GIT_REPO_RELEASE)) {
    return true;
  }
  return gitConfigEnvBypass(env);
}

function isBypassConfigKey(key) {
  return /^core\.hookspath$/i.test(key) || /^alias\.[A-Za-z0-9_.-]+$/i.test(key);
}

function gitConfigEnvBypass(env) {
  const countValue = env.GIT_CONFIG_COUNT;
  if (countValue !== undefined && /^\d+$/.test(String(countValue))) {
    const count = Number(countValue);
    for (let index = 0; index < count; index += 1) {
      const key = env[`GIT_CONFIG_KEY_${index}`];
      if (key && isBypassConfigKey(String(key).trim())) return true;
    }
  }
  for (const key of Object.keys(env)) {
    if (!/^GIT_CONFIG_KEY_\d+$/.test(key)) continue;
    const value = env[key];
    if (value && isBypassConfigKey(String(value).trim())) return true;
  }
  if (typeof env.GIT_CONFIG_PARAMETERS === "string") {
    if (/core\.hookspath['"]?\s*=/i.test(env.GIT_CONFIG_PARAMETERS)) return true;
    if (/alias\.[A-Za-z0-9_.-]+['"]?\s*=/i.test(env.GIT_CONFIG_PARAMETERS)) return true;
  }
  return false;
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

function gitConfigBypass(parsed) {
  for (const option of parsed.options) {
    if (option.flag === "-c" || option.flag === "--config-env") {
      const value = option.value ?? "";
      if (/^core\.hookspath\s*=/i.test(value)) return true;
      if (/^alias\.[A-Za-z0-9_.-]+\s*=/i.test(value)) return true;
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

function evaluateSegment(segment, { branch, mainBranch, depth }) {
  const env = segment.env;
  if (segment.exported || segment.words.length > 0 || segment.splitStrings.length > 0) {
    if (hookEnvBypass(env)) {
      return blocked(
        "hook-bypass",
        "Attempted to disable Git hooks, spoof STRICT_GIT_REPO_RELEASE, or bypass checks via Git config/aliases.",
        "Do not disable Git hooks or spoof STRICT_GIT_REPO_RELEASE. Follow the repo workflow or run `npx strict-git-repo release` for releases.",
      );
    }
  }
  if (segment.splitStrings.length > 0) {
    const combined = [
      ...segment.splitStrings,
      ...segment.words.map((word) => shellQuote(word.value)),
    ].join(" ");
    return evaluateBashCommand(combined, { branch, mainBranch, depth: depth + 1 });
  }
  if (segment.words.length === 0) return { allow: true };

  const name = commandName(segment.words[0].value);
  if (["bash", "sh", "zsh", "dash", "ksh"].includes(name)) {
    const cIndex = segment.words.findIndex(
      (word, index) => index > 0 && (word.value === "-c" || /^-[A-Za-z]*c[A-Za-z]*$/.test(word.value)),
    );
    if (cIndex !== -1 && segment.words[cIndex + 1]) {
      return evaluateBashCommand(segment.words[cIndex + 1].value, { branch, mainBranch, depth: depth + 1 });
    }
    return { allow: true };
  }
  if (name === "eval") {
    const args = segment.words.slice(1).map((word) => word.value);
    if (args[0] === "--") args.shift();
    if (args.length === 0) return { allow: true };
    return evaluateBashCommand(args.join(" "), { branch, mainBranch, depth: depth + 1 });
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

  if (gitConfigBypass(parsed)) {
    return blocked(
      "hook-bypass",
      "Attempted to disable Git hooks, spoof STRICT_GIT_REPO_RELEASE, or bypass checks via Git config/aliases.",
      "Do not disable Git hooks or spoof STRICT_GIT_REPO_RELEASE. Follow the repo workflow or run `npx strict-git-repo release` for releases.",
    );
  }

  if (subcommand === "push") {
    const { flags, positionals } = scanOptions(parsed.args, PUSH_VALUE_OPTIONS);
    const repoOption = flags.some((flag) => flag === "--repo" || flag.startsWith("--repo="));
    const refs = repoOption
      ? positionals
      : (positionals.length === 1 && positionals[0].startsWith(":") ? positionals : positionals.slice(1));
    const deleteRequested = flags.some(
      (flag) => flag === "-d" || flag === "--delete" || shortFlagIncludes(flag, "d"),
    );
    const emptySource = refs.filter((ref) => ref.replace(/^\+/, "").startsWith(":"));
    if (deleteRequested || emptySource.length > 0) {
      const targets = deleteRequested
        ? (refs.length > 0 ? refs : branch ? [branch] : [])
        : emptySource;
      if (targets.some((target) => mainTarget(target, mainBranch, branch))) {
        return blocked(
          "delete-main",
          `Deleting '${mainBranch}' via git push is blocked.`,
          `Never delete '${mainBranch}'. Push a feature branch and open a pull request instead.`,
        );
      }
    }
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

const MAX_DEPTH = 20;

export function evaluateBashCommand(command, { branch = null, mainBranch = "main", depth = 0 } = {}) {
  if (typeof command !== "string" || command.trim() === "") return { allow: true, branch };
  if (depth > MAX_DEPTH) return { allow: true, branch };
  const main = mainBranch || "main";
  const extracted = extractSubstitutions(command);
  for (const inner of extracted.substitutions) {
    const decision = evaluateBashCommand(inner, { branch, mainBranch: main, depth: depth + 1 });
    if (!decision.allow) return decision;
  }
  const segments = tokenize(extracted.command);
  const exportedEnv = {};
  let activeBranch = branch;
  for (const tokens of segments) {
    const segment = parseSegment(tokens);
    if (segment.exported) Object.assign(exportedEnv, segment.env);
    const decision = evaluateSegment(
      { ...segment, env: { ...exportedEnv, ...segment.env } },
      { branch: activeBranch, mainBranch: main, depth },
    );
    if (!decision.allow) return decision;
    activeBranch = decision.branch !== undefined
      ? decision.branch
      : nextBranchFromSegment(segment, activeBranch);
  }
  return { allow: true, branch: activeBranch };
}

function detectBranch(cwd) {
  const result = gitAt(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : null;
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
  const isNativePreToolUse = payload.tool_name !== undefined || payload.tool_input !== undefined;
  const isCursor = !isNativePreToolUse && typeof payload.command === "string";
  if (isNativePreToolUse && payload.tool_name !== undefined && payload.tool_name !== "Bash") {
    return { exitCode: 0, decision: { allow: true } };
  }
  const command = isCursor ? payload.command : payload.tool_input?.command;
  if (typeof command !== "string" || command.trim() === "") {
    return { exitCode: 0, decision: { allow: true } };
  }

  const workdir = payload.cwd || cwd || process.cwd();
  const repo = gitAt(workdir, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (repo.status !== 0) return { exitCode: 0, decision: { allow: true } };

  const main = mainBranch || detectRepoMainBranch(workdir);
  let decision;
  try {
    decision = evaluateBashCommand(command, { branch: detectBranch(workdir), mainBranch: main });
  } catch {
    return { exitCode: 0, decision: { allow: true } };
  }
  if (!decision.allow) {
    const message = `strict-git-repo [${decision.rule}]: ${decision.reason}\nNext step: ${decision.recovery}`;
    if (isCursor) {
      process.stdout.write(`${JSON.stringify({
        permission: "deny",
        user_message: message,
        agent_message: message,
      })}\n`);
    } else {
      process.stderr.write(`${message}\n`);
    }
    return { exitCode: 2, decision };
  }
  return { exitCode: 0, decision };
}
