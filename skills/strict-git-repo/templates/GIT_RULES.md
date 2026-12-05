# GIT_RULES.md

Git, commit, and release rules for this repository. They apply to humans and to AI coding agents. Hooks and CI enforce them.

## Workflow

- Development workflow: **{{WORKFLOW_NAME}}**.
- `{{MAIN_BRANCH}}` is the release main branch and must remain deployable.
- {{DIRECT_PUSH}}
- Pull requests use the `{{MERGE_STRATEGY}}` merge strategy when applicable.
- For larger changes, use a short-lived branch: `feat/<slug>`, `fix/<slug>`, `docs/<slug>`, `chore/<slug>`, then use the configured merge strategy so history follows project policy.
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
- Tags are `vMAJOR.MINOR.PATCH`, annotated, and point to a commit on `{{MAIN_BRANCH}}`.
- CI enforces the release shape: a push to `{{MAIN_BRANCH}}` may change `VERSION` only in `chore(release): vX.Y.Z` commits. A pull request that changes `VERSION` must be titled `chore(release): vX.Y.Z`.

## Releases

- Only a human runs `scripts/release.sh patch|minor|major "notes"`.
- A release is the only thing that changes `VERSION`, writes to `CHANGELOG.md`, commits `chore(release): vX.Y.Z`, and creates a tag.
- In a Node project it also updates `package.json` and `package-lock.json`.
- Agents must not run the release script, and must not perform those steps by hand.
- `scripts/release.sh` delegates every version edit to `scripts/sync-version.sh`, driven by `.version-sync.json`. To add a manifest, declare it there instead of editing files by hand. Use `scripts/sync-version.sh --check` to detect drift.
- In an interactive terminal, `scripts/release.sh` pauses after staging so you can review `git diff --cached`; set `RELEASE_REVIEW=0` for automation.
- If `{{MAIN_BRANCH}}` is protected or direct pushes are disabled, the script pushes a `release/vX.Y.Z` branch for a release PR titled `chore(release): vX.Y.Z`. Once merged, run the script from an up-to-date `{{MAIN_BRANCH}}` to create and push the tag.

```bash
scripts/release.sh patch "notes"   # 0.0.0 -> 0.0.1
scripts/release.sh minor           # 0.0.0 -> 0.1.0
scripts/release.sh major "1.0"     # 0.0.0 -> 1.0.0
scripts/release.sh 1.2.3           # explicit version
scripts/release.sh --tag "notes"   # after a release PR merges: tag VERSION on the configured main branch
```

A fresh project starts at `0.0.0`, which means unreleased. The script refuses to run on a dirty tree, when `{{MAIN_BRANCH}}` is out of sync with `origin/{{MAIN_BRANCH}}`, or when the tag already exists.

## Repository setup

Hooks live in `.githooks/`; install them once per clone:

```bash
bash scripts/setup-hooks.sh
```

Create the remote:

```bash
gh repo create <name> --private --source=. --remote=origin --push
```

{{DIRECT_PUSH}} When direct pushes are disabled, configure branch protection on your Git host too; local hooks cannot enforce remote permissions.

If a change feels release-worthy, write a Conventional Commit and say so in your summary; the maintainer decides when to release.
