// ============================================================================
// scripts/claude-limit.mjs — the fleet-wide Claude limit marker
// (logs/claude-limited.until): read, lift, and check it against the real
// account before it blocks anything (0.177.0)
// ============================================================================
//
// User report (2026-11-12): « Tu etais bloque a cause de
// I:\orchestrateur\logs\claude-limited.until, alors que j'avais reinitialise le
// quota. Tu refusais mes messages en les laissant en queue. Trouves un moyen
// pour que ca n'arrive plus ».
//
// The marker holds the reset instant announced by the CLI. It used to be
// trusted blindly until that instant: a quota reset earlier by the user (new
// plan, extra usage) left the chef's queue frozen and every explicit-model
// dispatch refused. Rules now:
//   - before the marker blocks or reroutes anything, `verifyLimit` makes ONE
//     minimal real call (`probeClaude`), at most once per PROBE_INTERVAL_MS for
//     the whole machine (state file + exclusive lock shared by the server and
//     every dispatch). Quota available ⇒ the marker is lifted. Limit message ⇒
//     the marker stays (the protection holds). Anything else (timeout, CLI
//     missing) ⇒ the marker stays: a doubt never lifts a real limit;
//   - any successful Claude turn lifts the marker (`clearLimit`, by dispatch);
//   - the user can lift it by hand (« Quota rétabli », POST
//     /api/claude-limit/clear).
// Each lift is recorded (`lastLift` in logs/claude-limit.json, journal
// logs/claude-limit.ndjson): the server relaunches what was waiting, and
// pipeline runs held on « limit » are relaunched (infra-retry.mjs).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { oneShotClaude } from './language.mjs';

export const LIMIT_FILE = 'claude-limited.until';
export const STATE_FILE = 'claude-limit.json';
export const JOURNAL_FILE = 'claude-limit.ndjson';
const LOCK_FILE = 'claude-limit.probe.lock';
/** Minimum delay between two real checks, machine-wide. */
export const PROBE_INTERVAL_MS = 5 * 60_000;
/** A probe lock older than this belongs to a dead process. */
const LOCK_STALE_MS = 3 * 60_000;
export const PROBE_TIMEOUT_MS = 90_000;
export const PROBE_MODEL = 'claude-haiku-5-5';
export const PROBE_PROMPT = '[LIMIT_PROBE] Reply with the single word OK.';

/** Phrases that mean "the Claude session/usage budget is exhausted".
 *  Kept narrow on purpose: a false positive routes a healthy turn away. */
export const LIMIT_PATTERNS = Object.freeze([
  // Any window of the account: session, usage, weekly, « Opus weekly », 5-hour…
  // (2026-11-22: « You've hit your weekly limit · resets 8pm » was not recognised).
  /you'?ve\s+hit\s+your\s+(?:[\w-]+\s+){0,2}limit/i,
  /you\s+have\s+hit\s+your\s+(?:[\w-]+\s+){0,2}limit/i,
  /out\s+of\s+usage\s+credits/i,
  /\busage_limit_reached\b/i,
  /(?:session|usage)\s+limit\s+reached/i,
  /\d+\s*-?\s*hour\s+limit\s+reached/i,
  /claude\s+(?:ai\s+)?usage\s+limit\s+reached/i,
  /rate[_\s-]?limit[_\s-]?(?:error|exceeded)/i,
  /\bupgrade_required\b/i,
]);
// "You're approaching your session limit" is a WARNING on a healthy turn.
const LIMIT_NEGATIVE_PATTERN = /approaching|will\s+reach|about\s+to\s+(?:hit|reach)/i;

/** True when `text` states the Claude budget is actually exhausted. */
export function detectClaudeLimit(text) {
  if (typeof text !== 'string' || !text) return false;
  if (LIMIT_NEGATIVE_PATTERN.test(text)) return false;
  return LIMIT_PATTERNS.some(re => re.test(text));
}

/** A structured reset beyond this is not trusted (a weekly window is at most 7 days away). */
export const STRUCTURED_RESET_MAX_MS = 8 * 24 * 60 * 60_000;

/**
 * The limit stated by the CLI's own STRUCTURED events (2026-11-22), or null:
 *   - `rate_limit_event` with `rate_limit_info.status: "rejected"` and its
 *     `resetsAt` (epoch seconds) — the exact reset instant, whatever the window
 *     (five_hour, seven_day…) and whatever the wording of the message;
 *   - an error `result` with `api_error: "usage_limit_reached"` (or a 429
 *     `rate_limit_error`), or an assistant message with `error: "rate_limit"`.
 * Returns {until: ISO|null, window: string|null, evidence}. Pure.
 */
export function limitFromEvents(events, now = Date.now()) {
  let until = null, window = null, hit = false, evidence = '';
  for (const e of events || []) {
    if (!e || typeof e !== 'object') continue;
    const info = e.type === 'rate_limit_event' ? e.rate_limit_info : null;
    if (info && info.status === 'rejected') {
      hit = true;
      window = info.rateLimitType || window;
      const ms = Number(info.resetsAt) * 1000;
      if (Number.isFinite(ms) && ms > now && ms - now <= STRUCTURED_RESET_MAX_MS) until = new Date(ms).toISOString();
      evidence = evidence || `rate_limit_event rejected (${info.rateLimitType || '?'})`;
    } else if (e.type === 'result' && e.is_error && (e.api_error === 'usage_limit_reached' || (Number(e.api_error_status) === 429 && e.api_error_type === 'rate_limit_error'))) {
      hit = true; evidence = String(e.result || e.api_error).slice(0, 300);
    } else if (e.type === 'assistant' && e.error === 'rate_limit') {
      hit = true;
      evidence = evidence || (e.message?.content || []).filter(b => b?.type === 'text').map(b => b.text).join(' ').slice(0, 300);
    }
  }
  return hit ? { until, window, evidence } : null;
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const probeIntervalMs = (env = process.env) => Number(env.ORCH_CLAUDE_PROBE_MS) > 0 ? Number(env.ORCH_CLAUDE_PROBE_MS) : PROBE_INTERVAL_MS;

/** The active limit, or null (no marker, expired, unreadable). No side effect. */
export function readLimit(logsDir, now = Date.now()) {
  let raw;
  try { raw = fs.readFileSync(path.join(logsDir, LIMIT_FILE), 'utf8').trim(); } catch { return null; }
  const t = Date.parse(raw);
  if (!raw || !Number.isFinite(t) || t <= now) return null;
  return { until: new Date(t), raw };
}

export function readState(logsDir) {
  const j = readJson(path.join(logsDir, STATE_FILE));
  return j && typeof j === 'object' ? j : {};
}
function writeState(logsDir, next) {
  const f = path.join(logsDir, STATE_FILE);
  const tmp = `${f}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(next, null, 2)); fs.renameSync(tmp, f); } catch { try { fs.rmSync(tmp, { force: true }); } catch {} }
}
function journal(logsDir, entry) {
  try { fs.appendFileSync(path.join(logsDir, JOURNAL_FILE), JSON.stringify(entry) + '\n'); } catch { /* never blocking */ }
}

/** Last time the marker was lifted (ms), or null. */
export function lastLiftAt(logsDir) {
  const t = Date.parse(readState(logsDir).lastLift?.at || '');
  return Number.isFinite(t) ? t : null;
}

/**
 * Lifts the marker. Returns { cleared, until }: `cleared` is false when no
 * active marker was there (an expired one is still removed, silently).
 */
export function clearLimit(logsDir, { by = 'inconnu', reason = '', now = Date.now() } = {}) {
  const active = readLimit(logsDir, now);
  try { fs.unlinkSync(path.join(logsDir, LIMIT_FILE)); } catch { /* absent */ }
  if (!active) return { cleared: false, until: null };
  const lift = { at: new Date(now).toISOString(), by, reason, until: active.until.toISOString() };
  writeState(logsDir, { ...readState(logsDir), lastLift: lift });
  journal(logsDir, { event: 'lifted', ...lift });
  return { cleared: true, until: active.until.toISOString() };
}

/** Classifies a one-shot result: available | limited | unknown. Pure. */
export function probeVerdict(r) {
  if (r?.ok) return { status: 'available', why: 'appel minimal réussi' };
  const why = String(r?.why || '').slice(0, 300);
  const text = [why, r?.raw?.stdout, r?.raw?.stderr].filter(Boolean).join('\n');
  if (detectClaudeLimit(text)) return { status: 'limited', why };
  return { status: 'unknown', why: why || 'réponse illisible' };
}

/** One minimal real call to Claude. */
export async function probeClaude({ env = process.env, model = PROBE_MODEL, timeoutMs = PROBE_TIMEOUT_MS, runner = oneShotClaude } = {}) {
  let r;
  try { r = await runner(PROBE_PROMPT, { model, timeoutMs, env }); } catch (e) { r = { ok: false, why: e.message }; }
  return probeVerdict(r);
}

function takeProbeLock(logsDir, now) {
  const f = path.join(logsDir, LOCK_FILE);
  try { fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' }); return true; }
  catch {
    try { if (now - fs.statSync(f).mtimeMs > LOCK_STALE_MS) { fs.rmSync(f, { force: true }); fs.writeFileSync(f, JSON.stringify({ pid: process.pid, at: now }), { flag: 'wx' }); return true; } } catch {}
    return false;
  }
}

/**
 * Is the recorded limit still real? With an active marker, makes at most one
 * real check per interval (machine-wide) and lifts the marker when Claude
 * answers. Returns { limited, until?, lifted?, probed?, status?, why?, throttled? }.
 */
export async function verifyLimit(logsDir, { env = process.env, model = PROBE_MODEL, by = 'vérification', now = Date.now(), intervalMs = probeIntervalMs(env), runner } = {}) {
  const active = readLimit(logsDir, now);
  if (!active) return { limited: false };
  const until = active.until.toISOString();
  const last = Date.parse(readState(logsDir).lastProbe?.at || '');
  if (Number.isFinite(last) && now - last < intervalMs) return { limited: true, until, throttled: true };
  if (!takeProbeLock(logsDir, now)) return { limited: true, until, throttled: true };
  try {
    // Recorded before the call: a concurrent caller sees the throttle at once.
    writeState(logsDir, { ...readState(logsDir), lastProbe: { at: new Date(now).toISOString(), by, model, status: 'en cours' } });
    const v = await probeClaude({ env, model, runner });
    const probe = { at: new Date(now).toISOString(), by, model, status: v.status, why: v.why, ms: Date.now() - now };
    writeState(logsDir, { ...readState(logsDir), lastProbe: probe });
    journal(logsDir, { event: 'probe', ...probe, until });
    if (v.status === 'available') {
      clearLimit(logsDir, { by, reason: `quota disponible (appel minimal à ${model} réussi)`, now: Date.now() });
      return { limited: false, lifted: true, probed: true, status: v.status, until };
    }
    return { limited: true, until, probed: true, status: v.status, why: v.why };
  } finally {
    try { fs.rmSync(path.join(logsDir, LOCK_FILE), { force: true }); } catch {}
  }
}

/** Snapshot for the UI: active limit, last check, last lift. */
export function limitView(logsDir, now = Date.now()) {
  const a = readLimit(logsDir, now);
  const s = readState(logsDir);
  return { limitedUntil: a ? a.until.toISOString() : null, lastProbe: s.lastProbe || null, lastLift: s.lastLift || null };
}
