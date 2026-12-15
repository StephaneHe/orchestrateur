#!/usr/bin/env node
// Protects: the chef's memory files are versioned in a dedicated PRIVATE repository
// (user request 2026-12-16, « inclure les fichiers dans un git privé »).
// Imports the shipped module scripts/chef-memory-backup.mjs; everything runs on temp
// folders and a local bare repository standing for the remote. No real content.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import './no-window.cjs';
import { backupChefMemory, findSecrets } from './chef-memory-backup.mjs';
// Hermetic scanner: the regular expressions only (the real gitleaks run is covered by _test_chef_memory_gitleaks.mjs).
const scanSecrets = async (p) => ({ files: findSecrets(p) });

// Local remotes only: git refuses https and ssh here, so case 10 never contacts GitHub.
process.env.GIT_ALLOW_PROTOCOL = 'file';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-bak-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };

try {
  const memoryDir = path.join(tmp, 'memory');
  const chefDir = path.join(tmp, 'Chef');
  const repoDir = path.join(tmp, 'repo');
  const remote = path.join(tmp, 'remote.git');
  git(tmp, 'init', '--bare', '-b', 'main', remote);

  write(path.join(memoryDir, 'note-a.md'), 'note a v1\n');
  write(path.join(memoryDir, 'MEMORY.md'), '- [a](note-a.md)\n');
  write(path.join(memoryDir, 'facts.jsonl'), '{"not":"whitelisted"}\n');
  write(path.join(chefDir, 'CLAUDE.md'), 'rules\n');
  write(path.join(chefDir, 'ETAT_COURANT.md'), 'state\n');
  write(path.join(chefDir, 'TODO_LIST.md'), 'todo\n');
  write(path.join(chefDir, 'docs', 'chef', 'guide.md'), 'guide\n');
  // Outside the whitelist: must never reach the repository.
  write(path.join(chefDir, 'cookies.txt'), 'cookie-jar\n');
  write(path.join(chefDir, 'profiles', 'chrome', 'Default', 'Cookies'), 'x\n');
  write(path.join(chefDir, 'attachments', 'a.png'), 'png\n');
  write(path.join(chefDir, 'logs', 'run.log'), 'log\n');
  write(path.join(chefDir, 'backups', 'old', 'CLAUDE.md'), 'old\n');
  const originalsBefore = fs.readFileSync(path.join(chefDir, 'CLAUDE.md'), 'utf8');

  const common = { repoDir, memoryDir, chefDir, remote, checkPrivate: async () => true, scanSecrets };

  // 1. First commit, pushed; whitelist only.
  const r1 = await backupChefMemory({ ...common, message: 'before cleanup' });
  assert.equal(r1.status, 'committed');
  assert.ok(r1.commit);
  const tracked = git(repoDir, 'ls-files').split('\n').sort();
  assert.ok(tracked.some(f => f.endsWith('note-a.md')), 'memory note tracked');
  assert.ok(tracked.some(f => f.endsWith('guide.md')), 'docs/chef tracked');
  for (const f of ['CLAUDE.md', 'ETAT_COURANT.md', 'TODO_LIST.md']) assert.ok(tracked.includes(f), f);
  for (const bad of ['cookies', 'Cookies', 'a.png', 'run.log', 'facts.jsonl', 'old']) {
    assert.ok(!tracked.some(f => f.includes(bad)), `${bad} must not be versioned`);
  }
  assert.equal(git(remote, 'rev-parse', 'main'), r1.commit, 'pushed to the remote');
  assert.equal(fs.readFileSync(path.join(chefDir, 'CLAUDE.md'), 'utf8'), originalsBefore, 'originals untouched');

  // 2. Nothing changed: no commit, silent.
  const r2 = await backupChefMemory({ ...common });
  assert.equal(r2.status, 'unchanged');
  assert.equal(git(repoDir, 'rev-list', '--count', 'HEAD'), '1');

  // 3. A change, on demand with a custom message: second commit, history keeps the first.
  write(path.join(memoryDir, 'note-a.md'), 'note a v2\n');
  const r3 = await backupChefMemory({ ...common, message: 'after cleanup' });
  assert.equal(r3.status, 'committed');
  assert.equal(git(repoDir, 'rev-list', '--count', 'HEAD'), '2');
  assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'after cleanup');
  // Restoring a note from the first commit works with plain git.
  const restored = git(repoDir, 'show', `${r1.commit}:${tracked.find(f => f.endsWith('note-a.md'))}`);
  assert.equal(restored, 'note a v1');

  // 4. Repository not private (or visibility unknown): no push, reported.
  write(path.join(memoryDir, 'note-b.md'), 'b\n');
  const r4 = await backupChefMemory({ ...common, checkPrivate: async () => false });
  assert.equal(r4.status, 'blocked');
  assert.equal(r4.reason, 'not-private');
  assert.notEqual(git(remote, 'rev-parse', 'main'), git(repoDir, 'rev-parse', 'HEAD'), 'nothing pushed');
  const r4b = await backupChefMemory({ ...common, checkPrivate: async () => { throw new Error('offline'); } });
  assert.equal(r4b.status, 'blocked');

  // 5. A secret in a whitelisted file: no commit pushed, reported.
  write(path.join(memoryDir, 'note-c.md'), 'token ' + 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8' + '\n');
  const before = git(remote, 'rev-parse', 'main');
  const r5 = await backupChefMemory({ ...common });
  assert.equal(r5.status, 'blocked');
  assert.equal(r5.reason, 'secret');
  assert.equal(git(remote, 'rev-parse', 'main'), before, 'secret never pushed');
  assert.ok(!git(repoDir, 'log', '--all', '--format=%H', '--', '*note-c.md'), 'secret never committed');
  fs.rmSync(path.join(memoryDir, 'note-c.md'));

  // 6. Push refused (unreachable remote): reported, never forced.
  write(path.join(memoryDir, 'note-d.md'), 'd\n');
  const r6 = await backupChefMemory({ ...common, remote: path.join(tmp, 'missing.git') });
  assert.equal(r6.status, 'blocked');
  assert.equal(r6.reason, 'push-failed');

  // 7. A git failure is never reported as "unchanged": an unreadable local repository
  //    (empty .git folder) must come back blocked, with the failing step named.
  const brokenRepo = path.join(tmp, 'broken-repo');
  fs.mkdirSync(path.join(brokenRepo, '.git'), { recursive: true });
  const r7 = await backupChefMemory({ ...common, repoDir: brokenRepo });
  assert.equal(r7.status, 'blocked', 'git failure must not look like unchanged');
  assert.equal(r7.reason, 'git-failed');
  assert.ok(r7.step, 'failing step named');

  // 8. A stray file inside the local repository (outside the whitelist, e.g. a fake token)
  //    is never committed nor pushed: only the whitelist is versioned, secret scan or not.
  write(path.join(repoDir, 'stray.txt'), 'token ' + 'ghp_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3i2' + '\n');
  write(path.join(repoDir, 'sub', 'stray2.txt'), 'other\n');
  write(path.join(memoryDir, 'note-e.md'), 'e\n');
  const r8 = await backupChefMemory({ ...common });
  assert.equal(r8.status, 'committed');
  const tracked8 = git(repoDir, 'ls-files');
  assert.ok(!tracked8.includes('stray'), 'stray file must not be versioned');
  assert.ok(!git(remote, 'ls-tree', '-r', '--name-only', 'main').includes('stray'), 'stray file never pushed');

  // 9. A missing source (wrong path, moved folder, absent disk) is not a deliberate deletion:
  //    blocked, nothing committed nor pushed, the repository keeps its notes.
  const headBefore9 = git(repoDir, 'rev-parse', 'HEAD');
  const remoteBefore9 = git(remote, 'rev-parse', 'main');
  for (const missing of [{ memoryDir: path.join(tmp, 'no-such-memory') }, { chefDir: path.join(tmp, 'no-such-chef') }]) {
    const r9 = await backupChefMemory({ ...common, ...missing });
    assert.equal(r9.status, 'blocked', 'missing source must block');
    assert.equal(r9.reason, 'source-missing');
    assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headBefore9, 'no deletion commit');
    assert.equal(git(remote, 'rev-parse', 'main'), remoteBefore9, 'nothing pushed');
    assert.ok(git(repoDir, 'ls-files').includes('note-a.md'), 'notes kept in the repository');
  }

  // 10. The visibility checked is the one of the repository pushed to: the check receives the
  //     slug derived from `remote` (never always the default one); a non-GitHub remote has none.
  const asked = []; // local to this case: records the slugs the check receives
  const spy = async (slug) => { asked.push(slug); return false; };
  const repo10 = path.join(tmp, 'repo10');
  write(path.join(memoryDir, 'note-f.md'), 'f\n');
  for (const url of ['https://github.com/Other/some-repo.git', 'git@github.com:Other2/repo2.git']) {
    const r10 = await backupChefMemory({ ...common, repoDir: repo10, remote: url, checkPrivate: spy });
    assert.equal(r10.reason, 'not-private');
  }
  assert.deepEqual(asked, ['Other/some-repo', 'Other2/repo2'], 'visibility checked on the pushed repository');
  await backupChefMemory({ ...common, repoDir: repo10, remote: path.join(tmp, 'remote.git'), checkPrivate: spy });
  assert.equal(asked[2], null, 'non-GitHub remote: no slug');

  // 11. A memory folder that exists but holds no .md note (emptied, wrong mount) is no more a
  //     deliberate deletion than an absent one: blocked, nothing committed nor pushed.
  const emptyMemory = path.join(tmp, 'empty-memory');
  write(path.join(emptyMemory, 'facts.jsonl'), '{"not":"a note"}\n');
  const headBefore11 = git(repoDir, 'rev-parse', 'HEAD');
  const remoteBefore11 = git(remote, 'rev-parse', 'main');
  const r11 = await backupChefMemory({ ...common, memoryDir: emptyMemory });
  assert.equal(r11.status, 'blocked', 'memory folder without any .md must block');
  assert.equal(r11.reason, 'source-missing');
  assert.equal(git(repoDir, 'rev-parse', 'HEAD'), headBefore11, 'no deletion commit');
  assert.equal(git(remote, 'rev-parse', 'main'), remoteBefore11, 'nothing pushed');
  assert.ok(git(repoDir, 'ls-files').includes('note-a.md'), 'notes kept in the repository');

  // 12. An existing, non-empty folder without .git is not ours: never `git init` nor empty it.
  //     Blocked, its files untouched. An existing EMPTY folder is fine.
  const foreign = path.join(tmp, 'foreign');
  write(path.join(foreign, 'precious.txt'), 'keep me\n');
  const r12 = await backupChefMemory({ ...common, repoDir: foreign });
  assert.equal(r12.status, 'blocked', 'foreign folder must block');
  assert.equal(r12.reason, 'repo-dir-foreign');
  assert.equal(fs.readFileSync(path.join(foreign, 'precious.txt'), 'utf8'), 'keep me\n', 'foreign file untouched');
  assert.ok(!fs.existsSync(path.join(foreign, '.git')), 'no git init in a foreign folder');
  const emptyRepo = path.join(tmp, 'empty-repo');
  fs.mkdirSync(emptyRepo);
  const r12b = await backupChefMemory({ ...common, repoDir: emptyRepo });
  assert.notEqual(r12b.reason, 'repo-dir-foreign', 'an empty existing folder is accepted');

  console.log('chef-memory-backup: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
