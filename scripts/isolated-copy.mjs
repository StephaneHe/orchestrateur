// ============================================================================
// scripts/isolated-copy.mjs — a process's own git copy of a project (2026-12-01)
// ============================================================================
//
// User rule (2026-12-01): « quand plusieurs process travaillent sur le même
// dossier, il faut une séparation faite par git. ça ne doit pas se reproduire ».
// See scripts/folder-lock.mjs for the whole rule; this module is THE way a
// launcher gets its own copy:
//
//   createIsolatedCopy({ checkout, ref, root, label, snapshot, copy })
//     → a detached `git worktree add` of the project at `ref` (a commit: the
//       release commit of a publication), or — `snapshot: true` — at the
//       folder's current content (tracked changes through `git stash create`,
//       which writes nothing in the working copy, plus the untracked, non
//       ignored files), provisioned like a lane (lanes.copy / lanes.link of the
//       project, plus `copy`: ignored files a build needs, e.g. local.properties),
//       then `remove()` through worktree-remove.mjs (links unlinked first).
//
// Where: next to the project's lanes (`lanes.dir` of its .orchestrateur/pipeline.json,
// e.g. orchestrateur-dev, whose work never goes under the production root), else
// <orchestrator root>/lanes/_isolated/ (ignored by git). Never inside the project.
//
// Test: scripts/_test_folder_isolation.mjs.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import './no-window.cjs'; // no console window for child processes
import { gitSync } from './git-run.mjs';
import { laneBase, provisionLane } from './lanes.mjs';
import { removeWorktreeSafely } from './worktree-remove.mjs';

export const ISOLATED_DIR = '_isolated';

const git = (dir, args, opts = {}) => {
  const r = gitSync(['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
  return { ok: r.status === 0, out: String(r.stdout || '').trim(), raw: String(r.stdout || ''), err: String(r.stderr || '').trim() };
};
const safe = (s) => String(s || 'copie').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 40);

/** Main checkout of `dir` (a lane resolves to its project's main copy), or null when not a git repository. */
export function mainCheckoutOf(dir) {
  const r = git(path.resolve(dir), ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!r.ok || !r.out) return null;
  return path.basename(r.out) === '.git' ? path.dirname(path.resolve(r.out)) : null;
}

/** Where the isolated copies of `checkout` go (never inside it). */
export function isolationBase(root, checkout) {
  const own = laneBase(checkout);
  return own ? path.join(own, ISOLATED_DIR) : path.join(path.resolve(root), 'lanes', ISOLATED_DIR);
}

/** A relative path a project may name in `copy` (no escape, no absolute path). */
const safeRel = (rel) => typeof rel === 'string' && /^[\w.\-/]+$/.test(rel) && !rel.includes('..') && !path.isAbsolute(rel);

/** Copies the ignored files `rels` of `main` into `dir` (same rule as a lane: an untracked, non ignored file is never copied that way). */
export function copyIgnoredFiles(main, dir, rels) {
  const copied = [];
  for (const rel of rels || []) {
    if (!safeRel(rel)) continue;
    const src = path.join(main, rel);
    try { if (!fs.statSync(src).isFile()) continue; } catch { continue; }
    if (!git(main, ['check-ignore', '-q', rel]).ok) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(src, path.join(dir, rel));
    copied.push(rel);
  }
  return copied;
}

/** The commit of the folder's current content: `git stash create` (nothing written in the copy), HEAD when clean. */
export function snapshotCommit(folder) {
  const s = git(folder, ['stash', 'create', 'isolated-copy snapshot']);
  if (s.ok && /^[0-9a-f]{40}$/.test(s.out)) return s.out;
  const h = git(folder, ['rev-parse', '--verify', 'HEAD^{commit}']);
  return h.ok ? h.out : null;
}

/**
 * Creates the process's own copy. → {ok: true, dir, sha, main, copied, remove()} | {ok: false, why}
 * Never throws; `remove()` never throws either (→ the worktree-remove result).
 */
export function createIsolatedCopy({ checkout, ref = 'HEAD', root, label = 'copie', snapshot = false, copy = [], base = null, now = Date.now() }) {
  const folder = path.resolve(checkout);
  const main = mainCheckoutOf(folder);
  if (!main) return { ok: false, why: `${folder} n’est pas un dépôt git : aucune copie git séparée possible` };
  const sha = snapshot ? snapshotCommit(folder) : (() => { const r = git(folder, ['rev-parse', '--verify', `${ref}^{commit}`]); return r.ok ? r.out : null; })();
  if (!sha) return { ok: false, why: `commit introuvable dans ${folder} (${snapshot ? 'contenu courant' : ref})` };
  const stamp = new Date(now).toISOString().replace(/[-:]/g, '').slice(0, 15);
  const dir = path.join(base || isolationBase(root || main, main), `${safe(label)}-${stamp}-${crypto.randomBytes(3).toString('hex')}`);
  try { fs.mkdirSync(path.dirname(dir), { recursive: true }); } catch (e) { return { ok: false, why: `dossier des copies isolées impossible à créer : ${e.message}` }; }
  git(main, ['worktree', 'prune']);
  const add = git(main, ['worktree', 'add', '--detach', dir, sha]);
  if (!add.ok) return { ok: false, why: `git worktree add : ${add.err || add.out}` };
  const remove = () => { try { return removeWorktreeSafely({ repo: main, wt: dir }); } catch (e) { return { ok: false, why: e.message, removedLinks: [] }; } };
  try {
    const copied = [];
    if (snapshot) {
      // Untracked, non ignored files are part of the content a verification tests.
      const ls = git(folder, ['ls-files', '-o', '--exclude-standard', '-z']);
      for (const rel of ls.raw.split('\0').filter(Boolean)) {
        const src = path.join(folder, rel);
        try { if (!fs.lstatSync(src).isFile()) continue; } catch { continue; }
        fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
        fs.copyFileSync(src, path.join(dir, rel));
        copied.push(rel);
      }
    }
    copied.push(...provisionLane(main, dir), ...copyIgnoredFiles(main, dir, copy));
    return { ok: true, dir, sha, main, copied: Object.freeze([...new Set(copied)]), remove };
  } catch (e) {
    remove();
    return { ok: false, why: `copie isolée inutilisable : ${e.message}` };
  }
}
