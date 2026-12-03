---
name: strict-git-repo
description: Create an empty Git repository with strict version management. Use when the user asks for a new project or repo with disciplined branches, Conventional Commits, release-only version bumps and tags, or asks to stop AI agents from bumping versions and tagging on their own.
---

# strict-git-repo

Scaffolds an empty, language-agnostic Git repository with GitHub Flow and release-only versioning. The scaffolder is self-contained in this skill directory, so no network or npm install is needed.

## When to use

- "给我建一个空项目 / 新仓库"
- "要严格版本管理 / 别让 AI 乱改版本号、乱打 tag"
- "新项目要有分支规范、提交规范、发布规范"

## Run

Initialize the current directory (it must be empty):

```bash
cd <new-project>
node "<skill-dir>/bin/strict-git-repo.mjs" init
```

Or let the tool create the directory:

```bash
node "<skill-dir>/bin/strict-git-repo.mjs" init <dir> [--initial-version x.y.z]
```

Replace `<skill-dir>` with the absolute path of the directory containing this `SKILL.md`.

## What it creates

- `git init -b main`
- `VERSION` (starts at `0.0.0`, meaning unreleased)
- `GIT_RULES.md`: the Git, commit, and release rules; direct pushes to `main` are allowed
- `AGENTS.md`: references `GIT_RULES.md` and leaves a section for project-specific rules
- `.githooks/pre-commit`: rejects `VERSION` and `package.json` version changes outside a release
- `.githooks/commit-msg`: enforces Conventional Commits
- `.githooks/pre-push`: blocks manual tag pushes
- `scripts/release.sh`: the only path that bumps `VERSION`, syncs `package.json` when present, and creates a tag
- `.github/workflows/guard.yml`: validates PR titles, release-only `VERSION` changes, and tags
- `README.md`, `CHANGELOG.md`

Hooks are installed into `.git/hooks` at init and the first commit `chore: initial scaffold` is created. No tag and no remote are created.

## After init

Report the created path and these next steps to the user:

```bash
gh repo create <name> --private --source=. --remote=origin --push
```

Then, optionally, require PRs on the server side:

```bash
gh api -X PUT "repos/{owner}/{repo}/branches/main/protection" --input - <<'JSON'
{"required_status_checks":null,"enforce_admins":false,"required_pull_request_reviews":{"required_approving_review_count":0},"restrictions":null,"allow_force_pushes":false,"allow_deletions":false}
JSON
```

Do not edit `VERSION`, do not create tags, and do not push to `main` while helping in the generated repository. Releases are a human decision: `scripts/release.sh patch|minor|major "notes"`.
