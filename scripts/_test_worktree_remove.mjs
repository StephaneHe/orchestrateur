#!/usr/bin/env node
// ============================================================================
// scripts/_test_worktree_remove.mjs — removing a worktree never empties a link's target
// ============================================================================
//
// Chef's task (2026-11-30, urgent): « rends la suppression d'un worktree sûre (ne
// jamais suivre une jonction / lien : retirer le lien d'abord), avec test de
// non-régression ». Removing two delivered worktrees whose node_modules was a
// junction to the dev's emptied it (7 reds at the v0.228.0 tag, v0.229.0 refused).
//
// Protected, on real junctions and a real git repository (temp folder only):
//   1. the cause is real: plain `git worktree remove` follows the junction
//      (checked, so the test fails loudly if git ever stops doing it — then
//      this note is wrong, not the guard);
//   2. removeWorktreeSafely removes the worktree, keeps the target intact, and
//      names the links it removed (top-level and nested);
//   3. unlinkLinks never enters a link and skips .git;
//   4. the CLI removes a worktree and refuses the main checkout.
// The shipped removers are checked by their own suites: _test_clean_copy_check.mjs
// (removeWorktree), _test_release_check.mjs (dropWorktree), _test_dual_model.mjs (dual-run).
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gitBinary } from './git-run.mjs';
import { unlinkLinks, removeWorktreeSafely } from './worktree-remove.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
let ok = 0, ko = 0;
const check = (name, cond, extra = '') => { if (cond) { ok++; console.log(`  ✓ ${name}`); } else { ko++; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); } };
const git = (cwd, ...a) => spawnSync(gitBinary(), a, { cwd, encoding: 'utf8', windowsHide: true });

/** A repo, a target folder with a file, and a worktree whose node_modules (and a nested folder) are junctions to it. */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-remove-'));
  const repo = path.join(root, 'repo');
  const target = path.join(root, 'target');
  fs.mkdirSync(repo); fs.mkdirSync(path.join(target, 'pkg'), { recursive: true });
  fs.writeFileSync(path.join(target, 'pkg', 'index.js'), 'module.exports = 1;');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules\nlinks/\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  const wt = path.join(root, 'wt');
  git(repo, 'worktree', 'add', '-q', '--detach', wt);
  fs.symlinkSync(target, path.join(wt, 'node_modules'), 'junction');
  fs.mkdirSync(path.join(wt, 'links'), { recursive: true });
  fs.symlinkSync(target, path.join(wt, 'links', 'deep'), 'junction');
  return { root, repo, target, wt, kept: () => fs.existsSync(path.join(target, 'pkg', 'index.js')) };
}
const cleanup = (f) => { for (const p of [path.join(f.wt, 'node_modules'), path.join(f.wt, 'links', 'deep')]) { try { fs.unlinkSync(p); } catch {} } fs.rmSync(f.root, { recursive: true, force: true }); };

console.log('1. the cause: git follows the junction');
{
  const f = fixture();
  try {
    git(f.repo, 'worktree', 'remove', f.wt);
    check('plain `git worktree remove` (no --force) empties the junction target', !f.kept());
  } finally { cleanup(f); }
}

console.log('2. removeWorktreeSafely');
{
  const f = fixture();
  try {
    const r = removeWorktreeSafely({ repo: f.repo, wt: f.wt });
    check('worktree removed', r.ok && !fs.existsSync(f.wt), JSON.stringify(r));
    check('target intact', f.kept());
    check('links removed first, named', ['node_modules', path.join('links', 'deep')].every(l => r.removedLinks.includes(l)), JSON.stringify(r.removedLinks));
    const entries = git(f.repo, 'worktree', 'list', '--porcelain').stdout.split('\n').filter(l => l.startsWith('worktree '));
    check('git no longer lists it (only the main checkout left)', entries.length === 1, entries.join(' | '));
  } finally { cleanup(f); }
}

console.log('3. unlinkLinks');
{
  const f = fixture();
  try {
    const before = fs.readdirSync(f.target);
    const r = unlinkLinks(f.wt);
    check('two links, none failed', r.removed.length === 2 && r.failed.length === 0, JSON.stringify(r));
    check('never entered a link (target listing unchanged)', JSON.stringify(fs.readdirSync(f.target)) === JSON.stringify(before) && f.kept());
    check('.git untouched (worktree still valid)', git(f.wt, 'rev-parse', '--is-inside-work-tree').stdout.trim() === 'true');
    check('missing folder: nothing to do', unlinkLinks(path.join(f.root, 'absent')).removed.length === 0);
  } finally { cleanup(f); }
}

console.log('4. CLI');
{
  const f = fixture();
  try {
    const cli = path.join(HERE, 'worktree-remove.mjs');
    const refuse = spawnSync(process.execPath, [cli, f.repo, '--repo', f.repo], { encoding: 'utf8', windowsHide: true });
    check('refuses the main checkout', refuse.status === 2 && fs.existsSync(path.join(f.repo, 'a.txt')), refuse.stderr);
    const r = spawnSync(process.execPath, [cli, f.wt], { encoding: 'utf8', windowsHide: true });
    check('removes a worktree, says which links went first', r.status === 0 && !fs.existsSync(f.wt) && /node_modules/.test(r.stdout), r.stdout + r.stderr);
    check('target intact after the CLI', f.kept());
  } finally { cleanup(f); }
}

console.log(`\n${ko ? '✗' : '✓'} ${ok} OK, ${ko} KO`);
process.exit(ko ? 1 : 0);
