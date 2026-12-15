#!/usr/bin/env node
// ============================================================================
// scripts/chef-memory-backup.mjs — versions the chef's memory files in a
// dedicated PRIVATE repository (user request 2026-12-16).
//
// Whitelist only: <memoryDir>/*.md, and from the chef folder CLAUDE.md,
// ETAT_COURANT.md, TODO_LIST.md and docs/chef/. Originals are only read.
// Before any push: visibility checked private, secrets scanned; otherwise
// status `blocked` (the caller tells the chef). Never a forced push. No model.
// A commit on demand = a call with `message`.
//
//   node scripts/chef-memory-backup.mjs run [--message "<text>"]
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';

export const DEFAULT_REPO_DIR = 'I:\\Dev\\chef-memory';
export const DEFAULT_REMOTE = 'https://github.com/StephaneHe/chef-memory.git';
export const DEFAULT_SLUG = 'StephaneHe/chef-memory';
const GH_TIMEOUT_MS = 60_000; // a hung gh must not freeze the caller; timeout => not private => no push
const CHEF_FILES = ['CLAUDE.md', 'ETAT_COURANT.md', 'TODO_LIST.md'];
const SECRET_PATTERNS = [
  /gh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/, /sk-ant-[A-Za-z0-9_-]{20,}/,
  /AKIA[0-9A-Z]{16}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /xox[baprs]-[A-Za-z0-9-]{10,}/,
];

const listFiles = (dir) => {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(p) : [p];
  });
};

/** The whitelist as [source, relative destination] pairs. */
export function whitelist({ memoryDir, chefDir }) {
  const mem = fs.existsSync(memoryDir) ? fs.readdirSync(memoryDir).filter(f => f.endsWith('.md')) : [];
  const docsRoot = path.join(chefDir, 'docs', 'chef');
  return [
    ...mem.map(f => [path.join(memoryDir, f), path.posix.join('memory', f)]),
    ...CHEF_FILES.filter(f => fs.existsSync(path.join(chefDir, f))).map(f => [path.join(chefDir, f), f]),
    ...listFiles(docsRoot).map(p => [p, path.posix.join('docs-chef', path.relative(docsRoot, p).split(path.sep).join('/'))]),
  ];
}

export function findSecrets(pairs) {
  return pairs.filter(([src]) => { const t = fs.readFileSync(src, 'utf8'); return SECRET_PATTERNS.some(re => re.test(t)); })
    .map(([, rel]) => rel);
}

/** True only when GitHub says the repository is private (needs `gh`). */
export async function ghIsPrivate(slug = DEFAULT_SLUG) {
  const { spawnSync } = await import('node:child_process');
  const o = spawnSync('gh', ['api', `repos/${slug}`, '--jq', '.private'], { encoding: 'utf8', windowsHide: true, timeout: GH_TIMEOUT_MS });
  return o.status === 0 && o.stdout.trim() === 'true';
}

/** "owner/repo" of a GitHub remote URL (https or ssh form); null for anything else. */
export function slugFromRemote(remote) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(remote).trim());
  return m ? m[1] : null;
}

export async function backupChefMemory({ repoDir = DEFAULT_REPO_DIR, memoryDir, chefDir, remote = DEFAULT_REMOTE,
  checkPrivate = (slug) => (slug ? ghIsPrivate(slug) : false), message = `chef memory backup ${new Date().toISOString().slice(0, 10)}` }) {
  const git = (...args) => gitSync(['-C', repoDir, ...args], { encoding: 'utf8' });
  // An absent source is a mistake (wrong path, moved folder, missing disk), never a deliberate deletion.
  // A memory folder without any .md note counts as missing too: an emptied folder would otherwise wipe the repository.
  const hasNotes = fs.existsSync(memoryDir) && fs.readdirSync(memoryDir).some(f => f.endsWith('.md'));
  const missingSources = [hasNotes ? null : memoryDir, fs.existsSync(chefDir) ? null : chefDir].filter(Boolean);
  if (missingSources.length) return { status: 'blocked', reason: 'source-missing', files: missingSources };
  const pairs = whitelist({ memoryDir, chefDir });
  const secrets = findSecrets(pairs);
  if (secrets.length) return { status: 'blocked', reason: 'secret', files: secrets };

  // An existing non-empty folder without .git is not ours: we would `git init` it and empty it below.
  if (fs.existsSync(repoDir) && !fs.existsSync(path.join(repoDir, '.git')) && fs.readdirSync(repoDir).length > 0) {
    return { status: 'blocked', reason: 'repo-dir-foreign', files: [repoDir] };
  }
  fs.mkdirSync(repoDir, { recursive: true });
  // A failing git step must never be read as "nothing changed": report it, naming the step.
  const failed = (step, o) => ({ status: 'blocked', reason: 'git-failed', step, detail: o.stderr || String(o.error || '') });
  if (!fs.existsSync(path.join(repoDir, '.git'))) {
    const i = gitSync(['init', '-b', 'main', repoDir], { encoding: 'utf8' });
    if (i.status !== 0) return failed('init', i);
  }
  const hasOrigin = git('remote', 'get-url', 'origin').status === 0;
  const rm = git('remote', hasOrigin ? 'set-url' : 'add', 'origin', remote);
  if (rm.status !== 0) return failed('remote', rm);

  // Empty the working tree (keep .git) so `add -A` can only ever see the whitelist copy:
  // a stray file would otherwise be committed without passing through findSecrets.
  for (const e of fs.readdirSync(repoDir)) if (e !== '.git') fs.rmSync(path.join(repoDir, e), { recursive: true, force: true });
  for (const [src, rel] of pairs) {
    const dst = path.join(repoDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
  const add = git('add', '-A');
  if (add.status !== 0) return failed('add', add);
  const st = git('status', '--porcelain');
  if (st.status !== 0) return failed('status', st);
  const dirty = st.stdout.trim() !== '';
  if (dirty) {
    const c = git('-c', 'user.name=chef-memory-backup', '-c', 'user.email=chef-memory-backup@localhost', 'commit', '-m', message);
    if (c.status !== 0) return { status: 'blocked', reason: 'commit-failed', detail: c.stderr };
  }
  const rp = git('rev-parse', 'HEAD');
  if (rp.status !== 0) return failed('rev-parse', rp);
  const head = rp.stdout.trim();
  // An unreachable remote is not fatal here: the push below reports it as push-failed.
  const ls = git('ls-remote', 'origin', 'refs/heads/main');
  const remoteHead = ls.status === 0 ? (ls.stdout || '').split(/\s+/)[0] : '';
  if (!dirty && head === remoteHead) return { status: 'unchanged', commit: head };

  let isPrivate = false;
  try { isPrivate = (await checkPrivate(slugFromRemote(remote))) === true; } catch { isPrivate = false; }
  if (!isPrivate) return { status: 'blocked', reason: 'not-private', commit: head };
  const p = git('push', 'origin', 'HEAD:main');
  if (p.status !== 0) return { status: 'blocked', reason: 'push-failed', commit: head, detail: p.stderr };
  return { status: 'committed', commit: head };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const i = argv.indexOf('--message');
  const r = await backupChefMemory({
    memoryDir: path.join(os.homedir(), '.claude', 'projects', 'I--Dev-Chef', 'memory'), chefDir: 'I:\\Dev\\Chef',
    ...(i >= 0 ? { message: argv[i + 1] } : {}),
  });
  if (r.status !== 'unchanged') console.log(JSON.stringify(r));
  process.exit(r.status === 'blocked' ? 1 : 0);
}
