import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.join(here, "..", "templates");

const EXECUTABLES = [
  ".githooks/pre-commit",
  ".githooks/commit-msg",
  ".githooks/pre-push",
  "scripts/release.sh",
  "scripts/setup-hooks.sh",
];

function run(cwd, argv, { allowFail = false } = {}) {
  const result = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8" });
  if (result.error) throw new Error(`${argv[0]}: ${result.error.message}`);
  if (result.status !== 0 && !allowFail) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`${argv.join(" ")} failed${detail ? `: ${detail}` : ""}`);
  }
  return result;
}

export function init(dirArg, { initialVersion = "0.0.0" } = {}) {
  const target = path.resolve(process.cwd(), dirArg);

  if (existsSync(target) && readdirSync(target).length > 0) {
    if (target === process.cwd()) {
      throw new Error("current directory is not empty");
    }
    throw new Error(`directory is not empty: ${target}`);
  }

  const git = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (git.error || git.status !== 0) {
    throw new Error("git is not installed");
  }

  mkdirSync(target, { recursive: true });
  for (const entry of readdirSync(TEMPLATES)) {
    const destName = entry === "gitignore" ? ".gitignore" : entry;
    cpSync(path.join(TEMPLATES, entry), path.join(target, destName), { recursive: true });
  }
  writeFileSync(path.join(target, "VERSION"), `${initialVersion}\n`);

  const readme = path.join(target, "README.md");
  const projectName = path.basename(target);
  writeFileSync(readme, readFileSync(readme, "utf8").replaceAll("{{PROJECT_NAME}}", projectName));

  for (const file of EXECUTABLES) {
    chmodSync(path.join(target, file), 0o755);
  }

  const initResult = run(target, ["git", "init", "-b", "main"], { allowFail: true });
  if (initResult.status !== 0) {
    run(target, ["git", "init"]);
    run(target, ["git", "symbolic-ref", "HEAD", "refs/heads/main"]);
  }

  run(target, ["git", "add", "-A"]);
  run(target, ["bash", "scripts/setup-hooks.sh"]);

  const commit = run(target, ["git", "commit", "-m", "chore: initial scaffold"], { allowFail: true });
  let warning;
  if (commit.status !== 0) {
    const detail = (commit.stderr || commit.stdout || "").trim();
    warning = `initial commit failed (${detail}); set git user.name/user.email, then run: git commit -m "chore: initial scaffold"`;
  }

  const branch = run(target, ["git", "rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
  const version = readFileSync(path.join(target, "VERSION"), "utf8").trim();

  return {
    target,
    branch,
    commits: commit.status === 0 ? 1 : 0,
    version,
    warning,
  };
}
