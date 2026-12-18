import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  changelogSection,
  createTempWork,
  git,
  newGitRepo,
  qcommit,
  runCli,
  versionsOf,
  writeVersions,
} from './helpers.mjs';

describe('release and changelog', () => {
  it('supports dry-run, patch, minor, major, explicit versions, and safety guards', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'release'));
    runCli(dir, ['init', '--yes', '--no-commit']);
    writeVersions(dir, '1.0.0');
    writeFileSync(
      path.join(dir, 'CHANGELOG.md'),
      '# Changelog\n\n## v0.9.0 (2020-01-01)\n\n### Features\n\n- legacy seed\n'
    );
    git(dir, ['add', '-A']);
    assert.equal(git(dir, ['commit', '-m', 'feat: initial app']).status, 0);

    for (const [branch, file, msg] of [
      ['feat/fix-crash', 'fix.txt', 'fix(parser): stop crash'],
      ['feat/docs', 'docs.txt', 'docs: update readme'],
      ['feat/break', 'break.txt', 'feat!: drop legacy api'],
    ]) {
      git(dir, ['switch', '-q', '-c', branch]);
      writeFileSync(path.join(dir, file), `${branch}\n`);
      git(dir, ['add', file]);
      assert.equal(git(dir, ['commit', '-m', msg]).status, 0);
      git(dir, ['switch', '-q', 'main']);
      assert.equal(git(dir, ['merge', '--no-ff', branch, '-m', `Merge branch '${branch}'`]).status, 0);
    }

    const headBefore = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    const dry = runCli(dir, ['release', 'patch', '--dry-run']);
    assert.equal(dry.status, 0);
    assert.match(dry.output, /1\.0\.0 -> 1\.0\.1/);
    assert.match(dry.output, /chore\(release\): v1\.0\.1/);
    assert.match(dry.output, /### Breaking Changes/);
    assert.match(dry.output, /### Features/);
    assert.match(dry.output, /### Fixes/);
    assert.match(dry.output, /### Other/);
    assert.match(dry.output, /dry run; nothing was written/);
    assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), headBefore);
    assert.equal(versionsOf(dir), '1.0.0 1.0.0 1.0.0 1.0.0');
    assert.equal(git(dir, ['status', '--porcelain']).stdout.trim(), '');
    assert.notEqual(git(dir, ['rev-parse', '--verify', '-q', 'refs/tags/v1.0.1']).status, 0);

    const patchRes = runCli(dir, ['release', 'patch']);
    assert.equal(patchRes.status, 0, patchRes.output);
    assert.match(patchRes.output, /chore\(release\): v1\.0\.1/);
    assert.match(patchRes.output, /tagged v1\.0\.1/);
    assert.match(patchRes.output, /not pushed/);
    assert.equal(versionsOf(dir), '1.0.1 1.0.1 1.0.1 1.0.1');
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'chore(release): v1.0.1');
    assert.equal(git(dir, ['cat-file', '-t', 'v1.0.1']).stdout.trim(), 'tag');
    assert.equal(git(dir, ['status', '--porcelain']).stdout.trim(), '');

    const patchLog = readFileSync(path.join(dir, 'CHANGELOG.md'), 'utf8');
    assert.match(patchLog, /# Changelog/);
    assert.match(patchLog, /## v1\.0\.1 \(/);
    assert.match(patchLog, /legacy seed/);
    assert.ok(patchLog.indexOf('## v1.0.1 ') < patchLog.indexOf('## v0.9.0 '));

    const patchSec = changelogSection(dir, '1.0.1');
    assert.match(patchSec, /### Breaking Changes/);
    assert.match(patchSec, /### Features/);
    assert.match(patchSec, /### Fixes/);
    assert.match(patchSec, /### Other/);
    assert.match(patchSec, /drop legacy api/);
    assert.match(patchSec, /initial app/);
    assert.match(patchSec, /\*\*parser\*\*: stop crash/);
    assert.match(patchSec, /update readme/);

    git(dir, ['switch', '-q', '-c', 'fix/more']);
    writeFileSync(path.join(dir, 'mend.txt'), 'mend\n');
    git(dir, ['add', 'mend.txt']);
    assert.equal(git(dir, ['commit', '-m', 'fix: mend the gate']).status, 0);
    git(dir, ['switch', '-q', 'main']);
    assert.equal(git(dir, ['merge', '--no-ff', 'fix/more', '-m', "Merge branch 'fix/more'"]).status, 0);

    const minorRes = runCli(dir, ['release', 'minor']);
    assert.equal(minorRes.status, 0);
    assert.equal(versionsOf(dir), '1.1.0 1.1.0 1.1.0 1.1.0');
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'chore(release): v1.1.0');
    assert.equal(git(dir, ['cat-file', '-t', 'v1.1.0']).stdout.trim(), 'tag');
    const minorSec = changelogSection(dir, '1.1.0');
    assert.match(minorSec, /mend the gate/);
    assert.match(minorSec, /### Fixes/);
    assert.doesNotMatch(minorSec, /### Breaking Changes/);
    assert.doesNotMatch(minorSec, /### Features/);
    assert.doesNotMatch(minorSec, /### Other/);

    const majorRes = runCli(dir, ['release', 'major']);
    assert.equal(majorRes.status, 0);
    assert.equal(versionsOf(dir), '2.0.0 2.0.0 2.0.0 2.0.0');
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'chore(release): v2.0.0');
    const majorSec = changelogSection(dir, '2.0.0');
    assert.match(majorSec, /- Maintenance release/);
    assert.doesNotMatch(majorSec, /### /);

    const explicitRes = runCli(dir, ['release', '3.2.1']);
    assert.equal(explicitRes.status, 0);
    assert.equal(versionsOf(dir), '3.2.1 3.2.1 3.2.1 3.2.1');
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'chore(release): v3.2.1');
    assert.equal(git(dir, ['cat-file', '-t', 'v3.2.1']).stdout.trim(), 'tag');

    const held = versionsOf(dir);
    const lowerRes = runCli(dir, ['release', '1.0.0']);
    assert.equal(lowerRes.status, 1);
    assert.match(lowerRes.output, /must be greater than 3\.2\.1/);
    assert.equal(versionsOf(dir), held);

    writeFileSync(path.join(dir, 'dirt.txt'), 'dirt\n');
    const dirtyRes = runCli(dir, ['release', 'patch']);
    assert.equal(dirtyRes.status, 1);
    assert.match(dirtyRes.output, /not clean/);
    assert.equal(versionsOf(dir), held);
    rmSync(path.join(dir, 'dirt.txt'));

    git(dir, ['switch', '-q', '--detach']);
    const detachRes = runCli(dir, ['release', 'patch']);
    assert.equal(detachRes.status, 1);
    assert.match(detachRes.output, /detached HEAD/);
    assert.equal(versionsOf(dir), held);
    git(dir, ['switch', '-q', 'main']);
  });

  it('rejects duplicate changelog headings and supports --no-changelog and --no-tag', (t) => {
    const work = createTempWork(t);

    const dupDir = newGitRepo(path.join(work, 'release-dup'));
    runCli(dupDir, ['init', '--yes', '--no-commit']);
    writeVersions(dupDir, '1.0.0');
    const dupLog = '# Changelog\n\n## v1.0.1 (2020-01-01)\n\n### Features\n\n- already here\n';
    writeFileSync(path.join(dupDir, 'CHANGELOG.md'), dupLog);
    git(dupDir, ['add', '-A']);
    assert.equal(git(dupDir, ['commit', '-m', 'feat: initial app']).status, 0);
    const dupHead = git(dupDir, ['rev-parse', 'HEAD']).stdout.trim();

    const dupRes = runCli(dupDir, ['release', 'patch']);
    assert.equal(dupRes.status, 1);
    assert.match(dupRes.output, /already contains a section for v1\.0\.1/);
    assert.equal(git(dupDir, ['rev-parse', 'HEAD']).stdout.trim(), dupHead);
    assert.equal(versionsOf(dupDir), '1.0.0 1.0.0 1.0.0 1.0.0');
    assert.equal(readFileSync(path.join(dupDir, 'CHANGELOG.md'), 'utf8'), dupLog);
    assert.equal(git(dupDir, ['status', '--porcelain']).stdout.trim(), '');

    const noLogDir = newGitRepo(path.join(work, 'release-no-log'));
    runCli(noLogDir, ['init', '--yes', '--no-commit']);
    writeVersions(noLogDir, '1.0.0');
    git(noLogDir, ['add', '-A']);
    assert.equal(git(noLogDir, ['commit', '-m', 'feat: initial app']).status, 0);
    const noLogRes = runCli(noLogDir, ['release', 'patch', '--no-changelog']);
    assert.equal(noLogRes.status, 0);
    assert.equal(versionsOf(noLogDir), '1.0.1 1.0.1 1.0.1 1.0.1');
    assert.equal(git(noLogDir, ['cat-file', '-t', 'v1.0.1']).stdout.trim(), 'tag');
    assert.equal(existsSync(path.join(noLogDir, 'CHANGELOG.md')), false);
    const showFiles = git(noLogDir, ['show', '--name-only', '--pretty=format:', 'HEAD']).stdout.split('\n');
    assert.ok(!showFiles.includes('CHANGELOG.md'));

    const noTagDir = newGitRepo(path.join(work, 'release-no-tag'));
    runCli(noTagDir, ['init', '--yes', '--no-commit']);
    writeVersions(noTagDir, '1.0.0');
    git(noTagDir, ['add', '-A']);
    assert.equal(git(noTagDir, ['commit', '-m', 'feat: initial app']).status, 0);
    const noTagRes = runCli(noTagDir, ['release', 'patch', '--no-tag']);
    assert.equal(noTagRes.status, 0);
    assert.doesNotMatch(noTagRes.output, /tagged v1\.0\.1/);
    assert.equal(git(noTagDir, ['log', '-1', '--format=%s']).stdout.trim(), 'chore(release): v1.0.1');
    assert.equal(versionsOf(noTagDir), '1.0.1 1.0.1 1.0.1 1.0.1');
    assert.equal(existsSync(path.join(noTagDir, 'CHANGELOG.md')), true);
    assert.notEqual(git(noTagDir, ['rev-parse', '--verify', '-q', 'refs/tags/v1.0.1']).status, 0);
  });

  it('rolls back version files and changelog when the release commit fails', (t) => {
    const work = createTempWork(t);

    const rbDir = newGitRepo(path.join(work, 'release-rollback'));
    writeVersions(rbDir, '1.0.0');
    git(rbDir, ['add', '-A']);
    qcommit(rbDir, 'feat: initial app');
    const hook = path.join(rbDir, '.git/hooks/pre-commit');
    writeFileSync(hook, '#!/usr/bin/env sh\nexit 1\n');
    chmodSync(hook, 0o755);
    const rbHead = git(rbDir, ['rev-parse', 'HEAD']).stdout.trim();

    const rbRes = runCli(rbDir, ['release', 'patch']);
    assert.equal(rbRes.status, 1);
    assert.match(rbRes.output, /release commit failed/);
    assert.equal(git(rbDir, ['rev-parse', 'HEAD']).stdout.trim(), rbHead);
    assert.equal(versionsOf(rbDir), '1.0.0 1.0.0 1.0.0 1.0.0');
    assert.equal(git(rbDir, ['diff', '--cached', '--name-only']).stdout.trim(), '');
    assert.equal(git(rbDir, ['status', '--porcelain']).stdout.trim(), '');
    assert.equal(existsSync(path.join(rbDir, 'CHANGELOG.md')), false);
    assert.notEqual(git(rbDir, ['rev-parse', '--verify', '-q', 'refs/tags/v1.0.1']).status, 0);

    const rbLogDir = newGitRepo(path.join(work, 'release-rollback-log'));
    writeVersions(rbLogDir, '1.0.0');
    const initialLog = '# Changelog\n\n## v0.9.0 (2020-01-01)\n\n- legacy seed\n';
    writeFileSync(path.join(rbLogDir, 'CHANGELOG.md'), initialLog);
    git(rbLogDir, ['add', '-A']);
    qcommit(rbLogDir, 'feat: initial app');
    const hook2 = path.join(rbLogDir, '.git/hooks/pre-commit');
    writeFileSync(hook2, '#!/usr/bin/env sh\nexit 1\n');
    chmodSync(hook2, 0o755);

    const rbLogRes = runCli(rbLogDir, ['release', 'patch']);
    assert.equal(rbLogRes.status, 1);
    assert.equal(readFileSync(path.join(rbLogDir, 'CHANGELOG.md'), 'utf8'), initialLog);
    assert.equal(versionsOf(rbLogDir), '1.0.0 1.0.0 1.0.0 1.0.0');
    assert.equal(git(rbLogDir, ['status', '--porcelain']).stdout.trim(), '');
  });
});
