<div align="center">

# strict-git-repo

**Keep your coding agent off `main`, out of version fields, and following Conventional Commits. Zero dependencies.**

[![npm](https://img.shields.io/npm/v/strict-git-repo?style=flat-square&color=0891b2&label=npm)](https://www.npmjs.com/package/strict-git-repo)
[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0891b2?style=flat-square)](package.json)
[![Agent Skills](https://img.shields.io/badge/Agent_Skills-compatible-8A2BE2?style=flat-square)](skills/strict-git-repo/SKILL.md)
[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg?style=flat-square)](LICENSE)

```bash
npx strict-git-repo doctor
```

[Quick check](#check) · [Why not husky?](#comparison) · [Quick setup](#setup) · [Commands](#commands) · [Agent support](#agent-support) · [Agent Skill](#agent-skill) · [简体中文](README.zh-CN.md)

</div>

<a id="check"></a>
## Quick check

Run `npx strict-git-repo doctor` in any repository to inspect recent Git history, local hooks, agent command hooks, and optional GitHub branch protection.

![strict-git-repo read-only doctor output](docs/assets/doctor-demo.svg)

> [!TIP]
> `doctor` is read-only. It writes no files, changes no Git config, and needs no GitHub account or `gh`. It works offline and on private GitHub Free repos, pointing straight to the commit, file, or missing hook.

<a id="comparison"></a>
## Why not husky + commitlint + rulesets?

Coding agents forget `AGENTS.md` halfway through a long session, bump `package.json` versions during feature work, and add `--no-verify` the moment a hook pushes back.

| What goes wrong | Typical setup | `strict-git-repo` |
| --- | --- | --- |
| Direct commits on `main` | `AGENTS.md` gets ignored over long chats | Local `pre-commit` + `PreToolUse` block it and print `git switch -c ...` |
| Version edits in feature commits | `commitlint` and Rulesets don't diff JSON/TOML fields | Allows dependency edits while locking `version` to `release` |
| Skipping hooks via `--no-verify` / `HUSKY=0` | Local Git hooks never run | Claude Code / Codex CLI / Cursor native command hooks stop the command before Git runs |
| Committing `.env` or private key files | Requires extra secret scanners or `.gitignore` discipline | Zero-config filename guard blocks `.env` / `.env.*` and private keys (`id_rsa`, `id_ed25519`, `*.pem`, `*.key`, `*.p12`, `*.pfx`) across `pre-commit`, `check`, and `doctor` (allows deletions, `.env.example`/`.sample`/`.template`/`.dist`/`.defaults`, and `*.pub`/`*.crt`/`*.cer`) |
| Private solo repo on GitHub Free | Server-side Rulesets aren't available | Works offline with local + agent checks; `doctor` reports GitHub status honestly |

<a id="setup"></a>
## Quick setup

```bash
# Existing repository or current directory
npx strict-git-repo init

# Or bootstrap a brand-new local repository at a relative/absolute path
npx strict-git-repo init ./my-app
```

![Solo AI Git workflow: 3-layer checks and atomic release](docs/assets/workflow-guardrails.svg)

`init` sets up five GitHub Flow & safety rules. Whenever a command is blocked, it prints a `Next step:` line so the agent can fix it and retry:

1. No direct commits on `main`. Branch first; local hooks block direct commits and force pushes to `main`.
2. Short-lived branches (`feat/*`, `fix/*`, `docs/*`, `chore/*`, `refactor/*`), merged back when done.
3. Conventional Commits (`<type>(<scope>): <summary>`) for commits and PR titles.
4. Version fields (`VERSION`, `package.json`, `package-lock.json`, `pyproject.toml`, `Cargo.toml`) and `v*` tags only change via `release`. Hook bypasses (`--no-verify`, `HUSKY=0`, `core.hooksPath`) are blocked.
5. No `.env` or private key commits: `.env` / `.env.*` and private key filenames (`id_rsa`, `id_ed25519`, `id_ecdsa`, `id_dsa`, `*.pem`, `*.key`, `*.p12`, `*.pfx`) are blocked across `pre-commit`, `check`, and `doctor`, while deletions and template/public files (`.env.example`/`.sample`/`.template`/`.dist`/`.defaults`, `*.pub`/`*.crt`/`*.cer`, `*.example`/`.sample`/`.template`) are allowed.

<details>
<summary><strong>Files written by <code>init</code> (idempotent; preview with <code>--dry-run</code>)</strong></summary>

| Path | What it does |
| --- | --- |
| `AGENTS.md` | Adds one managed Git workflow block while keeping your own content. |
| `.githooks/pre-commit`, `commit-msg`, `pre-push` | Thin shims that call the CLI, plus `git config core.hooksPath .githooks`. |
| `.githooks/strict-git-repo-agent-guard`, `.claude/settings.json`, `.codex/hooks.json`, `.cursor/hooks.json` | Optional agent tool guard shim and hook configs to stop hook bypasses and direct pushes to `main`. Added with `--claude-hooks`, `--codex-hooks`, or `--cursor-hooks`. |
| `.github/workflows/git-guard.yml` | Optional GitHub Actions PR check workflow, added only when you pass `--github-ci`. |

Commit these files on a branch and merge them back. Pass `--force` to replace an existing unmanaged hook or workflow, or to replace an existing local `core.hooksPath` that points somewhere else (for example `.husky/_`); without `--force`, `init` reports the current value as a conflict and leaves it untouched.

</details>

<a id="commands"></a>
## Commands

| Command | What it does | Common flags |
| --- | --- | --- |
| `doctor [dir]` | Read-only check of Git history, local/agent hooks, and remote protection | `--commits N`, `--since <ref>`, `--branch`, `--json`, `--offline`, `--strict` |
| `init [dir]` | Create/initialize a local Git repo if needed, write workflow files, create an initial commit on empty repos, and run `doctor` | `--branch`, `--claude-hooks`, `--codex-hooks`, `--cursor-hooks`, `--github-ci`, `--no-commit`, `--dry-run`, `--force`, `--yes` |
| `release [bump]` | Bump version fields, update `CHANGELOG.md`, commit and tag `vX.Y.Z` (never pushes) | `patch\|minor\|major\|x.y.z`, `--dry-run`, `--no-changelog`, `--no-tag` |
| `check` | Check commits, PR titles, version diffs, and tags before opening a PR | `--base <ref>`, `--range <a..b>`, `--pr-title`, `--tag`, `--json` |

```bash
# Check any repo without modifying files
npx strict-git-repo doctor --offline

# Audit only commits and tags after a baseline tag
npx strict-git-repo doctor --since v0.4.0

# Preview the next version bump and CHANGELOG.md entry
npx strict-git-repo release minor --dry-run

# Create the release commit and annotated tag locally, then push yourself
npx strict-git-repo release minor

# Check your branch before opening a PR
npx strict-git-repo check --base origin/main
```

<details>
<summary><strong>How <code>release</code> writes <code>CHANGELOG.md</code></strong></summary>

`release` reads Conventional Commits since the last `v*` tag, groups them into **Breaking Changes**, **Features**, **Fixes**, and **Other** (skipping empty groups), and prepends `## vX.Y.Z (YYYY-MM-DD)` to `CHANGELOG.md`. Pass `--no-changelog` to skip it. It refuses to run on a dirty tree, a detached HEAD, a duplicate changelog heading, or a non-increasing version.

</details>

<a id="agent-support"></a>
## Agent support

| Agent | `init` flag | Config file | Notes |
| --- | --- | --- | --- |
| Claude Code | `--claude-hooks` | `.claude/settings.json` (`PreToolUse`) | Uses `$CLAUDE_PROJECT_DIR` to invoke `.githooks/strict-git-repo-agent-guard`. |
| Codex CLI | `--codex-hooks` | `.codex/hooks.json` (`PreToolUse`) | Resolves repo root via `git rev-parse --show-toplevel`; on first load, trust project hooks in `/hooks`. |
| Cursor | `--cursor-hooks` | `.cursor/hooks.json` (`beforeShellExecution`) | Reads project-level `.cursor/hooks.json` and returns JSON `permission: "deny"` on block. |

<a id="agent-skill"></a>
## Agent Skill

Install the skill for Claude Code, Codex, Cursor, or other compatible agents in one command:

```bash
npx skills add carleft/strict-git-repo
```

The skill lives in [`skills/strict-git-repo/SKILL.md`](skills/strict-git-repo/SKILL.md). It tells the agent to run `doctor` first, work on short branches, follow Conventional Commits, leave version fields and tags alone, and let you handle releases.

<a id="scope"></a>
> [!NOTE]
> ## Scope and limits
> - Anyone with shell access can edit Git config to turn off hooks. This catches accidental drift and shortcuts in a solo workflow; it is not an OS sandbox.
> - GitHub Free private repos have no server-side Rulesets. Local and agent hooks do the work there, and `doctor` says so directly.
> - Version tracking covers `json`, `toml` (`pyproject.toml` / `Cargo.toml`), and `plain` (`VERSION`, `skills/*/VERSION`).
> - Requires Node 18+ and Git (`gh` is optional for the remote section of `doctor`). `release` never pushes; inspect the commit and tag, then push when ready.
> - Versions are three-part `MAJOR.MINOR.PATCH`. Pre-release or build suffixes are not accepted in version fields, and `agent-guard` blocks manually creating or moving `v*` tags (including pre-release names) so releases always go through `release`.
> - The agent command guard (`agent-guard` for Claude Code, Codex CLI, and Cursor) evaluates `git` commands after unwrapping `env -S`/`--split-string`, sub-shells, `$(...)`/backticks, `eval`, and Git config/alias overrides (`GIT_CONFIG_*`, `-c alias.*`, `--config-env=alias.*`), and blocks `git push` deletes of the main branch. It is a heuristic, not a full shell parser.
> - If the guard cannot read or parse its stdin payload, or hits an internal error, it fails open (`exit 0`) so an agent terminal is never wedged; a malformed command can therefore slip through.

## License

[MIT + NO CLAUDE License (MITNC-1.0)](LICENSE)
