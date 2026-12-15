#!/usr/bin/env node
// Protects: the DEFAULT secret scanner of the chef memory backup runs the real tool (gitleaks, found
// through GITLEAKS_BIN then the fixed location) and a tool that is absent, fails (exit code other than
// 0 or the secrets code 2), writes an unreadable report or exceeds its time limit blocks commit AND push
// with `scan-failed`, with no fallback on the regular expressions alone (user request 2026-12-16,
// « inclure les fichiers dans un git privé »). scanSecrets is NEVER injected here: GITLEAKS_BIN points
// to a fake tool. Imports the shipped module scripts/chef-memory-backup.mjs; temp folders only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import './no-window.cjs';
import { backupChefMemory } from './chef-memory-backup.mjs';

process.env.GIT_ALLOW_PROTOCOL = 'file';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-gl-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const countCommits = (dir) => { try { return Number(git(dir, 'rev-list', '--all', '--count')); } catch { return 0; } };

try {
  // Fake tool: behaviour chosen by FAKE_GL_MODE; records that it ran in FAKE_GL_LOG.
  write(path.join(tmp, 'fake-gl.mjs'), `
import fs from 'node:fs';
const a = process.argv.slice(2);
const i = Math.max(a.indexOf('--report-path'), a.indexOf('-r'));
const report = i >= 0 ? a[i + 1] : null;
fs.appendFileSync(process.env.FAKE_GL_LOG, 'run\\n');
const mode = process.env.FAKE_GL_MODE;
if (mode === 'ok') { if (report) fs.writeFileSync(report, '[]'); process.exit(0); }
if (mode === 'fail') process.exit(1);
if (mode === 'garbage') { if (report) fs.writeFileSync(report, 'not json {'); process.exit(2); }
if (mode === 'hang') { setTimeout(() => process.exit(0), 8000); }
if (mode === 'secret') { fs.writeFileSync(report, JSON.stringify([{ File: a[a.indexOf('dir') + 1] + '/memory/note.md' }])); process.exit(2); }
`);
  write(path.join(tmp, 'fake-gl.cmd'), `@node "%~dp0fake-gl.mjs" %*\r\n`);
  const log = path.join(tmp, 'gl.log');
  process.env.FAKE_GL_LOG = log;
  const memoryDir = path.join(tmp, 'mem');
  const chefDir = path.join(tmp, 'chef');
  write(path.join(memoryDir, 'note.md'), 'notes\n');
  write(path.join(chefDir, 'CLAUDE.md'), 'rules\n');
  const remote = path.join(tmp, 'remote.git');
  git(tmp, 'init', '--bare', '-b', 'main', remote);
  const repoDir = path.join(tmp, 'repo');
  const absent = path.join(tmp, 'no-such-tool.exe');
  // gitleaksFixedPath: the fixed fallback location, redirected so the real install is never used here.
  const common = { repoDir, remote, memoryDir, chefDir, checkPrivate: async () => true, gitleaksFixedPath: absent, scanTimeoutMs: 1500 };
  const run = (mode, extra = {}) => {
    process.env.GITLEAKS_BIN = path.join(tmp, 'fake-gl.cmd');
    process.env.FAKE_GL_MODE = mode;
    return backupChefMemory({ ...common, ...extra });
  };
  const notPushed = () => { assert.equal(countCommits(remote), 0, 'nothing pushed'); assert.equal(countCommits(repoDir), 0, 'nothing committed'); };

  // Tool absent (GITLEAKS_BIN missing AND fixed location missing).
  process.env.GITLEAKS_BIN = absent;
  const r0 = await backupChefMemory(common);
  assert.equal(r0.status, 'blocked', JSON.stringify(r0));
  assert.equal(r0.reason, 'scan-failed', JSON.stringify(r0));
  notPushed();

  // Other exit code, unreadable report, time limit exceeded.
  for (const mode of ['fail', 'garbage', 'hang']) {
    const r = await run(mode);
    assert.equal(r.status, 'blocked', `${mode}: ${JSON.stringify(r)}`);
    assert.equal(r.reason, 'scan-failed', `${mode}: ${JSON.stringify(r)}`);
    notPushed();
  }

  // The tool reporting a file blocks as `secret` (names only), although the regular expressions find nothing.
  const s = await run('secret');
  assert.equal(s.reason, 'secret', JSON.stringify(s));
  assert.deepEqual(s.files, ['memory/note.md']);
  notPushed();

  // The tool working and finding nothing lets the backup through, and it did run.
  const ok = await run('ok');
  assert.equal(ok.status, 'committed', JSON.stringify(ok));
  assert.ok(fs.readFileSync(log, 'utf8').trim().split('\n').length >= 5, 'the tool was run by the default scanner');

  // A secret-free note of ~1.2 MB (diff over the 1 MiB default buffer of spawnSync) is not a scan failure.
  const bigRepo = path.join(tmp, 'repo-big');
  const bigMem = path.join(tmp, 'mem-big');
  write(path.join(bigMem, 'big.md'), 'lorem ipsum dolor sit amet\n'.repeat(45000));
  assert.ok(fs.statSync(path.join(bigMem, 'big.md')).size > 1.1 * 1024 * 1024);
  const bigRemote = path.join(tmp, 'remote-big.git');
  git(tmp, 'init', '--bare', '-b', 'main', bigRemote);
  process.env.GITLEAKS_BIN = path.join(tmp, 'fake-gl.cmd');
  process.env.FAKE_GL_MODE = 'ok';
  const big = await backupChefMemory({ ...common, repoDir: bigRepo, remote: bigRemote, memoryDir: bigMem });
  assert.equal(big.status, 'committed', `big diff: ${JSON.stringify(big)}`);
  assert.equal(countCommits(bigRemote), 1, 'big note pushed');

  console.log('chef-memory-gitleaks: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
