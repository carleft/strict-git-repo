<h1 align="center">strict-git-repo</h1>

<p align="center"><strong>Zero-dependency solo Git workflow guardrails + a read-only repo doctor for you and your coding agent.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm version" src="https://img.shields.io/npm/v/strict-git-repo?color=0891b2&label=npm"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/carleft/strict-git-repo"></a>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a>
</p>

## Start with the read-only doctor

Run it in any repository. No setup, no GitHub account, and no `gh` required.

```bash
npx strict-git-repo doctor
```

![strict-git-repo read-only doctor output](docs/assets/doctor-demo.svg)

`doctor` is strictly read-only: it writes nothing, changes no Git config, and
needs no remote. It works offline, in local-only repositories, and in private
repositories without GitHub Pro or `gh`. Every finding points at the exact
commit, file, or missing guardrail so you can act immediately.

## Quick start: install the guardrails

```bash
npx strict-git-repo init
```

![Solo AI Git workflow: 3-layer guardrails and atomic release](docs/assets/workflow-guardrails.svg)

`init` installs four solo GitHub Flow rules, and every blocked command prints a
deterministic `Next step:` instruction so coding agents self-correct instead of
retrying shortcuts:

1. **No direct commits on `main`** — branch first; direct `main` commits and
   force pushes are blocked by local hooks.
2. **Short-lived branches** — `feat/*`, `fix/*`, `docs/*`, `chore/*`,
   `refactor/*`, merged back when done.
3. **Conventional Commits** — `<type>(<scope>): <summary>` for commits and PR
   titles.
4. **Release-only version fields and tags** — `VERSION`, `package.json`,
   `package-lock.json`, `pyproject.toml`, and `Cargo.toml` change only in
   `chore(release): vX.Y.Z` commits; `v*` tags are created only by `release`.
   Hook bypasses such as `--no-verify`, `HUSKY=0`, and `core.hooksPath` rewrites
   are blocked.

`init` writes a small, readable scaffold and then runs `doctor`:

| Path | What it does |
| --- | --- |
| `AGENTS.md` | One managed Git workflow block; your other content is preserved. |
| `.githooks/pre-commit`, `commit-msg`, `pre-push` | Thin shims that call the CLI, plus `git config core.hooksPath .githooks`. |
| `.githooks/strict-git-repo-agent-guard` and `.claude/settings.json` | Merged `PreToolUse` Bash hook that stops agents from bypassing Git rules. Skip with `--agent none`. |
| `.github/workflows/git-guard.yml` | Optional PR check, generated only with `--ci`. |

Commit the scaffold on a short-lived branch and merge it back. `init` is
idempotent: rerun it after upgrading, or use `--dry-run` to preview and
`--force` to replace a differing unmanaged hook or workflow.

## Commands

| Command | What it does |
| --- | --- |
| `doctor [dir]` | Read-only audit of Git history, local/agent guardrails, and remote protection. Supports `--commits N`, `--branch`, `--json`, `--offline`, and `--strict`. |
| `init [dir]` | Install the solo workflow scaffold. Supports `--branch`, `--agent claude\|none`, `--ci`, `--dry-run`, and `--force`. |
| `release [patch\|minor\|major\|x.y.z]` | Bump version fields, update `CHANGELOG.md`, commit `chore(release): vX.Y.Z`, and create an annotated tag. Never pushes. |
| `check` | Validate commits, PR titles, version changes, and tags. Use before opening a PR. |

```bash
# Audit without touching anything
npx strict-git-repo doctor --offline

# Preview a release, including the generated changelog section
npx strict-git-repo release minor --dry-run

# Release for real: local commit + tag, then push when you are ready
npx strict-git-repo release minor
npx strict-git-repo release patch --no-changelog --no-tag

# Check a branch before opening a PR
npx strict-git-repo check --base origin/main
```

`release` groups Conventional Commits since the last `v*` tag into
`CHANGELOG.md` under Breaking Changes, Features, Fixes, and Other (omitting empty sections). Use `--no-changelog` to skip
that section. It refuses a dirty tree, a detached HEAD, or a version that does
not increase.

## Agent Skill

The skill lives in `skills/strict-git-repo` and contains `SKILL.md` plus the
dependency-free CLI. Point your agent at it:

```bash
# Codex: make the skill available globally
mkdir -p ~/.codex/skills
ln -sfn "$PWD/skills/strict-git-repo" ~/.codex/skills/strict-git-repo

# Claude Code: project-level skill
mkdir -p .claude/skills
ln -sfn "$PWD/skills/strict-git-repo" .claude/skills/strict-git-repo
```

Codex and Claude Code can also read `skills/strict-git-repo/SKILL.md` directly.
The skill tells the agent to run `doctor` first, work on a branch, use
Conventional Commits, never hand-edit version fields or tags, and leave releases
to you.

## Honest scope

- Local and agent hooks are workflow guardrails for a solo developer, not an OS
  sandbox against a hostile admin with shell access.
- GitHub Free private repositories have no server-side rulesets. Local and agent
  hooks are the active layer there; `doctor` says so instead of pretending.
- Version adapters are limited to `json`, `toml`, and `plain`. Other formats are
  not tracked.
- Requires Node 18+ and Git. `gh` is optional and only used for the remote part
  of `doctor`.
- Hooks can be disabled by editing Git config. That is deliberate: this tool
  protects an honest workflow, not a compromised machine.
- `release` never pushes. Review the commit and tag, then push them yourself.

## License

MIT
