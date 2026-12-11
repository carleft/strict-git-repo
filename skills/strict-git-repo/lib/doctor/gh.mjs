// Runs gh and classifies every answer the same way.
import { spawnSync } from "node:child_process";

function ghPath() {
  return process.env.STRICT_GIT_REPO_GH || "gh";
}

export function gh(args, { input } = {}) {
  return spawnSync(ghPath(), args, {
    encoding: "utf8",
    input,
    env: process.env,
    timeout: 20000,
  });
}

export function ghAvailable() {
  const result = gh(["--version"]);
  return !result.error && result.status === 0;
}

// ok, not-found, forbidden, unauthorized, rate-limited, or error.
// "not-found" is not proof that a resource is missing: GitHub also answers
// 404 when the token cannot see it.
export function classify(result) {
  if (result.error) {
    const message = result.error.code === "ETIMEDOUT" ? "gh timed out" : `gh did not run: ${result.error.message}`;
    return { kind: "error", http: null, message };
  }
  if (result.status === 0) return { kind: "ok", http: null, message: "" };
  const text = `${result.stderr || ""}\n${result.stdout || ""}`;
  const match = text.match(/\(HTTP (\d{3})\)/);
  const http = match ? Number(match[1]) : null;
  const first = text.trim().split("\n")[0].replace(/^gh: /, "").replace(/\s*\(HTTP \d{3}\)\s*$/, "").trim();
  const message = first || `gh exited with ${result.status ?? result.signal}`;
  let kind = "error";
  if (http === 404 || /HTTP 404\b/.test(text)) kind = "not-found";
  else if (http === 401) kind = "unauthorized";
  else if (http === 429 || (http === 403 && /rate limit/i.test(text))) kind = "rate-limited";
  else if (http === 403) kind = "forbidden";
  return { kind, http, message };
}

export function describe(answer) {
  const label = answer.http ? `HTTP ${answer.http} ${answer.kind}` : answer.kind;
  return answer.message ? `${label}: ${answer.message}` : label;
}

function api(args) {
  const result = gh(args);
  const answer = classify(result);
  if (answer.kind !== "ok") return answer;
  const body = (result.stdout || "").trim();
  if (!body) return { ...answer, data: null, empty: true };
  try {
    return { ...answer, data: JSON.parse(body), empty: false };
  } catch {
    return { kind: "error", http: null, message: "response is not JSON" };
  }
}

export function apiJson(args) {
  const answer = api(args);
  if (answer.kind === "ok" && !answer.empty) return { ok: true, data: answer.data };
  return {
    ok: false,
    kind: answer.kind,
    message: answer.kind === "ok" ? "response is empty" : describe(answer),
  };
}
