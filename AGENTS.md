# AGENTS.md

Rules for AI coding agents in this repository.

## Project rules

- The CLI lives in `skills/strict-git-repo/`; keep it dependency-free and Node 18 compatible.
- Version adapters are limited to `json`, `toml`, and `plain`.
- Tests run in temporary repositories with `npm test`.

<!-- strict-git-repo:begin -->
## Git workflow

- Never commit directly on `main`; create a short-lived branch (`git switch -c feat/<short-name>`).
- Use Conventional Commits: `<type>(<scope>): <summary>`.
- Do not edit version fields by hand (`VERSION`, `package.json`, `package-lock.json`, `pyproject.toml`, `Cargo.toml`) or create/move `v*` tags.
- Do not bypass hooks (`--no-verify`, `HUSKY=0`, `core.hooksPath`).
- Run `npx strict-git-repo doctor` to audit repo hygiene; releases are a maintainer action via `npx strict-git-repo release patch|minor|major`.
<!-- strict-git-repo:end -->
