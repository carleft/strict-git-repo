import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { createTempWork, ROOT, run, runCli } from './helpers.mjs';

function collectMjsFiles(dir) {
  const results = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) {
      results.push(...collectMjsFiles(full));
    } else if (entry.endsWith('.mjs')) {
      results.push(full);
    }
  }
  return results.sort();
}

describe('CLI and repository self-checks', () => {
  it('passes node --check on all .mjs files under skills/strict-git-repo', () => {
    const files = collectMjsFiles(path.join(ROOT, 'skills/strict-git-repo'));
    assert.ok(files.length >= 10, `expected at least 10 javascript files, found ${files.length}`);
    for (const file of files) {
      const res = run(process.execPath, ['--check', file]);
      assert.equal(res.status, 0, `syntax check failed for ${path.relative(ROOT, file)}: ${res.output}`);
    }
  });

  it('keeps package.json and skill VERSION synchronized with root VERSION', () => {
    const rootVer = readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
    const pkgVer = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
    const skillVer = readFileSync(path.join(ROOT, 'skills/strict-git-repo/VERSION'), 'utf8').trim();
    assert.equal(pkgVer, rootVer);
    assert.equal(skillVer, rootVer);
  });

  it('handles --help, --version, unknown commands, and bad options', (t) => {
    const work = createTempWork(t);
    const skillVer = readFileSync(path.join(ROOT, 'skills/strict-git-repo/VERSION'), 'utf8').trim();

    const help = runCli(work, ['--help']);
    assert.equal(help.status, 0);
    assert.match(help.output, /Usage:/);
    assert.match(help.output, /doctor options:/);

    const ver = runCli(work, ['--version']);
    assert.equal(ver.status, 0);
    assert.equal(ver.output.trim(), skillVer);

    const unknownCmd = runCli(work, ['nope']);
    assert.equal(unknownCmd.status, 1);
    assert.match(unknownCmd.output, /unknown command "nope"/);

    const unknownOpt = runCli(work, ['doctor', '--bogus']);
    assert.equal(unknownOpt.status, 1);
    assert.match(unknownOpt.output, /unknown option "--bogus"/);

    const missingVal = runCli(work, ['doctor', '--commits']);
    assert.equal(missingVal.status, 1);
    assert.match(missingVal.output, /--commits requires a value/);
  });
});
