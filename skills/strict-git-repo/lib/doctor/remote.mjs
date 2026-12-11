import { apiJson, ghAvailable } from "./gh.mjs";

function check(status, detail) {
  return {
    id: "branchProtection",
    label: "branch protection",
    status,
    detail,
  };
}

function isFreePlan(message = "") {
  return /upgrade to github pro/i.test(message) || /github free/i.test(message);
}

function isAuth(result) {
  return result.kind === "unauthorized"
    || /auth login|not logged into any github/i.test(result.message || "");
}

function forceBlocked(value) {
  if (value === false) return true;
  return Boolean(value && value.enabled === false);
}

function readProtection(slug, branch) {
  const result = apiJson(["api", `repos/${slug}/branches/${encodeURIComponent(branch)}/protection`]);
  if (result.ok) {
    if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
      return { state: "error", detail: "branch protection response is not an object" };
    }
    return { state: "on", data: result.data };
  }
  if (result.kind === "not-found" && /branch not protected/i.test(result.message || "")) {
    return { state: "off", detail: result.message, kind: result.kind };
  }
  return { state: "error", detail: result.message, kind: result.kind };
}

function readRules(slug, branch) {
  const result = apiJson(["api", `repos/${slug}/rules/branches/${encodeURIComponent(branch)}`]);
  if (result.ok) {
    if (!Array.isArray(result.data)) return { state: "error", detail: "rules response is not a list" };
    return { state: "on", rules: result.data };
  }
  return { state: "error", detail: result.message, kind: result.kind, rules: [] };
}

function signalsOf(protection, rules) {
  const types = new Set();
  for (const rule of rules.rules || []) {
    if (typeof rule?.type === "string") types.add(rule.type);
  }
  const classic = protection.data;
  return {
    pr: Boolean(classic?.required_pull_request_reviews) || types.has("pull_request"),
    force: forceBlocked(classic?.allow_force_pushes) || types.has("non_fast_forward"),
  };
}

function describeProtection(signals) {
  const parts = [];
  if (signals.pr) parts.push("pull requests required");
  if (signals.force) parts.push("force pushes blocked");
  return parts.join(" and ");
}

export function auditRemote({ slug = null, branch = "main", offline = false } = {}) {
  try {
    if (offline) return { checks: [check("SKIP", "offline mode")] };
    if (!slug) return { checks: [check("SKIP", "no GitHub remote configured")] };
    if (!ghAvailable()) return { checks: [check("SKIP", "gh CLI not installed")] };

    const repo = apiJson(["api", `repos/${slug}`]);
    if (!repo.ok) {
      if (isAuth(repo)) return { checks: [check("SKIP", "gh is not authenticated")] };
      if (repo.kind === "rate-limited") return { checks: [check("INFO", "GitHub rate limit; try again later")] };
      if (repo.kind === "not-found") return { checks: [check("SKIP", "GitHub repository not found")] };
      return { checks: [check("INFO", `cannot read GitHub repository (${repo.message})`)] };
    }

    const isPrivate = repo.data?.private === true;
    const protection = readProtection(slug, branch);
    const rules = readRules(slug, branch);
    if (isPrivate && (isFreePlan(protection.detail) || isFreePlan(rules.detail))) {
      return { checks: [check("INFO", "private repo on GitHub Free; rely on local & agent guardrails")] };
    }

    const signals = signalsOf(protection, rules);
    if (signals.pr || signals.force) {
      return { checks: [check("PASS", describeProtection(signals))] };
    }

    const rulesKnown = rules.state === "on";
    const classicOff = protection.state === "off";
    const classicWeak = protection.state === "on";
    if (classicWeak) {
      return { checks: [check("WARN", `${branch} does not require pull requests or block force pushes`)] };
    }
    if (classicOff && rulesKnown) {
      return { checks: [check("WARN", `${branch} is not protected; force pushes are allowed`)] };
    }
    if (protection.kind === "rate-limited" || rules.kind === "rate-limited") {
      return { checks: [check("INFO", "GitHub rate limit; try again later")] };
    }
    if (isAuth(protection) || isAuth(rules)) return { checks: [check("SKIP", "gh is not authenticated")] };
    const detail = protection.detail || rules.detail || "cannot read branch protection";
    return { checks: [check("INFO", `cannot confirm branch protection (${detail})`)] };
  } catch (error) {
    return { checks: [check("INFO", error.message || "cannot read GitHub")] };
  }
}
