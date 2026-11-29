#!/usr/bin/env node
// ============================================================================
// scripts/usage-meter.mjs — the tiny usage gauges of the dashboard topbar:
// Claude (Anthropic) and codex (OpenAI), 5-hour window and week
// ============================================================================
//
// User request (2026-11-28), verbatim: « je voudrais avoir un petit indicateur
// de l'état de la consommation des tokens openai et anthropic pour surveiller
// la fin des 5 heures et de la semaine. Visible en petit sur le dashboard »,
// then « Essaies un indicateur visuel qui prendrait moins de place ».
//
// Facts only, read from files already on disk (no model call, no network):
//   - Claude: logs/claude-usage.json, written by every Claude turn of
//     dispatch.mjs from the CLI's own `rate_limit_event`
//     (rate_limit_info.unifiedWindows.five_hour / .seven_day), see
//     usage-budget.mjs `recordUsage`;
//   - codex: the newest rollout files of the codex CLI
//     (<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl), whose `token_count`
//     events carry `rate_limits.primary|secondary {used_percent,
//     window_minutes, resets_at}`. Only the tail of a few files is read, and the
//     result is cached on (file, size, mtime).
// A window without a reading, or whose reset instant has passed since the last
// reading, is reported `unknown` — never guessed.
//
//   node scripts/usage-meter.mjs [--json]
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readUsage, USAGE_FILE } from './usage-budget.mjs';

export const FIVE_HOUR_MS = 5 * 60 * 60_000;
export const WEEK_MS = 7 * 24 * 60 * 60_000;
/** Colour thresholds, in percent used: below WARN green, below CRIT orange, else red. */
export const LEVELS = Object.freeze({ warn: 70, crit: 90 });
/** Bytes read at the end of one codex rollout file. */
const TAIL_BYTES = 256 * 1024;
/** Newest codex rollout files examined before giving up. */
const MAX_FILES = 6;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/** 'ok' | 'warn' | 'crit' | 'unknown' for a percentage. Pure. */
export function levelOf(pct) {
  if (!Number.isFinite(pct)) return 'unknown';
  return pct >= LEVELS.crit ? 'crit' : pct >= LEVELS.warn ? 'warn' : 'ok';
}

/**
 * One window as shown by the gauge. Pure.
 *   pct 0..100 (or null), resetsAt ms (or null), windowMs, at (reading ms).
 * Unknown when there is no figure, or when the window was reset since the reading.
 */
export function windowView({ pct, resetsAt = null, windowMs, at = null, source }, now = Date.now()) {
  const base = { windowMs, source, at: Number.isFinite(at) ? new Date(at).toISOString() : null };
  if (!Number.isFinite(pct)) return { ...base, known: false, pct: null, level: 'unknown', resetsAt: null, why: 'aucun relevé' };
  if (Number.isFinite(resetsAt) && resetsAt <= now) {
    return { ...base, known: false, pct: null, level: 'unknown', resetsAt: null, why: 'fenêtre réinitialisée depuis le dernier relevé' };
  }
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  const elapsed = Number.isFinite(resetsAt) ? Math.max(0, Math.min(1, 1 - (resetsAt - now) / windowMs)) : null;
  return { ...base, known: true, pct: p, level: levelOf(p), resetsAt: Number.isFinite(resetsAt) ? new Date(resetsAt).toISOString() : null, elapsed };
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------
export function claudeMeter(logsDir, now = Date.now()) {
  const five = readUsage(logsDir, now);
  const raw = readJson(path.join(logsDir, USAGE_FILE));
  const week = raw?.sevenDay && typeof raw.sevenDay === 'object' ? raw.sevenDay : null;
  const weekAt = Date.parse(week?.at || raw?.at || '');
  const src = 'rate_limit_event du CLI claude (logs/claude-usage.json)';
  return {
    provider: 'claude', label: 'Claude',
    fiveHour: windowView({ pct: five ? five.utilization * 100 : NaN, resetsAt: five?.resetsAt ?? null, windowMs: FIVE_HOUR_MS, at: five?.at, source: src }, now),
    week: windowView({ pct: week && Number.isFinite(Number(week.utilization)) ? Number(week.utilization) * 100 : NaN,
      resetsAt: Date.parse(week?.resetsAt || '') || null, windowMs: WEEK_MS, at: weekAt, source: src }, now),
  };
}

// ---------------------------------------------------------------------------
// codex
// ---------------------------------------------------------------------------
export function codexHomeOf(env = process.env) {
  return env.ORCH_USAGE_CODEX_HOME || env.CODEX_HOME || path.join(os.homedir(), '.codex');
}

const listDesc = (dir, re) => { try { return fs.readdirSync(dir).filter(n => re.test(n)).sort().reverse(); } catch { return []; } };

/** The newest codex rollout files (newest first), at most `max`. */
export function newestRollouts(home, max = MAX_FILES) {
  const root = path.join(home, 'sessions');
  const out = [];
  for (const y of listDesc(root, /^\d{4}$/)) {
    for (const m of listDesc(path.join(root, y), /^\d{2}$/)) {
      for (const d of listDesc(path.join(root, y, m), /^\d{2}$/)) {
        const dir = path.join(root, y, m, d);
        const files = listDesc(dir, /^rollout-.*\.jsonl$/)
          .map(n => { const f = path.join(dir, n); try { return { f, mtime: fs.statSync(f).mtimeMs }; } catch { return null; } })
          .filter(Boolean).sort((a, b) => b.mtime - a.mtime);
        for (const x of files) { out.push(x.f); if (out.length >= max) return out; }
      }
    }
  }
  return out;
}

/** The last `rate_limits` object of a rollout text, with the line's timestamp. Pure. */
export function lastRateLimits(text) {
  const lines = String(text || '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l.includes('"rate_limits"')) continue;
    let j;
    try { j = JSON.parse(l); } catch { continue; }
    const rl = j?.payload?.rate_limits ?? j?.rate_limits ?? j?.msg?.rate_limits ?? j?.payload?.info?.rate_limits;
    if (rl && typeof rl === 'object' && (rl.primary || rl.secondary)) return { rateLimits: rl, at: Date.parse(j.timestamp || '') || null };
  }
  return null;
}

/** {fiveHour, week} raw figures from one codex `rate_limits`. Pure. */
export function codexWindows(rl, at) {
  const out = {};
  for (const w of [rl?.primary, rl?.secondary]) {
    if (!w || typeof w !== 'object') continue;
    const minutes = Number(w.window_minutes);
    const slot = minutes === 300 ? 'fiveHour' : minutes === 10080 ? 'week' : null;
    if (!slot) continue;
    let resetsAt = Number(w.resets_at) > 0 ? Number(w.resets_at) * 1000 : null;
    // Older codex versions give a delay relative to the event instead.
    if (!resetsAt && Number.isFinite(Number(w.resets_in_seconds)) && at) resetsAt = at + Number(w.resets_in_seconds) * 1000;
    out[slot] = { pct: Number(w.used_percent), resetsAt };
  }
  return out;
}

// Confined cache: re-reading a 256 KB tail every poll is the cost we avoid.
let codexCache = { key: null, value: null };

function readTail(f) {
  const fd = fs.openSync(f, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_BYTES);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString('utf8');
  } finally { fs.closeSync(fd); }
}

/** The latest codex reading {rateLimits, at, file} or null. */
export function readCodexReading(home) {
  const files = newestRollouts(home);
  const key = files.map(f => { try { const s = fs.statSync(f); return `${f}:${s.size}:${s.mtimeMs}`; } catch { return f; } }).join('|');
  if (codexCache.key === key) return codexCache.value;
  let value = null;
  for (const f of files) {
    let hit = null;
    try { hit = lastRateLimits(readTail(f)); } catch { /* unreadable file: next */ }
    if (hit) { value = { ...hit, file: f }; break; }
  }
  codexCache = { key, value };
  return value;
}

export function codexMeter(home, now = Date.now()) {
  const r = readCodexReading(home);
  const w = r ? codexWindows(r.rateLimits, r.at) : {};
  const src = 'journaux de session du CLI codex (rate_limits)';
  return {
    provider: 'codex', label: 'OpenAI (codex)',
    fiveHour: windowView({ pct: w.fiveHour?.pct ?? NaN, resetsAt: w.fiveHour?.resetsAt ?? null, windowMs: FIVE_HOUR_MS, at: r?.at, source: src }, now),
    week: windowView({ pct: w.week?.pct ?? NaN, resetsAt: w.week?.resetsAt ?? null, windowMs: WEEK_MS, at: r?.at, source: src }, now),
  };
}

/** The whole payload of GET /api/usage-meter. */
export function usageMeter({ logsDir, codexHome = codexHomeOf(), now = Date.now() }) {
  return { at: new Date(now).toISOString(), levels: LEVELS, providers: [claudeMeter(logsDir, now), codexMeter(codexHome, now)] };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const u = usageMeter({ logsDir: path.join(ROOT, 'logs') });
  if (process.argv.includes('--json')) { console.log(JSON.stringify(u, null, 2)); process.exit(0); }
  const fmt = (w) => w.known ? `${w.pct} %${w.resetsAt ? ` (reset ${w.resetsAt})` : ''}` : `inconnu (${w.why})`;
  for (const p of u.providers) console.log(`${p.label} : 5 h ${fmt(p.fiveHour)} · semaine ${fmt(p.week)}`);
}
