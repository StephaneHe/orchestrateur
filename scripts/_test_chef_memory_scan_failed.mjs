#!/usr/bin/env node
// Protects: a secret search that cannot run (scanner throws, reports an error, or a file cannot be
// read) blocks the chef memory backup commit AND push with the reason `scan-failed`, distinct from
// `secret` (user request 2026-12-16, « inclure les fichiers dans un git privé »). Imports the shipped
// module scripts/chef-memory-backup.mjs; temp folders and a local bare repository standing for the remote.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import './no-window.cjs';
import { backupChefMemory } from './chef-memory-backup.mjs';

process.env.GIT_ALLOW_PROTOCOL = 'file';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-scanfail-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const countCommits = (dir) => { try { return Number(git(dir, 'rev-list', '--all', '--count')); } catch { return 0; } };

try {
  const memoryDir = path.join(tmp, 'mem');
  const chefDir = path.join(tmp, 'chef');
  write(path.join(memoryDir, 'note.md'), 'notes\n');
  write(path.join(chefDir, 'CLAUDE.md'), 'rules\n');
  const remote = path.join(tmp, 'remote.git');
  git(tmp, 'init', '--bare', '-b', 'main', remote);
  const repoDir = path.join(tmp, 'repo');
  const common = { repoDir, remote, memoryDir, chefDir, checkPrivate: async () => true };

  // A scanner that throws, then one that reports an error: both mean "search impossible".
  const broken = [
    async () => { throw new Error('scanner binary missing'); },
    async () => ({ error: 'timeout' }),
  ];
  for (const scanSecrets of broken) {
    const r = await backupChefMemory({ ...common, scanSecrets });
    assert.equal(r.status, 'blocked', JSON.stringify(r));
    assert.equal(r.reason, 'scan-failed', JSON.stringify(r));
    assert.notEqual(r.reason, 'secret');
    assert.ok(!JSON.stringify(r).includes('scanner binary missing'), 'raw scanner output never reported');
    assert.equal(countCommits(remote), 0, 'nothing pushed');
    assert.equal(countCommits(repoDir), 0, 'nothing committed');
  }

  // A scanner that works and finds nothing still lets the backup through.
  const ok = await backupChefMemory({ ...common, scanSecrets: async () => ({ files: [] }) });
  assert.equal(ok.status, 'committed', JSON.stringify(ok));

  // A scanner that finds a secret keeps the `secret` reason.
  write(path.join(memoryDir, 'note.md'), 'notes 2\n');
  const s = await backupChefMemory({ ...common, scanSecrets: async () => ({ files: ['memory/note.md'] }) });
  assert.equal(s.reason, 'secret', JSON.stringify(s));

  console.log('chef-memory-scan-failed: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
