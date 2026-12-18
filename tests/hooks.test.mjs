import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  bumpVersionFile,
  createTempWork,
  doctorJson,
  findCheck,
  git,
  makeTestEnv,
  newGitRepo,
  runCli,
  writePackage,
  writeVersions,
} from './helpers.mjs';

describe('real git hooks', () => {
  it('allows bootstrap commit on main then blocks direct commits on main', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'hook-bootstrap'));
    runCli(dir, ['init', '--yes', '--no-commit']);
    writeFileSync(path.join(dir, 'README'), 'hello\n');
    git(dir, ['add', 'README']);

    const boot = git(dir, ['commit', '-m', 'feat: bootstrap']);
    assert.equal(boot.status, 0);
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'feat: bootstrap');

    writeFileSync(path.join(dir, 'README'), 'hello\nmore\n');
    git(dir, ['add', 'README']);
    const direct = git(dir, ['commit', '-m', 'feat: more']);
    assert.equal(direct.status, 1);
    assert.match(direct.output, /git switch -c/);
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'feat: bootstrap');
    git(dir, ['reset', '-q', '--hard']);
  });

  it('enforces Conventional Commits in commit-msg', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'hook-msg'));
    runCli(dir, ['init', '--yes', '--no-commit']);
    writeFileSync(path.join(dir, 'README'), 'base\n');
    git(dir, ['add', 'README']);
    assert.equal(git(dir, ['commit', '-m', 'feat: bootstrap']).status, 0);
    git(dir, ['switch', '-q', '-c', 'feat/msg']);
    writeFileSync(path.join(dir, 'work.txt'), 'work\n');
    git(dir, ['add', 'work.txt']);

    const wip = git(dir, ['commit', '-m', 'wip']);
    assert.equal(wip.status, 1);
    assert.match(wip.output, /not a Conventional Commit: "wip"/);

    const fixup = git(dir, ['commit', '-m', 'fixup! foo']);
    assert.equal(fixup.status, 1);
    assert.match(fixup.output, /not a Conventional Commit: "fixup! foo"/);
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'feat: bootstrap');

    const ok = git(dir, ['commit', '-m', 'feat: ok']);
    assert.equal(ok.status, 0);
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'feat: ok');
  });

  it('blocks hand-edited version files while allowing dependency-only package.json edits', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'hook-version'));
    runCli(dir, ['init', '--yes', '--no-commit']);
    writeVersions(dir, '1.0.0');
    git(dir, ['add', '-A']);
    assert.equal(git(dir, ['commit', '-m', 'feat: bootstrap']).status, 0);
    git(dir, ['switch', '-q', '-c', 'feat/versions']);

    for (const file of ['package.json', 'pyproject.toml', 'Cargo.toml', 'VERSION']) {
      bumpVersionFile(path.join(dir, file), '1.0.1');
      git(dir, ['add', '--', file]);
      const before = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
      const res = git(dir, ['commit', '-m', `feat: bump ${file}`]);
      assert.equal(res.status, 1);
      assert.ok(res.output.includes(file));
      assert.match(res.output, /outside a release commit/);
      assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), before);
      git(dir, ['checkout', '-q', 'HEAD', '--', file]);
    }

    const pkgPath = path.join(dir, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    pkg.dependencies['left-pad'] = '1.2.3';
    writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');
    git(dir, ['add', 'package.json']);
    const depRes = git(dir, ['commit', '-m', 'chore: bump left-pad']);
    assert.equal(depRes.status, 0);
    assert.equal(JSON.parse(readFileSync(pkgPath, 'utf8')).version, '1.0.0');
  });

  it('handles initial version introduction, matching manifests, deletions, and releases', (t) => {
    const work = createTempWork(t);
    const dir = path.join(work, 'hook-initial-version');
    runCli(work, ['init', 'hook-initial-version', '--yes']);
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'chore: initialize repository');
    git(dir, ['switch', '-q', '-c', 'feat/prompt-proxy']);

    writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "x"\nversion = "not-semver"\nedition = "2021"\n');
    git(dir, ['add', 'Cargo.toml']);
    const before = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    const badSemver = git(dir, ['commit', '-m', 'feat: add broken cargo']);
    assert.equal(badSemver.status, 1);
    assert.match(badSemver.output, /not MAJOR\.MINOR\.PATCH/);
    assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), before);

    writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n');
    writePackage(dir, '0.2.0');
    git(dir, ['add', 'Cargo.toml', 'package.json']);
    const disagree = git(dir, ['commit', '-m', 'feat: add disagreeing manifests']);
    assert.equal(disagree.status, 1);
    assert.match(disagree.output, /version fields disagree/);
    assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), before);
    git(dir, ['reset', '-q', 'HEAD', '--', 'package.json']);
    rmSync(path.join(dir, 'package.json'));

    const relEnv = makeTestEnv({ STRICT_GIT_REPO_RELEASE: '1' });
    const relAdd = git(dir, ['commit', '-m', 'chore(release): v0.1.0'], { env: relEnv });
    assert.equal(relAdd.status, 1);
    assert.match(relAdd.output, /only change an existing version field/);
    assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), before);

    assert.equal(git(dir, ['commit', '-m', 'feat: add x']).status, 0);
    assert.equal(git(dir, ['log', '-1', '--format=%s']).stdout.trim(), 'feat: add x');
    assert.equal(runCli(dir, ['check', '--base', 'main', '--pr-title', 'feat: add x']).status, 0);

    writePackage(dir, '0.1.0');
    git(dir, ['add', 'package.json']);
    assert.equal(git(dir, ['commit', '-m', 'feat: add matching package.json']).status, 0);

    writeFileSync(path.join(dir, 'pyproject.toml'), '[project]\nname = "x"\nversion = "0.2.0"\n');
    git(dir, ['add', 'pyproject.toml']);
    const beforePy = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    const mismatchPy = git(dir, ['commit', '-m', 'feat: add mismatched pyproject.toml']);
    assert.equal(mismatchPy.status, 1);
    assert.match(mismatchPy.output, /outside a release commit/);
    assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), beforePy);
    git(dir, ['reset', '-q', 'HEAD', '--', 'pyproject.toml']);
    rmSync(path.join(dir, 'pyproject.toml'));

    bumpVersionFile(path.join(dir, 'Cargo.toml'), '0.1.1');
    git(dir, ['add', 'Cargo.toml']);
    const handCargo = git(dir, ['commit', '-m', 'feat: bump cargo manually']);
    assert.equal(handCargo.status, 1);
    assert.match(handCargo.output, /outside a release commit/);
    git(dir, ['checkout', '-q', 'HEAD', '--', 'Cargo.toml']);

    git(dir, ['rm', '-q', 'Cargo.toml']);
    const delCargo = git(dir, ['commit', '-m', 'chore: remove cargo']);
    assert.equal(delCargo.status, 1);
    assert.match(delCargo.output, /deletes Cargo\.toml outside a release commit/);
    git(dir, ['reset', '-q', 'HEAD', '--', 'Cargo.toml']);
    git(dir, ['checkout', '-q', 'HEAD', '--', 'Cargo.toml']);

    assert.equal(runCli(dir, ['check', '--base', 'main', '--pr-title', 'feat: add x']).status, 0);

    git(dir, ['switch', '-q', 'main']);
    assert.equal(git(dir, ['merge', '--no-ff', 'feat/prompt-proxy', '-m', "Merge branch 'feat/prompt-proxy'"]).status, 0);
    const docMerge = doctorJson(dir, ['--offline', '--strict']);
    assert.equal(docMerge.status, 0);
    assert.equal(findCheck(docMerge.report, 'versionHygiene')?.status, 'PASS');

    assert.equal(runCli(dir, ['release', 'patch']).status, 0);
    assert.match(readFileSync(path.join(dir, 'Cargo.toml'), 'utf8'), /^version = "0\.1\.1"$/m);
    assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).version, '0.1.1');
    assert.equal(runCli(dir, ['check', '--tag', 'v0.1.1']).status, 0);

    const docRel = doctorJson(dir, ['--offline', '--strict']);
    assert.equal(docRel.status, 0);
    assert.equal(findCheck(docRel.report, 'versionHygiene')?.status, 'PASS');
    assert.equal(findCheck(docRel.report, 'releaseTags')?.status, 'PASS');

    writeFileSync(path.join(dir, 'pyproject.toml'), '[project]\nname = "x"\nversion = "0.1.2"\n');
    bumpVersionFile(path.join(dir, 'Cargo.toml'), '0.1.2');
    bumpVersionFile(path.join(dir, 'package.json'), '0.1.2');
    git(dir, ['add', 'Cargo.toml', 'package.json', 'pyproject.toml']);
    const beforeRelAdd = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    const relAddPy = git(dir, ['commit', '-m', 'chore(release): v0.1.2'], { env: relEnv });
    assert.equal(relAddPy.status, 1);
    assert.match(relAddPy.output, /only change an existing version field/);
    assert.equal(git(dir, ['rev-parse', 'HEAD']).stdout.trim(), beforeRelAdd);
    git(dir, ['reset', '-q', '--hard', 'HEAD']);
    rmSync(path.join(dir, 'pyproject.toml'), { force: true });

    bumpVersionFile(path.join(dir, 'Cargo.toml'), '0.1.0');
    bumpVersionFile(path.join(dir, 'package.json'), '0.1.0');
    git(dir, ['add', 'Cargo.toml', 'package.json']);
    const regRel = git(dir, ['commit', '-m', 'chore(release): v0.1.0'], { env: relEnv });
    assert.equal(regRel.status, 1);
    assert.match(regRel.output, /must increase/);
    git(dir, ['reset', '-q', '--hard', 'HEAD']);

    const pkgDir = path.join(work, 'hook-initial-pkg');
    runCli(work, ['init', 'hook-initial-pkg', '--yes']);
    git(pkgDir, ['switch', '-q', '-c', 'feat/add-pkg']);
    writePackage(pkgDir, '0.1.0');
    git(pkgDir, ['add', 'package.json']);
    assert.equal(git(pkgDir, ['commit', '-m', 'feat: add package.json']).status, 0);
    assert.equal(runCli(pkgDir, ['check', '--base', 'main', '--pr-title', 'feat: add package.json']).status, 0);
    git(pkgDir, ['switch', '-q', '-c', 'feat/sneak-after-init']);
    bumpVersionFile(path.join(pkgDir, 'package.json'), '0.2.0');
    git(pkgDir, ['add', 'package.json']);
    git(pkgDir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'feat: sneak bump after init']);
    const sneakCheck = runCli(pkgDir, ['check', '--base', 'main', '--pr-title', 'feat: sneak bump after init']);
    assert.equal(sneakCheck.status, 1);
    assert.match(sneakCheck.output, /outside a release commit/);
    git(pkgDir, ['switch', '-q', 'main']);
    git(pkgDir, ['merge', '-q', '--ff-only', 'feat/add-pkg']);
    const ffDoc = doctorJson(pkgDir, ['--offline', '--strict']);
    assert.equal(ffDoc.status, 0);
    assert.equal(findCheck(ffDoc.report, 'versionHygiene')?.status, 'PASS');

    const plainDir = path.join(work, 'hook-initial-release-plain');
    runCli(work, ['init', 'hook-initial-release-plain', '--yes']);
    assert.equal(runCli(plainDir, ['release', 'patch']).status, 0);
    assert.equal(readFileSync(path.join(plainDir, 'VERSION'), 'utf8').trim(), '0.0.1');
    assert.equal(runCli(plainDir, ['check', '--tag', 'v0.0.1']).status, 0);
    const plainDoc = doctorJson(plainDir, ['--offline', '--strict']);
    assert.equal(plainDoc.status, 0);
    assert.equal(findCheck(plainDoc.report, 'versionHygiene')?.status, 'PASS');
    assert.equal(findCheck(plainDoc.report, 'releaseTags')?.status, 'PASS');
  });

  it('allows clean no-ff merges, blocks merge-time version edits, and blocks extra files in release commit-msg', (t) => {
    const work = createTempWork(t);

    const mergeDir = newGitRepo(path.join(work, 'hook-merge'));
    runCli(mergeDir, ['init', '--yes', '--no-commit']);
    writePackage(mergeDir, '1.0.0');
    writeFileSync(path.join(mergeDir, 'README'), 'base\n');
    git(mergeDir, ['add', '-A']);
    assert.equal(git(mergeDir, ['commit', '-m', 'feat: bootstrap']).status, 0);

    git(mergeDir, ['switch', '-q', '-c', 'feat/merge1']);
    writeFileSync(path.join(mergeDir, 'merged.txt'), 'merged\n');
    git(mergeDir, ['add', 'merged.txt']);
    assert.equal(git(mergeDir, ['commit', '-m', 'feat: prepare merge']).status, 0);
    git(mergeDir, ['switch', '-q', 'main']);
    const mergeOk = git(mergeDir, ['merge', '--no-ff', 'feat/merge1', '-m', "Merge branch 'feat/merge1'"]);
    assert.equal(mergeOk.status, 0);
    assert.equal(git(mergeDir, ['log', '-1', '--format=%s']).stdout.trim(), "Merge branch 'feat/merge1'");

    const mergeHead = git(mergeDir, ['rev-parse', 'HEAD']).stdout.trim();
    git(mergeDir, ['switch', '-q', '-c', 'feat/merge2']);
    writeFileSync(path.join(mergeDir, 'more.txt'), 'more\n');
    git(mergeDir, ['add', 'more.txt']);
    assert.equal(git(mergeDir, ['commit', '-m', 'feat: more merge']).status, 0);
    git(mergeDir, ['switch', '-q', 'main']);
    git(mergeDir, ['merge', '--no-ff', '--no-commit', 'feat/merge2']);
    bumpVersionFile(path.join(mergeDir, 'package.json'), '9.9.9');
    git(mergeDir, ['add', 'package.json']);
    const badMerge = git(mergeDir, ['commit', '-m', "Merge branch 'feat/merge2'"]);
    assert.equal(badMerge.status, 1);
    assert.match(badMerge.output, /outside a release commit/);
    assert.equal(git(mergeDir, ['rev-parse', 'HEAD']).stdout.trim(), mergeHead);
    git(mergeDir, ['merge', '--abort']);

    const relMsgDir = newGitRepo(path.join(work, 'hook-release-msg'));
    runCli(relMsgDir, ['init', '--yes', '--no-commit']);
    writeVersions(relMsgDir, '1.0.0');
    git(relMsgDir, ['add', '-A']);
    assert.equal(git(relMsgDir, ['commit', '-m', 'feat: bootstrap']).status, 0);
    git(relMsgDir, ['switch', '-q', '-c', 'feat/release']);
    for (const file of ['package.json', 'pyproject.toml', 'Cargo.toml', 'VERSION']) {
      bumpVersionFile(path.join(relMsgDir, file), '1.0.1');
    }
    writeFileSync(path.join(relMsgDir, 'notes.txt'), 'notes\n');
    git(relMsgDir, ['add', 'package.json', 'pyproject.toml', 'Cargo.toml', 'VERSION', 'notes.txt']);
    const beforeRel = git(relMsgDir, ['rev-parse', 'HEAD']).stdout.trim();
    const relEnv = makeTestEnv({ STRICT_GIT_REPO_RELEASE: '1' });
    const badRelMsg = git(relMsgDir, ['commit', '-m', 'chore(release): v1.0.1'], { env: relEnv });
    assert.equal(badRelMsg.status, 1);
    assert.match(badRelMsg.output, /\[commit-msg\]/);
    assert.match(badRelMsg.output, /notes\.txt/);
    assert.match(badRelMsg.output, /may only change version files/);
    assert.equal(git(relMsgDir, ['rev-parse', 'HEAD']).stdout.trim(), beforeRel);
  });

  it('enforces pre-push rules on main, deletes, and release tags', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'hook-push'));
    const remote = path.join(work, 'push-remote.git');
    assert.equal(git(work, ['init', '-q', '--bare', '-b', 'main', remote]).status, 0);

    runCli(dir, ['init', '--yes', '--no-commit']);
    writeVersions(dir, '1.0.0');
    writeFileSync(path.join(dir, 'README'), 'hello\n');
    git(dir, ['add', '-A']);
    assert.equal(git(dir, ['commit', '-m', 'feat: bootstrap']).status, 0);
    git(dir, ['remote', 'add', 'origin', remote]);

    assert.equal(git(dir, ['push', 'origin', 'main']).status, 0);

    git(dir, ['switch', '-q', '-c', 'feat/push']);
    writeFileSync(path.join(dir, 'side.txt'), 'side\n');
    git(dir, ['add', 'side.txt']);
    assert.equal(git(dir, ['commit', '-m', 'feat: side work']).status, 0);
    git(dir, ['switch', '-q', 'main']);
    assert.equal(git(dir, ['merge', '--no-ff', 'feat/push', '-m', "Merge branch 'feat/push'"]).status, 0);
    assert.equal(git(dir, ['push', 'origin', 'main']).status, 0);

    const localMain = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
    const remoteMain = git(dir, ['ls-remote', 'origin', 'refs/heads/main']).stdout.split(/\s+/)[0];
    assert.equal(remoteMain, localMain);

    git(dir, ['reset', '-q', '--hard', 'HEAD~1']);
    const forcePush = git(dir, ['push', '--force', 'origin', 'main']);
    assert.equal(forcePush.status, 1);
    assert.match(forcePush.output, /force-push to 'main' is not allowed/);
    assert.equal(git(dir, ['ls-remote', 'origin', 'refs/heads/main']).stdout.split(/\s+/)[0], localMain);

    git(dir, ['reset', '-q', '--hard', 'origin/main']);
    const delMain = git(dir, ['push', 'origin', '--delete', 'main']);
    assert.equal(delMain.status, 1);
    assert.match(delMain.output, /deleting 'main' is not allowed/);
    assert.equal(git(dir, ['ls-remote', 'origin', 'refs/heads/main']).stdout.split(/\s+/)[0], localMain);

    git(dir, ['tag', 'v9.9.9']);
    const badTagPush = git(dir, ['push', 'origin', 'v9.9.9']);
    assert.equal(badTagPush.status, 1);
    assert.match(badTagPush.output, /tag v9\.9\.9 points at/);
    assert.equal(git(dir, ['ls-remote', 'origin', 'refs/tags/v9.9.9']).stdout.trim(), '');
    git(dir, ['tag', '-d', 'v9.9.9']);

    assert.equal(runCli(dir, ['release', 'patch']).status, 0);
    assert.equal(git(dir, ['push', 'origin', 'v1.0.1']).status, 0);
    assert.notEqual(git(dir, ['ls-remote', 'origin', 'refs/tags/v1.0.1']).stdout.trim(), '');
  });
});
