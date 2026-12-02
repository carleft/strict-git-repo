# GIT_RULES.md

Git, commit, and release rules for this repository. They apply to humans and to AI coding agents. Hooks and CI enforce them.

## Workflow (GitHub Flow)

- `main` is always deployable. Never commit or push directly to `main`.
- Create a short-lived branch for every change: `feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `chore/<slug>`.
- Open a pull request and merge with squash so `main` stays linear.
- One branch, one concern. Keep changes small.
- Never rewrite shared history (`rebase`, `reset --hard`, `commit --amend`, force push).

## Commit messages

Conventional Commits: `<type>(<scope>): <summary>`

Types: `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert`

- Good: `fix: handle empty config`
- Bad: `update`, `changes`, `v1.2.3`

The `commit-msg` hook rejects anything else. A rejected commit is expected behavior.

## Versioning

- `VERSION` is the only source of truth. Never edit it.
- Never run `git tag`, `git push --tags`, or `npm version`, and never create, move, or delete tags.
- Tags are `vMAJOR.MINOR.PATCH`, annotated, and point to a commit on `main`.

## Releases

- Only a human runs `scripts/release.sh patch|minor|major "notes"`.
- A release is the only thing that changes `VERSION`, writes to `CHANGELOG.md`, commits `chore(release): vX.Y.Z`, and creates a tag.
- Agents must not run the release script, and must not perform those steps by hand.

```bash
scripts/release.sh patch "notes"   # 0.0.0 -> 0.0.1
scripts/release.sh minor           # 0.0.0 -> 0.1.0
scripts/release.sh major "1.0"     # 0.0.0 -> 1.0.0
scripts/release.sh 1.2.3           # explicit version
```

A fresh project starts at `0.0.0`, which means unreleased. The script refuses to run off `main`, on a dirty tree, when `main` is out of sync with `origin/main`, or when the tag already exists.

## Repository setup

Hooks live in `.githooks/`; install them once per clone:

```bash
bash scripts/setup-hooks.sh
```

Create the remote and require pull requests:

```bash
gh repo create <name> --private --source=. --remote=origin --push

gh api -X PUT "repos/{owner}/<name>/branches/main/protection" --input - <<'JSON'
{"required_status_checks":null,"enforce_admins":false,"required_pull_request_reviews":{"required_approving_review_count":0},"restrictions":null,"allow_force_pushes":false,"allow_deletions":false}
JSON
```

The release script pushes its commit directly to `main`. Keep `enforce_admins` off, or release through a pull request if you turn it on.

If a change feels release-worthy, write a Conventional Commit and say so in your summary; the maintainer decides when to release.
