# AGENTS.md

Rules for AI coding agents in this repository.

## Project rules

- The CLI lives in `skills/strict-git-repo/`; keep it dependency-free and Node 18 compatible.
- Version adapters are limited to `json`, `toml`, and `plain`.
- Tests run in temporary repositories with `npm test`.

<!-- strict-git-repo:begin -->
## Git guardrails

This repository uses server-side Git guardrails. It does not install local hooks.

- Use Conventional Commits: `<type>(<scope>): <summary>`.
- Do not edit version fields by hand (`VERSION`, `package.json`, `package-lock.json`, `pyproject.toml`, `Cargo.toml`). Only `chore(release): vX.Y.Z` commits may change them.
- Do not create or move tags. A tag must point at a `chore(release): vX.Y.Z` commit reachable from the main branch.
- Do not weaken `.github/workflows/guard.yml` or `.github/CODEOWNERS`; both require CODEOWNERS review.
- Before opening a pull request, run `npx strict-git-repo check --base origin/main`.
- Releases are a maintainer action: `npx strict-git-repo release patch|minor|major`.
- Enforcement depends on branch protection. Check it with `npx strict-git-repo doctor`.
<!-- strict-git-repo:end -->
