// ============================================================================
// scripts/prod-lag.mjs — how far production is behind its dev instance (0.218.1)
// ============================================================================
//
// Chef's request (2026-11-27, after v0.216.0..v0.217.2 were refused for 12 h
// with nobody noticing): « tant que la prod est en retard de plus de 6 h sur la
// dev, le tableau de bord doit l'afficher ».
//
// The lag is the age of the OLDEST release of the dev branch that production
// does not hold yet (release = a version tag vX.Y.Z on the dev branch, posed by
// auto-release.mjs). One git call in the dev checkout; the production server
// finds its dev instance among the configured projects (a checkout whose
// .orchestrateur-instance.json says role "dev" and prodRoot = this root).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { gitSync } from './git-run.mjs';

export const PROD_LAG_HOURS = 6;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** The dev instance of production `root` among `dirs` (project folders), or null. */
export function devInstanceFor(root, dirs) {
  for (const d of dirs || []) {
    if (!d || same(d, root)) continue;
    const inst = readJson(path.join(d, '.orchestrateur-instance.json'));
    if (inst?.role === 'dev' && inst.prodRoot && same(inst.prodRoot, root)) return { dir: path.resolve(d), branch: inst.branch || 'dev', name: inst.instance || path.basename(d) };
  }
  return null;
}

/**
 * The verdict (pure). releases: [{tag, at (ms)}] of the dev branch NOT in production.
 * → {late, hours, oldest, newest, pending, thresholdH}
 */
export function lagVerdict(releases, { now = Date.now(), thresholdH = PROD_LAG_HOURS } = {}) {
  const list = [...(releases || [])].filter(r => r && r.tag && Number.isFinite(r.at)).sort((a, b) => a.at - b.at);
  if (!list.length) return Object.freeze({ late: false, hours: 0, oldest: null, newest: null, pending: 0, thresholdH });
  const hours = Math.max(0, (now - list[0].at) / 3600_000);
  return Object.freeze({ late: hours >= thresholdH, hours: Math.round(hours * 10) / 10, oldest: list[0].tag, oldestAt: new Date(list[0].at).toISOString(),
    newest: list[list.length - 1].tag, pending: list.length, thresholdH });
}

/** Release tags of `branch` in `devDir` that `prodRoot`'s HEAD does not contain. → [{tag, at}] | null (unreadable). */
export function pendingReleases({ prodRoot, devDir, branch = 'dev' }) {
  const head = gitSync(['-C', prodRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8', windowsHide: true });
  const prodHead = (head.stdout || '').trim();
  if (head.status !== 0 || !/^[0-9a-f]{40}$/.test(prodHead)) return null;
  const r = gitSync(['-C', devDir, 'for-each-ref', `--merged=refs/heads/${branch}`, `--no-merged=${prodHead}`,
    '--format=%(refname:short)%09%(*committerdate:unix)%09%(committerdate:unix)', 'refs/tags/v*'], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) return null;   // e.g. production's commit unknown to the dev repository
  return String(r.stdout || '').split('\n').filter(Boolean).map((l) => {
    const [tag, peeled, own] = l.split('\t');
    return { tag, at: Number(peeled || own) * 1000 };
  }).filter(x => /^v\d+\.\d+\.\d+/.test(x.tag) && Number.isFinite(x.at) && x.at > 0);
}

/** The whole lag of production `root`, or null (no dev instance, unreadable). */
export function prodLag({ root, dirs, now = Date.now(), thresholdH = PROD_LAG_HOURS }) {
  const dev = devInstanceFor(root, dirs);
  if (!dev) return null;
  const rel = pendingReleases({ prodRoot: root, devDir: dev.dir, branch: dev.branch });
  if (!rel) return null;
  return Object.freeze({ ...lagVerdict(rel, { now, thresholdH }), dev: dev.name, at: new Date(now).toISOString() });
}

/** The banner text (pure), or null when production is not late. */
export function lagText(v) {
  if (!v?.late) return null;
  return `⚠ prod en retard de ${Math.floor(v.hours)} h sur la dev — ${v.pending} release${v.pending > 1 ? 's' : ''} pas en service (de ${v.oldest} à ${v.newest}) : mise en prod refusée ou bloquée, voir le chef`;
}
