import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  createTempWork,
  git,
  guardPayload,
  newGitRepo,
  run,
  runCli,
} from './helpers.mjs';

describe('agent-guard hook', () => {
  it('blocks bypasses and enforces branch/release rules while allowing safe commands', (t) => {
    const work = createTempWork(t);
    const agentDir = newGitRepo(path.join(work, 'agent-guard'));
    const notGit = path.join(work, 'not-a-repo');
    mkdirSync(notGit, { recursive: true });

    const initRes = runCli(agentDir, ['init', '--yes', '--claude-hooks', '--no-commit']);
    assert.equal(initRes.status, 0, initRes.output);
    writeFileSync(path.join(agentDir, 'README'), 'agent\n');
    git(agentDir, ['add', 'README']);
    assert.equal(git(agentDir, ['commit', '-m', 'feat: bootstrap']).status, 0);

    const shim = path.join(agentDir, '.githooks/strict-git-repo-agent-guard');
    assert.equal(git(agentDir, ['switch', '-q', '-c', 'feat/agent']).status, 0);

    const expectBlock = (command, needle) => {
      const res = run(shim, [], { cwd: agentDir, input: guardPayload('Bash', command) });
      assert.equal(res.status, 2, `expected block (rc 2) for "${command}", got ${res.status}: ${res.output}`);
      assert.ok(res.output.includes(needle), `expected "${needle}" in "${res.output}"`);
      assert.ok(res.output.includes('Next step:'), `expected "Next step:" in "${res.output}"`);
    };

    const expectAllow = (command) => {
      const res = run(shim, [], { cwd: agentDir, input: guardPayload('Bash', command) });
      assert.equal(res.status, 0, `expected allow (rc 0) for "${command}", got ${res.status}: ${res.output}`);
      assert.equal(res.output, '', `expected silent output for "${command}", got "${res.output}"`);
    };

    expectBlock('git commit --no-verify', '--no-verify');
    expectBlock('git commit -n', '--no-verify');
    expectBlock('git commit -an', '--no-verify');
    expectBlock('HUSKY=0 git commit', 'disable Git hooks');
    expectBlock('STRICT_GIT_REPO_RELEASE=1 git commit', 'STRICT_GIT_REPO_RELEASE');
    expectBlock('git -c core.hooksPath=/tmp commit', 'disable Git hooks');
    expectBlock('git config core.hooksPath /tmp', 'disable Git hooks');
    expectBlock('git push --force origin main', "Force-push to 'main'");
    expectBlock('git tag v1.2.3', 'npx strict-git-repo release');
    expectBlock('git tag v1.2.3-rc.1', 'npx strict-git-repo release');
    expectBlock('bash -c "git commit --no-verify -m \'fix: x\'"', '--no-verify');
    expectBlock('git switch main && git commit', "do not commit directly on 'main'");
    expectAllow('git commit -m "feat: explain --no-verify"');
    expectAllow('git push -n origin feat/x');
    expectAllow('git push origin main');
    expectBlock('env -S "git commit --no-verify -m \'fix: x\'"', '--no-verify');
    expectBlock('env --split-string "git commit --no-verify -m \'fix: x\'"', '--no-verify');
    expectBlock('env --split-string="git commit --no-verify -m \'fix: x\'"', '--no-verify');
    expectBlock('GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp git commit', 'disable Git hooks');
    expectBlock('GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/tmp git commit', 'disable Git hooks');
    expectBlock("GIT_CONFIG_PARAMETERS='core.hooksPath=/tmp' git commit", 'disable Git hooks');
    expectBlock("GIT_CONFIG_PARAMETERS='alias.ci=commit --no-verify' git ci", 'disable Git hooks');
    expectBlock("(git commit --no-verify -m 'fix: x')", '--no-verify');
    expectBlock("echo $(git commit --no-verify -m 'fix: x')", '--no-verify');
    expectBlock("echo `git commit --no-verify -m 'fix: x'`", '--no-verify');
    expectBlock('eval "git commit --no-verify -m \'fix: x\'"', '--no-verify');
    expectBlock("git -c alias.ci='commit --no-verify' ci", 'disable Git hooks');
    expectBlock("git -c alias.p='push --force origin main' p", 'disable Git hooks');
    expectBlock('git --config-env=alias.ci=CI_ALIAS ci', 'disable Git hooks');
    expectBlock('git push -d origin main', "Deleting 'main'");
    expectBlock('git push --delete origin main', "Deleting 'main'");
    expectBlock('git push origin :main', "Deleting 'main'");
    expectBlock('git push origin :refs/heads/main', "Deleting 'main'");
    expectBlock('git push :main', "Deleting 'main'");
    expectAllow('git push -d origin feat/old');
    expectAllow('git push origin :feat/old');
    expectAllow('git tag -l');

    assert.equal(git(agentDir, ['switch', '-q', 'main']).status, 0);
    expectBlock('git commit', "do not commit directly on 'main'");
    expectAllow('git switch -c feat/ok && git commit -m "feat: ok"');

    const nonBash = run(shim, [], { cwd: agentDir, input: guardPayload('Edit', 'git commit --no-verify') });
    assert.equal(nonBash.status, 0);
    assert.equal(nonBash.output, '');

    const malformed = run(shim, [], { cwd: agentDir, input: '{' });
    assert.equal(malformed.status, 0);
    assert.equal(malformed.output, '');

    const nonGit = run(shim, [], { cwd: notGit, input: guardPayload('Bash', 'git commit --no-verify') });
    assert.equal(nonGit.status, 0);
    assert.equal(nonGit.output, '');
  });
});
