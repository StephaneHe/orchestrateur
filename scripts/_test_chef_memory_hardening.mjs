#!/usr/bin/env node
// Protects: known defects of the chef memory private backup fixed before it goes live (user request
// 2026-12-16, « inclure les fichiers dans un git privé »): an ordinary backup never bypasses an
// incomplete initialisation; an initialisation killed after its first commit can be resumed; identical
// before/current states still give two commits; the initialisation is reachable from the command line;
// common password spellings are detected (colon inside markdown bold, French label, connection URL
// without user name); a secret in a file with an accented name is reported under the right name.
// Imports the shipped module; temp folders and local bare repositories. Fictitious values.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import './no-window.cjs';
import { initChefMemory, backupChefMemory, findSecrets, findSecretsInUnpushed } from './chef-memory-backup.mjs';

process.env.GIT_ALLOW_PROTOCOL = 'file';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-mem-hard-'));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
const scanSecrets = async (p) => ({ files: findSecrets(p) }); // hermetic: regular expressions only
const failures = []; // one entry per reproduced defect, reported together at the end
const check = async (name, fn) => { try { await fn(); } catch (e) { failures.push(`${name}: ${String(e.message).replace(/\s+/g, ' ').slice(0, 300)}`); } };
const count = (dir) => { try { return Number(git(dir, 'rev-list', '--all', '--count')); } catch { return 0; } };
const source = (name, text) => {
  const s = { memoryDir: path.join(tmp, name, 'mem'), chefDir: path.join(tmp, name, 'chef'), scanSecrets };
  write(path.join(s.memoryDir, 'note.md'), text);
  write(path.join(s.chefDir, 'CLAUDE.md'), 'rules\n');
  return s;
};
const bare = (name) => { const r = path.join(tmp, `${name}.git`); git(tmp, 'init', '--bare', '-b', 'main', r); return r; };

try {
  // Item 5: password spellings.
  await check('password spellings', () => {
    const val = ['Xy7', 'kLm9', 'Qw2'].join('');
    const bad = { boldColonInside: `**password:** ${val}`, boldColonOutside: `**password**: ${val}`, urlNoUser: `redis://:${val}@cache.internal:6379`,
      frenchInside: `**Mot de passe :** ${val}`, frenchOutside: `**Mot de passe** : ${val}`, frenchPlain: `Mot de passe : ${val}` };
    const ok = { prose: 'the **password:** field is described below', url: 'redis://cache.internal:6379', frenchProse: 'le mot de passe est dans le coffre' };
    const pairs = Object.entries({ ...bad, ...ok }).map(([n, t]) => { const p = path.join(tmp, `${n}.md`); fs.writeFileSync(p, `${t}\n`); return [p, `${n}.md`]; });
    const got = findSecrets(pairs).map(f => f.replace('.md', '')).sort();
    assert.deepEqual(got, Object.keys(bad).sort());
  });

  // Item 6: accented file name in the history scan.
  await check('accented file name', () => {
    const repo = path.join(tmp, 'accent');
    git(tmp, 'init', '-b', 'main', repo);
    write(path.join(repo, 'memory', 'café.md'), `token = ${['Xy7', 'kLm9', 'Qw2z'].join('')}\n`);
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-m', 'x');
    assert.deepEqual(findSecretsInUnpushed(repo).files, ['memory/café.md']);
  });

  // Item 4: `init` is a command. The user profile is redirected to an empty folder, so a CLI that
  // ignores `init` and falls back to the ordinary backup stops on the missing memory folder.
  await check('init command', () => {
    const home = path.join(tmp, 'home');
    fs.mkdirSync(home);
    const o = spawnSync(process.execPath, [fileURLToPath(new URL('./chef-memory-backup.mjs', import.meta.url)), 'init'],
      { encoding: 'utf8', windowsHide: true, timeout: 60_000, env: { ...process.env, USERPROFILE: home, HOME: home } });
    assert.notEqual(o.status, 0);
    assert.match(`${o.stdout}${o.stderr}`, /--before/, `init without --before must say it is required, got: ${o.stdout}${o.stderr}`);
  });

  // Item 3: identical states still give two commits.
  await check('identical states', async () => {
    const s = source('same', 'same text\n');
    const remote = bare('same-remote');
    await initChefMemory({ repoDir: path.join(tmp, 'same-repo'), remote, before: s, now: s, checkPrivate: async () => true });
    assert.equal(count(remote), 2, 'two commits on the remote');
  });

  // Items 1 and 2: init stopped after its first commit (push refused).
  const before = source('b', 'old\n');
  const now = source('n', 'new\n');
  const remote = bare('stop-remote');
  const repoDir = path.join(tmp, 'stop-repo');
  const common = { repoDir, remote, before, now, checkPrivate: async () => true };
  const hook = path.join(remote, 'hooks', 'pre-receive');
  write(hook, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  const f = await initChefMemory(common);
  assert.equal(f.reason, 'init-incomplete', JSON.stringify(f));
  fs.rmSync(hook);

  await check('ordinary backup bypasses incomplete init', async () => {
    const r = await backupChefMemory({ repoDir, remote, checkPrivate: async () => true, ...now });
    assert.equal(r.status, 'blocked', JSON.stringify(r));
    assert.equal(count(remote), 0, 'nothing pushed by the ordinary backup');
  });

  await check('resume after a brutal stop', async () => {
    fs.rmSync(path.join(repoDir, '.git', 'chef-memory-init.json'), { force: true }); // a killed process wrote no state
    const r = await initChefMemory({ ...common, resume: true });
    assert.equal(r.status, 'committed', JSON.stringify(r));
    assert.equal(count(remote), 2, 'two commits, none duplicated');
  });

  assert.equal(failures.length, 0, `reproduced defects:\n${failures.join('\n')}`);
  console.log('chef-memory-hardening: ok');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
