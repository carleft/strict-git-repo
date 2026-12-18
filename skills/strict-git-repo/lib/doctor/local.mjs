import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { makeGit } from "../git.mjs";
import { isSensitiveFile } from "../sensitive-files.mjs";

const LABELS = {
  agentInstructions: "agent instructions",
  localHooks: "local git hooks",
  agentToolGuard: "agent tool guard",
  sensitiveFiles: "sensitive files",
};

const HOOKS = ["pre-commit", "commit-msg", "pre-push"];
const MANAGED_BLOCK = /<!--\s*strict-git-repo:begin\s*-->/;
const GUIDANCE = [
  /conventional commits?/i,
  /chore\(release\)/i,
  /commit directly/i,
  /\bversion fields?\b/i,
  /core\.hooksPath/i,
];
const NEGATED_GUIDANCE =
  /(?:do not|don't|never|avoid|stop)\s+(?:use|follow|enforce|require)\b[^.\n]{0,60}(?:conventional commits?|chore\(release\))/i;

function check(id, status, detail) {
  return { id, label: LABELS[id], status, detail };
}

function toplevel(cwd) {
  const git = makeGit(cwd, { allowFail: true });
  const result = git(["rev-parse", "--show-toplevel"]);
  return result.status === 0 ? result.stdout.trim() : cwd;
}

function readText(file) {
  try {
    const text = readFileSync(file, "utf8");
    return text.length > 200000 ? text.slice(0, 200000) : text;
  } catch {
    return null;
  }
}

function walkRules(dir, acc, depth) {
  if (depth > 3 || acc.length >= 40) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (acc.length >= 40) return;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkRules(full, acc, depth + 1);
    else if (entry.isFile() && /\.(md|mdc|markdown|txt)$/i.test(entry.name)) acc.push(full);
  }
}

function rel(root, file) {
  const relative = path.relative(root, file);
  return relative.startsWith(`..${path.sep}`) ? file : relative.split(path.sep).join("/");
}

function listPhrase(names, singular, plural) {
  if (names.length === 1) return `${names[0]} ${singular}`;
  if (names.length === 2) return `${names[0]} and ${names[1]} ${plural}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]} ${plural}`;
}

function guidanceHits(text) {
  const sentences = text.split(/\n+|(?<=[.!?])\s+/).filter(Boolean);
  const active = sentences.filter((sentence) => !NEGATED_GUIDANCE.test(sentence));
  return GUIDANCE.filter((pattern) => active.some((sentence) => pattern.test(sentence))).length;
}

function agentInstructions(root) {
  const files = [];
  for (const name of ["AGENTS.md", "CLAUDE.md", ".cursorrules"]) {
    const file = path.join(root, name);
    if (existsSync(file)) files.push(file);
  }
  const rules = [];
  walkRules(path.join(root, ".cursor", "rules"), rules, 0);
  files.push(...rules);
  if (files.length === 0) {
    return check("agentInstructions", "MISS", "no Git workflow rules found in AGENTS.md / CLAUDE.md / .cursor/rules");
  }
  const matched = [];
  for (const file of files) {
    const text = readText(file);
    if (text == null) continue;
    const block = MANAGED_BLOCK.test(text);
    if (!block && guidanceHits(text) < 2) continue;
    matched.push({
      name: rel(root, file),
      block,
    });
  }
  if (matched.length > 0) {
    const blocks = matched.filter((hit) => hit.block);
    if (blocks.length > 0) {
      return check("agentInstructions", "PASS", `strict-git-repo block in ${blocks[0].name}`);
    }
    const names = [...new Set(matched.map((hit) => hit.name.split("/")[0] === ".cursor" ? ".cursor/rules" : hit.name))];
    return check("agentInstructions", "PASS", `Git workflow rules found in ${names.join(", ")}`);
  }
  const names = [...new Set(files.map((file) => {
    const relative = rel(root, file);
    return relative.startsWith(".cursor/") ? ".cursor/rules" : relative;
  }))];
  return check("agentInstructions", "WARN", `${listPhrase(names, "has", "have")} no Git workflow rules`);
}

function hookFile(dir, name) {
  const file = path.join(dir, name);
  if (!existsSync(file)) return null;
  try {
    const stat = statSync(file);
    const executable = Boolean(stat.mode & 0o111);
    let managed = false;
    const text = readText(file);
    if (text && text.includes("strict-git-repo")) managed = true;
    return { name, executable, managed };
  } catch {
    return { name, executable: false, managed: false };
  }
}

function localHooks(root) {
  const git = makeGit(root, { allowFail: true });
  const configured = git(["config", "--get", "core.hooksPath"]);
  let dir = null;
  if (configured.status === 0 && configured.stdout.trim()) {
    const value = configured.stdout.trim();
    dir = path.resolve(root, value);
    if (!existsSync(dir)) {
      return check("localHooks", "MISS", "core.hooksPath is set but the directory is missing");
    }
  } else {
    const hooks = git(["rev-parse", "--git-path", "hooks"]);
    if (hooks.status !== 0) return check("localHooks", "MISS", "no pre-commit / commit-msg guard active");
    dir = path.resolve(root, hooks.stdout.trim());
  }
  const found = HOOKS.map((name) => hookFile(dir, name)).filter(Boolean);
  const active = found.filter((hook) => hook.executable);
  if (active.length === 0 && found.length === 0) {
    return check("localHooks", "MISS", "no pre-commit / commit-msg guard active");
  }
  if (active.length === 0) {
    return check("localHooks", "WARN", `${found.map((hook) => hook.name).join(", ")} exist but are not executable`);
  }
  const managed = active.some((hook) => hook.managed);
  const suffix = managed ? " (strict-git-repo)" : "";
  if (active.length === HOOKS.length) {
    return check("localHooks", "PASS", `pre-commit, commit-msg, and pre-push${suffix}`);
  }
  const missing = HOOKS.filter((name) => !active.some((hook) => hook.name === name));
  return check("localHooks", "WARN", `only ${active.map((hook) => hook.name).join(", ")} active; missing ${missing.join(", ")}`);
}

function commandText(hook) {
  if (typeof hook === "string") return hook;
  if (hook && typeof hook.command === "string") return hook.command;
  return "";
}

function isGitGuardCommand(commands) {
  if (/strict-git-repo/.test(commands)) return "strict-git-repo";
  if (/\bgit\b/.test(commands) && /--no-verify|\bpush\b|\bcommit\b|hooksPath|HUSKY|LEFTHOOK/.test(commands)) {
    return "git";
  }
  return null;
}

function bashGuard(settings) {
  const entries = settings?.hooks?.PreToolUse;
  const list = Array.isArray(entries) ? entries : [];
  for (const entry of list) {
    const matcher = String(entry?.matcher ?? "");
    if (!/\bBash\b/.test(matcher)) continue;
    const hooks = Array.isArray(entry?.hooks) ? entry.hooks : [];
    const kind = isGitGuardCommand(hooks.map(commandText).join("\n"));
    if (kind) return kind;
  }
  return null;
}

function cursorGuard(settings) {
  const entries = settings?.hooks?.beforeShellExecution;
  const list = Array.isArray(entries) ? entries : [];
  const commands = list.map(commandText).join("\n");
  return isGitGuardCommand(commands);
}

function readSettings(file) {
  if (!existsSync(file)) return { missing: true };
  try {
    return { settings: JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return { invalid: true };
  }
}

function inspectAgentTarget(root, { name, files, inspector, detected, flag, missingDetail }) {
  let invalid = null;
  for (const relPath of files) {
    const loaded = readSettings(path.join(root, relPath));
    if (loaded.invalid) {
      invalid = invalid || `${relPath} is invalid JSON`;
      continue;
    }
    if (loaded.missing) continue;
    const guard = inspector(loaded.settings);
    if (guard) return { name, active: guard, detected: true, flag, invalid: null, missingDetail };
  }
  return { name, active: null, detected, flag, invalid, missingDetail };
}

function agentToolGuard(root) {
  const targets = [
    inspectAgentTarget(root, {
      name: "Claude Code",
      files: [".claude/settings.json", ".claude/settings.local.json"],
      inspector: bashGuard,
      detected: existsSync(path.join(root, ".claude")) || existsSync(path.join(root, "CLAUDE.md")),
      flag: "--claude-hooks",
      missingDetail: "no PreToolUse hook in .claude/settings.json; run init --claude-hooks",
    }),
    inspectAgentTarget(root, {
      name: "Codex",
      files: [".codex/hooks.json"],
      inspector: bashGuard,
      detected: existsSync(path.join(root, ".codex")),
      flag: "--codex-hooks",
      missingDetail: "no PreToolUse hook in .codex/hooks.json; run init --codex-hooks",
    }),
    inspectAgentTarget(root, {
      name: "Cursor",
      files: [".cursor/hooks.json"],
      inspector: cursorGuard,
      detected: existsSync(path.join(root, ".cursor")) || existsSync(path.join(root, ".cursorrules")),
      flag: "--cursor-hooks",
      missingDetail: "no beforeShellExecution hook in .cursor/hooks.json; run init --cursor-hooks",
    }),
  ];

  const active = targets.filter((t) => t.active);
  const missingDetected = targets.filter((t) => !t.active && t.detected);
  const invalid = targets.map((t) => t.invalid).find(Boolean) || null;

  if (active.length > 0) {
    const names = active.map((t) => t.name).join(", ");
    const kind = active.some((t) => t.active === "strict-git-repo")
      ? "calls strict-git-repo"
      : "guards git commands";
    const missingHints = missingDetected
      .map((t) => t.invalid || `detected ${t.name} without hook (run init ${t.flag})`);
    const suffix = missingHints.length > 0 ? `; ${missingHints.join("; ")}` : "";
    return check("agentToolGuard", "PASS", `active for ${names} (${kind})${suffix}`);
  }

  if (invalid) return check("agentToolGuard", "MISS", invalid);
  if (missingDetected.length === 1) {
    return check("agentToolGuard", "MISS", missingDetected[0].missingDetail);
  }
  if (missingDetected.length > 1) {
    const names = missingDetected.map((t) => t.name).join(", ");
    const flags = missingDetected.map((t) => t.flag).join(" ");
    return check("agentToolGuard", "MISS", `missing agent hooks for ${names}; run init ${flags}`);
  }
  return check("agentToolGuard", "INFO", "optional; pass --claude-hooks, --codex-hooks, or --cursor-hooks");
}

function sensitiveFiles(root) {
  const git = makeGit(root, { allowFail: true });
  const listed = git(["ls-files", "-z"]);
  if (listed.status !== 0) {
    return check("sensitiveFiles", "INFO", "cannot list tracked files");
  }
  const hits = listed.stdout.split("\0").filter((file) => file && isSensitiveFile(file));
  if (hits.length === 0) {
    return check("sensitiveFiles", "PASS", "no tracked .env or private key files");
  }
  const shown = hits.slice(0, 5).join(", ");
  const suffix = hits.length > 5 ? ` and ${hits.length - 5} more` : "";
  return check("sensitiveFiles", "FAIL", `tracked sensitive file(s): ${shown}${suffix}`);
}

export function auditLocal({ cwd = process.cwd() } = {}) {
  try {
    const git = makeGit(cwd, { allowFail: true });
    const inside = git(["rev-parse", "--is-inside-work-tree"]);
    const root = inside.status === 0 && inside.stdout.trim() === "true" ? toplevel(cwd) : cwd;
    return {
      checks: [
        agentInstructions(root),
        localHooks(root),
        agentToolGuard(root),
        sensitiveFiles(root),
      ],
    };
  } catch (error) {
    const detail = error.message || "local check failed";
    return { checks: Object.keys(LABELS).map((id) => check(id, "INFO", detail)) };
  }
}
