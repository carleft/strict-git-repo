# Changelog

<!-- releases -->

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
