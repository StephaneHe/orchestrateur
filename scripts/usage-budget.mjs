#!/usr/bin/env node
// ============================================================================
// scripts/usage-budget.mjs — spread heavy work over the Claude 5-hour window
// (0.203.0)
// ============================================================================
//
// User decision (2026-11-24), verbatim: « je retiens tout sauf le changement de
// modèle. a moins preuve du contraire je ne crois pas que d'autres modèles
// fassent du aussi bon travail » — lot 5, « Moins d'interruptions »: spread the
// heavy work so the 5-hour Claude limit is not exhausted at once (priorities, a
// cap on simultaneous heavy turns, and near the limit, non-urgent tasks are
// postponed instead of being stopped in the middle of their work).
//
// Facts only, never words:
//   - usage: the CLI's own `rate_limit_event` (rate_limit_info.unifiedWindows
//     .five_hour.utilization, or `utilization` of an `allowed_warning`), recorded
//     by every Claude turn of dispatch.mjs in logs/claude-usage.json; since
//     2026-11-28 the seven-day window too (unifiedWindows.seven_day, field `week`);
//   - heavy turns: one file per live heavy turn in logs/heavy-turns/ (pid + start
//     time), written by dispatch.mjs around a heavy pipeline run;
//   - priority: who launched the task (`--source`), never its text.
//
// Switch: model-routing.json → usageBudget {enabled, maxHeavy, deferAt,
// deferLowAt, weekDeferAt, weekDeferLowAt, since, by}, written by `pipeline-enforce.mjs usage-budget …`,
// re-read at each dispatch. Off (absent) = exactly the behaviour of 0.202.0.
// A postponed task goes back to its queue (queue-requeue.mjs, hold `budget`):
// never lost, never refused.
//
//   node scripts/usage-budget.mjs status [--json]
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileAtomic } from './atomic-file.mjs';
import { holderAlive } from './process-identity.mjs';

export const USAGE_FILE = 'claude-usage.json';
export const HEAVY_DIR = 'heavy-turns';
// weekDeferAt / weekDeferLowAt: the seven-day window (user decision 2026-11-28, point 3:
// « reporter les tâches de fond dès 80 % de la semaine et les normales dès 90 % »).
export const DEFAULTS = Object.freeze({ maxHeavy: 3, deferAt: 85, deferLowAt: 70, weekDeferAt: 90, weekDeferLowAt: 80 });
export const BOUNDS = Object.freeze({ maxHeavy: [1, 12], deferAt: [50, 99], deferLowAt: [30, 99], weekDeferAt: [50, 99], weekDeferLowAt: [30, 99] });
/** Pseudo-pipeline of a chef task outside any pipeline (`--hors-pipeline`): a full turn, heavy. */
export const BYPASS_PIPELINE = 'hors-pipeline';
/** A five-hour reading older than this says nothing about now. */
export const USAGE_STALE_MS = 5 * 60 * 60_000;
/** Retry of a task held by the heavy-turn cap. */
export const CAP_RETRY_MS = 5 * 60_000;
/** A postponement never waits longer than one window. */
export const MAX_DEFER_MS = 5 * 60 * 60_000;

/** Pipelines whose runs are light (one or two model calls, or code only). */
export const LIGHT_PIPELINES = Object.freeze(['discussion', 'exploitation', 'operations', 'fichiers', 'routage']);
/** Sources of tasks launched by the programme itself, in the background. */
export const LOW_SOURCES = Object.freeze(['idle-regression', 'express-followup', 'auto-release', 'regression', 'test-list', 'service-rollout', 'maintenance']);

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const pct = (u) => Math.round(Number(u) * 100);

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
export function cleanSettings(s) {
  const out = { enabled: s?.enabled === true, ...DEFAULTS };
  for (const [k, [lo, hi]] of Object.entries(BOUNDS)) {
    const n = Number(s?.[k]);
    if (Number.isInteger(n) && n >= lo && n <= hi) out[k] = n;
  }
  if (out.deferLowAt > out.deferAt) out.deferLowAt = out.deferAt;
  if (out.weekDeferLowAt > out.weekDeferAt) out.weekDeferLowAt = out.weekDeferAt;
  if (s?.since) out.since = String(s.since);
  if (s?.by) out.by = String(s.by);
  return out;
}
export function readSettings(root) {
  return cleanSettings(readJson(path.join(root, 'model-routing.json'))?.usageBudget);
}
export function writeSettings(root, { enabled, maxHeavy = null, deferAt = null, deferLowAt = null, weekDeferAt = null, weekDeferLowAt = null, by }) {
  const file = path.join(root, 'model-routing.json');
  const j = readJson(file) || { version: 2, assignments: {} };
  const cur = cleanSettings(j.usageBudget);
  const want = { ...cur, enabled: !!enabled };
  for (const [k, v] of Object.entries({ maxHeavy, deferAt, deferLowAt, weekDeferAt, weekDeferLowAt })) {
    if (v == null) continue;
    const n = Number(v);
    const [lo, hi] = BOUNDS[k];
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${k} : entier de ${lo} à ${hi} attendu (reçu « ${v} »)`);
    want[k] = n;
  }
  if (want.deferLowAt > want.deferAt) throw new Error(`deferLowAt (${want.deferLowAt} %) doit rester ≤ deferAt (${want.deferAt} %)`);
  if (want.weekDeferLowAt > want.weekDeferAt) throw new Error(`weekDeferLowAt (${want.weekDeferLowAt} %) doit rester ≤ weekDeferAt (${want.weekDeferAt} %)`);
  const at = new Date().toISOString();
  const next = { ...j, usageBudget: { enabled: want.enabled, maxHeavy: want.maxHeavy, deferAt: want.deferAt, deferLowAt: want.deferLowAt,
    weekDeferAt: want.weekDeferAt, weekDeferLowAt: want.weekDeferLowAt, since: cur.enabled === want.enabled && cur.since ? cur.since : at, by } };
  const history = Array.isArray(j.history) ? j.history : [];
  next.history = [...history, { at, task: 'usageBudget', from: cur.enabled ? 'on' : 'off', to: want.enabled ? 'on' : 'off', by }].slice(-500);
  writeFileAtomic(file, JSON.stringify(next, null, 2) + '\n', `${file}.${process.pid}.tmp`);
  return readSettings(root);
}
export function describeSettings(s) {
  return `usageBudget : ${s.enabled ? 'allumé' : 'coupé'} — au plus ${s.maxHeavy} tour(s) lourd(s) non urgent(s) à la fois ; ` +
    `report des tâches normales lourdes dès ${s.deferAt} % de la fenêtre de 5 h, des tâches de fond dès ${s.deferLowAt} % ; ` +
    `fenêtre de la semaine : normales lourdes dès ${s.weekDeferAt} %, fond dès ${s.weekDeferLowAt} %` +
    `${s.since ? ` — depuis ${s.since}${s.by ? ` (${s.by})` : ''}` : ''}`;
}

// ---------------------------------------------------------------------------
// Usage of the five-hour window, from the CLI's structured events
// ---------------------------------------------------------------------------
/** {utilization 0..1, resetsAt ms|null} of the five-hour window in one rate_limit_info, or null. Pure. */
export function fiveHourOf(info) {
  if (!info || typeof info !== 'object') return null;
  const w = info.unifiedWindows?.five_hour;
  if (w && Number.isFinite(Number(w.utilization))) {
    const r = Number(w.resetsAt) * 1000;
    return { utilization: Number(w.utilization), resetsAt: Number.isFinite(r) && r > 0 ? r : null };
  }
  if ((info.rateLimitType || 'five_hour') === 'five_hour' && Number.isFinite(Number(info.utilization))) {
    const r = Number(info.resetsAt) * 1000;
    return { utilization: Number(info.utilization), resetsAt: Number.isFinite(r) && r > 0 ? r : null };
  }
  if (info.status === 'rejected' && (info.rateLimitType || 'five_hour') === 'five_hour') {
    const r = Number(info.resetsAt) * 1000;
    return { utilization: 1, resetsAt: Number.isFinite(r) && r > 0 ? r : null };
  }
  return null;
}

/** {utilization 0..1, resetsAt ms|null} of the seven-day window in one rate_limit_info, or null. Pure. */
export function sevenDayOf(info) {
  if (!info || typeof info !== 'object') return null;
  const resets = (v) => { const r = Number(v) * 1000; return Number.isFinite(r) && r > 0 ? r : null; };
  const w = info.unifiedWindows?.seven_day;
  if (w && Number.isFinite(Number(w.utilization))) return { utilization: Number(w.utilization), resetsAt: resets(w.resetsAt) };
  if (info.rateLimitType === 'seven_day' && Number.isFinite(Number(info.utilization))) return { utilization: Number(info.utilization), resetsAt: resets(info.resetsAt) };
  if (info.status === 'rejected' && info.rateLimitType === 'seven_day') return { utilization: 1, resetsAt: resets(info.resetsAt) };
  return null;
}
/** A seven-day reading without a reset time older than this says nothing about now. */
export const WEEK_STALE_MS = 24 * 60 * 60_000;

/**
 * Records one reading (only when it brings a five-hour or a seven-day figure; a
 * reading of one window keeps the last one of the other). Never throws.
 * File: {at, utilization, resetsAt, status} of the five-hour window (null when
 * never read) + sevenDay {at, utilization, resetsAt}: one field shared by the
 * budget's weekly thresholds and the topbar gauge (usage-meter.mjs, 0.226.0).
 * A previous weekly reading whose reset time has passed is dropped.
 */
export function recordUsage(logsDir, info, now = Date.now()) {
  const f = fiveHourOf(info);
  const w = sevenDayOf(info);
  if (!f && !w) return null;
  const file = path.join(logsDir, USAGE_FILE);
  const prev = readJson(file);
  const at = new Date(now).toISOString();
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  const five = f ? { at, utilization: f.utilization, resetsAt: iso(f.resetsAt), status: info.status || null }
    : { at: prev?.at ?? at, utilization: typeof prev?.utilization === 'number' ? prev.utilization : null, resetsAt: prev?.resetsAt ?? null, status: prev?.status ?? null };
  const prevWeek = prev?.sevenDay && !(Date.parse(prev.sevenDay.resetsAt || '') <= now) ? prev.sevenDay : null;
  const week = w ? { at, utilization: w.utilization, resetsAt: iso(w.resetsAt) } : prevWeek;
  const rec = { ...five, ...(week ? { sevenDay: week } : {}) };
  const same = prev && prev.utilization === rec.utilization && prev.resetsAt === rec.resetsAt
    && (prev.sevenDay?.utilization ?? null) === (week?.utilization ?? null) && (prev.sevenDay?.resetsAt ?? null) === (week?.resetsAt ?? null);
  if (same && now - Date.parse(prev.at || '') < 60_000) return prev;
  try { writeFileAtomic(file, JSON.stringify(rec) + '\n', `${file}.${process.pid}.tmp`); } catch { /* never blocking */ }
  return rec;
}

/** {utilization, resetsAt ms|null, at ms} of one recorded window, or null (none, stale, over). Pure. */
function windowOf(r, now, staleMs) {
  const at = Date.parse(r?.at || '');
  if (!r || !Number.isFinite(at) || typeof r.utilization !== 'number' || !Number.isFinite(r.utilization)) return null;
  const resetsAt = Date.parse(r.resetsAt || '');
  if (Number.isFinite(resetsAt) && resetsAt <= now) return null;
  if (!Number.isFinite(resetsAt) && now - at > staleMs) return null;
  return { utilization: r.utilization, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null, at };
}

/**
 * The current usage {utilization, resetsAt ms|null, at, week} or null (no valid
 * reading of either window). utilization/resetsAt: the five-hour window (null
 * when it is over or stale); week: {utilization, resetsAt, at} or null.
 */
export function readUsage(logsDir, now = Date.now()) {
  const j = readJson(path.join(logsDir, USAGE_FILE));
  if (!j) return null;
  const five = windowOf(j, now, USAGE_STALE_MS);
  const week = windowOf(j.sevenDay, now, WEEK_STALE_MS);
  if (!five && !week) return null;
  return { utilization: five?.utilization ?? null, resetsAt: five?.resetsAt ?? null, at: five?.at ?? week.at, week };
}

// ---------------------------------------------------------------------------
// Live heavy turns
// ---------------------------------------------------------------------------
const heavyName = (project, pid) => `${String(project).replace(/[^\w.-]/g, '_')}-${pid}.json`;

/** Registers this process as a heavy turn; returns the unregister function. */
export function registerHeavy(logsDir, { project, pipeline, priority, pid = process.pid, now = Date.now() }) {
  const dir = path.join(logsDir, HEAVY_DIR);
  const f = path.join(dir, heavyName(project, pid));
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ project, pipeline, priority, pid, since: new Date(now).toISOString() }));
  } catch { return () => {}; }
  const off = () => { try { fs.rmSync(f, { force: true }); } catch {} };
  process.once('exit', off);
  return off;
}

/** Live heavy turns (dead holders' files removed). */
export function liveHeavy(logsDir, { exceptPid = null, alive = holderAlive } = {}) {
  const dir = path.join(logsDir, HEAVY_DIR);
  let names = [];
  try { names = fs.readdirSync(dir).filter(n => n.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const n of names) {
    const h = readJson(path.join(dir, n));
    if (!h || !alive(h)) { try { fs.rmSync(path.join(dir, n), { force: true }); } catch {} continue; }
    if (exceptPid != null && Number(h.pid) === Number(exceptPid)) continue;
    out.push(h);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Decision (pure)
// ---------------------------------------------------------------------------
/**
 * Priority of a task, from who launched it:
 *   urgent — the user directly (no source), an answer to a pause or a question,
 *            the chef's own turns: never postponed;
 *   low    — a task the programme launched in the background (LOW_SOURCES);
 *   normal — anything else (tasks of the chef's Routage, relays…).
 */
export function taskPriority({ source = null, pauseReply = false, chefAnswer = false, conductor = false } = {}) {
  if (conductor || !source || pauseReply || chefAnswer) return 'urgent';
  return LOW_SOURCES.includes(source) ? 'low' : 'normal';
}

export const isHeavy = (pipeline) => !!pipeline && !LIGHT_PIPELINES.includes(pipeline);

/**
 * Run now, or postpone? Returns {action: 'run'} or {action: 'defer', kind,
 * until (ms), why}. Pure.
 *   settings: cleanSettings(); usage: readUsage(); heavyRunning: live heavy turns (others).
 */
export function budgetDecision({ settings, priority, heavy, usage = null, heavyRunning = 0, now = Date.now() }) {
  if (!settings?.enabled || priority === 'urgent') return { action: 'run' };
  const u = usage && Number.isFinite(usage.utilization) ? usage.utilization : null;
  const resetAt = usage?.resetsAt && usage.resetsAt > now ? Math.min(usage.resetsAt, now + MAX_DEFER_MS) : null;
  const threshold = priority === 'low' ? settings.deferLowAt : heavy ? settings.deferAt : null;
  if (u != null && threshold != null && pct(u) >= threshold) {
    const until = resetAt || now + 30 * 60_000;
    return { action: 'defer', kind: 'limit', until,
      why: `la fenêtre de 5 h de Claude est utilisée à ${pct(u)} % (report des tâches ${priority === 'low' ? 'de fond' : 'lourdes non urgentes'} dès ${threshold} %) : la tâche attend ${resetAt ? `la réinitialisation (${new Date(until).toISOString()})` : 'un nouveau relevé'} au lieu d’être arrêtée en plein travail par la limite` };
  }
  // Seven-day window (2026-11-28): same priorities, its own thresholds. Its reset may
  // be days away: the task is re-checked at most every 5 hours (MAX_DEFER_MS).
  const wu = usage?.week && Number.isFinite(usage.week.utilization) ? usage.week.utilization : null;
  const weekThreshold = priority === 'low' ? settings.weekDeferLowAt : heavy ? settings.weekDeferAt : null;
  if (wu != null && weekThreshold != null && pct(wu) >= weekThreshold) {
    const weekReset = usage.week.resetsAt && usage.week.resetsAt > now ? usage.week.resetsAt : null;
    const until = Math.min(weekReset || now + MAX_DEFER_MS, now + MAX_DEFER_MS);
    return { action: 'defer', kind: 'week', until,
      why: `la fenêtre de la semaine de Claude est utilisée à ${pct(wu)} % (report des tâches ${priority === 'low' ? 'de fond' : 'lourdes non urgentes'} dès ${weekThreshold} %) : la tâche attend ${weekReset && weekReset <= until ? `la réinitialisation de la semaine (${new Date(until).toISOString()})` : `un nouveau contrôle (${new Date(until).toISOString()}${weekReset ? `, réinitialisation de la semaine ${new Date(weekReset).toISOString()}` : ''})`} pour garder la fin de la semaine aux demandes urgentes` };
  }
  if (heavy && heavyRunning >= settings.maxHeavy) {
    return { action: 'defer', kind: 'cap', until: now + CAP_RETRY_MS,
      why: `${heavyRunning} tour(s) lourd(s) déjà en cours sur la machine (plafond ${settings.maxHeavy}) : la tâche attend qu’une place se libère (nouvel essai dans ${Math.round(CAP_RETRY_MS / 60_000)} min)` };
  }
  return { action: 'run' };
}

/**
 * Before the NEXT step of a run already started (2026-11-28): only the window
 * thresholds apply (five-hour and seven-day) — the run already holds its heavy
 * place, so the cap never stops it half-way. {action: 'run'} or the 'limit' /
 * 'week' deferral. Pure.
 */
export function stepDecision({ settings, priority, usage = null, now = Date.now() }) {
  const d = budgetDecision({ settings, priority, heavy: true, usage, heavyRunning: 0, now });
  return d.action === 'defer' && (d.kind === 'limit' || d.kind === 'week') ? d : { action: 'run' };
}

/** The `heldBy` of a postponed task (queue-requeue.mjs, kind `budget`). */
export function budgetHold(d, { lane = 0 } = {}) {
  return { kind: 'budget', lane, durable: false, why: d.why, until: new Date(d.until).toISOString(), reason: d.kind };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const ROOT = process.env.DISPATCH_ROOT_FOR_TESTS ? path.resolve(process.env.DISPATCH_ROOT_FOR_TESTS) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const LOGS = path.join(ROOT, 'logs');
  const [cmd = 'status'] = process.argv.slice(2);
  if (cmd !== 'status') { console.error('usage: node scripts/usage-budget.mjs status [--json]'); process.exit(64); }
  const s = readSettings(ROOT);
  const u = readUsage(LOGS);
  const h = liveHeavy(LOGS);
  if (process.argv.includes('--json')) { console.log(JSON.stringify({ settings: s, usage: u, heavy: h }, null, 2)); process.exit(0); }
  console.log(describeSettings(s));
  console.log(u?.utilization != null ? `fenêtre de 5 h : ${pct(u.utilization)} % (relevé ${new Date(u.at).toISOString()}${u.resetsAt ? `, réinitialisation ${new Date(u.resetsAt).toISOString()}` : ''})` : 'fenêtre de 5 h : aucun relevé récent');
  console.log(u?.week ? `fenêtre de la semaine : ${pct(u.week.utilization)} % (relevé ${new Date(u.week.at).toISOString()}${u.week.resetsAt ? `, réinitialisation ${new Date(u.week.resetsAt).toISOString()}` : ''})` : 'fenêtre de la semaine : aucun relevé récent');
  console.log(`tours lourds en cours : ${h.length}${h.length ? ` — ${h.map(x => `${x.project} (${x.pipeline}, ${x.priority})`).join(', ')}` : ''}`);
}
