#!/usr/bin/env node
// ============================================================================
// scripts/worktree-remove.mjs — remove a git worktree without ever following a link
// ============================================================================
//
// On Windows, `git worktree remove` (with OR without --force) deletes the ignored
// content of a worktree recursively and walks INTO a junction: a worktree whose
// node_modules was a junction to the dev's emptied I:\Dev\orchestrateur-dev\node_modules
// (2026-10-30, and again 2026-11-30: 7 reds at the v0.228.0 tag, the v0.229.0
// verification refused, every test instance unable to load express).
//
// The one way to remove a worktree: every link (junction or symbolic link) inside
// it is unlinked first — never descended into, never its target touched — then git
// removes the worktree, then what is left is deleted (no link remains to follow).
//
//   node scripts/worktree-remove.mjs <worktree> [--repo <main checkout>]   (its branch is kept)
//
// Test: scripts/_test_worktree_remove.mjs.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';

/** Removes ONE link without touching what it points to (same rule as doc-site.mjs removeLink). */
function unlinkOne(p) {
  try { fs.unlinkSync(p); return true; } catch { /* a directory junction on some systems */ }
  try { fs.rmdirSync(p); return true; } catch { /* not removable as a link */ }
  return false;
}

/**
 * Unlinks every junction / symbolic link found under `dir` (the folder itself
 * included), never entering one. `.git` (file or folder) is skipped.
 * → { removed: [relative paths], failed: [relative paths] }
 */
export function unlinkLinks(dir) {
  const removed = [];
  const failed = [];
  const top = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!top) return { removed, failed };
  if (top.isSymbolicLink()) return unlinkOne(dir) ? { removed: ['.'], failed } : { removed, failed: ['.'] };
  // Explicit stack instead of recursion: deep trees (node_modules installed in place) stay safe.
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let ents = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (cur === dir && e.name === '.git') continue;
      const p = path.join(cur, e.name);
      const st = fs.lstatSync(p, { throwIfNoEntry: false });
      if (!st) continue;
      const rel = path.relative(dir, p);
      if (st.isSymbolicLink()) (unlinkOne(p) ? removed : failed).push(rel);
      else if (st.isDirectory()) stack.push(p);
    }
  }
  return { removed, failed };
}

const runGit = (repo, args) => {
  const r = gitSync(['-C', repo, ...args], { encoding: 'utf8', windowsHide: true });
  return { ok: r.status === 0, err: (r.stderr || '').trim() };
};

/**
 * Removes the worktree `wt` of `repo`: links first, then `git worktree remove --force`,
 * then the leftover folder and a `prune`. A link that cannot be unlinked stops
 * everything (git would follow it). → { ok, removedLinks, why? }
 */
export function removeWorktreeSafely({ repo, wt, git = runGit }) {
  const { removed, failed } = unlinkLinks(wt);
  if (failed.length) return { ok: false, removedLinks: removed, why: `lien impossible à retirer, worktree laissé en place : ${failed.join(', ')}` };
  const r = fs.existsSync(wt) ? git(repo, ['worktree', 'remove', '--force', wt]) : { ok: true };
  if (fs.existsSync(wt)) {
    // Re-check: nothing may have been linked meanwhile before a recursive delete.
    if (unlinkLinks(wt).failed.length) return { ok: false, removedLinks: removed, why: 'lien apparu pendant la suppression, dossier laissé en place' };
    try { fs.rmSync(wt, { recursive: true, force: true }); } catch (e) { return { ok: false, removedLinks: removed, why: e.message }; }
  }
  git(repo, ['worktree', 'prune']);
  return { ok: true, removedLinks: removed, ...(r.ok ? {} : { gitError: r.err }) };
}

/** The main checkout of a worktree (`git rev-parse --git-common-dir` without /.git). */
function mainOf(wt) {
  const r = gitSync(['-C', wt, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { encoding: 'utf8', windowsHide: true });
  const common = (r.stdout || '').trim();
  return r.status === 0 && common ? path.dirname(common) : null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const wt = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--repo');
  if (!wt) { console.error('usage : node scripts/worktree-remove.mjs <worktree> [--repo <copie principale>]'); process.exit(2); }
  const abs = path.resolve(wt);
  const repo = opt('--repo') || mainOf(abs);
  if (!repo) { console.error(`[worktree-remove] dépôt principal introuvable pour ${abs} : passez --repo`); process.exit(2); }
  if (path.resolve(repo) === abs) { console.error('[worktree-remove] refus : c’est la copie principale, pas un worktree'); process.exit(2); }
  const res = removeWorktreeSafely({ repo, wt: abs });
  console.log(`[worktree-remove] ${abs} : ${res.ok ? 'supprimé' : `NON supprimé — ${res.why}`}${res.removedLinks.length ? ` ; liens retirés d’abord : ${res.removedLinks.join(', ')}` : ''}${res.gitError ? ` ; git : ${res.gitError}` : ''}`);
  process.exit(res.ok ? 0 : 1);
}
