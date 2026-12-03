# GIT_RULES.md

Git, commit, and release rules for this repository. They apply to humans and to AI coding agents. Hooks and CI enforce them.

## Workflow

- `main` is always deployable.
- You may commit and push to `main` directly.
- For larger changes, use a short-lived branch: `feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `chore/<slug>`, then squash merge it so history stays linear.
- Never rewrite shared history (`rebase`, `reset --hard`, `commit --amend`, force push).

## Commit messages

Conventional Commits: `<type>(<scope>): <summary>`

Types: `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert`

- Good: `fix: handle empty config`
- Bad: `update`, `changes`, `v1.2.3`

The `commit-msg` hook rejects anything else. A rejected commit is expected behavior.

## Versioning

- `VERSION` is the only source of truth. Never edit it.
- In a Node project, `package.json` and `package-lock.json` are kept equal to `VERSION` by the release script. Never edit their `version` fields by hand.
- Never run `git tag`, `git push --tags`, or `npm version`, and never create, move, or delete tags.
- Tags are `vMAJOR.MINOR.PATCH`, annotated, and point to a commit on `main`.
- CI enforces the release shape: a push to `main` may change `VERSION` only in `chore(release): vX.Y.Z` commits. A pull request that changes `VERSION` must be titled `chore(release): vX.Y.Z`.

## Releases

- Only a human runs `scripts/release.sh patch|minor|major "notes"`.
- A release is the only thing that changes `VERSION`, writes to `CHANGELOG.md`, commits `chore(release): vX.Y.Z`, and creates a tag.
- In a Node project it also updates `package.json` and `package-lock.json`.
- Agents must not run the release script, and must not perform those steps by hand.
- `scripts/release.sh` does not touch `README.md`. If the README pins a version in an install example, update it to the version being released and commit that before running the release script.
- If `main` is protected, the script pushes a `release/vX.Y.Z` branch and opens a release PR titled `chore(release): vX.Y.Z` instead of committing to `main`. Once that PR is merged, run the script again from an up-to-date `main` to create and push the tag.

```bash
scripts/release.sh patch "notes"   # 0.0.0 -> 0.0.1
scripts/release.sh minor           # 0.0.0 -> 0.1.0
scripts/release.sh major "1.0"     # 0.0.0 -> 1.0.0
scripts/release.sh 1.2.3           # explicit version
scripts/release.sh --tag "notes"   # after a release PR merges: tag VERSION on main
```

A fresh project starts at `0.0.0`, which means unreleased. The script refuses to run on a dirty tree, when `main` is out of sync with `origin/main`, or when the tag already exists.

## Repository setup

Hooks live in `.githooks/`; install them once per clone:

```bash
bash scripts/setup-hooks.sh
```

Create the remote:

```bash
gh repo create <name> --private --source=. --remote=origin --push
```

Direct pushes to `main` are allowed, so no server-side PR requirement is needed. Add branch protection yourself if you later want to force pull requests.

If a change feels release-worthy, write a Conventional Commit and say so in your summary; the maintainer decides when to release.
