#!/usr/bin/env node
// ============================================================================
// scripts/flaky-tests.mjs — unstable HTTP and browser checks: replayed once,
// listed, never blocking when green the second time (0.211.0)
// ============================================================================
//
// User decision (2026-11-25, « oui »): « Un parcours navigateur ou HTTP qui
// échoue est rejoué une fois automatiquement ; vert au second essai = noté
// « instable » (liste tenue à jour, affichée), ne bloque pas ; rouge deux fois =
// bloque. » and « Liste des tests instables récurrents (depuis l'historique) ».
//
// regression.mjs replays (RETRY_STAGES) and writes `flaky: {firstError}` on the
// result; this module keeps the list (.regress/flaky.ndjson, append only) and
// computes the recurring ones from it and from .regress/history.ndjson.
//
// Usage: node scripts/flaky-tests.mjs list [--days N] [--json]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Stages whose failing check is replayed once (their failures under load are not product defects). */
export const RETRY_STAGES = new Set(['http', 'navigateur']);
export const FLAKY_FILE = 'flaky.ndjson';
export const DEFAULT_DAYS = 14;

/** May this check be replayed? `env.ORCH_REGRESS_NO_RETRY=1` turns it off (tests of a real KO). */
export const retryable = (stage, env = process.env) => RETRY_STAGES.has(stage) && env.ORCH_REGRESS_NO_RETRY !== '1';

/**
 * Runs one check with the replay rule. `isNA(e)`: a not-applicable throw (never replayed).
 * → { status: 'OK'|'KO'|'NA', detail, flaky?: {firstError} }
 */
export async function runCheck(stage, fn, { isNA = () => false, env = process.env, onRetry = () => {} } = {}) {
  let first = null;
  for (;;) {
    try {
      const d = await fn();
      if (first === null) return { status: 'OK', detail: d || '' };
      return { status: 'OK', detail: `instable : vert au 2ᵉ essai (1ᵉʳ échec : ${first.slice(0, 160)})${d ? ` — ${d}` : ''}`, flaky: { firstError: first.slice(0, 300) } };
    } catch (e) {
      const msg = e?.message || String(e);
      if (isNA(e)) return { status: 'NA', detail: msg };
      if (first === null && retryable(stage, env)) { first = msg; onRetry(msg); continue; }
      return { status: 'KO', detail: first === null ? msg : `rouge aux deux essais — 2ᵉ : ${msg} — 1ᵉʳ : ${first}` };
    }
  }
}

/** Appends the checks green at the second try (results with `flaky`). Best effort, never throws. */
export function recordFlaky(regressDir, results, { label = '', at = new Date().toISOString() } = {}) {
  const rows = (results || []).filter(x => x?.flaky).map(x => JSON.stringify({ at, id: x.id, name: x.name, firstError: String(x.flaky.firstError || '').slice(0, 300), label }));
  if (!rows.length) return 0;
  try { fs.mkdirSync(regressDir, { recursive: true }); fs.appendFileSync(path.join(regressDir, FLAKY_FILE), rows.join('\n') + '\n'); } catch { return 0; }
  return rows.length;
}

const readLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
const parse = (l) => { try { return JSON.parse(l); } catch { return null; } };
const stageOf = (key) => String(key).split(':')[0];

/**
 * Recurring unstable checks over the last `days`: green at the second try (flaky.ndjson) or KO in a
 * run (history.ndjson), HTTP and browser stages only, at least twice. Pure apart from reading files.
 * → [{ key, flaky, ko, total, last }] most frequent first.
 */
export function recurringUnstable(regressDir, { days = DEFAULT_DAYS, now = Date.now(), min = 2 } = {}) {
  const since = now - days * 86_400_000;
  const by = new Map();
  const bump = (key, kind, at) => {
    if (!RETRY_STAGES.has(stageOf(key)) || !(at >= since)) return;
    const k = String(key).slice(0, 160);
    const cur = by.get(k) || { key: k, flaky: 0, ko: 0, total: 0, last: 0 };
    by.set(k, { ...cur, [kind]: cur[kind] + 1, total: cur.total + 1, last: Math.max(cur.last, at) });
  };
  for (const l of readLines(path.join(regressDir, FLAKY_FILE))) { const r = parse(l); if (r?.id) bump(r.id, 'flaky', Date.parse(r.at) || 0); }
  for (const l of readLines(path.join(regressDir, 'history.ndjson'))) {
    const h = parse(l);
    if (!h || !Array.isArray(h.ko) || /report-idle-/.test(String(h.report || ''))) continue;
    const at = Date.parse(h.endedAt || h.updatedAt || 0) || 0;
    for (const k of h.ko) bump(k, 'ko', at);
  }
  return [...by.values()].filter(x => x.total >= min).sort((a, b) => b.total - a.total || b.last - a.last)
    .map(x => ({ ...x, last: new Date(x.last).toISOString() }));
}

/** Printed list (empty list: one line that says so). */
export function unstableLines(list, { max = 15 } = {}) {
  if (!list.length) return ['   aucun parcours HTTP ou navigateur instable récurrent'];
  return [...list.slice(0, max).map(x => `   ${x.key.slice(0, 120)} — ${x.total} fois (${x.flaky} vert au 2ᵉ essai, ${x.ko} rouge en exécution), dernier ${x.last.slice(0, 16)}`),
    ...(list.length > max ? [`   … et ${list.length - max} autre(s)`] : [])];
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] !== 'list') { console.error('usage: flaky-tests.mjs list [--days N] [--json]'); process.exit(64); }
  const i = argv.indexOf('--days');
  const dir = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.regress');
  const list = recurringUnstable(dir, { days: i >= 0 ? Number(argv[i + 1]) || DEFAULT_DAYS : DEFAULT_DAYS });
  if (argv.includes('--json')) { console.log(JSON.stringify(list, null, 2)); return; }
  console.log(`Parcours HTTP / navigateur instables récurrents (${i >= 0 ? argv[i + 1] : DEFAULT_DAYS} jours) :`);
  console.log(unstableLines(list).join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
