# strict-git-repo

[English](README.md) | [简体中文](README.zh-CN.md)

Configure a project with strict Git version management.

One command creates a repo that is ready for AI-assisted iteration:

- choose **Trunk-Based + Release Tags** (direct commits allowed), **GitHub Flow + Release Tags** (pull requests required), or a custom policy
- one release main branch stays deployable; tags mark releases
- `VERSION` as the single source of truth, language-agnostic
- Node projects stay in sync: `package.json` and `package-lock.json` are updated to match `VERSION` on release
- Conventional Commits enforced by a local hook
- Release-only version bumps and tags, enforced by hooks and CI
- `GIT_RULES.md` for the Git rules, referenced from `AGENTS.md` so project-specific agent rules stay separate

## Install and run

Run it without installing:

```bash
npx strict-git-repo init
```

Pin an exact version:

```bash
npx strict-git-repo@0.2.3 init
```

Or install the CLI:

```bash
npm install -g strict-git-repo
strict-git-repo init
```

To install from Git instead, pin a release tag:

```bash
npm install -g github:carleft/strict-git-repo#v0.2.3
strict-git-repo init
```

Replace the version with any tag from the [releases page](https://github.com/carleft/strict-git-repo/releases).

Every form configures the **current directory** in place. Existing project files are preserved. Files that conflict with strict-git-repo rule files cause initialization to stop with a list of conflicts. To create or configure a directory instead:

```bash
strict-git-repo init my-project
```

Interactive terminals launch a guided wizard: a colored banner, a tree-style progress guide, arrow-key workflow selection, and a summary before the first commit. It asks for a workflow, then **Quick setup** (recommended defaults) or **Customize**. Quick setup defaults to **Trunk-Based + Release Tags** and uses the existing repo's remote default branch when known, otherwise an existing `main`/`master` branch, and `main` for new projects. It detects the version baseline from project metadata or reachable tags and starts new projects at `0.0.0`. If project files already declare a version, the wizard requires that baseline and explains that the release step is the place to bump it. If an existing repository has no detectable baseline, the interactive CLI asks instead of guessing. A missing release branch is validated as soon as it is entered and can be created on the spot. The final **Review** screen keeps the banner, clears the wizard path, and makes each setting directly selectable; moving the cursor shows what Enter will edit, and the last row submits. Non-interactive runs use Quick setup. Use `--workflow trunk|github-flow|custom`, `--branch`, `--create-branch`, `--version`, `--allow-direct-push`, `--pull-request-only`, and `--merge-strategy` to set options explicitly. Changing a preset's push or merge policy records the workflow as `custom`.

## Skill

Install the agent skill from a release tag:

```bash
npx skills add carleft/strict-git-repo@v0.2.3 -s strict-git-repo
```

Then ask the agent to create a new project with strict versioning; the skill runs the same scaffolder.

The skill also ships inside the npm package, so it follows the installed version:

```bash
npm install -D strict-git-repo
npx skills sync -y
```

## What `init` does

- creates the governance files in the target directory without generating a `README.md`
- initializes non-Git projects on `main`; existing repositories keep history/remotes and use the selected existing branch as release main
- writes `.strict-git-repo.conf` so release scripts and hooks use the same workflow, release branch, and push policy
- writes `.version-sync.json`, a declarative list of the files that carry a version
- installs `.githooks` into the repository hooks directory (including linked worktrees)
- creates an English Conventional Commit: `chore: initialize project` for new repositories, or `chore: configure strict-git-repo` for existing repositories
- preserves existing project files and stops before writing if governance files conflict
- detects a version baseline from `VERSION`, Node package metadata, and reachable version tags
- does not create tags or remotes; existing tags and remotes are preserved. Version `0.0.0` means "unreleased"
- requires a clean working tree in existing Git repositories; stops if it cannot determine a safe version baseline

First release:

```bash
scripts/release.sh minor "first release"   # -> v0.1.0
```

The release script refuses to run off the configured release branch, on a dirty tree, out of sync with its remote, or when the tag already exists. It computes the next version once, then hands that single value to `scripts/sync-version.sh`, which rewrites every file declared in `.version-sync.json`. It commits `chore(release): vX.Y.Z` and creates an annotated tag once that commit is on the configured branch. When direct pushes are disabled or the branch is protected, it pushes a `release/vX.Y.Z` branch for a PR; after the PR is merged, run `scripts/release.sh --tag "notes"` to create and push the tag.

## Version sync

`VERSION` is the source of truth. Other manifests cannot read it at build time, so `scripts/sync-version.sh` copies the release version into the files listed in `.version-sync.json`:

```json
{
  "files": [
    { "path": "VERSION", "type": "plain" },
    { "path": "package.json", "type": "json" },
    { "path": "pyproject.toml", "type": "toml", "section": "project" },
    { "path": "pom.xml", "type": "xml", "depth": 1 },
    { "path": "README.md", "type": "npm-pin", "names": ["my-package"] }
  ]
}
```

`init` generates this list only when `.version-sync.json` does not exist. The manifest is user-owned and is never overwritten: `sync-version.sh` never adds files on its own, so removing an entry stops that file from being touched. Add an entry manually when you introduce a new version file. Every declared file must exist; missing files fail the sync instead of being skipped silently. Adapters are structural, not global search-and-replace:

| Type | Covers | Notes |
| --- | --- | --- |
| `plain` | `VERSION` | Writes the version with a trailing newline |
| `json` | `package.json`, `package-lock.json`, `composer.json`, `deno.json` | Optional `pointers` for nested fields; formatting is preserved |
| `toml` | `pyproject.toml`, `Cargo.toml` | Targets one `section` and `key` |
| `yaml` | `pubspec.yaml`, `Chart.yaml` | Keeps a `+build` suffix |
| `xml` | `pom.xml`, `*.csproj`, `*.props` | Matches `<version>` at a given depth |
| `ini` | `setup.cfg`, `tox.ini` | Targets one `section` |
| `gradle` | `build.gradle`, `build.gradle.kts` | Rewrites the `version` declaration |
| `marker` | any text file | Replaces the version on a line annotated with `x-sync-version` (inline or block) |
| `npm-pin` | READMEs | Rewrites `pkg@1.2.3` and `pkg#v1.2.3` for the declared names only |

`marker` is for files that have no structured manifest, such as docs, Helm values, or Docker Compose. Annotate the line that holds the version; the marker stays in place, so every release can update it again:

```yaml
image: ghcr.io/acme/app:1.2.3  # x-sync-version
```

```markdown
<!-- x-sync-version-start -->
Install v1.2.3
<!-- x-sync-version-end -->
```

Lines without a marker are never touched. This follows the `x-release-please-version` convention used by release-please, so both markers are accepted.

## Changelog and commit checks

`release.sh` builds the release body from Conventional Commits between the previous tag and `HEAD`, using the same grouping as `conventional-changelog`: breaking changes, features, bug fixes, performance, refactors, reverts. Commits of type `docs`, `test`, `ci`, and `build` are omitted so the changelog stays readable. Notes you pass as the second argument are printed first, above the generated sections.

```bash
scripts/changelog.sh v1.1.0 HEAD 1.2.0 "optional notes"
scripts/check-commits.sh origin/main..HEAD
```

`check-commits.sh` applies exactly the same rule as the local `commit-msg` hook, so a commit that passes locally also passes CI. The guard workflow runs it on pull requests.

## Relationship to other tools

This tool is an initializer and an orchestrator, not a replacement for the specialized tools:

- **Hooks**: generated hooks are plain shell, so they work without Node, Python, or a package manager. If you already use `husky`, `pre-commit`, or `lefthook`, keep them; ours back up any existing hook instead of deleting it.
- **Commit linting**: the built-in check is intentionally small. For custom rules, add `commitlint` and point your `commit-msg` hook at it.
- **Releases**: `release.sh` is local-first. `release-please` or `changesets` are PR-driven; if you adopt one of them, keep this tool for repository setup and turn off the local release step.
- **Version files**: `.version-sync.json` plays the role of `packageFiles`/`bumpFiles` in `standard-version` and `version_files` in `commitizen`.

Check and fix drift at any time:

```bash
scripts/sync-version.sh --check        # exits 1 and lists drifted files
scripts/sync-version.sh --write 0.3.0  # rewrite declared files
```

`release.sh` prints the files it rewrote, stages them, and on an interactive terminal pauses before the release commit so you can run `git diff --cached`. Set `RELEASE_REVIEW=0` to skip that pause in automation.

Running `init` on a repository that already has rule files is an upgrade: it refuses to overwrite anything that differs until you pass `--force`. `--force` replaces generated files (`GIT_RULES.md`, `.githooks/*`, workflow, `scripts/*`, and config) but never `VERSION`, `.version-sync.json`, `CHANGELOG.md`, or `AGENTS.md`. Existing history, remotes, tags, and project files are preserved.

## Requirements

Node 18+ and git. `gh` is optional, used for the GitHub release step.

## License

MIT
