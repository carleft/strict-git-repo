---
name: strict-git-repo
description: Solo Git workflow guardrails and a read-only repo doctor for coding agents. Use to audit an existing repository safely, install GitHub Flow hooks for branch and version discipline, check work before a pull request, or make a release.
---

# strict-git-repo

Zero-dependency Git workflow guardrails for a solo developer and their coding
agent. Requires Node 18+ and Git. The CLI is dependency-free and works offline.

Run it with `npx strict-git-repo <command>`, or call
`node "<skill-dir>/bin/strict-git-repo.mjs" <command>` from this skill.

## 1. Audit first with `doctor`

```bash
npx strict-git-repo doctor
```

`doctor` is strictly read-only. Run it in any repository before changing
anything. It reports:

- Git history: direct commits on `main`, Conventional Commit coverage,
  hand-edited version fields, and release-tag alignment.
- Local and agent guardrails: instructions in `AGENTS.md` / `CLAUDE.md`,
  `core.hooksPath`, agent command guards (`.claude/settings.json`,
  `.codex/hooks.json`, `.cursor/hooks.json`), and tracked `.env` / private-key
  files.
- Remote GitHub protection when available. Without `gh`, a remote, or network
  access it reports `SKIP` or `INFO` instead of failing.

Useful flags: `--commits N`, `--since <ref>`, `--branch`, `--json`, `--offline`,
`--strict`. Older issues that predate a clean latest release are
reported as `WARN` instead of a blocking `FAIL`, and `--since <ref>` scopes the
audit to commits and tags after a baseline ref.
Exit code is 0 unless `--strict` is passed and a check fails.

## 2. Install the workflow with `init`

```bash
npx strict-git-repo init [dir]
```

`init` writes a managed `AGENTS.md` block, `.githooks/pre-commit`,
`commit-msg`, and `pre-push`, and sets `core.hooksPath` to `.githooks`. If the
target directory (current directory when omitted, or a relative/absolute `dir`)
does not exist or is not a Git repository yet, `init` creates it and runs
`git init -b <branch>` first. On a repository with no commits yet, `init`
stages only the scaffold files and creates an initial commit
(`chore: initialize repository`) when git `user.name` and `user.email` are
configured (pass `--no-commit` to skip). Pass `--claude-hooks`, `--codex-hooks`,
or `--cursor-hooks` to also add agent tool guards
(`.githooks/strict-git-repo-agent-guard` plus `.claude/settings.json`,
`.codex/hooks.json`, or `.cursor/hooks.json`). Pass `--github-ci` to also add
`.github/workflows/git-guard.yml`.

Preview with `--dry-run`. Use `--claude-hooks`, `--codex-hooks`, or
`--cursor-hooks` for your coding agent (Codex requires trusting project hooks in
`/hooks` on first load; Cursor reads project-level `.cursor/hooks.json`),
`--github-ci` for GitHub Actions PR checks, `--branch <name>` to choose the
main branch, `--no-commit` to skip the initial commit on a new repository, and
`--force` only to replace a differing unmanaged hook or workflow. On an
existing repository that already has commits, commit the scaffold on a
short-lived branch and merge it back; do not commit directly on `main`.

## 3. Follow the four rules

1. Never commit directly on `main`. Branch off `main`:
   `git switch -c feat/<short-name>`.
2. Use short-lived branches (`feat/*`, `fix/*`, `docs/*`, `chore/*`,
   `refactor/*`) and merge them back when done.
3. Use Conventional Commits: `<type>(<scope>): <summary>`.
4. Never hand-edit version fields (`VERSION`, `package.json`,
   `package-lock.json`, `pyproject.toml`, `Cargo.toml`) and never create or move
   `v*` tags. Never bypass hooks with `--no-verify`, `HUSKY=0`, or a rewritten
   `core.hooksPath`.

## 4. Check before opening a pull request

```bash
npx strict-git-repo check --base origin/main
npx strict-git-repo check --pr-title "feat: add billing"
```

`check` validates commit subjects, PR titles, release-only version changes, and
tag ancestry. Fix failures on the branch; do not bypass them.

## 5. Releases are maintainer-run

```bash
npx strict-git-repo release patch|minor|major
```

`release` bumps the version fields it understands, generates a `CHANGELOG.md`
section from Conventional Commits (disable with `--no-changelog`), commits
`chore(release): vX.Y.Z`, and creates an annotated tag. It never pushes. Use
`--dry-run` to preview; push the commit and tag yourself after review.
Versions are always three-part `MAJOR.MINOR.PATCH`; do not hand-create
pre-release tags such as `v1.0.0-rc.1`.
