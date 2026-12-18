import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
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
  qcommit,
  runCli,
  writePackage,
  writeVersions,
} from './helpers.mjs';

function seedLegacyHistory(dir) {
  newGitRepo(dir);
  writeVersions(dir, '0.1.0');
  writeFileSync(path.join(dir, 'README.md'), '# Demo\n');
  git(dir, ['add', '-A']);
  qcommit(dir, 'chore(release): v0.1.0');
  git(dir, ['tag', '-a', 'v0.1.0', '-m', 'v0.1.0']);
}

function addCleanRelease(dir) {
  assert.equal(runCli(dir, ['init', '--yes']).status, 0);
  git(dir, ['switch', '-q', '-c', 'feat/clean-setup']);
  git(dir, ['add', '-A']);
  qcommit(dir, 'chore: install guardrails');
  git(dir, ['switch', '-q', 'main']);
  git(dir, ['merge', '--no-ff', 'feat/clean-setup', '-qm', 'Merge pull request #2 from feat/clean-setup']);
  assert.equal(runCli(dir, ['release', 'minor']).status, 0);
}

describe('doctor', () => {
  it('reports empty repo, .claude hint, and non-git directories', (t) => {
    const work = createTempWork(t);

    const emptyDir = newGitRepo(path.join(work, 'doctor-empty'));
    assert.equal(runCli(emptyDir, ['doctor']).status, 0);
    const emptyDoc = doctorJson(emptyDir);
    assert.equal(emptyDoc.report.ok, true);
    assert.equal(emptyDoc.report.examined, 0);
    assert.equal(emptyDoc.report.summary.fail, 0);
    assert.equal(emptyDoc.report.summary.warn, 0);
    assert.equal(findCheck(emptyDoc.report, 'branchWorkflow')?.status, 'INFO');
    assert.match(findCheck(emptyDoc.report, 'branchWorkflow')?.detail || '', /no commits yet/);
    assert.equal(findCheck(emptyDoc.report, 'commitMessages')?.status, 'INFO');
    assert.equal(findCheck(emptyDoc.report, 'versionHygiene')?.status, 'INFO');
    assert.equal(findCheck(emptyDoc.report, 'releaseTags')?.status, 'INFO');
    assert.match(findCheck(emptyDoc.report, 'releaseTags')?.detail || '', /no v\* tags yet/);
    assert.equal(findCheck(emptyDoc.report, 'agentInstructions')?.status, 'MISS');
    assert.equal(findCheck(emptyDoc.report, 'localHooks')?.status, 'MISS');
    assert.equal(findCheck(emptyDoc.report, 'agentToolGuard')?.status, 'INFO');
    assert.match(findCheck(emptyDoc.report, 'agentToolGuard')?.detail || '', /--claude-hooks/);
    assert.equal(
      emptyDoc.report.nextStep,
      'run `npx strict-git-repo init` to set up solo Git workflow guardrails.'
    );

    const claudeHintDir = newGitRepo(path.join(work, 'doctor-claude-hint'));
    runCli(claudeHintDir, ['init', '--yes']);
    mkdirSync(path.join(claudeHintDir, '.claude'), { recursive: true });
    const hintDoc = doctorJson(claudeHintDir, ['--offline']);
    assert.equal(findCheck(hintDoc.report, 'agentToolGuard')?.status, 'MISS');
    assert.match(findCheck(hintDoc.report, 'agentToolGuard')?.detail || '', /init --claude-hooks/);
    assert.equal(
      hintDoc.report.nextStep,
      'run `npx strict-git-repo init --claude-hooks` to add Claude Code Bash hooks.'
    );

    const codexHintDir = newGitRepo(path.join(work, 'doctor-codex-hint'));
    runCli(codexHintDir, ['init', '--yes']);
    mkdirSync(path.join(codexHintDir, '.codex'), { recursive: true });
    const codexHint = doctorJson(codexHintDir, ['--offline']);
    assert.equal(findCheck(codexHint.report, 'agentToolGuard')?.status, 'MISS');
    assert.match(findCheck(codexHint.report, 'agentToolGuard')?.detail || '', /--codex-hooks/);
    assert.match(codexHint.report.nextStep, /init --codex-hooks/);

    const cursorHintDir = newGitRepo(path.join(work, 'doctor-cursor-hint'));
    runCli(cursorHintDir, ['init', '--yes']);
    mkdirSync(path.join(cursorHintDir, '.cursor'), { recursive: true });
    const cursorHint = doctorJson(cursorHintDir, ['--offline']);
    assert.equal(findCheck(cursorHint.report, 'agentToolGuard')?.status, 'MISS');
    assert.match(findCheck(cursorHint.report, 'agentToolGuard')?.detail || '', /--cursor-hooks/);
    assert.match(cursorHint.report.nextStep, /init --cursor-hooks/);

    const notGit = path.join(work, 'not-a-repo');
    mkdirSync(notGit, { recursive: true });
    const ngJson = runCli(notGit, ['doctor', '--json']);
    assert.equal(ngJson.status, 0);
    const ngReport = JSON.parse(ngJson.stdout);
    assert.equal(ngReport.ok, false);
    assert.match(ngReport.error, /not a git repository/);
    assert.equal(ngReport.exitCode, 0);
    const ngHuman = runCli(notGit, ['doctor']);
    assert.equal(ngHuman.status, 0);
    assert.match(ngHuman.output, /not a git repository/);
    assert.equal(existsSync(path.join(notGit, '.git')), false);
  });

  it('evaluates branch workflow, commit messages, and --commits window', (t) => {
    const work = createTempWork(t);

    const freshDir = newGitRepo(path.join(work, 'doctor-fresh'));
    for (let n = 1; n <= 3; n += 1) {
      writeFileSync(path.join(freshDir, 'notes.txt'), `commit ${n}\n`, { flag: 'a' });
      git(freshDir, ['add', 'notes.txt']);
      qcommit(freshDir, `feat: commit ${n}`);
    }
    const freshDoc = doctorJson(freshDir);
    assert.equal(findCheck(freshDoc.report, 'branchWorkflow')?.status, 'PASS');
    assert.match(findCheck(freshDoc.report, 'branchWorkflow')?.detail || '', /3 commits on a new repository/);
    assert.equal(findCheck(freshDoc.report, 'commitMessages')?.status, 'PASS');
    assert.equal(freshDoc.report.summary.warn, 0);
    assert.equal(freshDoc.report.summary.fail, 0);
    assert.equal(findCheck(freshDoc.report, 'releaseTags')?.status, 'INFO');

    const directDir = newGitRepo(path.join(work, 'doctor-direct'));
    for (let n = 1; n <= 4; n += 1) {
      writeFileSync(path.join(directDir, 'notes.txt'), `direct ${n}\n`, { flag: 'a' });
      git(directDir, ['add', 'notes.txt']);
      qcommit(directDir, `feat: direct ${n}`);
    }
    const directDoc = doctorJson(directDir);
    assert.equal(findCheck(directDoc.report, 'branchWorkflow')?.status, 'WARN');
    assert.match(findCheck(directDoc.report, 'branchWorkflow')?.detail || '', /4\/4 commits landed directly on main/);
    assert.equal(runCli(directDir, ['doctor', '--strict']).status, 0);

    const intDir = newGitRepo(path.join(work, 'doctor-integrated'));
    writeFileSync(path.join(intDir, 'a.txt'), 'a\n');
    git(intDir, ['add', 'a.txt']);
    qcommit(intDir, 'feat: ship a (#11)');
    writeFileSync(path.join(intDir, 'b.txt'), 'b\n');
    git(intDir, ['add', 'b.txt']);
    qcommit(intDir, 'feat: ship b (#12)');
    for (const name of ['c', 'd']) {
      git(intDir, ['switch', '-q', '-c', `feat/${name}`]);
      writeFileSync(path.join(intDir, `${name}.txt`), `${name}\n`);
      git(intDir, ['add', `${name}.txt`]);
      qcommit(intDir, `feat: ship ${name}`);
      git(intDir, ['switch', '-q', 'main']);
      git(intDir, ['merge', '--no-ff', `feat/${name}`, '-qm', `Merge branch 'feat/${name}'`]);
    }
    const intDoc = doctorJson(intDir);
    assert.equal(findCheck(intDoc.report, 'branchWorkflow')?.status, 'PASS');
    assert.match(findCheck(intDoc.report, 'branchWorkflow')?.detail || '', /4\/4 commits arrived through pull requests/);

    const dirtyDir = newGitRepo(path.join(work, 'doctor-dirty'));
    for (let n = 1; n <= 4; n += 1) {
      writeFileSync(path.join(dirtyDir, 'notes.txt'), `squash ${n}\n`, { flag: 'a' });
      git(dirtyDir, ['add', 'notes.txt']);
      qcommit(dirtyDir, `feat: landed (#${n})`);
    }
    assert.equal(findCheck(doctorJson(dirtyDir).report, 'branchWorkflow')?.status, 'PASS');
    writeFileSync(path.join(dirtyDir, 'notes.txt'), 'dirty\n', { flag: 'a' });
    const dirtyDoc = doctorJson(dirtyDir);
    assert.equal(findCheck(dirtyDoc.report, 'branchWorkflow')?.status, 'WARN');
    assert.match(findCheck(dirtyDoc.report, 'branchWorkflow')?.detail || '', /uncommitted changes on main/);

    const msgPass = newGitRepo(path.join(work, 'doctor-msgs-pass'));
    for (let n = 1; n <= 4; n += 1) {
      writeFileSync(path.join(msgPass, 'notes.txt'), `good ${n}\n`, { flag: 'a' });
      git(msgPass, ['add', 'notes.txt']);
      qcommit(msgPass, `feat: good ${n}`);
    }
    const msgPassItem = findCheck(doctorJson(msgPass).report, 'commitMessages');
    assert.equal(msgPassItem?.status, 'PASS');
    assert.match(msgPassItem?.detail || '', /4\/4 follow Conventional Commits/);
    assert.doesNotMatch(msgPassItem?.detail || '', /\(e\.g\./);

    const msgWarn = newGitRepo(path.join(work, 'doctor-msgs-warn'));
    for (const msg of ['feat: one', 'fix: two', 'wip', 'nope']) {
      writeFileSync(path.join(msgWarn, 'notes.txt'), `${msg}\n`, { flag: 'a' });
      git(msgWarn, ['add', 'notes.txt']);
      qcommit(msgWarn, msg);
    }
    const msgWarnItem = findCheck(doctorJson(msgWarn).report, 'commitMessages');
    assert.equal(msgWarnItem?.status, 'WARN');
    assert.match(msgWarnItem?.detail || '', /2\/4 follow Conventional Commits/);
    assert.match(msgWarnItem?.detail || '', /"wip"/);

    const msgFail = newGitRepo(path.join(work, 'doctor-msgs-fail'));
    for (const msg of ['feat: keep', 'wip', 'nope', 'later']) {
      writeFileSync(path.join(msgFail, 'notes.txt'), `${msg}\n`, { flag: 'a' });
      git(msgFail, ['add', 'notes.txt']);
      qcommit(msgFail, msg);
    }
    const msgFailItem = findCheck(doctorJson(msgFail).report, 'commitMessages');
    assert.equal(msgFailItem?.status, 'FAIL');
    assert.match(msgFailItem?.detail || '', /"wip"/);
    assert.match(msgFailItem?.detail || '', /[0-9a-f]{7} "wip"/);
    assert.equal(runCli(msgFail, ['doctor']).status, 0);
    assert.equal(runCli(msgFail, ['doctor', '--strict']).status, 1);
    assert.equal(doctorJson(msgFail, ['--strict']).report.exitCode, 1);

    const windowDir = newGitRepo(path.join(work, 'doctor-window'));
    for (const msg of ['wip one', 'wip two', 'wip three', 'feat: new one', 'feat: new two']) {
      writeFileSync(path.join(windowDir, 'notes.txt'), `${msg}\n`, { flag: 'a' });
      git(windowDir, ['add', 'notes.txt']);
      qcommit(windowDir, msg);
    }
    const winDoc = doctorJson(windowDir, ['--commits', '2']);
    assert.equal(winDoc.report.commits, 2);
    assert.equal(winDoc.report.examined, 2);
    assert.equal(findCheck(winDoc.report, 'commitMessages')?.status, 'PASS');
    assert.equal(findCheck(doctorJson(windowDir).report, 'commitMessages')?.status, 'FAIL');

    const badCommits = runCli(windowDir, ['doctor', '--commits', 'abc']);
    assert.equal(badCommits.status, 1);
    assert.match(badCommits.output, /--commits requires a non-negative integer/);
  });

  it('evaluates version hygiene, release tags, legacy downgrade, and --since', (t) => {
    const work = createTempWork(t);

    const hygieneOk = newGitRepo(path.join(work, 'doctor-hygiene-ok'));
    writeVersions(hygieneOk, '1.0.0');
    git(hygieneOk, ['add', '-A']);
    qcommit(hygieneOk, 'feat: initial app');
    const pkg = JSON.parse(readFileSync(path.join(hygieneOk, 'package.json'), 'utf8'));
    pkg.dependencies['left-pad'] = '1.2.3';
    writeFileSync(path.join(hygieneOk, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
    git(hygieneOk, ['add', 'package.json']);
    qcommit(hygieneOk, 'chore: bump left-pad');
    writeFileSync(
      path.join(hygieneOk, 'pyproject.toml'),
      readFileSync(path.join(hygieneOk, 'pyproject.toml'), 'utf8').replace('demo tool', 'renamed tool')
    );
    git(hygieneOk, ['add', 'pyproject.toml']);
    qcommit(hygieneOk, 'docs: edit description');
    const okHygiene = findCheck(doctorJson(hygieneOk).report, 'versionHygiene');
    assert.equal(okHygiene?.status, 'PASS');
    assert.match(okHygiene?.detail || '', /version fields are release-only/);

    const hygieneEdit = newGitRepo(path.join(work, 'doctor-hygiene-edit'));
    writePackage(hygieneEdit, '1.0.0');
    git(hygieneEdit, ['add', 'package.json']);
    qcommit(hygieneEdit, 'feat: initial app');
    bumpVersionFile(path.join(hygieneEdit, 'package.json'), '1.0.1');
    git(hygieneEdit, ['add', 'package.json']);
    qcommit(hygieneEdit, 'feat: sneak a version');
    const editHygiene = findCheck(doctorJson(hygieneEdit).report, 'versionHygiene');
    assert.equal(editHygiene?.status, 'FAIL');
    assert.match(editHygiene?.detail || '', /edited package\.json version/);

    const hygieneDel = newGitRepo(path.join(work, 'doctor-hygiene-delete'));
    writeFileSync(path.join(hygieneDel, 'VERSION'), '1.0.0\n');
    git(hygieneDel, ['add', 'VERSION']);
    qcommit(hygieneDel, 'feat: initial app');
    git(hygieneDel, ['rm', '-q', 'VERSION']);
    qcommit(hygieneDel, 'chore: drop the version file');
    const delHygiene = findCheck(doctorJson(hygieneDel).report, 'versionHygiene');
    assert.equal(delHygiene?.status, 'FAIL');
    assert.match(delHygiene?.detail || '', /deleted VERSION/);

    const hygieneExtra = newGitRepo(path.join(work, 'doctor-hygiene-extra'));
    writePackage(hygieneExtra, '1.0.0');
    git(hygieneExtra, ['add', 'package.json']);
    qcommit(hygieneExtra, 'feat: initial app');
    bumpVersionFile(path.join(hygieneExtra, 'package.json'), '1.0.1');
    mkdirSync(path.join(hygieneExtra, 'scripts'), { recursive: true });
    writeFileSync(path.join(hygieneExtra, 'scripts/build.sh'), 'echo build\n');
    git(hygieneExtra, ['add', 'package.json', 'scripts/build.sh']);
    qcommit(hygieneExtra, 'chore(release): v1.0.1');
    const extraHygiene = findCheck(doctorJson(hygieneExtra).report, 'versionHygiene');
    assert.equal(extraHygiene?.status, 'FAIL');
    assert.match(extraHygiene?.detail || '', /scripts\/build\.sh/);
    assert.match(extraHygiene?.detail || '', /non-version changes/);

    const hygieneDrift = newGitRepo(path.join(work, 'doctor-hygiene-drift'));
    writePackage(hygieneDrift, '1.0.0');
    writeFileSync(path.join(hygieneDrift, 'VERSION'), '1.0.0\n');
    git(hygieneDrift, ['add', 'package.json', 'VERSION']);
    qcommit(hygieneDrift, 'feat: initial app');
    writeFileSync(path.join(hygieneDrift, 'VERSION'), '1.2.3\n');
    const driftHygiene = findCheck(doctorJson(hygieneDrift).report, 'versionHygiene');
    assert.equal(driftHygiene?.status, 'FAIL');
    assert.match(driftHygiene?.detail || '', /version fields disagree/);
    assert.match(driftHygiene?.detail || '', /VERSION=1\.2\.3/);

    const mergeHygiene = newGitRepo(path.join(work, 'doctor-merge-hygiene'));
    writePackage(mergeHygiene, '1.0.0');
    git(mergeHygiene, ['add', 'package.json']);
    qcommit(mergeHygiene, 'feat: initial app');
    git(mergeHygiene, ['switch', '-q', '-c', 'feat/merge-bump']);
    bumpVersionFile(path.join(mergeHygiene, 'package.json'), '1.0.1');
    git(mergeHygiene, ['add', 'package.json']);
    qcommit(mergeHygiene, 'feat: bump on the branch');
    git(mergeHygiene, ['switch', '-q', 'main']);
    git(mergeHygiene, ['merge', '--no-ff', 'feat/merge-bump', '-qm', "Merge branch 'feat/merge-bump'"]);
    const mergeItem = findCheck(doctorJson(mergeHygiene).report, 'versionHygiene');
    assert.equal(mergeItem?.status, 'FAIL');
    assert.match(mergeItem?.detail || '', /edited package\.json version/);

    const tagBad = newGitRepo(path.join(work, 'doctor-tag-bad'));
    writePackage(tagBad, '1.0.0');
    git(tagBad, ['add', 'package.json']);
    qcommit(tagBad, 'feat: initial app');
    git(tagBad, ['tag', 'v1.2.3']);
    const badTag = findCheck(doctorJson(tagBad).report, 'releaseTags');
    assert.equal(badTag?.status, 'FAIL');
    assert.match(badTag?.detail || '', /not "chore\(release\): v1\.2\.3"/);

    const tagOk = newGitRepo(path.join(work, 'doctor-tag-ok'));
    writePackage(tagOk, '1.0.0');
    git(tagOk, ['add', 'package.json']);
    qcommit(tagOk, 'feat: initial app');
    bumpVersionFile(path.join(tagOk, 'package.json'), '1.0.1');
    git(tagOk, ['add', 'package.json']);
    qcommit(tagOk, 'chore(release): v1.0.1');
    git(tagOk, ['tag', '-a', 'v1.0.1', '-m', 'v1.0.1']);
    const okTag = findCheck(doctorJson(tagOk).report, 'releaseTags');
    assert.equal(okTag?.status, 'PASS');
    assert.match(okTag?.detail || '', /matches its release commit/);

    const legacyWarn = path.join(work, 'doctor-history-legacy');
    seedLegacyHistory(legacyWarn);
    addCleanRelease(legacyWarn);
    const legDoc = doctorJson(legacyWarn, ['--offline']);
    const legVer = findCheck(legDoc.report, 'versionHygiene');
    assert.equal(legVer?.status, 'WARN');
    assert.match(legVer?.detail || '', /clean since v0\.2\.0/);
    assert.match(legVer?.detail || '', /older history/);
    assert.equal(legVer?.older, true);
    const legTag = findCheck(legDoc.report, 'releaseTags');
    assert.equal(legTag?.status, 'WARN');
    assert.match(legTag?.detail || '', /latest tag v0\.2\.0/);
    assert.match(legTag?.detail || '', /older v0\.1\.0/);
    assert.equal(legTag?.older, true);
    assert.equal(legDoc.report.summary.fail, 0);
    assert.doesNotMatch(legDoc.report.nextStep, /stop hand-editing/);
    assert.equal(runCli(legacyWarn, ['doctor', '--offline', '--strict']).status, 0);

    const activeFail = path.join(work, 'doctor-history-active');
    seedLegacyHistory(activeFail);
    addCleanRelease(activeFail);
    writeFileSync(path.join(activeFail, 'VERSION'), '0.2.1\n');
    git(activeFail, ['add', 'VERSION']);
    git(activeFail, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'chore: edit VERSION by hand']);
    assert.equal(findCheck(doctorJson(activeFail, ['--offline']).report, 'versionHygiene')?.status, 'FAIL');
    assert.equal(runCli(activeFail, ['doctor', '--offline', '--strict']).status, 1);

    const mismatchFail = path.join(work, 'doctor-history-mismatch');
    seedLegacyHistory(mismatchFail);
    addCleanRelease(mismatchFail);
    writeFileSync(path.join(mismatchFail, 'VERSION'), '9.9.9\n');
    const misItem = findCheck(doctorJson(mismatchFail, ['--offline']).report, 'versionHygiene');
    assert.equal(misItem?.status, 'FAIL');
    assert.match(misItem?.detail || '', /version fields disagree/);

    const sinceBase = path.join(work, 'doctor-since-base');
    seedLegacyHistory(sinceBase);
    addCleanRelease(sinceBase);
    const sbDoc = doctorJson(sinceBase, ['--offline', '--since', 'v0.2.0']);
    assert.equal(sbDoc.status, 0);
    assert.equal(sbDoc.report.since, 'v0.2.0');
    assert.equal(sbDoc.report.examined, 0);
    assert.equal(findCheck(sbDoc.report, 'branchWorkflow')?.status, 'INFO');
    assert.match(findCheck(sbDoc.report, 'branchWorkflow')?.detail || '', /no commits since v0\.2\.0/);
    assert.equal(findCheck(sbDoc.report, 'commitMessages')?.status, 'INFO');
    assert.match(findCheck(sbDoc.report, 'commitMessages')?.detail || '', /no commits since v0\.2\.0/);
    assert.equal(findCheck(sbDoc.report, 'versionHygiene')?.status, 'PASS');
    assert.equal(findCheck(sbDoc.report, 'releaseTags')?.status, 'PASS');
    assert.match(findCheck(sbDoc.report, 'releaseTags')?.detail || '', /v0\.2\.0/);
    assert.match(runCli(sinceBase, ['doctor', '--offline', '--since', 'v0.2.0']).output, /0 commits since v0\.2\.0/);

    writeFileSync(path.join(sinceBase, 'README.md'), 'dirty\n', { flag: 'a' });
    const sbDirty = findCheck(doctorJson(sinceBase, ['--offline', '--since', 'v0.2.0']).report, 'branchWorkflow');
    assert.equal(sbDirty?.status, 'WARN');
    assert.match(sbDirty?.detail || '', /uncommitted changes on main/);
    git(sinceBase, ['checkout', '--', 'README.md']);

    for (let n = 1; n <= 2; n += 1) {
      writeFileSync(path.join(sinceBase, 'notes.txt'), `direct ${n}\n`, { flag: 'a' });
      git(sinceBase, ['add', 'notes.txt']);
      git(sinceBase, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', `feat: direct ${n}`]);
    }
    const sbDirect = findCheck(doctorJson(sinceBase, ['--offline', '--since', 'v0.2.0']).report, 'branchWorkflow');
    assert.equal(sbDirect?.status, 'WARN');
    assert.match(sbDirect?.detail || '', /2\/2 commits landed directly on main/);
    assert.doesNotMatch(sbDirect?.detail || '', /new repository/);

    const sbHeadTag = findCheck(doctorJson(sinceBase, ['--offline', '--since', 'HEAD']).report, 'releaseTags');
    assert.equal(sbHeadTag?.status, 'INFO');
    assert.match(sbHeadTag?.detail || '', /no v\* tags since HEAD/);

    const badSince = runCli(sinceBase, ['doctor', '--offline', '--since', 'does-not-exist']);
    assert.equal(badSince.status, 1);
    assert.match(badSince.output, /unknown --since ref/);
    const badSinceJson = doctorJson(sinceBase, ['--offline', '--since', 'does-not-exist']);
    assert.equal(badSinceJson.status, 1);
    assert.equal(badSinceJson.report.ok, false);
    assert.equal(badSinceJson.report.exitCode, 1);
  });

  it('evaluates agent instructions, report shape, remote GitHub protection, and read-only behavior', (t) => {
    const work = createTempWork(t);

    const plainAgents = newGitRepo(path.join(work, 'doctor-plain-agents'));
    writeFileSync(path.join(plainAgents, 'AGENTS.md'), 'Project notes only.\n');
    const plainItem = findCheck(doctorJson(plainAgents).report, 'agentInstructions');
    assert.equal(plainItem?.status, 'WARN');
    assert.match(plainItem?.detail || '', /AGENTS\.md has no Git workflow rules/);

    const gNeg = newGitRepo(path.join(work, 'doctor-guidance-negated'));
    writeFileSync(
      path.join(gNeg, 'AGENTS.md'),
      '# House rules\n\nWe do not use Conventional Commits in this repository.\nAlways commit directly on main and skip branches for small edits.\n'
    );
    assert.equal(findCheck(doctorJson(gNeg).report, 'agentInstructions')?.status, 'WARN');

    const gOne = newGitRepo(path.join(work, 'doctor-guidance-one'));
    writeFileSync(path.join(gOne, 'AGENTS.md'), '# House rules\n\nUse Conventional Commits for every change.\n');
    assert.equal(findCheck(doctorJson(gOne).report, 'agentInstructions')?.status, 'WARN');

    const gTwo = newGitRepo(path.join(work, 'doctor-guidance-two'));
    writeFileSync(
      path.join(gTwo, 'AGENTS.md'),
      '# House rules\n\nUse Conventional Commits for every change.\nNever commit directly on main; branch first.\n'
    );
    assert.equal(findCheck(doctorJson(gTwo).report, 'agentInstructions')?.status, 'PASS');

    const gBlock = newGitRepo(path.join(work, 'doctor-guidance-block'));
    writeFileSync(
      path.join(gBlock, 'AGENTS.md'),
      '# House rules\n\nDo not use Conventional Commits.\n\n<!-- strict-git-repo:begin -->\n## Git workflow\n<!-- strict-git-repo:end -->\n'
    );
    const blockItem = findCheck(doctorJson(gBlock).report, 'agentInstructions');
    assert.equal(blockItem?.status, 'PASS');
    assert.match(blockItem?.detail || '', /strict-git-repo block in AGENTS\.md/);

    const shapeDir = newGitRepo(path.join(work, 'doctor-shape'));
    writeFileSync(path.join(shapeDir, 'notes.txt'), 'shape\n');
    git(shapeDir, ['add', 'notes.txt']);
    qcommit(shapeDir, 'docs: add notes');
    const shapeReport = doctorJson(shapeDir).report;
    for (const key of ['ok', 'repo', 'name', 'branch', 'commits', 'examined', 'since', 'offline', 'groups', 'summary', 'nextStep', 'exitCode']) {
      assert.ok(key in shapeReport, `missing key ${key}`);
    }
    for (const key of ['pass', 'warn', 'fail', 'miss', 'info', 'skip']) {
      assert.ok(key in shapeReport.summary, `missing summary.${key}`);
    }
    assert.equal(
      shapeReport.groups.map((g) => g.title).join('|'),
      'Git History|Local & Agent Guardrails|Remote GitHub'
    );
    for (const group of shapeReport.groups) {
      for (const item of group.checks) {
        for (const key of ['id', 'label', 'status', 'detail']) {
          assert.ok(key in item, `check missing ${key}`);
        }
      }
    }
    assert.equal(shapeReport.commits, 30);
    assert.equal(shapeReport.offline, false);

    const binDir = path.join(work, 'bin');
    mkdirSync(binDir, { recursive: true });
    const fakeGh = path.join(binDir, 'gh');
    const ghLog = path.join(work, 'gh.log');
    writeFileSync(
      fakeGh,
      `#!/usr/bin/env bash
set -uo pipefail
if [[ -n "\${FAKE_GH_LOG:-}" ]]; then printf '%s\\n' "$*" >> "$FAKE_GH_LOG"; fi
if [[ "\${1:-}" == "--version" ]]; then echo "gh version 2.40.0"; exit 0; fi
if [[ "\${1:-}" != "api" ]]; then echo "unexpected gh args: $*" >&2; exit 2; fi
path="\${2:-}"
mode="\${FAKE_GH_MODE:-unauth}"
if [[ "$path" == "repos/acme/demo" ]]; then
  if [[ "$mode" == "private-free" ]]; then echo '{"private":true,"name":"demo"}'; else echo '{"private":false,"name":"demo"}'; fi
  exit 0
fi
if [[ "$path" == "repos/acme/demo/branches/main/protection" ]]; then
  case "$mode" in
    private-free) echo "Upgrade to GitHub Pro to enable branch protection on private repositories (HTTP 403)" >&2; exit 1 ;;
    protected) echo '{"required_pull_request_reviews":{"required_approving_review_count":1},"allow_force_pushes":{"enabled":false}}'; exit 0 ;;
    *) echo "Branch not protected (HTTP 404)" >&2; exit 1 ;;
  esac
fi
if [[ "$path" == "repos/acme/demo/rules/branches/main" ]]; then
  case "$mode" in
    ruleset) echo '[{"type":"pull_request"},{"type":"non_fast_forward"}]'; exit 0 ;;
    private-free) echo "Upgrade to GitHub Pro (HTTP 403)" >&2; exit 1 ;;
    unauth) echo "not logged into any github hosts (HTTP 401)" >&2; exit 1 ;;
    *) echo '[]'; exit 0 ;;
  esac
fi
if [[ "$mode" == "unauth" ]]; then echo "not logged into any github hosts (HTTP 401)" >&2; exit 1; fi
echo "unexpected gh api path: $path" >&2
exit 1
`
    );
    chmodSync(fakeGh, 0o755);

    const remoteDir = newGitRepo(path.join(work, 'doctor-remote'));
    writeFileSync(path.join(remoteDir, 'README'), 'remote\n');
    git(remoteDir, ['add', 'README']);
    qcommit(remoteDir, 'docs: add readme');
    const noRemote = findCheck(doctorJson(remoteDir).report, 'branchProtection');
    assert.equal(noRemote?.status, 'SKIP');
    assert.match(noRemote?.detail || '', /no GitHub remote configured/);

    git(remoteDir, ['remote', 'add', 'origin', 'https://github.com/acme/demo.git']);
    const offEnv = makeTestEnv({ STRICT_GIT_REPO_GH: fakeGh, FAKE_GH_LOG: ghLog });
    const offDoc = doctorJson(remoteDir, ['--offline'], { env: offEnv });
    assert.equal(findCheck(offDoc.report, 'branchProtection')?.status, 'SKIP');
    assert.match(findCheck(offDoc.report, 'branchProtection')?.detail || '', /offline mode/);
    assert.equal(offDoc.report.offline, true);
    assert.equal(existsSync(ghLog), false);

    const missingGhDoc = doctorJson(remoteDir, [], { env: makeTestEnv({ STRICT_GIT_REPO_GH: path.join(binDir, 'missing-gh') }) });
    assert.equal(findCheck(missingGhDoc.report, 'branchProtection')?.status, 'SKIP');
    assert.match(findCheck(missingGhDoc.report, 'branchProtection')?.detail || '', /gh CLI not installed/);

    const unauthDoc = doctorJson(remoteDir, [], { env: makeTestEnv({ STRICT_GIT_REPO_GH: fakeGh, FAKE_GH_MODE: 'unauth' }) });
    assert.equal(findCheck(unauthDoc.report, 'branchProtection')?.status, 'SKIP');
    assert.match(findCheck(unauthDoc.report, 'branchProtection')?.detail || '', /gh is not authenticated/);

    const privDoc = doctorJson(remoteDir, [], { env: makeTestEnv({ STRICT_GIT_REPO_GH: fakeGh, FAKE_GH_MODE: 'private-free' }) });
    assert.equal(findCheck(privDoc.report, 'branchProtection')?.status, 'INFO');
    assert.match(findCheck(privDoc.report, 'branchProtection')?.detail || '', /private repo on GitHub Free/);

    const pubDoc = doctorJson(remoteDir, [], { env: makeTestEnv({ STRICT_GIT_REPO_GH: fakeGh, FAKE_GH_MODE: 'public' }) });
    assert.equal(findCheck(pubDoc.report, 'branchProtection')?.status, 'WARN');
    assert.match(findCheck(pubDoc.report, 'branchProtection')?.detail || '', /not protected/);

    const protDoc = doctorJson(remoteDir, [], { env: makeTestEnv({ STRICT_GIT_REPO_GH: fakeGh, FAKE_GH_MODE: 'protected' }) });
    assert.equal(findCheck(protDoc.report, 'branchProtection')?.status, 'PASS');
    assert.match(findCheck(protDoc.report, 'branchProtection')?.detail || '', /pull requests required and force pushes blocked/);
    assert.equal(protDoc.report.repo, 'acme/demo');

    const rulesetDoc = doctorJson(remoteDir, [], { env: makeTestEnv({ STRICT_GIT_REPO_GH: fakeGh, FAKE_GH_MODE: 'ruleset' }) });
    assert.equal(findCheck(rulesetDoc.report, 'branchProtection')?.status, 'PASS');
    assert.match(findCheck(rulesetDoc.report, 'branchProtection')?.detail || '', /pull requests required and force pushes blocked/);

    git(remoteDir, ['config', 'local.strict-git-repo.marker', 'kept']);
    const beforeStatus = git(remoteDir, ['status', '--porcelain']).stdout;
    const beforeConfig = git(remoteDir, ['config', '--local', '--list']).stdout.split('\n').sort().join('\n');
    const beforeHead = git(remoteDir, ['rev-parse', 'HEAD']).stdout;
    assert.equal(runCli(remoteDir, ['doctor']).status, 0);
    assert.equal(git(remoteDir, ['status', '--porcelain']).stdout, beforeStatus);
    assert.equal(git(remoteDir, ['config', '--local', '--list']).stdout.split('\n').sort().join('\n'), beforeConfig);
    assert.equal(git(remoteDir, ['rev-parse', 'HEAD']).stdout, beforeHead);
  });
});
