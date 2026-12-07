import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const GUARD_TEMPLATE_ID = "strict-git-repo/guard-v1";
export const CODEOWNERS_NOTE = "# Managed by strict-git-repo. Keep these entries; doctor verifies them.";

export function renderGuardWorkflow() {
  const checks = readFileSync(path.join(here, "guard-checks.mjs"), "utf8").trimEnd();
  const indented = checks
    .split("\n")
    .map((line) => (line.length > 0 ? `          ${line}` : ""))
    .join("\n");

  return `# strict-git-repo:template ${GUARD_TEMPLATE_ID}
# strict-git-repo:rule conventional-commits
# strict-git-repo:rule version-release-only
# strict-git-repo:rule tag-release-ancestor
# strict-git-repo:rule guard-integrity
name: guard

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]
  push:
    branches: ["**"]
    tags: ["v*"]

permissions:
  contents: read

jobs:
  guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Check guard policy
        env:
          EVENT: \${{ github.event_name }}
          REF_TYPE: \${{ github.ref_type }}
          BASE_SHA: \${{ github.event.pull_request.base.sha }}
          HEAD_SHA: \${{ github.sha }}
          BEFORE_SHA: \${{ github.event.before }}
          PR_TITLE: \${{ github.event.pull_request.title }}
          TAG: \${{ github.ref_name }}
          MAIN_BRANCH: \${{ github.event.repository.default_branch }}
          STRICT_GIT_REPO_GUARD_RUN: "1"
        run: |
          node --input-type=module <<'STRICT_GIT_REPO_GUARD'
${indented}
          STRICT_GIT_REPO_GUARD
`;
}

export function renderCodeowners(owner) {
  return `${CODEOWNERS_NOTE}
# strict-git-repo:begin
/.github/workflows/guard.yml ${owner}
/.github/CODEOWNERS ${owner}
/AGENTS.md ${owner}
# strict-git-repo:end
`;
}

export function renderAgentsBlock() {
  return `<!-- strict-git-repo:begin -->
## Git guardrails

This repository uses server-side Git guardrails. It does not install local hooks.

- Use Conventional Commits: \`<type>(<scope>): <summary>\`.
- Do not edit version fields by hand (\`VERSION\`, \`package.json\`, \`package-lock.json\`, \`pyproject.toml\`, \`Cargo.toml\`). Only \`chore(release): vX.Y.Z\` commits may change them.
- Do not create or move tags. A tag must point at a \`chore(release): vX.Y.Z\` commit reachable from the main branch.
- Do not weaken \`.github/workflows/guard.yml\` or \`.github/CODEOWNERS\`; both require CODEOWNERS review.
- Before opening a pull request, run \`npx strict-git-repo check --base origin/main\`.
- Releases are a maintainer action: \`npx strict-git-repo release patch|minor|major\`.
- Enforcement depends on branch protection. Check it with \`npx strict-git-repo doctor\`.
<!-- strict-git-repo:end -->
`;
}
