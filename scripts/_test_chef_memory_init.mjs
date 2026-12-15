#!/usr/bin/env node
// Protects: the initialisation of the chef's private memory repository creates exactly two
// commits, in order: the state before the cleanup, then the current state (user request
// 2026-12-16, « inclure les fichiers dans un git privé »). Imports the shipped module
// scripts/chef-memory-backup.mjs; temp folders and a local bare repository standing for the
// remote. Fictitious content only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import './no-window.cjs';
import { initChefMemory, findSecrets } from './chef-memory-backup.mjs';
// Hermetic scanner: the regular expressions only (the real gitleaks run is covered by _test_chef_memory_gitleaks.mjs).
const scanSecrets = async (p) => ({ files: findSecrets(p) });

process.env.GIT_ALLOW_PROTOCOL = 'file';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-init-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).sort().map(f => {
  const p = path.join(dir, f); return fs.statSync(p).isFile() ? `${f}=${fs.readFileSync(p, 'utf8')}` : f;
}).join('|');

try {
  // Two sources: before the cleanup (documents in docs-chef/) and now (documents in docs/chef/).
  const before = { memoryDir: path.join(tmp, 'b-mem'), chefDir: path.join(tmp, 'b-chef'), docsDir: path.join(tmp, 'b-chef', 'docs-chef') };
  const now = { memoryDir: path.join(tmp, 'n-mem'), chefDir: path.join(tmp, 'n-chef'), docsDir: path.join(tmp, 'n-chef', 'docs', 'chef') };
  for (const s of [before, now]) {
    write(path.join(s.memoryDir, 'kept.md'), 'kept\n');
    write(path.join(s.memoryDir, 'facts.jsonl'), '{"no":"whitelist"}\n');
    write(path.join(s.chefDir, 'CLAUDE.md'), 'rules\n');
    write(path.join(s.docsDir, 'guide.md'), 'guide\n');
  }
  write(path.join(before.memoryDir, 'changed.md'), 'old text\n');
  write(path.join(now.memoryDir, 'changed.md'), 'new text\n');
  write(path.join(before.memoryDir, 'removed.md'), 'to be removed\n');
  const snaps = () => [snapshot(tmp + '/b-mem'), snapshot(tmp + '/b-chef'), snapshot(tmp + '/n-mem'), snapshot(tmp + '/n-chef')];
  const snapBefore = snaps();

  before.scanSecrets = scanSecrets; now.scanSecrets = scanSecrets; // injected into each backup step
  const remote = path.join(tmp, 'remote.git');
  git(tmp, 'init', '--bare', '-b', 'main', remote);
  const repoDir = path.join(tmp, 'repo');
  const common = { repoDir, remote, before, now, checkPrivate: async () => true };

  // Test 1: two commits on the remote, in order, same paths, no facts.jsonl, sources intact.
  const r = await initChefMemory(common);
  assert.equal(r.status, 'committed', JSON.stringify(r));
  const log = git(remote, 'log', '--reverse', '--format=%H').split('\n');
  assert.equal(log.length, 2, 'exactly two commits on the remote');
  assert.equal(git(remote, 'rev-parse', 'main'), log[1]);
  const diff = git(remote, 'diff', '--name-status', log[0], log[1]).split('\n').map(l => l.split('\t'));
  assert.deepEqual(diff.sort((a, b) => a[1].localeCompare(b[1])), [['M', 'memory/changed.md'], ['D', 'memory/removed.md']]);
  for (const c of log) {
    const files = git(remote, 'ls-tree', '-r', '--name-only', c);
    assert.ok(files.includes('docs-chef/guide.md'), 'documents at the same path');
    assert.ok(!files.includes('facts.jsonl'), 'facts.jsonl never versioned');
  }
  assert.equal(git(remote, 'show', `${log[0]}:memory/changed.md`), 'old text');
  assert.equal(git(remote, 'show', `${log[1]}:memory/changed.md`), 'new text');
  assert.deepEqual(snaps(), snapBefore, 'sources intact');

  // Test 2a: init replayed on a repository with history: refused, nothing added, old state not restored.
  const r2 = await initChefMemory(common);
  assert.equal(r2.status, 'blocked');
  assert.equal(r2.reason, 'init-refused');
  assert.equal(git(remote, 'rev-list', '--count', 'main'), '2');
  assert.equal(git(repoDir, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(git(repoDir, 'show', 'HEAD:memory/changed.md'), 'new text');

  // Test 2b: init interrupted after the first commit (push refused): failure, then explicit resume.
  const remote2 = path.join(tmp, 'remote2.git');
  git(tmp, 'init', '--bare', '-b', 'main', remote2);
  const repo2 = path.join(tmp, 'repo2');
  const c2 = { ...common, repoDir: repo2, remote: remote2 };
  const hook = path.join(remote2, 'hooks', 'pre-receive');
  write(hook, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  const f = await initChefMemory(c2);
  assert.equal(f.status, 'blocked');
  assert.equal(f.reason, 'init-incomplete');
  assert.equal(git(repo2, 'rev-list', '--count', 'HEAD'), '1', 'only the first commit exists');
  const first = git(repo2, 'rev-parse', 'HEAD');
  fs.rmSync(hook);
  const res = await initChefMemory({ ...c2, resume: true });
  assert.equal(res.status, 'committed', JSON.stringify(res));
  const log2 = git(remote2, 'log', '--reverse', '--format=%H').split('\n');
  assert.equal(log2.length, 2, 'no duplicate');
  assert.equal(log2[0], first, 'first commit not rewritten');
  const again = await initChefMemory(c2);
  assert.equal(again.reason, 'init-refused');
  assert.equal(git(remote2, 'rev-list', '--count', 'main'), '2');
  assert.equal(git(repo2, 'show', 'HEAD:memory/changed.md'), 'new text');

  console.log('chef-memory-init: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
