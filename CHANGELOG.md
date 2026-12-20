# Changelog

<!-- releases -->

## v0.5.2 (2026-12-20)

### Other

- **license**: adopt MITNC-1.0 (`94fc73f`)

## v0.5.1 (2026-12-18)

### Fixes

- **ci**: run tests with node auto-discovery on Node 24 (`e47977f`)

## v0.5.0 (2026-12-18)

### Features

- add Codex/Cursor hook adapters and sensitive file guardrail (`d5ae314`)

### Fixes

- **check**: diff sensitive files against first parent only on merge commits (`d5a9d44`)

### Other

- sync README with multi-agent guard and sensitive file rules (#10) (`b21af0c`)
- migrate test suite from run.sh to node:test (`ce86b20`)

## v0.4.6 (2026-12-17)

### Fixes

- **guard**: pin the CI workflow fallback CLI version (`e3ed57f`)
- **guard**: harden hooks, release rollback, and guard bypass checks (`0ad4d02`)

### Other

- **release**: create GitHub Release on tag push (`4ae2863`)

## v0.4.5 (2026-12-17)

### Features

- **init**: create initial commit for empty repositories (`8673445`)

## v0.4.4 (2026-12-16)

### Fixes

- **guard**: allow initial version file introduction (`240a1c3`)

## v0.4.3 (2026-12-16)

### Features

- **init**: initialize git repository when target is not a repo (`71852ae`)

### Fixes

- **init**: use locale-independent git init and drive execution from plan (`382d4d2`)

## v0.4.2 (2026-12-11)

### Features

- **init**: use explicit --claude-hooks and --github-ci flags (`24b3737`)
- **init**: make .claude hook opt-in via --agent claude (`9d4eba2`)

### Other

- **init**: remove legacy --agent and --ci flags (`4ef3c10`)
- update --agent claude opt-in docs and remove unused .claude files (`ed6f861`)
- **init**: cover default --agent none and optional agent tool guard (`7d20913`)

## v0.4.1 (2026-12-11)

### Features

- **doctor**: add --since baseline and downgrade older pre-release issues (`e5810e9`)

### Other

- document doctor --since baseline flag (`d5e337b`)
- **doctor**: cover --since baseline and legacy history handling (`b23acca`)

## v0.4.0 (2026-12-11)

### Breaking Changes

- replace local hooks with server-side guard (`8f30240`)

### Features

- **release**: generate CHANGELOG.md sections from Conventional Commits (`14134ed`)
- **workflow**: add solo Git hooks, agent PreToolUse guard, and init scaffold (`b28f032`)
- **doctor**: add read-only history, local, and remote repo audit (`f2fe890`)

### Other

- simplify skill install command and make README wording natural (`510b5de`)
- polish English and Chinese READMEs with readme-polish standards (`49db573`)
- update READMEs, assets, CI, and self-host solo workflow guardrails (`f4bdb79`)
- cover solo workflow hooks, agent guard, doctor, and changelog release (`626d287`)

## Unreleased

### ⚠ BREAKING CHANGES

- Local hooks, `scripts/`, `GIT_RULES.md`, `.version-sync.json`, and `.strict-git-repo.conf` are removed. Enforcement now lives in `.github/workflows/guard.yml` plus branch protection; a fresh clone installs nothing locally.
- `init` writes only `.github/workflows/guard.yml`, `.github/CODEOWNERS`, and a managed block in `AGENTS.md`. It no longer creates `VERSION`, `CHANGELOG.md`, `.gitignore`, `.gitattributes`, or release scripts.
- Version adapters are limited to `json`, `toml`, and `plain`. YAML, XML, INI, Gradle, marker-line, and README-pin adapters are removed.
- The CLI now has `init`, `check`, `release`, `doctor`, and `migrate`; workflow presets and `--workflow`, `--merge-strategy`, and `--version` are gone.

### Migration

1. Run `strict-git-repo migrate --dry-run` and review the files it will remove.
2. Run `strict-git-repo migrate`. It removes the old generated hooks and scripts, then writes the three managed files without overwriting user content.
3. Run `strict-git-repo doctor`. If branch protection is off, use the printed checklist or let `init` configure it with `gh` admin access.
4. Commit the three files with a Conventional Commit and push through a pull request. The guard is advisory until branch protection requires the `guard` check.

## v0.3.0 - 2026-12-06

### Features

* support existing repositories and version sync (c3c1870)


## v0.2.3 - 2026-12-03

Drop CLI flags, sync the skill version from the release script

## v0.2.2 - 2026-12-03

Fix install examples in the READMEs

## v0.2.1 - 2026-12-03

Add npm install paths and a tag-triggered npm publish workflow

## v0.2.0 - 2026-12-03

Enforce release-only version changes in CI, support releases on a protected main, and add a test suite.

## v0.1.1 - 2026-12-02

Node version sync and direct main pushes
