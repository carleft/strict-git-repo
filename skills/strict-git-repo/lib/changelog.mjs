import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const TAG_PATTERN = "v[0-9]*.[0-9]*.[0-9]*";
const RELEASE_SUBJECT = /^chore\(release\):/;
const CONVENTIONAL_SUBJECT =
  /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(?:\(([^)]+)\))?(!)?: (.+)$/;

function git(cwd, args, { allowFail = false } = {}) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.error) throw new Error(`git ${args.join(" ")}: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`git ${args.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function normalizeVersion(version) {
  return String(version ?? "").trim().replace(/^v/i, "");
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function formatEntry(commit) {
  const summary = commit.summary ?? commit.subject ?? "";
  const shortSha =
    commit.shortSha ?? (typeof commit.hash === "string" ? commit.hash.slice(0, 7) : "");
  const prefix = commit.scope ? `**${commit.scope}**: ` : "";
  const suffix = shortSha ? ` (\`${shortSha}\`)` : "";
  return `- ${prefix}${summary}${suffix}`;
}

function hasVersionHeading(content, version) {
  const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^##\\s+(?:v${escaped}|\\[v?${escaped}\\])(?:\\s|$)`, "m").test(content);
}

export function collectReleaseCommits(cwd = process.cwd()) {
  const describe = git(
    cwd,
    ["describe", "--tags", "--abbrev=0", "--match", TAG_PATTERN],
    { allowFail: true },
  );
  const lastTag = describe.status === 0 ? describe.stdout.trim() : "";
  const range = lastTag ? `${lastTag}..HEAD` : "HEAD";
  const log = git(cwd, ["log", "--no-merges", "--format=%H%x1f%h%x1f%s%x1f%b%x1e", range], {
    allowFail: true,
  });
  if (log.status !== 0) return [];

  const commits = [];
  for (const record of log.stdout.split("\x1e")) {
    if (!record.trim()) continue;
    const [hash, shortSha, subject, body = ""] = record.replace(/^\r?\n/, "").split("\x1f");
    if (!hash || !subject || RELEASE_SUBJECT.test(subject)) continue;
    const match = subject.match(CONVENTIONAL_SUBJECT);
    const bodyBreaking = /^BREAKING[ -]CHANGE:/m.test(body);
    commits.push({
      hash,
      shortSha,
      subject,
      type: match?.[1] ?? null,
      scope: match?.[2] ?? null,
      breaking: Boolean(match?.[3]) || bodyBreaking,
      summary: match?.[4] ?? subject,
      parsed: Boolean(match),
    });
  }
  return commits;
}

export function renderChangelogSection({ version, date = today(), commits = [] } = {}) {
  const cleanVersion = normalizeVersion(version);
  if (!cleanVersion) throw new Error("changelog version is required");

  const groups = { breaking: [], features: [], fixes: [], other: [] };
  for (const commit of Array.isArray(commits) ? commits : []) {
    if (commit.breaking) groups.breaking.push(commit);
    else if (commit.type === "feat") groups.features.push(commit);
    else if (commit.type === "fix") groups.fixes.push(commit);
    else groups.other.push(commit);
  }

  const lines = [`## v${cleanVersion} (${date})`, ""];
  const sections = [
    ["Breaking Changes", groups.breaking],
    ["Features", groups.features],
    ["Fixes", groups.fixes],
    ["Other", groups.other],
  ];
  let rendered = 0;
  for (const [title, items] of sections) {
    if (items.length === 0) continue;
    lines.push(`### ${title}`, "", ...items.map(formatEntry), "");
    rendered += items.length;
  }
  if (rendered === 0) lines.push("- Maintenance release", "");
  return lines.join("\n");
}

export function hasChangelogVersion(cwd = process.cwd(), version) {
  const cleanVersion = normalizeVersion(version);
  const file = path.join(cwd, "CHANGELOG.md");
  if (!cleanVersion || !existsSync(file)) return false;
  return hasVersionHeading(readFileSync(file, "utf8"), cleanVersion);
}

export function updateChangelog(cwd = process.cwd(), { version, date } = {}) {
  const commits = collectReleaseCommits(cwd);
  const section = renderChangelogSection({ version, date, commits });
  const cleanVersion = normalizeVersion(version);
  const file = path.join(cwd, "CHANGELOG.md");

  let content;
  if (!existsSync(file)) {
    content = `# Changelog\n\n${section}`;
  } else {
    const existing = readFileSync(file, "utf8");
    if (hasVersionHeading(existing, cleanVersion)) {
      throw new Error(`CHANGELOG.md already contains a section for v${cleanVersion}`);
    }
    const eol = existing.includes("\r\n") ? "\r\n" : "\n";
    const normalized = section.replace(/\n/g, eol);
    const hasHeading = /^#\s+Changelog\s*$/im.test(existing);
    const firstSection = existing.search(/^##\s+/m);

    if (hasHeading && firstSection !== -1) {
      const before = existing.slice(0, firstSection).replace(/\s+$/, "");
      content = `${before}${eol}${eol}${normalized}${eol}${existing.slice(firstSection)}`;
    } else if (hasHeading) {
      content = `${existing.replace(/\s+$/, "")}${eol}${eol}${normalized}`;
    } else {
      content = `${normalized}${eol}${existing.replace(/^\s+/, "")}`;
    }
  }

  if (!content.endsWith("\n")) content += "\n";
  writeFileSync(file, content);
  return { path: "CHANGELOG.md", section, commitCount: commits.length };
}
