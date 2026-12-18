import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createTempWork,
  doctorJson,
  findCheck,
  git,
  guardPayload,
  makeTestEnv,
  newGitRepo,
  qcommit,
  ROOT,
  run,
  runCli,
} from './helpers.mjs';

function isExecutable(filePath) {
  return (statSync(filePath).mode & 0o111) !== 0;
}

describe('init scaffold and self-hosted shims', () => {
  it('supports --dry-run without writing files or git config', (t) => {
    const work = createTempWork(t);
    const dryDir = newGitRepo(path.join(work, 'init-dry'));
    writeFileSync(path.join(dryDir, 'README'), 'seed\n');
    git(dryDir, ['add', 'README']);
    qcommit(dryDir, 'docs: seed');
    const dryHead = git(dryDir, ['rev-parse', 'HEAD']).stdout.trim();

    const res = runCli(dryDir, ['init', '--yes', '--dry-run']);
    assert.equal(res.status, 0);
    assert.match(res.output, /dry run; nothing was written/);
    assert.match(res.output, /\.githooks\/pre-commit/);
    assert.doesNotMatch(res.output, /hooks path set/);
    assert.equal(git(dryDir, ['rev-parse', 'HEAD']).stdout.trim(), dryHead);
    assert.equal(git(dryDir, ['status', '--porcelain']).stdout.trim(), '');
    assert.equal(existsSync(path.join(dryDir, '.githooks')), false);
    assert.equal(git(dryDir, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '');
  });

  it('merges .claude/settings.json, keeps AGENTS.md text, and is idempotent', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'init-claude'));
    writeFileSync(path.join(dir, 'AGENTS.md'), '# Notes\n\nkeep this project rule\n');
    mkdirSync(path.join(dir, '.claude'), { recursive: true });
    writeFileSync(
      path.join(dir, '.claude/settings.json'),
      JSON.stringify(
        {
          permissions: { allow: ['Bash(npm test)'] },
          customFlag: true,
          hooks: {
            PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo kept' }] }],
            PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo pre' }] }],
          },
        },
        null,
        2
      ) + '\n'
    );

    const res = runCli(dir, ['init', '--yes', '--claude-hooks']);
    assert.equal(res.status, 0, res.output);
    assert.match(res.output, /hooks path set to \.githooks/);

    const agentsText = readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    assert.match(agentsText, /keep this project rule/);
    assert.equal(agentsText.split('<!-- strict-git-repo:begin -->').length - 1, 1);
    assert.equal(git(dir, ['config', '--get', 'core.hooksPath']).stdout.trim(), '.githooks');

    for (const hook of ['pre-commit', 'commit-msg', 'pre-push']) {
      const hookPath = path.join(dir, '.githooks', hook);
      assert.equal(isExecutable(hookPath), true);
      assert.match(readFileSync(hookPath, 'utf8'), new RegExp(`hook ${hook}`));
    }
    const guardPath = path.join(dir, '.githooks/strict-git-repo-agent-guard');
    assert.equal(isExecutable(guardPath), true);
    assert.match(readFileSync(guardPath, 'utf8'), /hook agent-guard/);

    const settings = JSON.parse(readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'));
    assert.equal(settings.customFlag, true);
    assert.equal(settings.permissions?.allow?.[0], 'Bash(npm test)');
    assert.equal(settings.hooks?.PostToolUse?.[0]?.hooks?.[0]?.command, 'echo kept');
    assert.ok(
      (settings.hooks?.PreToolUse || []).some((e) => (e.hooks || []).some((h) => h.command === 'echo pre'))
    );
    assert.equal(JSON.stringify(settings).split('strict-git-repo-agent-guard').length - 1, 1);

    const doc = doctorJson(dir, ['--offline']);
    assert.equal(findCheck(doc.report, 'agentInstructions')?.status, 'PASS');
    const localHooks = findCheck(doc.report, 'localHooks');
    assert.equal(localHooks?.status, 'PASS');
    assert.match(localHooks?.detail || '', /strict-git-repo/);
    assert.equal(findCheck(doc.report, 'agentToolGuard')?.status, 'PASS');
    assert.equal(doc.report.nextStep, 'none.');

    const agentsBefore = readFileSync(path.join(dir, 'AGENTS.md'), 'utf8');
    const settingsBefore = readFileSync(path.join(dir, '.claude/settings.json'), 'utf8');
    const rerun = runCli(dir, ['init', '--yes', '--claude-hooks']);
    assert.equal(rerun.status, 0);
    assert.equal(rerun.output.split('\n').filter((l) => l.includes('unchanged')).length, 7);
    assert.equal(readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), agentsBefore);
    assert.equal(readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), settingsBefore);

    for (const hook of ['pre-commit', 'commit-msg', 'pre-push']) {
      chmodSync(path.join(dir, '.githooks', hook), 0o644);
    }
    const nonExecDoc = doctorJson(dir, ['--offline']);
    const nonExec = findCheck(nonExecDoc.report, 'localHooks');
    assert.equal(nonExec?.status, 'WARN');
    assert.match(nonExec?.detail || '', /exist but are not executable/);
  });

  it('installs default hooks without agent guard and supports --github-ci', (t) => {
    const work = createTempWork(t);
    const rootVer = readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
    const majorMinor = rootVer.split('.').slice(0, 2).join('.');

    const noneDir = newGitRepo(path.join(work, 'init-default-none'));
    assert.equal(runCli(noneDir, ['init', '--yes']).status, 0);
    assert.equal(git(noneDir, ['config', '--get', 'core.hooksPath']).stdout.trim(), '.githooks');
    assert.equal(existsSync(path.join(noneDir, '.githooks/strict-git-repo-agent-guard')), false);
    assert.equal(existsSync(path.join(noneDir, '.claude')), false);
    for (const hook of ['pre-commit', 'commit-msg', 'pre-push']) {
      assert.equal(isExecutable(path.join(noneDir, '.githooks', hook)), true);
    }
    const doc = doctorJson(noneDir, ['--offline']);
    assert.equal(findCheck(doc.report, 'agentInstructions')?.status, 'PASS');
    assert.equal(findCheck(doc.report, 'localHooks')?.status, 'PASS');
    assert.equal(findCheck(doc.report, 'agentToolGuard')?.status, 'INFO');
    assert.equal(doc.report.nextStep, 'none.');

    const ciDir = newGitRepo(path.join(work, 'init-ci'));
    assert.equal(runCli(ciDir, ['init', '--yes', '--github-ci']).status, 0);
    const ciFile = path.join(ciDir, '.github/workflows/git-guard.yml');
    assert.equal(existsSync(ciFile), true);
    const ciText = readFileSync(ciFile, 'utf8');
    assert.ok(ciText.includes(`npx --yes strict-git-repo@${majorMinor} check`));
    assert.ok(!ciText.includes('npx --yes strict-git-repo check'));
    assert.ok(ciText.includes('origin/$BASE_REF'));
    assert.ok(ciText.includes('"$PR_TITLE"'));
    assert.ok(ciText.includes('PR_TITLE: ${{ github.event.pull_request.title }}'));
    assert.doesNotMatch(ciText, /run:.*\$\{\{/);

    for (const hook of ['pre-commit', 'commit-msg', 'pre-push']) {
      const shimText = readFileSync(path.join(ciDir, '.githooks', hook), 'utf8');
      assert.ok(shimText.includes('skills/strict-git-repo/bin/strict-git-repo.mjs'));
      assert.ok(shimText.includes('npx --no-install strict-git-repo'));
      assert.ok(shimText.includes(`npx --yes strict-git-repo@${majorMinor}`));
      assert.ok(!shimText.includes('npx --yes strict-git-repo hook'));
    }

    const removedCi = runCli(ciDir, ['init', '--yes', '--ci']);
    assert.equal(removedCi.status, 1);
    assert.match(removedCi.output, /unknown option "--ci"/);

    const removedAgent = runCli(ciDir, ['init', '--yes', '--agent', 'claude']);
    assert.equal(removedAgent.status, 1);
    assert.match(removedAgent.output, /unknown option "--agent"/);
  });

  it('refuses to overwrite hooksPath, unmanaged hooks, or invalid settings without --force', (t) => {
    const work = createTempWork(t);

    const hooksConflict = newGitRepo(path.join(work, 'init-hooks-path-conflict'));
    git(hooksConflict, ['config', 'core.hooksPath', '.husky/_']);
    const c1 = runCli(hooksConflict, ['init', '--yes']);
    assert.equal(c1.status, 1);
    assert.match(c1.output, /\.husky\/_/);
    assert.match(c1.output, /--force/);
    assert.equal(git(hooksConflict, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '.husky/_');
    assert.equal(existsSync(path.join(hooksConflict, 'AGENTS.md')), false);

    const cDry = runCli(hooksConflict, ['init', '--yes', '--dry-run']);
    assert.equal(cDry.status, 1);
    assert.match(cDry.output, /\.husky\/_/);
    assert.equal(git(hooksConflict, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '.husky/_');

    assert.equal(runCli(hooksConflict, ['init', '--yes', '--force']).status, 0);
    assert.equal(git(hooksConflict, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '.githooks');

    const conflictDir = newGitRepo(path.join(work, 'init-conflict'));
    mkdirSync(path.join(conflictDir, '.githooks'), { recursive: true });
    writeFileSync(path.join(conflictDir, '.githooks/pre-commit'), 'echo custom-hook\n');
    const c2 = runCli(conflictDir, ['init', '--yes']);
    assert.equal(c2.status, 1);
    assert.match(c2.output, /--force/);
    assert.equal(readFileSync(path.join(conflictDir, '.githooks/pre-commit'), 'utf8'), 'echo custom-hook\n');
    assert.equal(existsSync(path.join(conflictDir, 'AGENTS.md')), false);

    assert.equal(runCli(conflictDir, ['init', '--yes', '--force']).status, 0);
    const forced = readFileSync(path.join(conflictDir, '.githooks/pre-commit'), 'utf8');
    assert.match(forced, /# Managed by strict-git-repo/);
    assert.match(forced, /hook pre-commit/);
    assert.equal(isExecutable(path.join(conflictDir, '.githooks/pre-commit')), true);

    const badJson = newGitRepo(path.join(work, 'init-bad-json'));
    mkdirSync(path.join(badJson, '.claude'), { recursive: true });
    writeFileSync(path.join(badJson, '.claude/settings.json'), '{');
    const badRes = runCli(badJson, ['init', '--yes', '--claude-hooks']);
    assert.equal(badRes.status, 1);
    assert.match(badRes.output, /invalid \.claude\/settings\.json/);
    assert.equal(readFileSync(path.join(badJson, '.claude/settings.json'), 'utf8'), '{');
    assert.equal(existsSync(path.join(badJson, 'AGENTS.md')), false);
  });

  it('bootstraps fresh directories, relative/absolute paths, --no-commit, and no-identity repos', (t) => {
    const work = createTempWork(t);

    const freshCwd = path.join(work, 'init-fresh-cwd');
    mkdirSync(freshCwd, { recursive: true });
    writeFileSync(path.join(freshCwd, '.env'), 'SECRET=1\n');
    const freshDry = runCli(freshCwd, ['init', '--yes', '--dry-run']);
    assert.equal(freshDry.status, 0);
    assert.match(freshDry.output, /git init -b main/);
    assert.match(freshDry.output, /git commit -m "chore: initialize repository"/);
    assert.equal(existsSync(path.join(freshCwd, '.git')), false);
    assert.equal(existsSync(path.join(freshCwd, 'AGENTS.md')), false);

    const freshInit = runCli(freshCwd, ['init', '--yes']);
    assert.equal(freshInit.status, 0);
    assert.match(freshInit.output, /initialized Git repository \(main\) and set hooks path to \.githooks/);
    assert.match(freshInit.output, /created initial commit \(chore: initialize repository\)/);
    assert.equal(git(freshCwd, ['symbolic-ref', '--short', 'HEAD']).stdout.trim(), 'main');
    assert.equal(git(freshCwd, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '.githooks');
    assert.equal(git(freshCwd, ['log', '-1', '--format=%s']).stdout.trim(), 'chore: initialize repository');
    assert.ok(!git(freshCwd, ['ls-tree', '-r', '--name-only', 'HEAD']).stdout.split('\n').includes('.env'));

    const freshDoc = doctorJson(freshCwd, ['--offline']);
    assert.equal(findCheck(freshDoc.report, 'agentInstructions')?.status, 'PASS');
    assert.equal(findCheck(freshDoc.report, 'localHooks')?.status, 'PASS');
    assert.equal(findCheck(freshDoc.report, 'branchWorkflow')?.status, 'PASS');
    assert.equal(freshDoc.report.nextStep, 'none.');

    writeFileSync(path.join(freshCwd, 'notes.txt'), 'extra\n');
    git(freshCwd, ['add', 'notes.txt']);
    const blockedDirect = git(freshCwd, ['commit', '-m', 'feat: direct commit after bootstrap']);
    assert.equal(blockedDirect.status, 1);
    assert.match(blockedDirect.output, /do not commit directly on 'main'/);

    const noCommitDir = path.join(work, 'init-no-commit');
    mkdirSync(noCommitDir, { recursive: true });
    const noCommit = runCli(noCommitDir, ['init', '--yes', '--no-commit', '--claude-hooks', '--github-ci']);
    assert.equal(noCommit.status, 0);
    assert.match(noCommit.output, /skipped/);
    assert.doesNotMatch(noCommit.output, /created initial commit/);
    assert.notEqual(git(noCommitDir, ['rev-parse', '--verify', '-q', 'HEAD']).status, 0);
    const noCommitDoc = doctorJson(noCommitDir, ['--offline']);
    assert.equal(findCheck(noCommitDoc.report, 'branchWorkflow')?.status, 'INFO');
    assert.ok(
      noCommitDoc.report.nextStep.includes(
        'git add AGENTS.md .githooks .claude/settings.json .github/workflows/git-guard.yml && git commit -m "chore: initialize repository"'
      )
    );

    const noIdentDir = path.join(work, 'init-no-ident');
    mkdirSync(noIdentDir, { recursive: true });
    const noIdentEnv = makeTestEnv();
    delete noIdentEnv.GIT_AUTHOR_NAME;
    delete noIdentEnv.GIT_AUTHOR_EMAIL;
    delete noIdentEnv.GIT_COMMITTER_NAME;
    delete noIdentEnv.GIT_COMMITTER_EMAIL;
    const noIdent = runCli(noIdentDir, ['init', '--yes'], { env: noIdentEnv });
    assert.equal(noIdent.status, 0);
    assert.match(noIdent.output, /skipped initial commit \(git user\.name and user\.email are not configured\)/);
    assert.notEqual(git(noIdentDir, ['rev-parse', '--verify', '-q', 'HEAD']).status, 0);
    const noIdentDoc = doctorJson(noIdentDir, ['--offline'], { env: noIdentEnv });
    assert.match(noIdentDoc.report.nextStep, /configure git user\.name and user\.email/);

    assert.equal(runCli(work, ['init', 'fresh-rel/nested-app', '--yes', '--branch', 'master']).status, 0);
    const relDir = path.join(work, 'fresh-rel/nested-app');
    assert.equal(git(relDir, ['symbolic-ref', '--short', 'HEAD']).stdout.trim(), 'master');
    assert.equal(git(relDir, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '.githooks');
    assert.match(readFileSync(path.join(relDir, 'AGENTS.md'), 'utf8'), /Never commit directly on `master`/);
    const relDoc = doctorJson(relDir, ['--offline', '--branch', 'master']);
    assert.equal(findCheck(relDoc.report, 'localHooks')?.status, 'PASS');

    const absDir = path.join(work, 'fresh-abs-dir');
    const absDry = runCli(work, ['init', absDir, '--yes', '--dry-run']);
    assert.equal(absDry.status, 0);
    assert.match(absDry.output, /git init -b main/);
    assert.equal(existsSync(absDir), false);
    assert.equal(runCli(work, ['init', absDir, '--yes']).status, 0);
    assert.equal(git(absDir, ['symbolic-ref', '--short', 'HEAD']).stdout.trim(), 'main');
    assert.equal(git(absDir, ['config', '--local', '--get', 'core.hooksPath']).stdout.trim(), '.githooks');
    const secondInit = runCli(work, ['init', absDir, '--yes']);
    assert.equal(secondInit.status, 0);
    assert.doesNotMatch(secondInit.output, /git init -b/);
    assert.doesNotMatch(secondInit.output, /initialized Git repository/);
    assert.match(secondInit.output, /hooks path set to \.githooks/);
    assert.match(secondInit.output, /unchanged AGENTS\.md/);
    assert.match(secondInit.output, /unchanged git config core\.hooksPath \.githooks/);

    const nestedErr = runCli(work, ['init', path.join(freshCwd, 'sub/nested-new'), '--yes']);
    assert.equal(nestedErr.status, 1);
    assert.match(nestedErr.output, /directory is inside another Git repository/);
    assert.equal(existsSync(path.join(freshCwd, 'sub')), false);

    const nonGitConflict = path.join(work, 'init-nongit-conflict');
    mkdirSync(path.join(nonGitConflict, '.githooks'), { recursive: true });
    writeFileSync(path.join(nonGitConflict, '.githooks/pre-commit'), 'echo custom\n');
    const ng1 = runCli(nonGitConflict, ['init', '--yes']);
    assert.equal(ng1.status, 1);
    assert.match(ng1.output, /--force/);
    assert.equal(existsSync(path.join(nonGitConflict, '.git')), false);
    assert.equal(existsSync(path.join(nonGitConflict, 'AGENTS.md')), false);
    const ng2 = runCli(nonGitConflict, ['init', '--yes', '--force']);
    assert.equal(ng2.status, 0);
    assert.match(ng2.output, /initialized Git repository \(main\) and set hooks path to \.githooks/);
    assert.equal(git(nonGitConflict, ['symbolic-ref', '--short', 'HEAD']).stdout.trim(), 'main');
    assert.match(readFileSync(path.join(nonGitConflict, '.githooks/pre-commit'), 'utf8'), /# Managed by strict-git-repo/);

    const fileParent = path.join(work, 'init-file-parent');
    writeFileSync(fileParent, 'not a dir\n');
    const fpRes = runCli(work, ['init', path.join(fileParent, 'child'), '--yes']);
    assert.equal(fpRes.status, 1);
    assert.match(fpRes.output, /parent path is not a directory/);
  });

  it('prefers local source CLI in self-hosted hook shims without calling fallbacks', (t) => {
    const work = createTempWork(t);
    const selfHostDir = newGitRepo(path.join(work, 'self-host'));
    const toolsDir = path.join(work, 'self-host-tools');
    mkdirSync(path.join(selfHostDir, 'skills'), { recursive: true });
    mkdirSync(path.join(selfHostDir, 'work/nested'), { recursive: true });
    mkdirSync(toolsDir, { recursive: true });

    symlinkSync(path.join(ROOT, 'skills/strict-git-repo'), path.join(selfHostDir, 'skills/strict-git-repo'));
    for (const tool of ['node', 'git', 'sh', 'dirname']) {
      const which = run('which', [tool]).stdout.trim();
      symlinkSync(which, path.join(toolsDir, tool));
    }
    for (const fallback of ['strict-git-repo', 'npx']) {
      const p = path.join(toolsDir, fallback);
      writeFileSync(p, `#!/bin/sh\necho "unexpected fallback: ${fallback}" >&2\nexit 99\n`);
      chmodSync(p, 0o755);
    }

    assert.equal(runCli(selfHostDir, ['init', '--yes', '--claude-hooks', '--no-commit']).status, 0);
    writeFileSync(path.join(selfHostDir, 'README'), 'seed\n');
    git(selfHostDir, ['add', 'README']);
    assert.equal(git(selfHostDir, ['commit', '-m', 'feat: bootstrap']).status, 0);

    const selfEnv = makeTestEnv({ PATH: toolsDir });
    delete selfEnv.STRICT_GIT_REPO_BIN;
    const nestedCwd = path.join(selfHostDir, 'work/nested');

    const preBlocked = run(path.join(selfHostDir, '.githooks/pre-commit'), [], { cwd: nestedCwd, env: selfEnv });
    assert.equal(preBlocked.status, 1);
    assert.match(preBlocked.output, /do not commit directly on 'main'/);
    assert.doesNotMatch(preBlocked.output, /unexpected fallback/);

    git(selfHostDir, ['switch', '-q', '-c', 'feat/self-host']);
    writeFileSync(path.join(selfHostDir, 'README'), 'seed\nchange\n');
    git(selfHostDir, ['add', 'README']);
    const preOk = run(path.join(selfHostDir, '.githooks/pre-commit'), [], { cwd: nestedCwd, env: selfEnv });
    assert.equal(preOk.status, 0);
    assert.equal(preOk.output, '');

    const shim = path.join(selfHostDir, '.githooks/strict-git-repo-agent-guard');
    const guardOk = run(shim, [], { cwd: nestedCwd, env: selfEnv, input: guardPayload('Bash', 'git status') });
    assert.equal(guardOk.status, 0);
    assert.equal(guardOk.output, '');

    const guardBlock = run(shim, [], {
      cwd: nestedCwd,
      env: selfEnv,
      input: guardPayload('Bash', 'git commit --no-verify'),
    });
    assert.equal(guardBlock.status, 2);
    assert.match(guardBlock.output, /--no-verify/);
    assert.match(guardBlock.output, /Next step:/);
    assert.doesNotMatch(guardBlock.output, /unexpected fallback/);
  });

  it('merges .codex/hooks.json and .cursor/hooks.json and shares the agent guard shim', (t) => {
    const work = createTempWork(t);

    const codexDir = newGitRepo(path.join(work, 'init-codex'));
    mkdirSync(path.join(codexDir, '.codex'), { recursive: true });
    writeFileSync(
      path.join(codexDir, '.codex/hooks.json'),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo codex-kept' }] }],
          },
        },
        null,
        2
      ) + '\n'
    );
    assert.equal(runCli(codexDir, ['init', '--yes', '--codex-hooks']).status, 0);
    assert.equal(isExecutable(path.join(codexDir, '.githooks/strict-git-repo-agent-guard')), true);
    const codexCfg = JSON.parse(readFileSync(path.join(codexDir, '.codex/hooks.json'), 'utf8'));
    assert.equal(codexCfg.hooks.PreToolUse[0].hooks[0].command, 'echo codex-kept');
    const codexGuardEntry = codexCfg.hooks.PreToolUse.find((e) => e.matcher === 'Bash');
    assert.ok(codexGuardEntry);
    assert.equal(codexGuardEntry.hooks[0].type, 'command');
    assert.equal(codexGuardEntry.hooks[0].timeout, 10);
    assert.match(codexGuardEntry.hooks[0].command, /git rev-parse --show-toplevel/);

    const codexDoc = doctorJson(codexDir, ['--offline']);
    assert.equal(findCheck(codexDoc.report, 'agentToolGuard')?.status, 'PASS');
    assert.match(findCheck(codexDoc.report, 'agentToolGuard')?.detail || '', /Codex/);

    const cursorDir = newGitRepo(path.join(work, 'init-cursor'));
    mkdirSync(path.join(cursorDir, '.cursor'), { recursive: true });
    writeFileSync(
      path.join(cursorDir, '.cursor/hooks.json'),
      JSON.stringify(
        {
          version: 1,
          hooks: {
            beforeShellExecution: [{ command: 'echo cursor-kept' }],
          },
        },
        null,
        2
      ) + '\n'
    );
    assert.equal(runCli(cursorDir, ['init', '--yes', '--cursor-hooks']).status, 0);
    assert.equal(isExecutable(path.join(cursorDir, '.githooks/strict-git-repo-agent-guard')), true);
    const cursorCfg = JSON.parse(readFileSync(path.join(cursorDir, '.cursor/hooks.json'), 'utf8'));
    assert.equal(cursorCfg.version, 1);
    assert.equal(cursorCfg.hooks.beforeShellExecution[0].command, 'echo cursor-kept');
    assert.deepEqual(cursorCfg.hooks.beforeShellExecution[1], {
      command: '.githooks/strict-git-repo-agent-guard',
      timeout: 10,
    });
    const cursorDoc = doctorJson(cursorDir, ['--offline']);
    assert.equal(findCheck(cursorDoc.report, 'agentToolGuard')?.status, 'PASS');
    assert.match(findCheck(cursorDoc.report, 'agentToolGuard')?.detail || '', /Cursor/);

    const allDir = newGitRepo(path.join(work, 'init-all-agents'));
    assert.equal(runCli(allDir, ['init', '--yes', '--claude-hooks', '--codex-hooks', '--cursor-hooks']).status, 0);
    const allDoc = doctorJson(allDir, ['--offline']);
    const allGuard = findCheck(allDoc.report, 'agentToolGuard');
    assert.equal(allGuard?.status, 'PASS');
    assert.match(allGuard?.detail || '', /Claude Code, Codex, Cursor/);

    const badCursor = newGitRepo(path.join(work, 'init-bad-cursor'));
    mkdirSync(path.join(badCursor, '.cursor'), { recursive: true });
    writeFileSync(path.join(badCursor, '.cursor/hooks.json'), '{');
    const badRes = runCli(badCursor, ['init', '--yes', '--cursor-hooks']);
    assert.equal(badRes.status, 1);
    assert.match(badRes.output, /invalid \.cursor\/hooks\.json/);
    assert.equal(readFileSync(path.join(badCursor, '.cursor/hooks.json'), 'utf8'), '{');
  });
});
