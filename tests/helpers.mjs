import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(__dirname, '..');
export const CLI = path.join(ROOT, 'skills/strict-git-repo/bin/strict-git-repo.mjs');

export function makeTestEnv(extra = {}) {
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'tests',
    GIT_AUTHOR_EMAIL: 'tests@example.com',
    GIT_COMMITTER_NAME: 'tests',
    GIT_COMMITTER_EMAIL: 'tests@example.com',
    GIT_TERMINAL_PROMPT: '0',
    GIT_MERGE_AUTOEDIT: 'no',
    STRICT_GIT_REPO_BIN: CLI,
    ...extra,
  };
  for (const key of ['STRICT_GIT_REPO_GH', 'STRICT_GIT_REPO_RELEASE', 'HUSKY', 'LEFTHOOK']) {
    if (!(key in extra)) delete env[key];
  }
  return env;
}

export function createTempWork(t, prefix = 'strict-git-repo-test-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  if (t && typeof t.after === 'function') {
    t.after(() => rmSync(dir, { recursive: true, force: true }));
  }
  return dir;
}

export function run(command, args = [], { cwd = ROOT, env = makeTestEnv(), input } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    input,
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
  const stdout = result.stdout ?? '';
  const stderr = result.stderr ?? '';
  return {
    status: result.status ?? (result.error ? 1 : 0),
    stdout,
    stderr,
    output: `${stdout}${stderr}`,
    error: result.error,
  };
}

export function runCli(cwd, args = [], opts = {}) {
  return run(process.execPath, [CLI, ...args], { cwd, ...opts });
}

export function git(cwd, args = [], opts = {}) {
  return run('git', ['-C', cwd, ...args], opts);
}

export function newGitRepo(dir, branch = 'main') {
  mkdirSync(dir, { recursive: true });
  const res = git(dir, ['init', '-q', '-b', branch]);
  assert.equal(res.status, 0, `git init failed in ${dir}: ${res.output}`);
  return dir;
}

export function qcommit(dir, message, opts = {}) {
  const res = git(dir, ['commit', '-qm', message], opts);
  assert.equal(res.status, 0, `setup commit failed (${message}): ${res.output}`);
}

export function writePackage(dir, version) {
  writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'demo',
        version,
        dependencies: {
          'left-pad': '1.0.0',
        },
      },
      null,
      2
    ) + '\n'
  );
}

export function writeVersions(dir, version) {
  writePackage(dir, version);
  writeFileSync(path.join(dir, 'VERSION'), `${version}\n`);
  writeFileSync(
    path.join(dir, 'pyproject.toml'),
    `[project]\nname = "demo"\nversion = "${version}"\ndescription = "demo tool"\n`
  );
  writeFileSync(
    path.join(dir, 'Cargo.toml'),
    `[package]\nname = "demo"\nversion = "${version}"\nedition = "2021"\n`
  );
}

export function versionsOf(dir) {
  const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
  const plain = readFileSync(path.join(dir, 'VERSION'), 'utf8').trim();
  const py = readFileSync(path.join(dir, 'pyproject.toml'), 'utf8').match(/^version = "([^"]+)"/m)?.[1];
  const cargo = readFileSync(path.join(dir, 'Cargo.toml'), 'utf8').match(/^version = "([^"]+)"/m)?.[1];
  return [pkg, plain, py, cargo].join(' ');
}

export function bumpVersionFile(file, next) {
  if (file.endsWith('.json')) {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    data.version = next;
    writeFileSync(file, JSON.stringify(data, null, 2) + '\n');
  } else if (file.endsWith('.toml')) {
    const text = readFileSync(file, 'utf8').replace(/version = "[^"]+"/, `version = "${next}"`);
    writeFileSync(file, text);
  } else {
    writeFileSync(file, `${next}\n`);
  }
}

export function doctorJson(dir, args = [], opts = {}) {
  const res = runCli(dir, ['doctor', '--json', ...args], opts);
  const report = JSON.parse(res.stdout);
  return { ...res, report };
}

export function findCheck(report, id) {
  return (report.groups || []).flatMap((group) => group.checks).find((check) => check.id === id);
}

export function changelogSection(dir, version) {
  const text = readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
  const marker = `## v${version} `;
  const start = text.indexOf(marker);
  if (start < 0) return '';
  const rest = text.slice(start + marker.length);
  const next = rest.search(/\n## v/);
  return next === -1 ? text.slice(start) : text.slice(start, start + marker.length + next);
}

export function guardPayload(toolName, command) {
  return JSON.stringify({ tool_name: toolName, tool_input: { command } });
}
