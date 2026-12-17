import { readFileSync } from "node:fs";

export const AGENTS_BEGIN = "<!-- strict-git-repo:begin -->";
export const AGENTS_END = "<!-- strict-git-repo:end -->";
const HOOK_NAMES = new Set(["pre-commit", "commit-msg", "pre-push", "agent-guard"]);
const GUARD_COMMAND = '"$CLAUDE_PROJECT_DIR/.githooks/strict-git-repo-agent-guard"';

function packageVersion() {
  try {
    return readFileSync(new URL("../VERSION", import.meta.url), "utf8").trim();
  } catch {
    try {
      return JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version ?? "";
    } catch {
      return "";
    }
  }
}

function npmPackage() {
  const match = /^(\d+)\.(\d+)\.\d+$/.exec(packageVersion());
  return match ? `strict-git-repo@${match[1]}.${match[2]}` : "strict-git-repo";
}

export function renderAgentsBlock({ branch = "main" } = {}) {
  const name = String(branch);
  return `${AGENTS_BEGIN}
## Git workflow

- Never commit directly on \`${name}\`; create a short-lived branch (\`git switch -c feat/<short-name>\`).
- Use Conventional Commits: \`<type>(<scope>): <summary>\`.
- Do not edit version fields by hand (\`VERSION\`, \`package.json\`, \`package-lock.json\`, \`pyproject.toml\`, \`Cargo.toml\`) or create/move \`v*\` tags.
- Do not bypass hooks (\`--no-verify\`, \`HUSKY=0\`, \`core.hooksPath\`).
- Run \`npx strict-git-repo doctor\` to audit repo hygiene; releases are a maintainer action via \`npx strict-git-repo release patch|minor|major\`.
${AGENTS_END}
`;
}

export function renderHookShim(hookName) {
  if (!HOOK_NAMES.has(hookName)) {
    throw new Error(`unknown hook "${hookName}"; expected pre-commit, commit-msg, pre-push, or agent-guard`);
  }
  return `#!/usr/bin/env sh
# Managed by strict-git-repo
set -eu
REPO_ROOT="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
if [ -n "\${STRICT_GIT_REPO_BIN:-}" ] && [ -f "$STRICT_GIT_REPO_BIN" ]; then
  exec node "$STRICT_GIT_REPO_BIN" hook ${hookName} "$@"
elif [ -f "$REPO_ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" ]; then
  exec node "$REPO_ROOT/skills/strict-git-repo/bin/strict-git-repo.mjs" hook ${hookName} "$@"
elif [ -x "$REPO_ROOT/node_modules/.bin/strict-git-repo" ]; then
  exec "$REPO_ROOT/node_modules/.bin/strict-git-repo" hook ${hookName} "$@"
elif command -v strict-git-repo >/dev/null 2>&1; then
  exec strict-git-repo hook ${hookName} "$@"
elif command -v npx >/dev/null 2>&1; then
  if npx --no-install strict-git-repo --version >/dev/null 2>&1; then
    exec npx --no-install strict-git-repo hook ${hookName} "$@"
  fi
  exec npx --yes ${npmPackage()} hook ${hookName} "$@"
else
  echo "strict-git-repo: CLI not found; install strict-git-repo or set STRICT_GIT_REPO_BIN" >&2
  exit 1
fi
`;
}

function isGuardCommand(command) {
  return String(command ?? "").includes("strict-git-repo-agent-guard");
}

function assertObject(value, message) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(message);
  }
}

export function renderClaudeSettings(existingContent = null) {
  let settings = {};
  if (existingContent != null && existingContent !== "") {
    try {
      settings = JSON.parse(existingContent);
    } catch (error) {
      throw new Error(`invalid .claude/settings.json: ${error.message}`);
    }
    assertObject(settings, "invalid .claude/settings.json: expected a JSON object");
  }

  if (!Object.prototype.hasOwnProperty.call(settings, "hooks")) {
    settings.hooks = {};
  }
  assertObject(settings.hooks, "invalid .claude/settings.json: hooks must be an object");
  if (!Object.prototype.hasOwnProperty.call(settings.hooks, "PreToolUse")) {
    settings.hooks.PreToolUse = [];
  }
  if (!Array.isArray(settings.hooks.PreToolUse)) {
    throw new Error("invalid .claude/settings.json: hooks.PreToolUse must be an array");
  }

  const canonicalHook = {
    type: "command",
    command: GUARD_COMMAND,
    timeout: 10,
  };
  const entries = [];
  let seen = false;
  for (const entry of settings.hooks.PreToolUse) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry) || !Array.isArray(entry.hooks)) {
      entries.push(entry);
      continue;
    }
    const hooks = [];
    for (const hook of entry.hooks) {
      if (hook && typeof hook === "object" && isGuardCommand(hook.command)) {
        if (seen) continue;
        seen = true;
        hooks.push({ ...hook, ...canonicalHook });
        continue;
      }
      hooks.push(hook);
    }
    if (hooks.length === 0) continue;
    const next = { ...entry, hooks };
    const matcher = typeof next.matcher === "string" ? next.matcher : "";
    if (hooks.some((hook) => hook && isGuardCommand(hook.command)) && !/\bBash\b/.test(matcher)) {
      next.matcher = "Bash";
    }
    entries.push(next);
  }
  if (!seen) {
    entries.push({ matcher: "Bash", hooks: [canonicalHook] });
  }
  settings.hooks.PreToolUse = entries;
  return `${JSON.stringify(settings, null, 2)}\n`;
}

export function renderCiWorkflow({ branch = "main" } = {}) {
  const quoted = JSON.stringify(String(branch));
  return `# Managed by strict-git-repo
name: git-guard

on:
  pull_request:
    branches:
      - ${quoted}

permissions:
  contents: read

jobs:
  git-guard:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Check git policy
        env:
          BASE_REF: \${{ github.base_ref }}
          PR_TITLE: \${{ github.event.pull_request.title }}
        run: npx --yes strict-git-repo check --base "origin/$BASE_REF" --pr-title "$PR_TITLE"
`;
}
