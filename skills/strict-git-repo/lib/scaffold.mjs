import {
  chmodSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.join(here, "..", "templates");
const OPTIONAL_FILES = new Set([".gitignore", ".gitattributes", "CHANGELOG.md", "AGENTS.md"]);
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const CONFIG_FILE = ".strict-git-repo.conf";
export const MERGE_STRATEGIES = ["squash", "merge", "rebase"];
export const WORKFLOW_NAMES = ["trunk", "github-flow", "custom"];
export const WORKFLOW_PRESETS = {
  trunk: {
    label: "Trunk-Based + Release Tags",
    hint: "One long-lived branch; direct commits allowed; tags mark releases.",
    allowDirectPush: true,
    mergeStrategy: "squash",
  },
  "github-flow": {
    label: "GitHub Flow + Release Tags",
    hint: "One long-lived branch; changes go through pull requests; tags mark releases.",
    allowDirectPush: false,
    mergeStrategy: "squash",
  },
  custom: {
    label: "Custom",
    hint: "Choose branch, push policy, and merge strategy manually.",
    allowDirectPush: null,
    mergeStrategy: null,
  },
};

export function isVersion(value) {
  return typeof value === "string" && SEMVER.test(value);
}

const EXECUTABLES = [
  ".githooks/pre-commit",
  ".githooks/commit-msg",
  ".githooks/pre-push",
  "scripts/release.sh",
  "scripts/setup-hooks.sh",
  "scripts/sync-version.sh",
  "scripts/changelog.sh",
  "scripts/check-commits.sh",
];

const VERSION_MANIFEST = ".version-sync.json";
const FORCE_PROTECTED = new Set(["VERSION"]);

const MANIFEST_CANDIDATES = [
  { path: "pyproject.toml", type: "toml", section: "project" },
  { path: "Cargo.toml", type: "toml", section: "package" },
  { path: "pubspec.yaml", type: "yaml" },
  { path: "Chart.yaml", type: "yaml" },
  { path: "pom.xml", type: "xml", depth: 1 },
  { path: "setup.cfg", type: "ini", section: "metadata" },
  { path: "build.gradle", type: "gradle" },
  { path: "build.gradle.kts", type: "gradle" },
  { path: "skills/strict-git-repo/VERSION", type: "plain" },
];

function packageLockEntry(target) {
  const lockPath = path.join(target, "package-lock.json");
  if (!pathExists(lockPath)) return null;
  const pointers = [];
  try {
    const lock = JSON.parse(readFileSync(lockPath, "utf8"));
    if (lock && Object.prototype.hasOwnProperty.call(lock, "version")) {
      pointers.push(["version"]);
    }
    const rootPackage = lock?.packages?.[""];
    if (rootPackage && Object.prototype.hasOwnProperty.call(rootPackage, "version")) {
      pointers.push(["packages", "", "version"]);
    }
  } catch {
    // Let sync-version report invalid JSON later with the file name.
  }
  if (pointers.length === 0) pointers.push(["version"]);
  return { path: "package-lock.json", type: "json", pointers };
}

function readPackageName(target) {
  const packagePath = path.join(target, "package.json");
  if (!pathExists(packagePath)) return null;
  try {
    const name = JSON.parse(readFileSync(packagePath, "utf8")).name;
    return typeof name === "string" && name ? name : null;
  } catch {
    return null;
  }
}

function manifestContent(target) {
  const files = [{ path: "VERSION", type: "plain" }];
  files.push(...[
    { path: "package.json", type: "json" },
    packageLockEntry(target),
    ...MANIFEST_CANDIDATES,
  ]
    .filter(Boolean)
    .filter(({ path: file }) => pathExists(path.join(target, file)))
    .map((entry) => ({ ...entry })));
  const name = readPackageName(target);
  if (name) {
    const names = [name];
    if (name.startsWith("@")) names.push(name.slice(1));
    for (const readme of ["README.md", "README.zh-CN.md"]) {
      if (pathExists(path.join(target, readme))) {
        files.push({ path: readme, type: "npm-pin", names });
      }
    }
  }
  return `${JSON.stringify({ files }, null, 2)}\n`;
}

export function previewVersionSync(targetArg) {
  const target = path.resolve(process.cwd(), targetArg);
  return JSON.parse(manifestContent(target)).files
    .map(({ path: file }) => file)
    .filter((file) => file !== "VERSION");
}

export function preflight(targetArg) {
  const target = path.resolve(process.cwd(), targetArg);
  const problems = [];
  if (pathExists(target) && !statSync(target).isDirectory()) {
    problems.push({ message: `target is not a directory: ${target}` });
    return { target, repo: null, problems };
  }

  let repo;
  try {
    repo = inspectRepository(target);
  } catch (error) {
    problems.push({ message: error.message });
    return { target, repo: null, problems };
  }

  if (!repo.isRepository && pathExists(path.join(target, ".git"))) {
    problems.push({ message: ".git exists but this directory is not a valid Git repository" });
  }
  if (repo.hasCommits && !repo.currentBranch) {
    problems.push({ message: "Git repository is in detached HEAD state; check out a branch, then retry" });
  }
  if (repo.hasCommits) {
    const status = gitResult(target, ["status", "--porcelain"]);
    if (status.status !== 0) {
      problems.push({ message: "cannot inspect Git working tree status" });
    } else {
      const paths = status.stdout
        .split("\n")
        .map((line) => line.slice(3).trim())
        .filter(Boolean);
      if (paths.length) {
        problems.push({
          message: "Git working tree is not clean; commit or stash these changes, then retry",
          paths,
        });
      }
    }
  }
  return { target, repo, problems };
}

export function planInit(dirArg, options = {}) {
  const target = path.resolve(process.cwd(), dirArg);
  if (pathExists(target) && !statSync(target).isDirectory()) {
    throw new Error(`target is not a directory: ${target}`);
  }
  const { repo, problems } = preflight(dirArg);
  if (problems.length) {
    const error = new Error(problems.map((problem) => problem.message).join("; "));
    error.problems = problems;
    throw error;
  }

  const existingConfig = readConfig(target);
  const mainBranch = options.mainBranch ?? existingConfig?.mainBranch ?? chooseMainBranch(repo);
  const cwd = pathExists(target) ? target : process.cwd();
  if (typeof mainBranch !== "string" || mainBranch.length === 0
    || gitResult(cwd, ["check-ref-format", "--branch", mainBranch]).status !== 0) {
    throw new Error(`invalid main branch name: ${mainBranch}`);
  }
  const branchExists = repo.hasCommits
    && gitResult(target, ["show-ref", "--verify", "--quiet", `refs/heads/${mainBranch}`]).status === 0;
  if (repo.hasCommits && !branchExists && !options.createBranch) {
    throw new Error(`selected main branch does not exist: ${mainBranch}; create it or choose an existing branch`);
  }

  const { workflow, allowDirectPush, mergeStrategy } = resolveWorkflow(options, existingConfig);
  const config = { workflow, mainBranch, allowDirectPush, mergeStrategy };
  const projectVersion = readProjectVersions(target);
  const version = resolveVersion(target, projectVersion, repo.hasCommits, mainBranch, options.initialVersion);

  let files = [];
  let conflicts = [];
  try {
    files = planFiles(target, version, config, existingConfig, options.force === true);
  } catch (error) {
    if (error.code !== "conflicts") throw error;
    conflicts = error.conflicts;
    files = error.files ?? [];
  }

  return {
    target,
    branch: mainBranch,
    currentBranch: repo.currentBranch,
    version,
    config,
    files: files.map((file) => ({
      path: file.relative,
      status: file.update ? "update" : file.existed ? "unchanged" : "new",
    })),
    conflicts,
  };
}

function run(cwd, argv, { allowFail = false, env } = {}) {
  const result = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: "utf8",
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (result.error) throw new Error(`${argv[0]}: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`${argv.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

function gitResult(target, args) {
  return spawnSync("git", args, { cwd: target, encoding: "utf8" });
}

function pathExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
}

function getRepository(target) {
  const result = gitResult(target, ["rev-parse", "--show-toplevel"]);
  if (result.status !== 0) return null;

  const root = realpathSync(path.resolve(result.stdout.trim()));
  if (root !== realpathSync(target)) {
    throw new Error(`directory is inside another Git repository: ${root}`);
  }
  return root;
}

function inspectRepository(target) {
  const isRepository = getRepository(target) !== null;
  const state = {
    isRepository,
    hasCommits: false,
    currentBranch: null,
    branches: [],
    remoteDefaultBranch: null,
  };
  if (!isRepository) return state;

  const remoteHead = gitResult(target, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  const current = gitResult(target, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  state.currentBranch = current.status === 0 ? current.stdout.trim() : null;
  if (remoteHead.status === 0) {
    state.remoteDefaultBranch = remoteHead.stdout.trim().replace(/^origin\//, "");
  }
  state.branches = gitResult(target, ["branch", "--format=%(refname:short)"]).stdout
    .split("\n").map((name) => name.trim()).filter(Boolean);
  state.hasCommits = gitResult(target, ["rev-parse", "--verify", "HEAD"]).status === 0;
  return state;
}

function readConfig(target) {
  const configPath = path.join(target, CONFIG_FILE);
  if (!pathExists(configPath)) return null;
  try {
    if (!lstatSync(configPath).isFile() || lstatSync(configPath).isSymbolicLink()) {
      throw new Error("must be a regular file");
    }
    const values = new Map();
    const keys = new Set();
    for (const line of readFileSync(configPath, "utf8").split("\n").filter(Boolean)) {
      const match = line.match(/^(WORKFLOW|MAIN_BRANCH|ALLOW_DIRECT_PUSH|MERGE_STRATEGY)=(\S*)$/);
      if (!match || keys.has(match[1])) throw new Error(`invalid or duplicate setting: ${line}`);
      keys.add(match[1]);
      values.set(match[1], match[2]);
    }
    for (const key of ["MAIN_BRANCH", "ALLOW_DIRECT_PUSH", "MERGE_STRATEGY"]) {
      if (!values.has(key)) throw new Error(`missing ${key}`);
    }
    const directPush = values.get("ALLOW_DIRECT_PUSH");
    const mergeStrategy = values.get("MERGE_STRATEGY");
    if (!values.get("MAIN_BRANCH")) throw new Error("MAIN_BRANCH must not be empty");
    const workflow = values.get("WORKFLOW")
      ?? (directPush === "true" && mergeStrategy === "squash" ? "trunk"
        : directPush === "false" && mergeStrategy === "squash" ? "github-flow"
          : "custom");
    if (!WORKFLOW_NAMES.includes(workflow)) throw new Error(`unknown WORKFLOW: ${workflow}`);
    if (!["true", "false"].includes(directPush)) throw new Error("ALLOW_DIRECT_PUSH must be true or false");
    if (!MERGE_STRATEGIES.includes(mergeStrategy)) {
      throw new Error("must define MAIN_BRANCH, ALLOW_DIRECT_PUSH, and a valid MERGE_STRATEGY");
    }
    return {
      workflow,
      mainBranch: values.get("MAIN_BRANCH"),
      allowDirectPush: directPush === "true",
      mergeStrategy,
    };
  } catch (error) {
    throw new Error(`cannot read ${CONFIG_FILE}: ${error.message}`);
  }
}

function chooseMainBranch(repo) {
  if (!repo.hasCommits) {
    return repo.currentBranch ?? repo.remoteDefaultBranch ?? "main";
  }
  const candidates = [repo.remoteDefaultBranch, "main", "master", repo.currentBranch];
  return candidates.find((name) => name && repo.branches.includes(name))
    ?? repo.currentBranch
    ?? repo.remoteDefaultBranch
    ?? "main";
}

function getRepoContext(targetArg) {
  const target = path.resolve(process.cwd(), targetArg);
  const config = readConfig(target);
  const repo = inspectRepository(target);
  return { target, config, repo, mainBranch: chooseMainBranch(repo) };
}

export function getInitDefaults(targetArg, selectedBranch) {
  const { target, config, repo, mainBranch } = getRepoContext(targetArg);

  const projectVersion = readProjectVersions(target);
  const detectedTag = repo.hasCommits ? latestVersionTag(target, selectedBranch ?? config?.mainBranch ?? mainBranch) : null;
  const isNewRepository = !repo.isRepository || !repo.hasCommits;

  return {
    workflow: config?.workflow ?? "trunk",
    mainBranch: config?.mainBranch ?? mainBranch,
    initialVersion: projectVersion ?? detectedTag ?? (isNewRepository ? "0.0.0" : null),
    allowDirectPush: config?.allowDirectPush ?? WORKFLOW_PRESETS[config?.workflow ?? "trunk"].allowDirectPush ?? true,
    mergeStrategy: config?.mergeStrategy ?? WORKFLOW_PRESETS[config?.workflow ?? "trunk"].mergeStrategy ?? "squash",
    isRepository: repo.isRepository,
    hasCommits: repo.hasCommits,
    currentBranch: repo.currentBranch,
    branches: repo.branches,
    versionDetected: projectVersion !== null || detectedTag !== null || isNewRepository,
    config,
  };
}

export function getBranchState(targetArg, branch) {
  const target = path.resolve(process.cwd(), targetArg);
  const cwd = pathExists(target) ? target : process.cwd();
  const valid = typeof branch === "string"
    && branch.length > 0
    && gitResult(cwd, ["check-ref-format", "--branch", branch]).status === 0;
  const exists = valid
    && pathExists(target)
    && inspectRepository(target).branches.includes(branch);
  return { valid, exists };
}

function readProjectVersions(target) {
  const versions = new Map();
  const add = (source, value) => {
    if (value === undefined || value === null || value === "") return;
    if (typeof value !== "string" || !SEMVER.test(value)) {
      throw new Error(`${source} must contain a stable MAJOR.MINOR.PATCH version; got ${value}`);
    }
    versions.set(source, value);
  };

  const versionPath = path.join(target, "VERSION");
  if (pathExists(versionPath)) {
    if (!lstatSync(versionPath).isFile() || lstatSync(versionPath).isSymbolicLink()) {
      throw new Error("VERSION must be a regular file");
    }
    add("VERSION", readFileSync(versionPath, "utf8").trim());
  }

  const packagePath = path.join(target, "package.json");
  if (pathExists(packagePath)) {
    if (!lstatSync(packagePath).isFile() || lstatSync(packagePath).isSymbolicLink()) {
      throw new Error("package.json must be a regular file");
    }
    let packageData;
    try {
      packageData = JSON.parse(readFileSync(packagePath, "utf8"));
    } catch (error) {
      throw new Error(`cannot read package.json: ${error.message}`);
    }
    if (packageData.version === undefined || packageData.version === null || packageData.version === "") {
      throw new Error("package.json has no version; add a stable MAJOR.MINOR.PATCH version first");
    }
    add("package.json", packageData.version);
  }

  const lockPath = path.join(target, "package-lock.json");
  if (pathExists(lockPath)) {
    if (!lstatSync(lockPath).isFile() || lstatSync(lockPath).isSymbolicLink()) {
      throw new Error("package-lock.json must be a regular file");
    }
    let lockData;
    try {
      lockData = JSON.parse(readFileSync(lockPath, "utf8"));
    } catch (error) {
      throw new Error(`cannot read package-lock.json: ${error.message}`);
    }
    add("package-lock.json", lockData.version);
    add("package-lock.json packages root", lockData.packages?.[""]?.version);
  }

  const distinct = new Set(versions.values());
  if (distinct.size > 1) {
    const details = [...versions].map(([source, version]) => `${source}=${version}`).join(", ");
    throw new Error(`project version sources do not match: ${details}`);
  }
  return versions.size === 0 ? null : [...distinct][0];
}

function compareVersions(left, right) {
  const a = left.split(".").map(BigInt);
  const b = right.split(".").map(BigInt);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

function versionError(message) {
  const error = new Error(message);
  error.code = "version";
  return error;
}

function latestVersionTag(target, branch) {
  const branchExists = gitResult(target, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).status === 0;
  const ref = branchExists ? `refs/heads/${branch}` : "HEAD";
  const result = gitResult(target, ["tag", "--merged", ref, "--list", "v*"]);
  if (result.status !== 0) return null;
  const versions = result.stdout
    .split("\n")
    .map((tag) => tag.match(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/)?.[1] && tag.slice(1))
    .filter(Boolean)
    .sort((left, right) => compareVersions(right, left));
  return versions[0] ?? null;
}

function resolveVersion(target, projectVersion, hasCommits, branch, requestedVersion) {
  const tagVersion = hasCommits ? latestVersionTag(target, branch) : null;
  if (requestedVersion !== undefined && requestedVersion !== null && !SEMVER.test(requestedVersion)) {
    throw versionError(`initial version must be MAJOR.MINOR.PATCH; got ${requestedVersion}`);
  }
  if (requestedVersion && projectVersion && requestedVersion !== projectVersion) {
    throw versionError(
      `requested version ${requestedVersion} does not match project version ${projectVersion}; `
      + `use ${projectVersion} and release later, or update the project version files first`,
    );
  }
  if (hasCommits && !tagVersion && !projectVersion && !requestedVersion) {
    throw versionError("cannot determine a version baseline; provide --version or add VERSION/package version, then retry");
  }
  const baseline = requestedVersion ?? projectVersion ?? tagVersion ?? "0.0.0";
  if (tagVersion && compareVersions(baseline, tagVersion) < 0) {
    throw versionError(`initial version ${baseline} is lower than latest version tag v${tagVersion}; choose at least v${tagVersion}`);
  }
  return baseline;
}

export function versionBaselineError(targetArg, branch, requestedVersion) {
  const target = path.resolve(process.cwd(), targetArg);
  try {
    const repo = inspectRepository(target);
    const projectVersion = readProjectVersions(target);
    resolveVersion(target, projectVersion, repo.hasCommits, branch, requestedVersion);
    return null;
  } catch (error) {
    return error.message;
  }
}

function templateFiles(directory, relative = "") {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryRelative = path.join(relative, entry.name);
    if (!relative && ["README.md", "VERSION"].includes(entry.name)) return [];
    const source = path.join(directory, entry.name);
    return entry.isDirectory()
      ? templateFiles(source, entryRelative)
      : [{ source, relative: entryRelative }];
  });
}

function templateContent(file, config) {
  let content = readFileSync(file.source, "utf8");
  const workflowName = WORKFLOW_PRESETS[config.workflow]?.label ?? WORKFLOW_PRESETS.custom.label;
  content = content
    .replaceAll("{{WORKFLOW_NAME}}", workflowName)
    .replaceAll("{{MAIN_BRANCH}}", config.mainBranch)
    .replaceAll("{{DIRECT_PUSH}}", config.allowDirectPush ? "Direct commits and pushes are allowed." : "Changes reach the main branch through pull requests only.")
    .replaceAll("{{MERGE_STRATEGY}}", config.mergeStrategy);
  return Buffer.from(content);
}

function configContent(config) {
  return `WORKFLOW=${config.workflow}\nMAIN_BRANCH=${config.mainBranch}\nALLOW_DIRECT_PUSH=${config.allowDirectPush}\nMERGE_STRATEGY=${config.mergeStrategy}\n`;
}

export function resolveWorkflow(options = {}, existingConfig = null) {
  const requested = options.workflow ?? existingConfig?.workflow ?? "trunk";
  if (!WORKFLOW_PRESETS[requested]) {
    throw new Error("workflow must be trunk, github-flow, or custom");
  }
  if (!options.workflow && existingConfig?.workflow === "custom") {
    return {
      workflow: "custom",
      allowDirectPush: options.allowDirectPush ?? existingConfig.allowDirectPush,
      mergeStrategy: options.mergeStrategy ?? existingConfig.mergeStrategy,
    };
  }
  if (requested === "custom") {
    return {
      workflow: "custom",
      allowDirectPush: options.allowDirectPush ?? existingConfig?.allowDirectPush ?? true,
      mergeStrategy: options.mergeStrategy ?? existingConfig?.mergeStrategy ?? "squash",
    };
  }
  const preset = WORKFLOW_PRESETS[requested];
  const sameAsExisting = existingConfig?.workflow === requested;
  const allowDirectPush = options.allowDirectPush
    ?? (sameAsExisting ? existingConfig.allowDirectPush : preset.allowDirectPush);
  const mergeStrategy = options.mergeStrategy
    ?? (sameAsExisting ? existingConfig.mergeStrategy : preset.mergeStrategy);
  if (allowDirectPush !== preset.allowDirectPush || mergeStrategy !== preset.mergeStrategy) {
    return { workflow: "custom", allowDirectPush, mergeStrategy };
  }
  return { workflow: requested, allowDirectPush, mergeStrategy };
}

function planFiles(target, version, config, previousConfig, force = false) {
  const files = templateFiles(TEMPLATES).map((file) => ({
    ...file,
    relative: file.relative === "gitignore" ? ".gitignore" : file.relative,
  }));
  files.push({ source: null, relative: CONFIG_FILE, content: configContent(config) });
  files.push({ source: null, relative: VERSION_MANIFEST, content: manifestContent(target) });
  files.push({ source: null, relative: "VERSION", content: `${version}\n` });
  const conflicts = [];
  for (const file of files) {
    const destination = path.join(target, file.relative);
    let parent = path.dirname(destination);
    while (parent !== target && parent.startsWith(`${target}${path.sep}`)) {
      if (pathExists(parent) && (!lstatSync(parent).isDirectory() || lstatSync(parent).isSymbolicLink())) {
        conflicts.push(path.relative(target, parent));
      }
      parent = path.dirname(parent);
    }
    if (!pathExists(destination)) continue;
    if (!lstatSync(destination).isFile() || lstatSync(destination).isSymbolicLink()) {
      conflicts.push(file.relative);
      continue;
    }
    if (OPTIONAL_FILES.has(file.relative)) {
      file.existed = true;
      continue;
    }
    const desired = file.relative === VERSION_MANIFEST
      ? Buffer.from(manifestContent(target))
      : file.content === undefined ? templateContent(file, config) : Buffer.from(file.content);
    const current = readFileSync(destination);
    if (current.equals(desired)) {
      file.existed = true;
      continue;
    }
    if (file.relative === "VERSION" && current.toString("utf8").trim() === version) {
      file.existed = true;
      continue;
    }
    if (file.relative === VERSION_MANIFEST) {
      file.existed = true;
      continue;
    }
    if (file.relative === CONFIG_FILE && previousConfig) {
      if (current.equals(Buffer.from(configContent(previousConfig)))) {
        file.existed = true;
        file.update = true;
        continue;
      }
    }
    if (file.source && previousConfig && current.equals(templateContent(file, previousConfig))) {
      file.existed = true;
      file.update = true;
      continue;
    }
    if (force && !FORCE_PROTECTED.has(file.relative)) {
      file.existed = true;
      file.update = true;
      continue;
    }
    conflicts.push(file.relative);
  }
  const unique = [...new Set(conflicts)];
  if (unique.length) {
    const error = new Error(`conflicting rule files exist: ${unique.join(", ")}; move or reconcile them, or pass --force to replace generated files (VERSION is never replaced)`);
    error.code = "conflicts";
    error.conflicts = unique;
    error.files = files;
    throw error;
  }
  return files;
}

function writeFiles(target, files, config) {
  for (const file of files) {
    const destination = path.join(target, file.relative);
    if (pathExists(destination) && !file.update) continue;
    mkdirSync(path.dirname(destination), { recursive: true });
    if (file.relative === VERSION_MANIFEST) writeFileSync(destination, manifestContent(target));
    else if (file.content !== undefined) writeFileSync(destination, file.content);
    else writeFileSync(destination, templateContent(file, config));
  }
  for (const file of EXECUTABLES) chmodSync(path.join(target, file), 0o755);
}

function needsStaging(target, file) {
  if (file.update) return true;
  if (OPTIONAL_FILES.has(file.relative) && file.existed) return false;
  if (!file.existed) return true;
  return gitResult(target, ["ls-files", "--error-unmatch", "--", file.relative]).status !== 0;
}

function requireCommitIdentity(target) {
  for (const variable of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) {
    if (gitResult(target, ["var", variable]).status !== 0) {
      throw new Error("Git author identity is not configured; set user.name and user.email, then retry");
    }
  }
}

export function init(dirArg, options = {}) {
  const target = path.resolve(process.cwd(), dirArg);
  if (pathExists(target) && !statSync(target).isDirectory()) throw new Error(`target is not a directory: ${target}`);
  mkdirSync(target, { recursive: true });

  const git = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (git.error || git.status !== 0) throw new Error("git is not installed");

  const { repo, problems } = preflight(dirArg);
  if (problems.length) {
    const error = new Error(problems.map((problem) => problem.message).join("; "));
    error.problems = problems;
    throw error;
  }
  const existingConfig = readConfig(target);
  const defaultMainBranch = chooseMainBranch(repo);
  const isGitRepository = repo.isRepository;
  const hasCommits = repo.hasCommits;
  const originalBranch = repo.currentBranch;

  const mainBranch = options.mainBranch ?? existingConfig?.mainBranch ?? defaultMainBranch;
  if (typeof mainBranch !== "string"
    || mainBranch.length === 0
    || gitResult(target, ["check-ref-format", "--branch", mainBranch]).status !== 0) {
    throw new Error(`invalid main branch name: ${mainBranch}`);
  }
  const branchExists = hasCommits
    && gitResult(target, ["show-ref", "--verify", "--quiet", `refs/heads/${mainBranch}`]).status === 0;
  if (hasCommits && !branchExists && !options.createBranch) {
    throw new Error(`selected main branch does not exist: ${mainBranch}; create it or choose an existing branch`);
  }

  const { workflow, allowDirectPush, mergeStrategy } = resolveWorkflow(options, existingConfig);
  if (typeof allowDirectPush !== "boolean") throw new Error("allowDirectPush must be true or false");
  if (!MERGE_STRATEGIES.includes(mergeStrategy)) {
    throw new Error("mergeStrategy must be squash, merge, or rebase");
  }
  const config = {
    workflow,
    mainBranch,
    allowDirectPush,
    mergeStrategy,
  };
  let version;
  let files;
  let createdBranch = false;
  try {
    if (hasCommits && !branchExists) {
      const create = gitResult(target, ["branch", mainBranch]);
      if (create.status !== 0) {
        const detail = (create.stderr || create.stdout || "").trim();
        throw new Error(`cannot create branch ${mainBranch}${detail ? `: ${detail}` : ""}`);
      }
      createdBranch = true;
    }
    if (hasCommits && originalBranch !== mainBranch) {
      const checkout = gitResult(target, ["checkout", "-q", mainBranch]);
      if (checkout.status !== 0) {
        throw new Error(`cannot switch to selected main branch ${mainBranch}; select a branch that can be checked out without overwriting local files`);
      }
    }

    const projectVersion = readProjectVersions(target);
    version = resolveVersion(target, projectVersion, hasCommits, mainBranch, options.initialVersion);
    files = planFiles(target, version, config, existingConfig, options.force === true);

    const likelyCommit = !hasCommits || files.some((file) => needsStaging(target, file));
    if (likelyCommit) requireCommitIdentity(target);
  } catch (error) {
    if (originalBranch && originalBranch !== mainBranch) gitResult(target, ["checkout", "-q", originalBranch]);
    if (createdBranch) gitResult(target, ["branch", "-D", mainBranch]);
    throw error;
  }

  writeFiles(target, files, config);
  if (!isGitRepository) run(target, ["git", "init", "-b", mainBranch]);
  else if (!hasCommits) run(target, ["git", "symbolic-ref", "HEAD", `refs/heads/${mainBranch}`]);

  run(target, ["bash", "scripts/setup-hooks.sh"]);
  if (hasCommits) {
    const managedPaths = files.filter((file) => needsStaging(target, file)).map(({ relative }) => relative);
    if (managedPaths.length) run(target, ["git", "add", "-f", "-A", "--", ...managedPaths]);
  } else {
    run(target, ["git", "add", "-A"]);
    run(target, ["git", "add", "-f", "-A", "--", ...files.map(({ relative }) => relative)]);
  }

  const staged = run(target, ["git", "diff", "--cached", "--quiet"], { allowFail: true });
  if (staged.status === 0) {
    return { target, branch: mainBranch, commits: 0, version, subject: null, config };
  }
  if (staged.status !== 1) {
    throw new Error("cannot inspect staged changes");
  }

  const subject = hasCommits ? "chore: configure strict-git-repo" : "chore: initialize project";
  const commit = run(target, ["git", "commit", "-m", subject], {
    allowFail: true,
    env: { INIT_COMMIT: "1" },
  });
  if (commit.status !== 0) {
    const detail = (commit.stderr || commit.stdout || "").trim();
    throw new Error(`initial commit failed (${detail}); set git user.name/git user.email, then retry`);
  }
  return { target, branch: mainBranch, commits: 1, version, subject, config };
}
