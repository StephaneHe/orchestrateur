#!/usr/bin/env node
// ============================================================================
// scripts/chef-wake-stats.mjs — how many times a day the chef is woken (2026-11-28)
// ============================================================================
//
// User decision (2026-11-28): « Mesurer : nombre de réveils du chef par jour
// avant/après (journal) et le rapporter ». Read-only, no model.
//
// Sources (both written by server.js, never edited by hand):
//   logs/chef.pool-log.ndjson  — every ticket of the chef's direction queue; a
//     ticket that is not the user's (`point`: callback wake, digest, recap;
//     `decision`: alert, pause, question) is one wake of the chef;
//   logs/chef.wake-log.ndjson  — per callback wake: items, merged duplicates,
//     digest entries carried; plus `merged`, `digested` and `digest-fired` lines
//     (scripts/chef-wake-triage.mjs).
//
//   node scripts/chef-wake-stats.mjs [--logs <dir>] [--since YYYY-MM-DD] [--json]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n'); } catch { return []; } };
const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
const dayOf = (ts) => (typeof ts === 'string' && /^\d{4}-\d{2}-\d{2}/.test(ts) ? ts.slice(0, 10) : null);

const emptyDay = () => ({ wakes: 0, point: 0, decision: 0, user: 0, callbackFires: 0, items: 0, merged: 0, digested: 0, digestOnly: 0, digestCarried: 0 });

/** Per-day counts (pure on the lines). → { [day]: counts }. */
export function dailyStats({ poolLines = [], wakeLines = [], since = null } = {}) {
  const days = {};
  const at = (d) => (days[d] ??= emptyDay());
  for (const e of poolLines.map(parse)) {
    if (!e || e.event !== 'enqueued') continue;
    const d = dayOf(e.ts);
    if (!d || (since && d < since)) continue;
    const c = at(d);
    if (e.class === 'user') { c.user++; continue; }
    c.wakes++;
    if (e.class === 'point') c.point++; else c.decision++;
  }
  for (const e of wakeLines.map(parse)) {
    const d = dayOf(e?.ts);
    if (!d || (since && d < since)) continue;
    const c = at(d);
    if (e.event === 'merged') c.merged++;
    else if (e.event === 'digested') c.digested++;
    else if (e.event === 'digest-fired') c.digestOnly++;
    else if (Number.isFinite(e.lot)) { c.callbackFires++; c.items += e.lot; c.digestCarried += Number(e.digest) || 0; }
  }
  return Object.fromEntries(Object.entries(days).sort(([a], [b]) => a.localeCompare(b)));
}

/** A French table for the chef and the user. */
export function formatStats(days) {
  const rows = Object.entries(days).map(([d, c]) =>
    `| ${d} | ${c.wakes} | ${c.point} | ${c.decision} | ${c.callbackFires} | ${c.items} | ${c.merged} | ${c.digested} | ${c.digestOnly} | ${c.user} |`);
  return [
    '| Jour | Réveils du chef | dont « point » | dont « décision » | Réveils sur résultat | Éléments | Doublons fusionnés | Mis au récapitulatif | Récapitulatifs seuls | Messages de l’utilisateur |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const logs = path.resolve(opt('--logs') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'logs'));
  const days = dailyStats({
    poolLines: readLines(path.join(logs, 'chef.pool-log.ndjson')),
    wakeLines: readLines(path.join(logs, 'chef.wake-log.ndjson')),
    since: opt('--since'),
  });
  console.log(argv.includes('--json') ? JSON.stringify(days, null, 2) : formatStats(days));
}
