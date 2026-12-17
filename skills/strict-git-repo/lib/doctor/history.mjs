import { readFileSync } from "node:fs";
import path from "node:path";
import { compareVersions } from "../version-files.mjs";
import {
  checkCommitVersionChange,
  checkTag,
  gitAt,
  isConventionalSubject,
  isReleaseSubject,
  readVersion,
  versionRule,
} from "../guard-checks.mjs";

const LABELS = {
  branchWorkflow: "branch workflow",
  commitMessages: "commit messages",
  versionHygiene: "version hygiene",
  releaseTags: "release tags",
};

function git(cwd, args) {
  try {
    return gitAt(cwd, args, { allowFail: true });
  } catch (error) {
    return { status: 1, stdout: "", stderr: error.message };
  }
}

function check(id, status, detail, extra = {}) {
  return { id, label: LABELS[id], status, detail, ...extra };
}

function fallback(detail) {
  return {
    examined: 0,
    hasCommits: false,
    branch: null,
    checks: Object.keys(LABELS).map((id) => check(id, "INFO", detail)),
  };
}

function toplevel(cwd) {
  const result = git(cwd, ["rev-parse", "--show-toplevel"]);
  return result.status === 0 ? result.stdout.trim() : cwd;
}

function defaultBranch(cwd) {
  const remote = git(cwd, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  if (remote.status === 0) return remote.stdout.trim().replace(/^origin\//, "");
  for (const branch of ["main", "master"]) {
    if (git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0) return branch;
  }
  const current = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return current.status === 0 ? current.stdout.trim() : "main";
}

function resolveRev(cwd, branch) {
  if (branch) {
    if (git(cwd, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0) {
      return { rev: branch, name: branch, found: true };
    }
    if (git(cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).status === 0) {
      return { rev: `origin/${branch}`, name: branch, found: true };
    }
  }
  const current = git(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  if (current.status === 0) return { rev: "HEAD", name: current.stdout.trim(), found: false };
  return { rev: "HEAD", name: "HEAD", found: false, detached: true };
}

function loadCommits(cwd, rev, limit) {
  if (limit === 0) return [];
  const result = git(cwd, ["log", "--first-parent", "-n", String(limit), "--format=%H%x1f%s%x1f%P", rev]);
  if (result.status !== 0) return null;
  return result.stdout.split("\n").filter(Boolean).map((line) => {
    const [sha, subject = "", parents = ""] = line.split("\x1f");
    return { sha, subject, parents: parents.split(" ").filter(Boolean) };
  });
}

function quoteSubject(subject) {
  const clean = subject.replace(/\s+/g, " ").trim();
  const shown = clean.length > 48 ? `${clean.slice(0, 45)}...` : clean;
  return `"${shown.replace(/"/g, "'")}"`;
}

function shortList(values, max = 5) {
  const shown = values.slice(0, max).join(", ");
  return values.length > max ? `${shown} and ${values.length - max} more` : shown;
}

function landedDirectly(commit) {
  if (commit.parents.length > 1) return false;
  if (isReleaseSubject(commit.subject)) return false;
  if (/\(#\d+\)\s*$/.test(commit.subject)) return false;
  if (/^Merge\b/.test(commit.subject)) return false;
  return true;
}

function integrated(commit) {
  return commit.parents.length > 1
    || /\(#\d+\)\s*$/.test(commit.subject)
    || /^Merge\b/.test(commit.subject);
}

function branchWorkflow({ commits, total, branch, trunk, dirty, since = null }) {
  if (commits.length === 0) {
    if (since) {
      if (trunk && dirty) return check("branchWorkflow", "WARN", `uncommitted changes on ${branch}`);
      return check("branchWorkflow", "INFO", `no commits since ${since}`);
    }
    return check("branchWorkflow", "INFO", "no commits yet");
  }
  if (!since && total <= 3) {
    return check("branchWorkflow", "PASS", `${total} commit${total === 1 ? "" : "s"} on a new repository`);
  }
  const direct = commits.filter(landedDirectly).length;
  const viaPr = commits.filter(integrated).length;
  let detail;
  if (!trunk) {
    detail = `${commits.length} commits on ${branch}`;
  } else if (direct === 0 && viaPr === commits.length) {
    detail = `${commits.length}/${commits.length} commits arrived through pull requests`;
  } else if (direct === 0) {
    detail = `${viaPr}/${commits.length} commits arrived through pull requests`;
  } else {
    detail = `${direct}/${commits.length} commits landed directly on ${branch}`;
  }
  const majority = trunk && direct * 2 > commits.length;
  if (trunk && dirty) detail += `; uncommitted changes on ${branch}`;
  const warn = majority || (trunk && dirty);
  return check("branchWorkflow", warn ? "WARN" : "PASS", detail);
}

function commitMessages(commits, since = null) {
  if (commits.length === 0 && since) return check("commitMessages", "INFO", `no commits since ${since}`);
  if (commits.length === 0) return check("commitMessages", "INFO", "no commits to check");
  const bad = commits.filter((commit) => !isConventionalSubject(commit.subject, {
    allowMerge: commit.parents.length > 1,
  }));
  const good = commits.length - bad.length;
  const ratio = `${good}/${commits.length} follow Conventional Commits`;
  if (bad.length === 0) return check("commitMessages", "PASS", ratio);
  const examples = bad.slice(0, 3).map((commit) => `${commit.sha.slice(0, 7)} ${quoteSubject(commit.subject)}`).join(", ");
  const detail = `${ratio} (e.g. ${examples})`;
  const status = good * 2 >= commits.length ? "WARN" : "FAIL";
  return check("commitMessages", status, detail);
}

function trackedVersionFiles(root) {
  const listed = git(root, ["ls-files", "-z"]);
  if (listed.status !== 0) return [];
  return listed.stdout.split("\0").filter((file) => file && versionRule(file));
}

function worktreeVersions(root, files) {
  const details = [];
  for (const file of files) {
    let content;
    try {
      content = readFileSync(path.join(root, file), "utf8");
    } catch (error) {
      return { error: `${file}: cannot read (${error.message})` };
    }
    try {
      details.push(`${file}=${readVersion(content, versionRule(file))}`);
    } catch (error) {
      return { error: `${file}: ${error.message}` };
    }
  }
  const values = details.map((detail) => detail.slice(detail.indexOf("=") + 1));
  const distinct = [...new Set(values)];
  if (distinct.length > 1) return { error: `version fields disagree: ${details.join(", ")}` };
  return { version: values[0] ?? null };
}

function unique(values) {
  return [...new Set(values)];
}

function versionHygiene(root, commits) {
  const files = trackedVersionFiles(root);
  const offenders = [];
  let cleanReleaseIdx = -1;
  let cleanReleaseVersion = null;
  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index];
    let change;
    try {
      change = checkCommitVersionChange(root, commit.sha);
    } catch (error) {
      offenders.push({
        sha: commit.sha,
        index,
        kind: "snapshot",
        file: null,
        message: error.message,
      });
      continue;
    }
    const releaseVersion = isReleaseSubject(commit.subject);
    if (cleanReleaseIdx === -1 && releaseVersion && change.issues.length === 0) {
      cleanReleaseIdx = index;
      cleanReleaseVersion = `v${releaseVersion}`;
    }
    for (const issue of change.issues) {
      offenders.push({ sha: commit.sha, index, kind: issue.kind, file: issue.file, message: issue.message });
    }
  }
  const worktree = files.length > 0 ? worktreeVersions(root, files) : null;
  if (offenders.length === 0 && !worktree?.error) {
    if (files.length === 0) return check("versionHygiene", "INFO", "no tracked version files");
    return check("versionHygiene", "PASS", "version fields are release-only");
  }
  const parts = [];
  const nonRelease = offenders.filter((issue) => issue.kind === "hand-edit" || issue.kind === "delete");
  const releaseExtra = offenders.filter((issue) => issue.kind === "extra" || issue.kind === "unrelated" || issue.kind === "add");
  const regressions = offenders.filter((issue) => issue.kind === "regression");
  const other = offenders.filter((issue) => !["hand-edit", "delete", "extra", "unrelated", "add", "regression"].includes(issue.kind));
  if (nonRelease.length > 0) {
    const shas = unique(nonRelease.map((issue) => issue.sha.slice(0, 7)));
    const names = unique(nonRelease.map((issue) => issue.file).filter(Boolean));
    const deletes = nonRelease.some((issue) => issue.kind === "delete");
    const edits = nonRelease.some((issue) => issue.kind === "hand-edit");
    const action = deletes && !edits ? "deleted" : "edited";
    const what = names.length === 1
      ? (deletes && !edits ? names[0] : `${names[0]} version`)
      : "version fields";
    const noun = `non-release commit${shas.length === 1 ? "" : "s"}`;
    parts.push(`${shas.length} ${noun} ${action} ${what} (${shortList(shas)})`);
  }
  if (releaseExtra.length > 0) {
    const grouped = new Map();
    for (const issue of releaseExtra) {
      const sha = issue.sha.slice(0, 7);
      if (!grouped.has(sha)) grouped.set(sha, []);
      if (issue.file && !grouped.get(sha).includes(issue.file)) grouped.get(sha).push(issue.file);
    }
    const shown = [...grouped].map(([sha, files]) => (files.length ? `${sha} ${files.slice(0, 3).join(", ")}` : sha));
    const verb = grouped.size === 1 ? "includes" : "include";
    parts.push(`${grouped.size} release commit${grouped.size === 1 ? "" : "s"} ${verb} non-version changes (${shortList(shown)})`);
  }
  if (regressions.length > 0) {
    const shas = unique(regressions.map((issue) => issue.sha.slice(0, 7)));
    const verb = shas.length === 1 ? "does" : "do";
    parts.push(`${shas.length} release commit${shas.length === 1 ? "" : "s"} ${verb} not increase the version (${shortList(shas)})`);
  }
  for (const issue of other.slice(0, 2)) parts.push(issue.message);
  if (worktree?.error && !parts.some((part) => part.includes(worktree.error))) parts.push(worktree.error);
  const legacyOnly = !worktree?.error
    && cleanReleaseIdx >= 0
    && offenders.every((issue) => issue.index > cleanReleaseIdx);
  if (legacyOnly) {
    return check(
      "versionHygiene",
      "WARN",
      `clean since ${cleanReleaseVersion}; older history: ${parts.join("; ")}`,
      { older: true },
    );
  }
  return check("versionHygiene", "FAIL", parts.join("; ") || "version history has problems");
}

function tagSpan(tags) {
  const sorted = [...tags].sort((left, right) => compareVersions(left.slice(1), right.slice(1)));
  if (sorted.length === 1) return sorted[0];
  return `${sorted[0]}..${sorted[sorted.length - 1]}`;
}

function releaseTags(cwd, branch, { sinceSha = null, since = null } = {}) {
  const listed = git(cwd, ["tag", "-l", "v*", "--format=%(refname:short)"]);
  if (listed.status !== 0) return check("releaseTags", "INFO", "no v* tags yet");
  let tags = listed.stdout.split("\n").map((line) => line.trim())
    .filter((tag) => /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(tag));
  if (sinceSha) {
    tags = tags.filter((tag) => git(cwd, [
      "merge-base",
      "--is-ancestor",
      sinceSha,
      `${tag}^{commit}`,
    ]).status === 0);
    if (tags.length === 0) return check("releaseTags", "INFO", `no v* tags since ${since}`);
  }
  tags = tags.sort((left, right) => compareVersions(right.slice(1), left.slice(1))).slice(0, 10);
  if (tags.length === 0) return check("releaseTags", "INFO", "no v* tags yet");
  const bad = [];
  const warned = [];
  for (const tag of tags) {
    let result;
    try {
      result = checkTag(cwd, tag, { mainBranch: branch });
    } catch (error) {
      bad.push({ tag, message: error.message });
      continue;
    }
    const fails = result.failures.filter((failure) => failure.severity !== "warn");
    const warns = result.failures.filter((failure) => failure.severity === "warn");
    if (fails.length > 0) bad.push({ tag, message: fails[0].message });
    else if (warns.length > 0) warned.push({ tag, message: warns[0].message });
  }
  if (bad.length === 0 && warned.length === 0) {
    const noun = tags.length === 1 ? "tag" : "tags";
    const match = tags.length === 1 ? "matches its release commit" : "all match release commits";
    return check("releaseTags", "PASS", `${tags.length} ${noun} (${tagSpan(tags)}), ${match}`);
  }
  if (bad.length > 0) {
    const latest = tags[0];
    const latestPassed = !bad.some((item) => item.tag === latest)
      && !warned.some((item) => item.tag === latest);
    const olderBad = bad.every((item) => (
      item.tag !== latest && compareVersions(item.tag.slice(1), latest.slice(1)) < 0
    ));
    if (latestPassed && olderBad) {
      const detail = bad.length === 1
        ? `latest tag ${latest} matches its release commit; older ${bad[0].tag}: ${bad[0].message.replace(/^tag [^:]+:\s*/, "")}`
        : `latest tag ${latest} matches its release commit; ${bad.length} older tags are misaligned (${shortList(bad.map((item) => item.tag))})`;
      return check("releaseTags", "WARN", detail, { older: true });
    }
    const detail = bad.length === 1
      ? (bad[0].message.startsWith("tag ") ? bad[0].message : `${bad[0].tag}: ${bad[0].message}`)
      : `${bad.length} of ${tags.length} tags are misaligned (${shortList(bad.map((item) => item.tag))})`;
    return check("releaseTags", "FAIL", detail);
  }
  const detail = warned.length === 1
    ? warned[0].message
    : `${warned.length} of ${tags.length} tags are not reachable from ${branch} (${shortList(warned.map((item) => item.tag))})`;
  return check("releaseTags", "WARN", detail);
}

export function auditHistory({ cwd = process.cwd(), branch = null, limit = 30, since = null } = {}) {
  const safeLimit = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : 30;
  const sinceRef = typeof since === "string" && since.trim() ? since.trim() : null;
  try {
    const inside = git(cwd, ["rev-parse", "--is-inside-work-tree"]);
    if (inside.status !== 0 || inside.stdout.trim() !== "true") return fallback("not a git repository");
    const root = toplevel(cwd);
    const trunkName = defaultBranch(root);
    const targetName = branch || trunkName;
    const resolved = resolveRev(root, targetName);
    let sinceSha = null;
    if (sinceRef) {
      const base = git(root, ["rev-parse", "--verify", "--quiet", `${sinceRef}^{commit}`]);
      if (base.status !== 0) return { error: `unknown --since ref: ${sinceRef}` };
      sinceSha = base.stdout.trim();
    }
    const head = git(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.status !== 0) {
      return {
        examined: 0,
        hasCommits: false,
        branch: resolved.name,
        checks: [
          check("branchWorkflow", "INFO", "no commits yet"),
          check("commitMessages", "INFO", "no commits to check"),
          versionHygiene(root, []),
          check("releaseTags", "INFO", "no v* tags yet"),
        ],
      };
    }
    const commits = loadCommits(root, sinceSha ? `${sinceSha}..${resolved.rev}` : resolved.rev, safeLimit);
    if (commits == null) return fallback(`cannot read commits on ${resolved.name}`);
    const count = git(root, ["rev-list", "--count", resolved.rev]);
    const total = count.status === 0 ? Number(count.stdout.trim()) || commits.length : commits.length;
    const trunk = resolved.found && resolved.name === trunkName;
    const current = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const onTrunk = trunk && current.status === 0 && current.stdout.trim() === resolved.name;
    const porcelain = git(root, ["status", "--porcelain", "--untracked-files=no"]);
    const dirty = onTrunk && porcelain.status === 0 && porcelain.stdout.trim() !== "";
    return {
      examined: commits.length,
      hasCommits: true,
      branch: resolved.name,
      checks: [
        branchWorkflow({ commits, total, branch: resolved.name, trunk, dirty, since: sinceRef }),
        commitMessages(commits, sinceRef),
        versionHygiene(root, commits),
        releaseTags(root, resolved.name, { sinceSha, since: sinceRef }),
      ],
    };
  } catch (error) {
    return fallback(error.message || "history check failed");
  }
}
