import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isSensitiveFile } from '../skills/strict-git-repo/lib/sensitive-files.mjs';
import {
  createTempWork,
  doctorJson,
  findCheck,
  git,
  newGitRepo,
  qcommit,
  runCli,
} from './helpers.mjs';

describe('sensitive-files guardrail', () => {
  it('classifies .env and private key filenames accurately without false positives', () => {
    for (const blocked of [
      '.env',
      '.ENV',
      '.env.local',
      '.env.production',
      'config/.env.staging',
      'id_rsa',
      'keys/id_ed25519',
      'ID_ECDSA',
      'id_dsa',
      'server.pem',
      'tls.KEY',
      'cert.p12',
      'auth.pfx',
    ]) {
      assert.equal(isSensitiveFile(blocked), true, `expected ${blocked} to be blocked`);
    }

    for (const allowed of [
      '.env.example',
      '.env.sample',
      '.env.template',
      '.env.dist',
      '.env.defaults',
      '.env.local.example',
      'id_rsa.pub',
      'id_ed25519.pub',
      'ca.crt',
      'root.cer',
      'server.pem.example',
      'tls.key.sample',
      'cert.p12.template',
      'src/env.ts',
      'my.env.ts',
    ]) {
      assert.equal(isSensitiveFile(allowed), false, `expected ${allowed} to be allowed`);
    }
  });

  it('blocks staged sensitive files in pre-commit while allowing templates and deletions', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'hook-sensitive'));
    assert.equal(runCli(dir, ['init', '--yes', '--no-commit']).status, 0);
    writeFileSync(path.join(dir, 'README.md'), 'seed\n');
    git(dir, ['add', 'README.md']);
    assert.equal(git(dir, ['commit', '-m', 'feat: bootstrap']).status, 0);
    git(dir, ['switch', '-q', '-c', 'feat/secrets']);

    writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
    git(dir, ['add', '.env']);
    const envBlock = git(dir, ['commit', '-m', 'feat: add env']);
    assert.equal(envBlock.status, 1);
    assert.match(envBlock.output, /\.env/);
    assert.match(envBlock.output, /Next step:/);
    assert.match(envBlock.output, /git restore --staged/);
    git(dir, ['restore', '--staged', '.env']);

    mkdirSync(path.join(dir, 'keys'), { recursive: true });
    writeFileSync(path.join(dir, 'keys/id_ed25519'), 'PRIVATE\n');
    git(dir, ['add', 'keys/id_ed25519']);
    const keyBlock = git(dir, ['commit', '-m', 'feat: add key']);
    assert.equal(keyBlock.status, 1);
    assert.match(keyBlock.output, /keys\/id_ed25519/);
    git(dir, ['restore', '--staged', 'keys/id_ed25519']);

    writeFileSync(path.join(dir, '.env.example'), 'SECRET=\n');
    writeFileSync(path.join(dir, 'keys/id_ed25519.pub'), 'ssh-ed25519 AAAA\n');
    writeFileSync(path.join(dir, 'keys/ca.crt'), 'CERT\n');
    git(dir, ['add', '.env.example', 'keys/id_ed25519.pub', 'keys/ca.crt']);
    assert.equal(git(dir, ['commit', '-m', 'feat: add templates and public certs']).status, 0);

    // Track a sensitive file bypassing hooks, then verify pre-commit allows deleting it
    writeFileSync(path.join(dir, 'legacy.pem'), 'KEY\n');
    git(dir, ['add', 'legacy.pem']);
    git(dir, ['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'chore: legacy key']);
    git(dir, ['rm', '-q', 'legacy.pem']);
    assert.equal(git(dir, ['commit', '-m', 'chore: remove legacy key']).status, 0);
  });

  it('blocks sensitive files in check and flags tracked ones in doctor', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'check-doctor-sensitive'));
    writeFileSync(path.join(dir, 'README.md'), 'seed\n');
    git(dir, ['add', 'README.md']);
    qcommit(dir, 'feat: initial');

    const cleanDoc = doctorJson(dir, ['--offline']);
    assert.equal(findCheck(cleanDoc.report, 'sensitiveFiles')?.status, 'PASS');

    writeFileSync(path.join(dir, '.env.local'), 'TOKEN=abc\n');
    writeFileSync(path.join(dir, 'tls.key'), 'KEY\n');
    git(dir, ['add', '.env.local', 'tls.key']);
    qcommit(dir, 'feat: add secrets');

    const badCheck = runCli(dir, ['check', '--base', 'HEAD~1']);
    assert.equal(badCheck.status, 1);
    assert.match(badCheck.output, /sensitive-files/);
    assert.match(badCheck.output, /\.env\.local/);
    assert.match(badCheck.output, /tls\.key/);

    const badDoc = doctorJson(dir, ['--offline', '--strict']);
    assert.equal(badDoc.status, 1);
    const sensItem = findCheck(badDoc.report, 'sensitiveFiles');
    assert.equal(sensItem?.status, 'FAIL');
    assert.match(sensItem?.detail || '', /\.env\.local/);
    assert.match(sensItem?.detail || '', /tls\.key/);

    // Deleting tracked sensitive files passes check and doctor
    git(dir, ['rm', '-q', '.env.local', 'tls.key']);
    qcommit(dir, 'chore: remove secrets');
    assert.equal(runCli(dir, ['check', '--base', 'HEAD~1']).status, 0);
    const cleanAgain = doctorJson(dir, ['--offline']);
    assert.equal(findCheck(cleanAgain.report, 'sensitiveFiles')?.status, 'PASS');
  });

  it('does not blame a merge commit for a pre-existing sensitive file on first parent', (t) => {
    const work = createTempWork(t);
    const dir = newGitRepo(path.join(work, 'merge-preexisting-env'));
    writeFileSync(path.join(dir, 'README.md'), 'seed\n');
    git(dir, ['add', 'README.md']);
    qcommit(dir, 'docs: seed');

    git(dir, ['switch', '-q', '-c', 'feat/clean']);
    writeFileSync(path.join(dir, '.env'), 'LEGACY=1\n');
    git(dir, ['add', '.env']);
    qcommit(dir, 'chore: legacy env');

    git(dir, ['switch', '-q', 'main']);
    writeFileSync(path.join(dir, 'main.txt'), 'm1\n');
    git(dir, ['add', 'main.txt']);
    qcommit(dir, 'docs: update main');

    git(dir, ['switch', '-q', 'feat/clean']);
    git(dir, ['merge', '--no-ff', 'main', '-qm', "Merge branch 'main'"]);
    assert.equal(runCli(dir, ['check', '--base', 'HEAD~1']).status, 0);
  });
});
