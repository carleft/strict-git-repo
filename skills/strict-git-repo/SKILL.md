---
name: strict-git-repo
description: Add server-side Git guardrails to a repository for coding agents. Use when the user wants Conventional Commits, release-only version changes, release tags, CODEOWNERS protection, or a doctor that reports whether branch protection actually enforces the guard.
---

# strict-git-repo

Writes three files into a repository, installs no local hooks, and reports
whether GitHub branch protection enforces the result. Requires Node 18+ and Git;
`gh` is optional and used only for branch protection setup and `doctor`.

## Run

```bash
cd <repository>
node "<skill-dir>/bin/strict-git-repo.mjs" init
```

`init` detects the main branch and GitHub owner, writes:

- `.github/workflows/guard.yml`
- `.github/CODEOWNERS`
- `AGENTS.md` with one marked managed block

It preserves the rest of `AGENTS.md` and an existing `CODEOWNERS`, and refuses
to overwrite a differing `guard.yml` without `--force`. It never writes
`VERSION`, `CHANGELOG.md`, `scripts/`, `.githooks/`, or `GIT_RULES.md`.

If the repository already has legacy scaffolding, run:

```bash
node "<skill-dir>/bin/strict-git-repo.mjs" migrate --dry-run
node "<skill-dir>/bin/strict-git-repo.mjs" migrate
```

## Check and doctor

```bash
node "<skill-dir>/bin/strict-git-repo.mjs" check --base origin/main
node "<skill-dir>/bin/strict-git-repo.mjs" doctor
```

`check` validates Conventional Commits, release-only version changes, tag
ancestry, and guard/CODEOWNERS drift. `doctor` is read-only and prints
`ENFORCED`, `NOT-ENFORCED`, or `UNKNOWN` for branch protection, CODEOWNERS, and
the live guard workflow; it exits non-zero on `NOT-ENFORCED`.

## Branch protection

`init` asks before writing branch protection. In a non-interactive run it never
writes to GitHub unless `--protect` is passed. Without `gh` or admin access it
prints a manual checklist and marks the repository **NOT ENFORCED**.

Required settings: pull request, 1 approval with CODEOWNERS review, the `guard`
status check, no force pushes, no deletions, and rules applied to administrators.

## Release

Releases are a maintainer action:

```bash
node "<skill-dir>/bin/strict-git-repo.mjs" release patch|minor|major
```

`release` updates `json`, `toml`, and `plain` version files, creates
`chore(release): vX.Y.Z`, and creates an annotated tag. It does not push.

Do not edit version fields by hand and do not create or move tags.
