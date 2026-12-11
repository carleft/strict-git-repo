<div align="center">

# strict-git-repo

**Zero-dependency solo Git workflow guardrails & a read-only repo doctor for you and your coding agent.**

[![npm](https://img.shields.io/npm/v/strict-git-repo?style=flat-square&color=0891b2&label=npm)](https://www.npmjs.com/package/strict-git-repo)
[![Node >=18](https://img.shields.io/badge/node-%3E%3D18-339933?style=flat-square)](package.json)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-0891b2?style=flat-square)](package.json)
[![Agent Skills](https://img.shields.io/badge/Agent_Skills-compatible-8A2BE2?style=flat-square)](skills/strict-git-repo/SKILL.md)
[![License: MIT](https://img.shields.io/github/license/carleft/strict-git-repo?style=flat-square)](LICENSE)

```bash
npx strict-git-repo doctor
```

[Doctor](#doctor) · [Quick start](#quick-start) · [Why not husky?](#comparison) · [Commands](#commands) · [Agent Skill](#agent-skill) · [简体中文](README.zh-CN.md)

</div>

<a id="doctor"></a>
## Start with the read-only doctor

Run `npx strict-git-repo doctor` in any repository to audit your recent Git history, local/agent guardrails, and optional GitHub branch protection in 3 seconds.

![strict-git-repo read-only doctor output](docs/assets/doctor-demo.svg)

> [!TIP]
> **Strictly read-only.** `doctor` writes nothing, changes no Git config, and needs no GitHub account or `gh`. It works offline, in local-only repos, and in private GitHub Free repos — every finding points to the exact commit, file, or missing guardrail.

<a id="comparison"></a>
## Why not husky + commitlint + rulesets?

Coding agents fail differently from humans: they forget `AGENTS.md` in long sessions, casually bump `package.json` versions mid-feature, and add `--no-verify` the moment a hook pushes back.

| Common AI Git failure | Traditional setup | `strict-git-repo` |
| --- | --- | --- |
| Commits straight to `main` | `AGENTS.md` soft prompt gets ignored | Local `pre-commit` + `PreToolUse` block it and print `git switch -c ...` |
| Hand-edits `package.json` version in a feature commit | `commitlint` / Rulesets cannot diff JSON/TOML fields | Field-level diff allows dependency edits while locking `version` to `release` |
| Skips hooks via `--no-verify` or `HUSKY=0` | Git hooks never run | Claude Code `PreToolUse` hook intercepts bypasses before execution |
| Private solo repo on GitHub Free | Server-side Rulesets unavailable | Offline-first local + agent layers; `doctor` reports status honestly |

<a id="quick-start"></a>
## Quick start: install the guardrails

```bash
npx strict-git-repo init
```

![Solo AI Git workflow: 3-layer guardrails and atomic release](docs/assets/workflow-guardrails.svg)

`init` sets up four solo GitHub Flow rules and returns a deterministic `Next step:` instruction whenever a command is blocked, so agents self-correct immediately:

1. **No direct commits on `main`** — branch first; direct `main` commits and force pushes are blocked locally.
2. **Short-lived branches** — work on `feat/*`, `fix/*`, `docs/*`, `chore/*`, `refactor/*`, then merge back.
3. **Conventional Commits** — `<type>(<scope>): <summary>` for commits and PR titles.
4. **Release-only version fields & tags** — `VERSION`, `package.json`, `package-lock.json`, `pyproject.toml`, and `Cargo.toml` change only in `chore(release): vX.Y.Z`; hook bypasses (`--no-verify`, `HUSKY=0`, `core.hooksPath`) are intercepted.

<details>
<summary><strong>Files written by <code>init</code> (idempotent, preview with <code>--dry-run</code>)</strong></summary>

| Path | Purpose |
| --- | --- |
| `AGENTS.md` | One managed Git workflow block; your existing rules are preserved. |
| `.githooks/pre-commit`, `commit-msg`, `pre-push` | Thin shims calling the CLI + `git config core.hooksPath .githooks`. |
| `.githooks/strict-git-repo-agent-guard` & `.claude/settings.json` | Merged `PreToolUse` Bash guard blocking hook bypasses and direct `main` pushes. Skip with `--agent none`. |
| `.github/workflows/git-guard.yml` | Optional PR check, generated only when passing `--ci`. |

Commit the scaffold on a short-lived branch and merge it back. Pass `--force` to replace a differing unmanaged hook or workflow.

</details>

<a id="commands"></a>
## Commands

| Command | Purpose | Key flags |
| --- | --- | --- |
| `doctor [dir]` | Read-only audit of history, local/agent hooks, and remote protection | `--commits N`, `--branch`, `--json`, `--offline`, `--strict` |
| `init [dir]` | Install the solo workflow scaffold and run `doctor` | `--branch`, `--agent claude\|none`, `--ci`, `--dry-run`, `--force`, `--yes` |
| `release [bump]` | Bump version fields, update `CHANGELOG.md`, commit + tag `vX.Y.Z` (never pushes) | `patch\|minor\|major\|x.y.z`, `--dry-run`, `--no-changelog`, `--no-tag` |
| `check` | Validate commits, PR titles, version diffs, and tags before opening a PR | `--base <ref>`, `--range <a..b>`, `--pr-title`, `--tag`, `--json` |

```bash
# Audit any repository without modifying a single file
npx strict-git-repo doctor --offline

# Preview a release and its generated CHANGELOG.md section
npx strict-git-repo release minor --dry-run

# Create the release commit + annotated tag locally, then push when ready
npx strict-git-repo release minor

# Check your branch before opening a PR
npx strict-git-repo check --base origin/main
```

<details>
<summary><strong>How <code>release</code> generates <code>CHANGELOG.md</code></strong></summary>

`release` groups Conventional Commits since the last `v*` tag into **Breaking Changes**, **Features**, **Fixes**, and **Other** (omitting empty groups), and prepends a dated `## vX.Y.Z (YYYY-MM-DD)` section to `CHANGELOG.md`. Use `--no-changelog` to skip it. It refuses a dirty tree, a detached HEAD, a duplicate version heading, or a non-increasing version.

</details>

<a id="agent-skill"></a>
## Agent Skill

The repo ships an Agent Skill in [`skills/strict-git-repo`](skills/strict-git-repo/SKILL.md) alongside the zero-dependency CLI. It instructs agents to run `doctor` first, work on short branches, use Conventional Commits, never hand-edit version fields or tags, and leave releases to you.

```bash
# Codex (global skill)
mkdir -p ~/.codex/skills
ln -sfn "$PWD/skills/strict-git-repo" ~/.codex/skills/strict-git-repo

# Claude Code (project skill)
mkdir -p .claude/skills
ln -sfn "$PWD/skills/strict-git-repo" .claude/skills/strict-git-repo
```

<a id="scope"></a>
> [!NOTE]
> ## Honest scope
> - **Workflow guardrails, not an OS sandbox:** someone with shell access can edit Git config to disable hooks. This protects an honest solo workflow against agent drift and shortcuts, not a hostile administrator.
> - **GitHub Free private repos:** server-side Rulesets are unavailable there; local and agent hooks are the active layer, and `doctor` reports this transparently.
> - **Tracked version formats:** `json`, `toml` (`pyproject.toml` / `Cargo.toml`), and `plain` (`VERSION`, `skills/*/VERSION`).
> - **Requirements & safety:** Node 18+ and Git (`gh` is optional for remote checks in `doctor`). `release` never pushes — review the commit and tag, then push yourself.

## License

[MIT](LICENSE)
