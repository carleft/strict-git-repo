<h1 align="center">strict-git-repo</h1>

<p align="center"><strong>Server-side Git guardrails and a doctor for coding agents.</strong></p>

<p align="center">
  <a href="https://www.npmjs.com/package/strict-git-repo"><img alt="npm version" src="https://img.shields.io/npm/v/strict-git-repo?color=0891b2&label=npm"></a>
  <a href="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml"><img alt="guard" src="https://github.com/carleft/strict-git-repo/actions/workflows/guard.yml/badge.svg"></a>
  <a href="https://github.com/carleft/strict-git-repo/blob/main/LICENSE"><img alt="license" src="https://img.shields.io/github/license/carleft/strict-git-repo"></a>
</p>

<p align="center">
  <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/carleft/strict-git-repo/main/docs/assets/guard-flow.svg" alt="init writes guard.yml, CODEOWNERS, and an AGENTS.md block; GitHub runs the guard; branch protection blocks the merge" width="960">
</p>

`strict-git-repo` writes three files into a repository, runs the checks in GitHub
Actions, and tells you whether the result is actually enforced. It does not
install local hooks.

## What it blocks

| Agent behavior | Where it is caught | Adversarial test |
| --- | --- | --- |
| Edits a version field in `VERSION`, `package.json`, `package-lock.json`, `pyproject.toml`, or `Cargo.toml` outside `chore(release): vX.Y.Z` | `guard.yml` and `strict-git-repo check` | `check rejects a hand-edited version`, `check rejects a non-release VERSION change` |
| Creates a tag that does not point at a release commit reachable from main | `guard.yml` and `strict-git-repo check --tag` | `check rejects a tag on a non-release commit`, `check rejects a tag that does not match version fields` |
| Weakens `guard.yml`, `CODEOWNERS`, or the `AGENTS.md` block | `strict-git-repo check`, `doctor`, and CODEOWNERS review | `check rejects guard.yml drift`, `check rejects CODEOWNERS drift`, `check rejects AGENTS.md block drift` |
| Opens a PR with a non-Conventional title, or commits a non-Conventional subject | `guard.yml` and `strict-git-repo check` | `check rejects a non-Conventional commit`, `check rejects a non-Conventional PR title` |
| Merges any of the above without review | GitHub branch protection requiring the `guard` check and CODEOWNERS | `doctor reports NOT-ENFORCED without branch protection` |

Each guard rule has a mutation check: the test disables that one rule in the
checker and asserts the case flips from red to green. If the rule is not
load-bearing, `npm test` fails.

## Quick start

```bash
npx strict-git-repo init
```

`init` detects the main branch and GitHub owner, writes exactly three files, and
then runs `doctor`:

```text
.github/workflows/guard.yml
.github/CODEOWNERS
AGENTS.md                  # one marked block; existing content is preserved
```

It does not create `VERSION`, `CHANGELOG.md`, `scripts/`, `.githooks/`, or
`GIT_RULES.md`, and it does not overwrite an existing `guard.yml` unless you
pass `--force`.

Set the CODEOWNERS owner explicitly when the remote owner is not the right
reviewer:

```bash
npx strict-git-repo init --owner @acme/maintainers
```

| Option | Effect |
| --- | --- |
| `--owner <@handle>` | Set the CODEOWNERS reviewer instead of using the remote owner. |
| `--branch <name>` | Select and protect this branch instead of the detected main branch. |
| `--quick`, `--yes` | Use detected defaults without prompts. |
| `--protect` | Configure branch protection without asking; still requires `gh` admin access. |
| `--dry-run` | Show the three files without writing. |
| `--force` | Replace a differing `guard.yml`. |

If `gh` is installed and you have admin access, `init` asks before changing
branch protection. In a non-interactive run it never writes to GitHub unless
you pass `--protect`.

## Doctor

`doctor` is read-only. It reports `ENFORCED`, `NOT-ENFORCED`, or `UNKNOWN` for
branch protection, CODEOWNERS coverage, and the live guard workflow. It exits
non-zero when anything is `NOT-ENFORCED`.

```text
$ npx strict-git-repo doctor
strict-git-repo doctor
repo              carleft/strict-git-repo (main)
branch protection NOT-ENFORCED  branch protection is off
CODEOWNERS        ENFORCED      guard.yml, CODEOWNERS, AGENTS.md
guard workflow    NOT-ENFORCED  remote guard.yml differs from this checkout
```

## Check, release, migrate

```bash
npx strict-git-repo check --base origin/main
npx strict-git-repo check --pr-title "feat: add billing"
npx strict-git-repo check --tag v1.2.3

npx strict-git-repo release patch        # local commit + annotated tag; never pushes
npx strict-git-repo migrate --dry-run    # remove the old scaffold, write the three files
```

`release` updates only the version fields it knows: `VERSION` (including
`skills/*/VERSION` when present), `package.json`, `package-lock.json`,
`[project]` in `pyproject.toml`, and `[package]` in `Cargo.toml`. It refuses a
dirty tree or detached HEAD, requires the new version to increase, and leaves
pushing to you.

## Manual branch protection

When `gh` is missing or lacks permission, `init` prints this checklist and marks
the repository **NOT ENFORCED**:

1. Settings → Branches → Add a branch protection rule for the main branch.
2. Require a pull request before merging.
3. Require 1 approval and enable **Require review from Code Owners**.
4. Require the status check named `guard` and require branches to be up to date.
5. Disallow force pushes and deletions.
6. Include administrators.

## Known limitations

- Without branch protection, the guard is advisory. `doctor` reports
  `NOT-ENFORCED` instead of pretending otherwise.
- CODEOWNERS review needs a second reviewer; a solo maintainer cannot approve
  their own PR.
- There are no local hooks. `--no-verify` has nothing to bypass, but nothing is
  rejected before the push either.
- Version adapters are limited to `json`, `toml`, and `plain`. YAML, XML, INI,
  Gradle, marker lines, and README pins are not updated.
- TOML support targets `[project]` in `pyproject.toml` and `[package]` in
  `Cargo.toml`; other TOML layouts are not tracked.
- The guard runs on GitHub Actions. Other Git hosts need an equivalent CI job
  and their own branch protection.
- `guard.yml` is pinned to the CLI release that wrote it; after upgrading, run
  `npx strict-git-repo init --force` to refresh it.
- Requires Node 18+ and Git. `gh` is optional and used only for setup and doctor.

## License

MIT
