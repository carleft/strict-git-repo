# strict-git-repo

Scaffold an empty Git repository with strict version management.

One command creates a repo that is ready for AI-assisted iteration:

- `main` is always deployable: commit straight to it, or use short-lived branches and squash merges for larger changes
- `VERSION` as the single source of truth, language-agnostic
- Node projects stay in sync: `package.json` and `package-lock.json` are updated to match `VERSION` on release
- Conventional Commits enforced by a local hook
- Release-only version bumps and tags, enforced by hooks and CI
- `GIT_RULES.md` for the Git rules, referenced from `AGENTS.md` so project-specific agent rules stay separate

## Install and run

Run it straight from the repository:

```bash
npx -y github:carleft/strict-git-repo init
```

Or install the CLI from the Git URL:

```bash
npm install -g git+https://github.com/carleft/strict-git-repo.git
strict-git-repo init
```

Both forms initialize the **current directory**, which must be empty. To create a directory instead:

```bash
strict-git-repo init my-project
strict-git-repo init my-project --initial-version 0.1.0
```

## Skill

```bash
npx skills add <owner>/<repo> -s strict-git-repo
```

Then ask the agent to create a new project with strict versioning; the skill runs the same scaffolder.

## What `init` does

- creates the governance files in the target directory
- `git init -b main`
- installs `.githooks` into `.git/hooks`
- makes one commit: `chore: initial scaffold`
- no tag and no remote; version `0.0.0` means "unreleased"

First release:

```bash
scripts/release.sh minor "first release"   # -> v0.1.0
```

The release script refuses to run off `main`, on a dirty tree, out of sync with `origin/main`, or when the tag already exists. It updates `VERSION` and `CHANGELOG.md`, commits `chore(release): vX.Y.Z`, and creates an annotated tag once that commit is on `main`. In a Node project it also updates `package.json` and `package-lock.json`. If `main` is protected, it pushes a `release/vX.Y.Z` branch and opens a release PR instead; after the PR is squash-merged, run `scripts/release.sh --tag "notes"` to create and push the tag.

## Requirements

Node 18+ and git. `gh` is optional, used for the GitHub release step.

## License

MIT
