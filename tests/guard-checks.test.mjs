import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  bumpVersionFile,
  createTempWork,
  git,
  newGitRepo,
  qcommit,
  runCli,
  writePackage,
} from './helpers.mjs';

describe('guard-checks (check command)', () => {
  it('validates commit ranges, json output, PR title, and mutually exclusive range flags', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'check-ok'));
    writePackage(dir, '1.0.0');
    git(dir, ['add', 'package.json']);
    qcommit(dir, 'feat: initial app');
    writeFileSync(path.join(dir, 'notes.txt'), 'notes\n');
    git(dir, ['add', 'notes.txt']);
    qcommit(dir, 'docs: add notes');

    const baseRes = runCli(dir, ['check', '--base', 'HEAD~1']);
    assert.equal(baseRes.status, 0);
    assert.match(baseRes.output, /check: ok/);

    const rangeRes = runCli(dir, ['check', '--range', 'HEAD~1..HEAD']);
    assert.equal(rangeRes.status, 0);

    const defaultRes = runCli(dir, ['check']);
    assert.equal(defaultRes.status, 0);

    const jsonRes = runCli(dir, ['check', '--json', '--base', 'HEAD~1']);
    assert.equal(jsonRes.status, 0);
    const report = JSON.parse(jsonRes.stdout);
    assert.deepEqual(Object.keys(report).sort(), ['failures', 'ok']);
    assert.equal(report.ok, true);
    assert.equal(report.failures.length, 0);

    const badTitle = runCli(dir, ['check', '--base', 'HEAD~1', '--pr-title', 'update stuff']);
    assert.equal(badTitle.status, 1);
    assert.match(badTitle.output, /PR title is not a Conventional Commit/);

    const okTitle = runCli(dir, ['check', '--base', 'HEAD~1', '--pr-title', 'docs: add notes']);
    assert.equal(okTitle.status, 0);

    const bothFlags = runCli(dir, ['check', '--base', 'HEAD~1', '--range', 'HEAD~1..HEAD']);
    assert.equal(bothFlags.status, 1);
    assert.match(bothFlags.output, /pass either --base or --range/);
  });

  it('rejects non-Conventional commits, hand-edited versions, regressions, and extra files in release commits', (t) => {
    const work = createTempWork(t);

    const checkBad = newGitRepo(path.join(work, 'check-bad'));
    writeFileSync(path.join(checkBad, 'README'), 'bad\n');
    git(checkBad, ['add', 'README']);
    qcommit(checkBad, 'feat: initial app');
    git(checkBad, ['commit', '--allow-empty', '-qm', 'wip']);
    const badRes = runCli(checkBad, ['check', '--base', 'HEAD~1']);
    assert.equal(badRes.status, 1);
    assert.match(badRes.output, /not a Conventional Commit/);

    const checkHand = newGitRepo(path.join(work, 'check-hand'));
    writePackage(checkHand, '1.0.0');
    git(checkHand, ['add', 'package.json']);
    qcommit(checkHand, 'feat: initial app');
    bumpVersionFile(path.join(checkHand, 'package.json'), '1.0.1');
    git(checkHand, ['add', 'package.json']);
    qcommit(checkHand, 'feat: bump version');
    const handRes = runCli(checkHand, ['check', '--base', 'HEAD~1']);
    assert.equal(handRes.status, 1);
    assert.match(handRes.output, /outside a release commit/);

    const checkReg = newGitRepo(path.join(work, 'check-regression'));
    writePackage(checkReg, '1.0.1');
    git(checkReg, ['add', 'package.json']);
    qcommit(checkReg, 'feat: initial app');
    bumpVersionFile(path.join(checkReg, 'package.json'), '1.0.0');
    git(checkReg, ['add', 'package.json']);
    qcommit(checkReg, 'chore(release): v1.0.0');
    const regRes = runCli(checkReg, ['check', '--base', 'HEAD~1']);
    assert.equal(regRes.status, 1);
    assert.match(regRes.output, /regressed from 1\.0\.1 to 1\.0\.0/);

    const checkExtra = newGitRepo(path.join(work, 'check-extra'));
    writePackage(checkExtra, '1.0.0');
    git(checkExtra, ['add', 'package.json']);
    qcommit(checkExtra, 'feat: initial app');
    bumpVersionFile(path.join(checkExtra, 'package.json'), '1.0.1');
    mkdirSync(path.join(checkExtra, 'scripts'), { recursive: true });
    writeFileSync(path.join(checkExtra, 'scripts/build.sh'), 'echo build\n');
    git(checkExtra, ['add', 'package.json', 'scripts/build.sh']);
    qcommit(checkExtra, 'chore(release): v1.0.1');

    const extraRes = runCli(checkExtra, ['check', '--base', 'HEAD~1']);
    assert.equal(extraRes.status, 1);
    assert.match(extraRes.output, /scripts\/build\.sh/);

    const extraJson = runCli(checkExtra, ['check', '--json', '--base', 'HEAD~1']);
    assert.equal(extraJson.status, 1);
    const report = JSON.parse(extraJson.stdout);
    assert.equal(report.ok, false);
    assert.ok(report.failures[0]?.rule);
    assert.ok(report.failures[0]?.message);
  });

  it('handles multi-release PRs, no-ff merge version edits, and --tag validation', (t) => {
    const work = createTempWork(t);

    const multi = newGitRepo(path.join(work, 'check-multi-release'));
    writePackage(multi, '1.0.0');
    git(multi, ['add', 'package.json']);
    qcommit(multi, 'feat: initial app');
    for (const version of ['1.0.1', '1.0.2']) {
      bumpVersionFile(path.join(multi, 'package.json'), version);
      git(multi, ['add', 'package.json']);
      qcommit(multi, `chore(release): v${version}`);
    }
    const multiOk = runCli(multi, ['check', '--base', 'HEAD~2', '--pr-title', 'chore(release): v1.0.2']);
    assert.equal(multiOk.status, 0);
    assert.match(multiOk.output, /check: ok/);
    const multiOld = runCli(multi, ['check', '--base', 'HEAD~2', '--pr-title', 'chore(release): v1.0.1']);
    assert.equal(multiOld.status, 1);
    assert.match(multiOld.output, /chore\(release\): v1\.0\.2/);

    const merge = newGitRepo(path.join(work, 'check-merge-version'));
    writePackage(merge, '1.0.0');
    git(merge, ['add', 'package.json']);
    qcommit(merge, 'feat: initial app');
    git(merge, ['switch', '-q', '-c', 'feat/merge-version']);
    bumpVersionFile(path.join(merge, 'package.json'), '1.0.1');
    git(merge, ['add', 'package.json']);
    qcommit(merge, 'feat: bump on branch');
    git(merge, ['switch', '-q', 'main']);
    git(merge, ['merge', '--no-ff', 'feat/merge-version', '-qm', "Merge branch 'feat/merge-version'"]);
    const mergeRes = runCli(merge, ['check', '--base', 'HEAD~1']);
    assert.equal(mergeRes.status, 1);
    assert.match(mergeRes.output, /outside a release commit/);

    const tagBad = newGitRepo(path.join(work, 'tag-bad'));
    writePackage(tagBad, '1.0.0');
    git(tagBad, ['add', 'package.json']);
    qcommit(tagBad, 'feat: initial app');
    git(tagBad, ['tag', 'v1.2.3']);
    const badTagRes = runCli(tagBad, ['check', '--tag', 'v1.2.3']);
    assert.equal(badTagRes.status, 1);
    assert.match(badTagRes.output, /not "chore\(release\): v1\.2\.3"/);

    const tagOk = newGitRepo(path.join(work, 'tag-ok'));
    writePackage(tagOk, '1.0.0');
    git(tagOk, ['add', 'package.json']);
    qcommit(tagOk, 'feat: initial app');
    bumpVersionFile(path.join(tagOk, 'package.json'), '1.0.1');
    git(tagOk, ['add', 'package.json']);
    qcommit(tagOk, 'chore(release): v1.0.1');
    git(tagOk, ['tag', '-a', 'v1.0.1', '-m', 'v1.0.1']);

    const okTagRes = runCli(tagOk, ['check', '--tag', 'v1.0.1']);
    assert.equal(okTagRes.status, 0);
    assert.match(okTagRes.output, /check: ok/);

    const okTagJson = runCli(tagOk, ['check', '--tag', 'v1.0.1', '--json']);
    assert.equal(okTagJson.status, 0);
    const tagReport = JSON.parse(okTagJson.stdout);
    assert.equal(tagReport.ok, true);
    assert.deepEqual(tagReport.failures, []);
  });
});
