#!/usr/bin/env node
// ============================================================================
// scripts/restart-survival-check.mjs — did the turns survive the real restarts
// of the server? (0.203.0) — READ ONLY
// ============================================================================
//
// User decision (2026-11-24), lot 5 « Moins d'interruptions »: « vérifie en
// prod un vrai redémarrage pendant un tour (survie des tours v0.199.0) ». The
// dev musician never restarts production (its rules); this check reads what a
// real restart left in the logs, at any time, without writing anything:
//   - boots: `==== boot pid=…` lines of logs/server-crash.log;
//   - for each boot, the turns (`orch_turn`) of each musician's log with an
//     event before the boot, none of them a `result`, and an event after it:
//     the turn crossed the restart;
//   - their outcome: `result` written after the boot (« fini »), still running
//     (« en cours »), or silent (« muet » — the process died with the server);
//   - « lu » : the server's read position (logs/pump-cursor.json) is past that
//     result, so its effects (chef card, wake, queue) were replayed (0.199.0).
// Only the tail of each log is read (TAIL_BYTES), so a boot older than the
// tail is « hors de la fenêtre lue », never guessed.
//
//   node scripts/restart-survival-check.mjs [--root <orchestrateur>] [--hours N] [--json]
// Exit: 0 nothing wrong (or no turn crossed a restart), 1 a turn was lost or its result never read.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const TAIL_BYTES = 32 * 1024 * 1024;
/** A turn silent this long after a boot, without a result, died with it. */
export const SILENT_MS = 30 * 60_000;

/** Boot instants of server-crash.log (pure). → [{at ms, pid}] */
export function parseBoots(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/^\[([^\]]+)\] ==== boot pid=(\d+)/gm)) {
    const at = Date.parse(m[1]);
    if (Number.isFinite(at)) out.push({ at, pid: Number(m[2]) });
  }
  return out;
}

/**
 * Turns of one log that crossed one boot (pure).
 * events: [{turn, ts ms, type, end offset}] in log order.
 * → [{turn, before, after, result: {ts, end}|null}]
 */
export function crossingTurns(events, bootAt) {
  const by = new Map();
  for (const e of events) {
    if (!e.turn || !Number.isFinite(e.ts)) continue;
    const t = by.get(e.turn) || { turn: e.turn, before: null, after: null, endedBefore: false, result: null };
    if (e.ts < bootAt) { t.before = e.ts; if (e.type === 'result') t.endedBefore = true; }
    else {
      if (t.after == null) t.after = e.ts;
      if (e.type === 'result' && !t.result) t.result = { ts: e.ts, end: e.end };
      t.last = e.ts;
    }
    by.set(e.turn, t);
  }
  // A turn silent long before the boot was already dead (closed later by the lane reaper): not a crossing.
  return [...by.values()].filter(t => t.before != null && t.after != null && !t.endedBefore && bootAt - t.before <= SILENT_MS)
    .map(({ turn, before, after, result, last }) => ({ turn, before, after, last, result }));
}

/** Verdict of one crossing turn (pure). */
export function turnVerdict(t, { cursor = null, now = Date.now() } = {}) {
  if (t.result) {
    const read = cursor == null ? null : cursor >= t.result.end;
    return { state: 'fini', read, ok: read !== false };
  }
  if (now - (t.last || t.after) > SILENT_MS) return { state: 'muet', read: null, ok: false };
  return { state: 'en cours', read: null, ok: true };
}

/** Last TAIL_BYTES of a log → events with byte end offsets (absolute). */
export function readTailEvents(file, { tail = TAIL_BYTES } = {}) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { events: [], from: 0 }; }
  try {
    const size = fs.fstatSync(fd).size;
    const from = Math.max(0, size - tail);
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    const events = [];
    let pos = 0;
    // The first line may be cut: skipped unless the read starts at 0.
    if (from > 0) { const nl = buf.indexOf(10); pos = nl === -1 ? buf.length : nl + 1; }
    while (pos < buf.length) {
      let nl = buf.indexOf(10, pos);
      if (nl === -1) nl = buf.length;
      const line = buf.toString('utf8', pos, nl);
      const end = from + nl + 1;
      pos = nl + 1;
      if (!line.includes('"orch_turn"')) continue;
      try {
        const e = JSON.parse(line);
        events.push({ turn: e.orch_turn, ts: Date.parse(e.timestamp || ''), type: e.type, end });
      } catch { /* partial line */ }
    }
    return { events, from };
  } finally { fs.closeSync(fd); }
}

export function checkSurvival({ root, hours = 48, now = Date.now(), tail = TAIL_BYTES }) {
  const logs = path.join(root, 'logs');
  let crash = '';
  try { crash = fs.readFileSync(path.join(logs, 'server-crash.log'), 'utf8'); } catch { /* none */ }
  const boots = parseBoots(crash).filter(b => b.at >= now - hours * 3600_000);
  let cursor = {};
  try { cursor = JSON.parse(fs.readFileSync(path.join(logs, 'pump-cursor.json'), 'utf8')).projects || {}; } catch { /* none */ }
  const files = (() => { try { return fs.readdirSync(logs).filter(n => n.endsWith('.jsonl')); } catch { return []; } })();
  const out = boots.map(b => ({ at: new Date(b.at).toISOString(), pid: b.pid, turns: [], outOfWindow: [] }));
  if (!boots.length) return { boots: out, ok: true };
  for (const n of files) {
    const project = n.slice(0, -'.jsonl'.length);
    const { events, from } = readTailEvents(path.join(logs, n), { tail });
    const firstTs = events.find(e => Number.isFinite(e.ts))?.ts;
    boots.forEach((b, i) => {
      if (from > 0 && firstTs != null && firstTs > b.at) { out[i].outOfWindow.push(project); return; }
      for (const t of crossingTurns(events, b.at)) {
        const v = turnVerdict(t, { cursor: Number.isFinite(cursor[project]) ? cursor[project] : null, now });
        out[i].turns.push({ project, turn: t.turn, ...v, resultAt: t.result ? new Date(t.result.ts).toISOString() : null });
      }
    });
  }
  return { boots: out, ok: out.every(b => b.turns.every(t => t.ok)) };
}

export function survivalText(r) {
  if (!r.boots.length) return 'aucun redémarrage du serveur dans la période';
  return r.boots.map(b => {
    const head = `redémarrage du ${b.at.slice(0, 16).replace('T', ' ')} (pid ${b.pid}) : `;
    if (!b.turns.length) return head + `aucun tour en cours à ce moment${b.outOfWindow.length ? ` (journaux hors de la fenêtre lue : ${b.outOfWindow.join(', ')})` : ''}`;
    const bad = b.turns.filter(t => !t.ok);
    return head + `${b.turns.length} tour(s) traversé(s) — ` + b.turns.map(t => `${t.project} ${t.state}${t.state === 'fini' ? (t.read === false ? ', résultat JAMAIS lu par le serveur' : ', résultat lu') : ''}`).join(' ; ') +
      (bad.length ? ` — ⚠ ${bad.length} anomalie(s)` : ' — tous repris');
  }).join('\n');
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const opt = (k) => { const i = argv.indexOf(k); return i === -1 ? null : argv[i + 1]; };
  const root = path.resolve(opt('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const r = checkSurvival({ root, hours: Number(opt('--hours')) || 48 });
  console.log(argv.includes('--json') ? JSON.stringify(r, null, 2) : survivalText(r));
  process.exit(r.ok ? 0 : 1);
}
