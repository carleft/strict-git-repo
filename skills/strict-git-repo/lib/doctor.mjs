import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { guardFileFailures } from "./guard-checks.mjs";
import { renderGuardWorkflow } from "./guard-template.mjs";

const STATUS = {
  ENFORCED: "ENFORCED",
  NOT: "NOT-ENFORCED",
  UNKNOWN: "UNKNOWN",
};

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function ghPath() {
  return process.env.STRICT_GIT_REPO_GH || "gh";
}

function gh(args, { input } = {}) {
  return spawnSync(ghPath(), args, {
    encoding: "utf8",
    input,
    env: process.env,
  });
}

function ghAvailable() {
  const result = gh(["--version"]);
  return !result.error && result.status === 0;
}

export function repoSlug(cwd) {
  const remote = git(cwd, ["remote", "get-url", "origin"], { allowFail: true });
  if (remote.status !== 0) return null;
  const url = remote.stdout.trim().replace(/\/+$/, "");
  const match = url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  return match ? `${match[1]}/${match[2]}` : null;
}

export function mainBranch(cwd) {
  const remote = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { allowFail: true });
  if (remote.status === 0) return remote.stdout.trim().replace(/^origin\//, "");
  for (const branch of ["main", "master"]) {
    if (git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], { allowFail: true }).status === 0) {
      return branch;
    }
  }
  const current = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], { allowFail: true });
  return current.status === 0 ? current.stdout.trim() : "main";
}

function row(status, detail = "") {
  return { status, detail };
}

function remoteContents(slug, branch, file) {
  const result = gh(["api", `repos/${slug}/contents/${file}?ref=${encodeURIComponent(branch)}`]);
  if (result.status !== 0) {
    const message = `${result.stderr || ""}\n${result.stdout || ""}`;
    return { ok: false, notFound: /404|Not Found/i.test(message) };
  }
  try {
    const encoded = JSON.parse(result.stdout).content?.replace(/\s/g, "") ?? "";
    return { ok: true, content: Buffer.from(encoded, "base64").toString("utf8") };
  } catch {
    return { ok: false, notFound: false };
  }
}

function branchProtection(cwd, slug, branch, hasGh) {
  if (!slug) return row(STATUS.UNKNOWN, "no GitHub origin remote");
  if (!hasGh) return row(STATUS.UNKNOWN, "gh is not installed");
  const result = gh(["api", `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`]);
  if (result.status !== 0) {
    const message = `${result.stderr || ""}\n${result.stdout || ""}`;
    if (/Branch not protected|404/i.test(message)) return row(STATUS.NOT, "branch protection is off");
    return row(STATUS.UNKNOWN, "cannot read branch protection (needs admin access)");
  }
  let protection;
  try {
    protection = JSON.parse(result.stdout);
  } catch {
    return row(STATUS.UNKNOWN, "branch protection response is not JSON");
  }
  const reasons = [];
  const reviews = protection.required_pull_request_reviews;
  if (!reviews) {
    reasons.push("pull requests are not required");
  } else {
    if (reviews.require_code_owner_reviews !== true) reasons.push("CODEOWNERS review is not required");
    if ((reviews.required_approving_review_count ?? 0) < 1) reasons.push("no approving review is required");
  }
  const checks = protection.required_status_checks;
  if (!checks) {
    reasons.push("required status checks are off");
  } else {
    const contexts = checks.contexts ?? (checks.checks ?? []).map((check) => check.context);
    if (!contexts.includes("guard")) reasons.push('the "guard" check is not required');
    if (checks.strict !== true) reasons.push("branches do not have to be up to date");
  }
  if (protection.allow_force_pushes?.enabled !== false) reasons.push("force pushes are allowed");
  if (protection.allow_deletions?.enabled !== false) reasons.push("branch deletion is allowed");
  if (protection.enforce_admins?.enabled !== true) reasons.push("administrators can bypass the rule");
  return reasons.length === 0
    ? row(STATUS.ENFORCED, "PR, CODEOWNERS, guard, no force push")
    : row(STATUS.NOT, reasons.join("; "));
}

function guardWorkflow(cwd, slug, branch, hasGh) {
  const guard = path.join(cwd, ".github/workflows/guard.yml");
  const local = guardFileFailures({ cwd, canonicalGuard: renderGuardWorkflow() });
  if (!existsSync(guard)) {
    return row(STATUS.NOT, "guard.yml is missing");
  }
  if (local.length > 0) {
    return row(STATUS.NOT, local.map((failure) => failure.message).join("; "));
  }
  if (!slug) return row(STATUS.UNKNOWN, "local files are valid; no GitHub remote");
  if (!hasGh) return row(STATUS.UNKNOWN, "local files are valid; gh is not installed");
  const remoteFile = remoteContents(slug, branch, ".github/workflows/guard.yml");
  if (!remoteFile.ok) {
    if (remoteFile.notFound) return row(STATUS.NOT, "guard.yml is not on the main branch");
    return row(STATUS.UNKNOWN, "cannot read the remote guard.yml");
  }
  if (remoteFile.content !== renderGuardWorkflow()) {
    return row(STATUS.NOT, "remote guard.yml differs from this checkout");
  }
  const workflow = gh(["api", `repos/${slug}/actions/workflows/guard.yml`]);
  if (workflow.status !== 0) {
    const message = `${workflow.stderr || ""}\n${workflow.stdout || ""}`;
    if (/404/i.test(message)) return row(STATUS.NOT, "GitHub does not know this workflow");
    return row(STATUS.UNKNOWN, "cannot read the workflow state");
  }
  let state;
  try {
    state = JSON.parse(workflow.stdout).state;
  } catch {
    return row(STATUS.UNKNOWN, "workflow response is not JSON");
  }
  if (state !== "active") return row(STATUS.NOT, `workflow state is ${state}`);
  const runs = gh(["api", `repos/${slug}/actions/workflows/guard.yml/runs?per_page=1`]);
  if (runs.status !== 0) return row(STATUS.UNKNOWN, "workflow is active; cannot read recent runs");
  let run;
  try {
    run = JSON.parse(runs.stdout).workflow_runs?.[0];
  } catch {
    return row(STATUS.UNKNOWN, "workflow is active; run response is not JSON");
  }
  if (!run) return row(STATUS.UNKNOWN, "workflow is active but has no runs yet");
  if (run.conclusion === "success") return row(STATUS.ENFORCED, "active; latest run succeeded");
  if (run.conclusion === "failure" || run.conclusion === "timed_out") {
    return row(STATUS.NOT, `active; latest run ${run.conclusion}`);
  }
  return row(STATUS.UNKNOWN, `active; latest run ${run.conclusion ?? run.status}`);
}

function localCodeowners(cwd) {
  for (const candidate of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    const file = path.join(cwd, candidate);
    if (existsSync(file)) return { path: candidate, content: readFileSync(file, "utf8") };
  }
  return null;
}

function codeowners(cwd, slug, branch, hasGh) {
  const failures = guardFileFailures({ cwd, canonicalGuard: renderGuardWorkflow() })
    .filter((failure) => /CODEOWNERS/.test(failure.message));
  if (failures.length > 0) return row(STATUS.NOT, failures.map((failure) => failure.message).join("; "));
  const local = localCodeowners(cwd);
  if (!local) return row(STATUS.NOT, "CODEOWNERS is missing");
  if (!slug) return row(STATUS.UNKNOWN, "local coverage is valid; no GitHub remote");
  if (!hasGh) return row(STATUS.UNKNOWN, "local coverage is valid; gh is not installed");
  const remote = remoteContents(slug, branch, local.path);
  if (!remote.ok) {
    if (remote.notFound) return row(STATUS.NOT, `CODEOWNERS is not on the ${branch} branch`);
    return row(STATUS.UNKNOWN, "cannot read the remote CODEOWNERS");
  }
  if (remote.content !== local.content) {
    return row(STATUS.NOT, "remote CODEOWNERS differs from this checkout");
  }
  return row(STATUS.ENFORCED, "guard.yml, CODEOWNERS, AGENTS.md");
}

export function runDoctor({ cwd = process.cwd(), json = false, branch: branchOverride = null } = {}) {
  const slug = repoSlug(cwd);
  const branch = branchOverride || mainBranch(cwd);
  const hasGh = ghAvailable();
  const result = {
    repo: slug,
    branch,
    branchProtection: branchProtection(cwd, slug, branch, hasGh),
    codeowners: codeowners(cwd, slug, branch, hasGh),
    guard: guardWorkflow(cwd, slug, branch, hasGh),
  };
  result.exitCode = [result.branchProtection, result.codeowners, result.guard]
    .some((entry) => entry.status === STATUS.NOT) ? 1 : 0;
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`strict-git-repo doctor`);
    console.log(`repo              ${slug ?? "(no GitHub remote)"} (${branch})`);
    console.log(`branch protection ${result.branchProtection.status.padEnd(13)} ${result.branchProtection.detail}`);
    console.log(`CODEOWNERS        ${result.codeowners.status.padEnd(13)} ${result.codeowners.detail}`);
    console.log(`guard workflow    ${result.guard.status.padEnd(13)} ${result.guard.detail}`);
  }
  return result;
}

export function protectionPayload() {
  return {
    required_status_checks: { strict: true, contexts: ["guard"] },
    enforce_admins: true,
    required_pull_request_reviews: {
      dismiss_stale_reviews: true,
      require_code_owner_reviews: true,
      required_approving_review_count: 1,
    },
    restrictions: null,
    required_linear_history: false,
    allow_force_pushes: false,
    allow_deletions: false,
    required_conversation_resolution: true,
  };
}

export function configureBranchProtection(slug, branch) {
  if (!slug) return { ok: false, message: "no GitHub origin remote" };
  const result = gh(
    ["api", "-X", "PUT", `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`, "--input", "-"],
    { input: JSON.stringify(protectionPayload()) },
  );
  if (result.status === 0) return { ok: true };
  return { ok: false, message: (result.stderr || result.stdout || "gh api failed").trim() };
}

export function manualChecklist(slug, branch) {
  const target = slug ? `${slug} (${branch})` : `the repository (${branch})`;
  return [
    `Branch protection is NOT ENFORCED for ${target}.`,
    "Until it is configured, this guard only reports problems; it cannot block a merge.",
    "Manual checklist:",
    `1. Settings → Branches → Add a branch protection rule for ${branch}.`,
    "2. Require a pull request before merging.",
    "3. Require 1 approval and enable Require review from Code Owners.",
    '4. Require the status check named "guard" and require branches to be up to date.',
    "5. Disallow force pushes and deletions.",
    "6. Include administrators.",
  ];
}
