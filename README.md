<h1 align="center">strict-git-repo</h1>

<p align="center"><strong>A git workflow built for agents.</strong></p>

<p align="center">
  Set up your project with a git workflow made for agent-driven development.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm version" src="https://img.shields.io/npm/v/strict-git-repo?color=0891b2&label=npm"></a>
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm downloads" src="https://img.shields.io/npm/dm/strict-git-repo?color=0891b2"></a>
  <a href="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml"><img alt="CI" src="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml/badge.svg"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/carleft/strict-git-repo"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/package.json"><img alt="node" src="https://img.shields.io/node/v/strict-git-repo"></a>
</p>

<p align="center">
  <a href="README.md">English</a> |
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/overview.png" alt="strict-git-repo at a glance: one command, AGENTS.md guidance, hooks and CI enforcement" width="900">
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/init-demo.mp4">
    <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/init-demo.gif" alt="strict-git-repo interactive initialization" width="860">
  </a>
</p>

<p align="center"><sub>17-second demo · click the image to open the MP4</sub></p>

## Why strict-git-repo

Coding agents commit fast, and they often leave a mess: version numbers bumped
constantly, tags created on a whim, branches drifting, commit messages that
ignore the convention.

`strict-git-repo` writes the whole git workflow into the repo itself. `AGENTS.md`
tells the agent how to commit, branch, bump versions and release. Hooks and CI
enforce it: commits or changes that don't follow the workflow are rejected.

| | |
| --- | --- |
| **Rule files in one command** | One command writes `AGENTS.md` and `GIT_RULES.md`, so any coding agent knows how to commit, branch and release. |
| **Commits are checked** | `commit-msg`, `pre-commit`, `pre-push` and CI check commit format, version changes and tags. Non-compliant commits are rejected. |
| **Releases own the version** | `VERSION` changes only through `scripts/release.sh`; every declared manifest follows it. |
| **Safe for existing projects** | Preserve history, remotes, tags, README, changelog and project files. Governance-file conflicts stop before anything is written. |
| **Language-agnostic sync** | JSON, TOML, YAML, XML, INI, Gradle, plain `VERSION`, README pins and marker lines, from one manifest. |
| **Interactive by default** | Pick a workflow, release branch, version baseline, push policy and merge strategy in a guided terminal UI. |
| **No extra dependencies** | Plain shell hooks and scripts; nothing beyond Node and Git. |

## Quick start

Run it without installing:

```bash
npx strict-git-repo init
```

Pin a release:

```bash
npx strict-git-repo@0.3.0 init
```

Or install the CLI globally:

```bash
npm install -g strict-git-repo
strict-git-repo init
```

Install from Git at a release tag:

```bash
npm install -g github:carleft/strict-git-repo#v0.3.0
strict-git-repo init
```

All forms configure the current directory in place. Pass a directory to create
or configure it instead:

```bash
strict-git-repo init my-project
```

Non-interactive environments use Quick setup. Add `--quick` explicitly when you
want the recommended defaults without prompts.

## How it works

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/workflow.png" alt="strict-git-repo init, commit and release workflow" width="100%">
</p>

Three stages, one policy:

1. **Initialize.** Choose a branch model, release branch and version baseline. Existing project files stay intact.
2. **Commit.** Use Conventional Commits directly or through short-lived branches and pull requests, depending on the selected workflow.
3. **Release.** `scripts/release.sh` computes the next version once, syncs every declared file, writes the changelog, creates the release commit and tags it.

## Workflows

| Preset | Best for | Defaults |
| --- | --- | --- |
| **Trunk-Based + Release Tags** | Small teams and fast iteration | Direct commits and pushes allowed; squash merges |
| **GitHub Flow + Release Tags** | Protected branches and PR review | Pull requests required; squash merges |
| **Custom** | Existing branch or merge conventions | Choose push policy and merge strategy independently |

Existing repositories keep their release branch name. A missing branch is
validated as soon as it is entered and can be created in place.

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/workflow-presets.png" alt="Workflow presets: trunk-based, GitHub Flow, and custom branch shapes" width="100%">
</p>

## What `init` creates

```text
your-repo/
├── .githooks/
│   ├── commit-msg
│   ├── pre-commit
│   └── pre-push
├── .github/workflows/guard.yml
├── .strict-git-repo.conf
├── .version-sync.json
├── AGENTS.md
├── CHANGELOG.md
├── GIT_RULES.md
├── VERSION
└── scripts/
    ├── changelog.sh
    ├── check-commits.sh
    ├── release.sh
    ├── setup-hooks.sh
    ├── sync-version.mjs
    └── sync-version.sh
```

`strict-git-repo` deliberately does **not** generate a `README.md`. It is a Git
workflow tool, not a project boilerplate generator.

Existing `.gitignore`, `.gitattributes`, `CHANGELOG.md` and `AGENTS.md` files are
preserved. Existing Git history, remotes and tags are never rewritten.

## Release flow

```bash
# Commit normally
git commit -m "feat: add billing"

# Create a release
scripts/release.sh minor "billing"
```

The release script:

- refuses to run off the configured release branch, on a dirty tree, out of sync
  with its remote, or when the target tag already exists
- computes the next version once and passes that value to every version adapter
- commits `chore(release): vX.Y.Z` and creates an annotated `vX.Y.Z` tag
- stages the changed files and, in an interactive terminal, pauses so you can
  inspect `git diff --cached` before the release commit is created
- falls back to a `release/vX.Y.Z` branch and PR instructions when direct pushes
  are disabled or the branch is protected

Set `RELEASE_REVIEW=0` to skip the interactive review pause in automation.

## Version sync

`VERSION` is the source of truth. `scripts/sync-version.sh` updates the files
declared in `.version-sync.json`:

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

| Type | Typical files | Notes |
| --- | --- | --- |
| `plain` | `VERSION` | Writes the version with a trailing newline |
| `json` | `package.json`, `package-lock.json`, `composer.json` | Optional `pointers`; formatting is preserved |
| `toml` | `pyproject.toml`, `Cargo.toml` | Targets one `section` and `key` |
| `yaml` | `pubspec.yaml`, `Chart.yaml` | Keeps a `+build` suffix |
| `xml` | `pom.xml`, `*.csproj`, `*.props` | Matches `<version>` at a given depth |
| `ini` | `setup.cfg`, `tox.ini` | Targets one `section` |
| `gradle` | `build.gradle`, `build.gradle.kts` | Rewrites the `version` declaration |
| `marker` | Any text file | Replaces a version on a line marked `x-sync-version` |
| `npm-pin` | READMEs | Updates `pkg@1.2.3` and `pkg#v1.2.3` for declared names only |

The manifest is user-owned and never overwritten by `init`. Remove an entry to
stop syncing a file; add one when you introduce a new version source.

For files without a structured manifest, annotate the version line:

```yaml
image: ghcr.io/acme/app:1.2.3  # x-sync-version
```

```markdown
<!-- x-sync-version-start -->
Install v1.2.3
<!-- x-sync-version-end -->
```

The `x-release-please-version` marker is accepted as well.

## CLI

```text
strict-git-repo init [dir] [options]
```

| Option | Description |
| --- | --- |
| `--quick`, `--yes` | Use recommended defaults without prompts |
| `--customize` | Ask about workflow settings |
| `--workflow <name>` | `trunk`, `github-flow` or `custom` |
| `--branch <name>` | Select the release main branch |
| `--create-branch` | Create the selected branch if it does not exist |
| `--version <x.y.z>` | Set the initial version baseline |
| `--allow-direct-push` | Allow direct pushes to the release branch |
| `--pull-request-only` | Require pull requests by policy |
| `--merge-strategy <name>` | `squash`, `merge` or `rebase` |
| `--force` | Replace generated rule files when they differ |
| `--dry-run` | Show the plan without writing anything |

Run `strict-git-repo` without arguments to print help.

## Guardrails

| Layer | What it protects |
| --- | --- |
| `commit-msg` | Conventional Commit subjects |
| `pre-commit` | No hand-edited `VERSION` or `package.json` version changes; optional direct-push policy |
| `pre-push` | Manual tag pushes and direct pushes when the policy disables them |
| `guard.yml` | Version shape, declared version drift, PR titles, release commits and tag ancestry |
| `release.sh` | One version calculation, one release commit, one annotated tag |

This layer doesn't depend on whether the agent has read the rules: the hook
fires on every commit, and CI runs on every push and pull request.

These checks are intentionally small. If you already use `husky`, `pre-commit`,
`lefthook`, `commitlint`, `release-please` or `changesets`, keep them where they
fit. `strict-git-repo` acts as the initializer and policy layer, not a replacement
for every specialized tool.

## Agent skill

Install the skill from a release tag:

```bash
npx skills add carleft/strict-git-repo@v0.3.0 -s strict-git-repo
```

The skill ships inside the npm package too:

```bash
npm install -D strict-git-repo
npx skills sync -y
```

Then ask an agent to configure a project with strict versioning. The skill runs
the same scaffolder and reads `GIT_RULES.md` before making changes.

## Development

```bash
npm test
npm link
```

The repository's own hooks and CI enforce the same rules the tool generates.
`npm test` runs the full suite in temporary directories.

README media is stored in [`docs/assets`](https://github.com/carleft/strict-git-repo/tree/main/docs/assets).

## Documentation

- [GIT_RULES.md](https://github.com/carleft/strict-git-repo/blob/main/GIT_RULES.md) — the policy generated into projects
- [SKILL.md](https://github.com/carleft/strict-git-repo/blob/main/skills/strict-git-repo/SKILL.md) — agent-facing usage
- [CHANGELOG.md](https://github.com/carleft/strict-git-repo/blob/main/CHANGELOG.md) — release history
- [Releases](https://github.com/carleft/strict-git-repo/releases)
- [Issues](https://github.com/carleft/strict-git-repo/issues)

## Requirements

Node 18+ and Git. `gh` is optional and used for GitHub release creation.

## License

MIT
