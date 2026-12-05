---
name: strict-git-repo
description: Configure a new or existing project with strict Git version management. Use when the user asks for disciplined branches, Conventional Commits, release-only version bumps and tags, or asks to stop AI agents from bumping versions and tagging on their own.
---

# strict-git-repo

Configures a new or existing project with Trunk-Based or GitHub Flow and release-only versioning. Existing project files are preserved, and no README is generated. The scaffolder is self-contained in this skill directory, so no network or npm install is needed.

## When to use

- "给我建一个空项目 / 新仓库"
- "要严格版本管理 / 别让 AI 乱改版本号、乱打 tag"
- "新项目要有分支规范、提交规范、发布规范"

## Run

Configure the current directory in place, whether it is a non-Git project, an empty Git repository, or an existing clean Git repository:

```bash
cd <new-project>
node "<skill-dir>/bin/strict-git-repo.mjs" init
```

Interactive terminals offer a workflow choice, then Quick setup or Customize. Choose **Trunk-Based + Release Tags** (direct pushes allowed), **GitHub Flow + Release Tags** (pull requests required), or **Custom**. Quick setup prefers the remote default branch, then an existing `main`/`master`, and uses `main` for new projects. It detects the baseline from project version files or reachable tags; new projects start at `0.0.0`, while an unknown baseline is prompted interactively and never guessed. A missing release branch is validated immediately and can be created in place. Non-interactive runs use Quick setup; pass `--workflow trunk|github-flow|custom`, `--branch`, `--create-branch`, `--version`, `--allow-direct-push`, `--pull-request-only`, or `--merge-strategy` to override defaults. Explicit policy changes outside a preset are recorded as `custom`.

Or let the tool create the directory:

```bash
node "<skill-dir>/bin/strict-git-repo.mjs" init <dir>
```

Replace `<skill-dir>` with the absolute path of the directory containing this `SKILL.md`.

## What it creates

- `git init -b main` for non-Git projects by default; existing repository history/remotes are preserved and an existing branch is selected as release main
- `.strict-git-repo.conf` stores the selected workflow, main branch, direct-push policy, and PR merge strategy
- `.version-sync.json` declares which files carry a version; `scripts/sync-version.sh` updates them
- `VERSION` (detected from existing version metadata and reachable tags, or starts at `0.0.0`)
- `GIT_RULES.md`: the Git, commit, and release rules rendered for the selected branch and push policy
- `AGENTS.md`: references `GIT_RULES.md` and leaves a section for project-specific rules
- `.githooks/pre-commit`: rejects `VERSION` and `package.json` version changes outside a release
- `.githooks/commit-msg`: enforces Conventional Commits
- `.githooks/pre-push`: blocks manual tag pushes
- `scripts/release.sh`: the only path that bumps `VERSION`, calls `scripts/sync-version.sh`, and creates a tag
- `.github/workflows/guard.yml`: validates PR titles, release-only `VERSION` changes, and tags
- `CHANGELOG.md`; an existing `README.md` is never modified

Hooks are installed into the repository hooks directory, including linked worktrees. A first commit `chore: initialize project` is created for non-Git projects; clean existing Git repositories receive `chore: configure strict-git-repo` without rewriting history. Governance-file conflicts stop initialization before it writes files; ordinary project files are preserved. If no version baseline can be established from version files or reachable tags, initialization stops rather than guessing.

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
