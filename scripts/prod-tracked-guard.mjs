// ============================================================================
// scripts/prod-tracked-guard.mjs — a fleet script never leaves the prod checkout dirty
// ============================================================================
//
// Incident 2026-11-30: `node scripts/new-project.mjs orchestrateur-android`, run
// by the chef in the production checkout (I:\orchestrateur), added an entry to
// downloads.json, a file tracked by git there; prod-jump then refused v0.238.0
// (« la prod a des modifications non commitées », it reads `git status
// --porcelain`). The data a script writes in production lives in gitignored
// files (config.json, model-routing.json, downloads.local.json…); this guard is
// the safety net for the next file someone forgets: snapshot the status before,
// compare after, put back the committed state of every tracked file that was
// clean before and changed since, and say what was refused.
// ============================================================================

import { gitSync } from './git-run.mjs';
import { isProdRoot } from './prod-guard.mjs';

/** `git status --porcelain` lines of `root` (null when not a readable repository). */
export function porcelain(root) {
  const r = gitSync(['-C', root, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return r.stdout.split('\n').map(l => l.replace(/\r$/, '')).filter(Boolean);
}

const pathOf = (line) => line.slice(3).replace(/^"|"$/g, '');

/** Snapshot taken before the script writes anything; null outside a production root. */
export function snapshotProd(root, { env = process.env } = {}) {
  if (!isProdRoot(root, { env })) return null;
  const lines = porcelain(root);
  return lines ? { root, before: new Set(lines) } : null;
}

/**
 * New entries of the status since the snapshot. Tracked files among them are
 * restored to HEAD; untracked new files are only reported (never deleted).
 * → { changed: [path], restored: [path], kept: [path] }
 */
export function enforceProdClean(snap) {
  if (!snap) return { changed: [], restored: [], kept: [] };
  const after = porcelain(snap.root) || [];
  const fresh = after.filter(l => !snap.before.has(l));
  const tracked = fresh.filter(l => !l.startsWith('??')).map(pathOf);
  const untracked = fresh.filter(l => l.startsWith('??')).map(pathOf);
  const restored = tracked.filter(f => gitSync(['-C', snap.root, 'checkout', 'HEAD', '--', f], { encoding: 'utf8' }).status === 0);
  return { changed: [...tracked, ...untracked], restored, kept: [...tracked.filter(f => !restored.includes(f)), ...untracked] };
}

/** Lines explaining a refusal to the operator (empty when nothing changed). */
export function refusalText(root, { changed, restored, kept }) {
  if (!changed.length) return [];
  return [
    `⚠ REFUSÉ : ${root} est la PRODUCTION et ces fichiers y auraient été modifiés : ${changed.join(', ')}.`,
    ...(restored.length ? [`  remis à l'état commité : ${restored.join(', ')}`] : []),
    ...(kept.length ? [`  À RETIRER À LA MAIN (sinon le prochain bond est refusé) : ${kept.join(', ')}`] : []),
    '  Un fichier suivi de la prod ne change que par une release : faire la modification dans',
    '  orchestrateur-dev (I:\\Dev\\orchestrateur-dev), elle arrivera en prod au prochain bond.',
  ];
}
