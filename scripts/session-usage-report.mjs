#!/usr/bin/env node
// ============================================================================
// scripts/session-usage-report.mjs — before / after report of the session renewal rules
// ============================================================================
//
// User request (2026-12-03): fresh sessions instead of endless ones, for the whole fleet and
// for the chef — and a measure over one week. This tool reads the turn logs (READ ONLY, line
// by line: a log can weigh hundreds of MB) and compares two disjoint UTC windows of seven days
// around the activation instant: [activation - 7 d, activation) and [activation, activation + 7 d).
// A window not over yet (or that the logs do not cover) is marked provisional.
//
// Per project, for the chef apart (conductor and its slots chef-N) and for the fleet (every
// other project): turns, resumed / fresh / unknown sessions, renewal causes, exceptions, failed
// turns, tokens (input, cache read, cache write, output), first-call context (median, p95) and
// an ESTIMATED cost from an explicit, dated price grid (identical for both windows).
//   - a turn is « resumed » or « fresh » by its recorded decision (user_prompt.context.resume)
//     or by its session id compared with the previous turn of the same log; otherwise « unknown »;
//   - the cumulative `total_cost_usd` / `modelUsage` of a result is NEVER added: only the usage of
//     each model call, counted once per message id;
//   - a turn present in two logs is counted once (key: its first model message id);
//   - a model absent from the grid is not priced (its tokens are counted, listed apart).
//
//   node scripts/session-usage-report.mjs --activation <ISO> [--logs <dir>] [--now <ISO>]
//        [--conductor chef] [--prices <grid.json>] [--out <report.json>]
// Test: scripts/_test_session_usage_report.mjs.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const DAY = 24 * 3600 * 1000;
export const WINDOW_DAYS = 7;

// USD per million tokens. An estimate for comparing the two windows, not an invoice.
export const DEFAULT_PRICES = Object.freeze({
  date: '2026-12-03',
  note: 'estimation comparative (même grille pour les deux fenêtres), pas une facture',
  families: {
    opus: { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 },
    sonnet: { input: 3, cacheRead: 0.3, cacheWrite: 3.75, output: 15 },
    haiku: { input: 1, cacheRead: 0.1, cacheWrite: 1.25, output: 5 },
  },
});

/** Price of a model in the grid (by family name in the model id), or null. */
export function priceOf(model, grid = DEFAULT_PRICES) {
  const m = String(model || '').toLowerCase();
  const fam = Object.keys(grid.families || {}).find(f => m.includes(f));
  return fam ? grid.families[fam] : null;
}

const groupOf = (project, conductor) => project === conductor || new RegExp(`^${conductor}-\\d+$`).test(project) ? 'chef' : 'flotte';
const projectOfFile = (f) => path.basename(f, '.jsonl').split('.')[0];

/** Turns of one log, read line by line. → [{ project, at, decision, cause, exception, failed, key, calls:[{ model, usage }] }] */
export async function readTurns(file, project) {
  const turns = []; // local accumulator of this read
  let cur = null, lastSid = null;
  const close = () => { if (cur && cur.calls.length) turns.push(cur); cur = null; };
  const rl = readline.createInterface({ input: fs.createReadStream(file, { encoding: 'utf8', flags: 'r' }), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.includes('"type"')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.type === 'user_prompt') {
      close();
      const ctx = e.context && typeof e.context === 'object' ? e.context : null;
      cur = { project, at: Date.parse(e.timestamp), recorded: typeof ctx?.resume === 'boolean' ? ctx.resume : null,
        cause: ctx && ctx.resume === false ? ctx.cause || null : null, exception: ctx?.exception || null,
        sid: null, prevSid: lastSid, failed: false, key: null, seen: new Set(), calls: [] };
    } else if (!cur) continue;
    else if (e.type === 'system' && e.subtype === 'init' && e.session_id) { cur.sid ??= e.session_id; }
    else if (e.type === 'assistant' && !e.parent_tool_use_id && e.message?.usage) {
      const id = e.message.id || `${e.session_id || ''}:${cur.calls.length}:${line.length}`;
      if (cur.seen.has(id)) continue; // the same model call split in several events: counted once
      cur.seen.add(id);
      cur.key ??= e.message.id ? `msg:${e.message.id}` : null;
      cur.calls.push({ model: e.message.model || 'inconnu', usage: e.message.usage });
    } else if (e.type === 'result') {
      cur.failed = !!e.is_error || (e.subtype && e.subtype !== 'success');
      cur.sid ??= e.session_id || null;
      if (cur.sid) lastSid = cur.sid;
      close();
    }
  }
  close();
  return turns.map(({ seen, sid, prevSid, recorded, ...t }) => ({
    ...t,
    key: t.key || `${project}:${t.at}:${sid || ''}`,
    decision: recorded === true ? 'reprise' : recorded === false ? 'neuve' : sid && prevSid ? (sid === prevSid ? 'reprise' : 'neuve') : 'inconnue',
  }));
}

const tokensOf = (u) => ({ input: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, output: u.output_tokens || 0 });
const quantile = (xs, q) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]; };

/** Totals of a list of turns (pure). */
export function summarize(turns, grid = DEFAULT_PRICES) {
  const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  const add = (a, b) => ({ input: a.input + b.input, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite, output: a.output + b.output });
  const calls = turns.flatMap(t => t.calls);
  const tokens = calls.reduce((acc, c) => add(acc, tokensOf(c.usage)), zero);
  const byModel = calls.reduce((acc, c) => ({ ...acc, [c.model]: add(acc[c.model] || zero, tokensOf(c.usage)) }), {});
  const priced = calls.filter(c => priceOf(c.model, grid));
  const cost = priced.reduce((s, c) => {
    const p = priceOf(c.model, grid), t = tokensOf(c.usage);
    return s + (t.input * p.input + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheWrite + t.output * p.output) / 1e6;
  }, 0);
  const firsts = turns.map(t => { const u = tokensOf(t.calls[0].usage); return u.input + u.cacheRead + u.cacheWrite; });
  const count = (f) => turns.filter(f).length;
  const causes = turns.filter(t => t.cause).reduce((acc, t) => ({ ...acc, [t.cause]: (acc[t.cause] || 0) + 1 }), {});
  return {
    turns: turns.length, calls: calls.length,
    reprises: count(t => t.decision === 'reprise'), neuves: count(t => t.decision === 'neuve'), inconnues: count(t => t.decision === 'inconnue'),
    renewalCauses: causes, exceptions: count(t => t.exception), failed: count(t => t.failed),
    tokens, byModel, firstCallContext: { median: quantile(firsts, 0.5), p95: quantile(firsts, 0.95) },
    estimatedCostUsd: Math.round(cost * 1e6) / 1e6, costPerTurnUsd: turns.length ? Math.round(cost / turns.length * 1e6) / 1e6 : null,
    unpricedModels: [...new Set(calls.filter(c => !priceOf(c.model, grid)).map(c => c.model))],
    unpricedCalls: calls.length - priced.length,
  };
}

/** The two windows around the activation instant (UTC, disjoint, half-open). */
export function windows(activationMs, nowMs, firstSeenMs = null) {
  const mk = (name, start, end) => {
    const covered = Math.max(0, Math.min(end, nowMs) - Math.max(start, firstSeenMs ?? start));
    return { name, start: new Date(start).toISOString(), end: new Date(end).toISOString(), startMs: start, endMs: end,
      provisional: nowMs < end || (firstSeenMs != null && firstSeenMs > start), coverage: Math.round(covered / (end - start) * 1000) / 1000 };
  };
  return [mk('avant', activationMs - WINDOW_DAYS * DAY, activationMs), mk('après', activationMs, activationMs + WINDOW_DAYS * DAY)];
}

/** The whole report (reads the logs, writes nothing). */
export async function buildReport({ logsDir, activation, now = new Date().toISOString(), conductor = 'chef', grid = DEFAULT_PRICES }) {
  const act = Date.parse(activation), nowMs = Date.parse(now);
  if (!Number.isFinite(act) || !Number.isFinite(nowMs)) throw new Error('instant d’activation ou « now » invalide');
  const files = fs.readdirSync(logsDir).filter(f => f.endsWith('.jsonl')).map(f => path.join(logsDir, f));
  const all = (await Promise.all(files.map(f => readTurns(f, projectOfFile(f))))).flat();
  const unique = [...new Map(all.map(t => [t.key, t])).values()]; // a turn in two logs: once
  const dated = unique.filter(t => Number.isFinite(t.at));
  const firstSeen = dated.length ? Math.min(...dated.map(t => t.at)) : null;
  const wins = windows(act, nowMs, firstSeen);
  const result = wins.map(w => {
    const inW = dated.filter(t => t.at >= w.startMs && t.at < w.endMs);
    const projects = [...new Set(inW.map(t => t.project))].sort();
    return { window: { name: w.name, start: w.start, end: w.end, provisional: w.provisional, coverage: w.coverage },
      projects: Object.fromEntries(projects.map(p => [p, summarize(inW.filter(t => t.project === p), grid)])),
      chef: summarize(inW.filter(t => groupOf(t.project, conductor) === 'chef'), grid),
      flotte: summarize(inW.filter(t => groupOf(t.project, conductor) === 'flotte'), grid) };
  });
  return { activation: new Date(act).toISOString(), now: new Date(nowMs).toISOString(), conductor, prices: { date: grid.date, note: grid.note },
    duplicatesIgnored: all.length - unique.length, undatedTurns: unique.length - dated.length, windows: result };
}

const SELF = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const args = process.argv.slice(2);
  const opt = (n, d = null) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
  const activation = opt('--activation');
  if (!activation) { console.error('usage : session-usage-report.mjs --activation <ISO> [--logs <dir>] [--now <ISO>] [--conductor chef] [--prices <grille.json>] [--out <rapport.json>]'); process.exit(64); }
  const grid = opt('--prices') ? JSON.parse(fs.readFileSync(opt('--prices'), 'utf8')) : DEFAULT_PRICES;
  const report = await buildReport({ logsDir: path.resolve(opt('--logs', path.join(path.dirname(SELF), '..', 'logs'))), activation,
    now: opt('--now', new Date().toISOString()), conductor: opt('--conductor', 'chef'), grid });
  const body = JSON.stringify(report, null, 2);
  if (opt('--out')) fs.writeFileSync(opt('--out'), body + '\n'); else console.log(body);
  for (const w of report.windows) {
    console.error(`${w.window.name} ${w.window.start} → ${w.window.end}${w.window.provisional ? ` (provisoire, couverture ${w.window.coverage})` : ''} : ` +
      `chef ${w.chef.turns} tours (${w.chef.reprises} reprises, ${w.chef.neuves} neuves, ${w.chef.inconnues} inconnues) ~${w.chef.estimatedCostUsd} $ ; ` +
      `flotte ${w.flotte.turns} tours (${w.flotte.reprises}/${w.flotte.neuves}/${w.flotte.inconnues}) ~${w.flotte.estimatedCostUsd} $`);
  }
}
