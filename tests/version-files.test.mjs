import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  readVersionFromContent,
  replaceVersionInContent,
} from '../skills/strict-git-repo/lib/version-files.mjs';
import {
  createTempWork,
  doctorJson,
  findCheck,
  git,
  newGitRepo,
  qcommit,
  runCli,
  writePackage,
} from './helpers.mjs';

describe('version-files', () => {
  it('keeps TOML section open across multiline arrays and strings', (t) => {
    const work = createTempWork(t);
    const tomlDir = newGitRepo(path.join(work, 'toml-multiline'));
    const pyproject = path.join(tomlDir, 'pyproject.toml');

    writeFileSync(
      pyproject,
      `[project]
name = "demo"
classifiers = [
  "[demo] first",
  "[demo] second",
]
description = """
[not-a-section]
still the description
"""
version = "1.0.0"
`
    );
    git(tomlDir, ['add', 'pyproject.toml']);
    qcommit(tomlDir, 'feat: add pyproject');

    writeFileSync(pyproject, readFileSync(pyproject, 'utf8').replace('demo', 'renamed'));
    git(tomlDir, ['add', 'pyproject.toml']);
    qcommit(tomlDir, 'docs: rename description');

    const { report } = doctorJson(tomlDir);
    assert.equal(findCheck(report, 'versionHygiene')?.status, 'PASS');

    const rel = runCli(tomlDir, ['release', 'patch']);
    assert.equal(rel.status, 0, rel.output);
    const updated = readFileSync(pyproject, 'utf8');
    assert.match(updated, /^version = "1\.0\.1"$/m);
    assert.ok(updated.includes('"[demo] first"'));
    assert.ok(updated.includes('[not-a-section]'));
  });

  it('tracks and bumps Cargo workspace.package version', (t) => {
    const work = createTempWork(t);
    const cargoWs = newGitRepo(path.join(work, 'cargo-workspace'));
    writeFileSync(
      path.join(cargoWs, 'Cargo.toml'),
      `[workspace]
members = ["crates/demo"]

[workspace.package]
version = "1.2.3"
edition = "2021"
`
    );
    writePackage(cargoWs, '1.2.3');
    git(cargoWs, ['add', 'Cargo.toml', 'package.json']);
    qcommit(cargoWs, 'feat: add workspace');

    const { report } = doctorJson(cargoWs);
    assert.equal(findCheck(report, 'versionHygiene')?.status, 'PASS');

    const rel = runCli(cargoWs, ['release', 'patch']);
    assert.equal(rel.status, 0, rel.output);
    assert.match(readFileSync(path.join(cargoWs, 'Cargo.toml'), 'utf8'), /^version = "1\.2\.4"$/m);
    assert.equal(JSON.parse(readFileSync(path.join(cargoWs, 'package.json'), 'utf8')).version, '1.2.4');
  });

  it('skips Cargo workspace inheritance safely', () => {
    const rule = { path: 'Cargo.toml', type: 'toml', section: 'package', fallbackSection: 'workspace.package' };
    const inherited = '[package]\nname = "demo"\nversion.workspace = true\n';
    const inline = '[package]\nname = "demo"\nversion = { workspace = true }\n';
    const root = '[workspace]\nmembers = []\n\n[workspace.package]\nversion = "2.0.0"\n';

    assert.equal(readVersionFromContent(inherited, rule), null);
    assert.equal(readVersionFromContent(inline, rule), null);
    assert.equal(readVersionFromContent(root, rule), '2.0.0');
    assert.equal(replaceVersionInContent(inherited, rule, '3.0.0'), inherited);
  });
});
