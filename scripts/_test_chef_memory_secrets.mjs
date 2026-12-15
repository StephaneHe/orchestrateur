#!/usr/bin/env node
// Protects: a secret of a common format other than the already recognised tokens blocks the
// chef memory backup, in the current files and in a local commit not yet pushed (user request
// 2026-12-16, « inclure les fichiers dans un git privé »). Imports the shipped module
// scripts/chef-memory-backup.mjs; temp folders and a local bare repository standing for the
// remote. Fictitious secrets, assembled in pieces.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import './no-window.cjs';
import { backupChefMemory, findSecrets } from './chef-memory-backup.mjs';
// Hermetic scanner: the regular expressions only (the real gitleaks run is covered by _test_chef_memory_gitleaks.mjs).
const scanSecrets = async (p) => ({ files: findSecrets(p) });

process.env.GIT_ALLOW_PROTOCOL = 'file';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-secret-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const countCommits = (dir) => { try { return Number(git(dir, 'rev-list', '--all', '--count')); } catch { return 0; } };

try {
  const apiValue = ['Zq8', 'Lm2', 'Vx7', 'Rt4', 'Yp9', 'Kd3'].join('');
  const pwdValue = ['hunter', '2horse', 'staple'].join('-');
  const memoryDir = path.join(tmp, 'mem');
  const chefDir = path.join(tmp, 'chef');
  write(path.join(memoryDir, 'note.md'), `notes\n<!-- secret-ok: authorised -->\napi_key = "${apiValue}"\n`);
  write(path.join(chefDir, 'CLAUDE.md'), 'rules\n');
  write(path.join(chefDir, 'ETAT_COURANT.md'), `state\npassword: ${pwdValue}\n`);
  const remote = path.join(tmp, 'remote.git');
  git(tmp, 'init', '--bare', '-b', 'main', remote);
  const repoDir = path.join(tmp, 'repo');
  const common = { repoDir, remote, memoryDir, chefDir, checkPrivate: async () => true, scanSecrets };

  // Test 1: generic API key + password block; names only, nothing committed or pushed.
  const r = await backupChefMemory(common);
  assert.equal(r.status, 'blocked', JSON.stringify(r));
  assert.equal(r.reason, 'secret');
  assert.deepEqual([...r.files].sort(), ['ETAT_COURANT.md', 'memory/note.md']);
  const out = JSON.stringify(r);
  assert.ok(!out.includes(apiValue) && !out.includes(pwdValue), 'values never in the result');
  assert.equal(countCommits(remote), 0, 'nothing pushed');
  assert.equal(countCommits(repoDir), 0, 'nothing committed');

  // Test 2: an unpushed local commit holds a secret the current files no longer hold.
  write(path.join(memoryDir, 'note.md'), 'notes\n');
  write(path.join(chefDir, 'ETAT_COURANT.md'), 'state\n');
  const ok = await backupChefMemory(common);
  assert.equal(ok.status, 'committed', JSON.stringify(ok));
  write(path.join(repoDir, 'memory', 'leak.md'), `leak\napi_key = "${apiValue}"\n`);
  git(repoDir, 'add', '-A');
  git(repoDir, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-m', 'local leak');
  const pushedHead = git(remote, 'rev-parse', 'main');
  const b = await backupChefMemory(common);
  assert.equal(b.status, 'blocked', JSON.stringify(b));
  assert.equal(b.reason, 'secret');
  assert.ok(!JSON.stringify(b).includes(apiValue), 'value never in the result');
  assert.equal(git(remote, 'rev-parse', 'main'), pushedHead, 'nothing pushed');

  console.log('chef-memory-secrets: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
