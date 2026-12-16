// ============================================================================
// scripts/chef-state.mjs — restoration block of the main chef's fresh session
// ============================================================================
//
// User request (2026-12-03): « Ce qui m'intéresse c'est de ne rien perdre quand on
// compresse ». The chef restarts from an empty session often; its first turn must
// receive what the code can see (open questions to the user, pending promises,
// executions and queues per project) followed by the manual ETAT_COURANT.md of the
// conductor's folder, byte for byte. No registry of another module is written here. Files
// written, all beside the conductor's log: the delivery marker, logs/<conductor>.promises-resolved.json
// (explicit resolutions of promises, see resolvePromise), logs/<conductor>.chef-watch.json
// (what was seen, alerts, acknowledgements; plus its last-valid copy .bak and the
// .unreadable-<timestamp> copies of a state that could not be parsed). Commands:
// node scripts/chef-state.mjs show | ack <id> | resolve <id>.
//
// The block goes to the model only (never into the thread's `user_prompt` text).
// Tests: scripts/_test_chef_state.mjs, _test_chef_state_answers.mjs,
// _test_chef_state_promises.mjs, _test_chef_state_watch.mjs.
// ============================================================================

import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { tailLines } from './fleet-status-core.mjs';
import { queueLengthOf } from './queue-hold.mjs';
import { collectActivity, readDeclaredServices } from './live-activity.mjs';
import { holderAlive } from './process-identity.mjs';
import { readJobs } from './verify-job.mjs';
import { readEntries as readBgEntries } from './bg-processes.mjs';
import { refreshRunIndex } from './run-index.mjs';
import { writeFileAtomic } from './atomic-file.mjs';

export const RESTORE_MARK = '[ÉTAT DU CHEF';
export const MANUAL_FILE = 'ETAT_COURANT.md';

const TurnCore = globalThis.TurnCore;

function parse(lines) {
  const out = [];
  for (const l of lines) { try { out.push(JSON.parse(l)); } catch { /* partial line */ } }
  return out;
}

/** Index of the last event of a type, or -1. */
const lastIndexOfType = (evs, type) => evs.findLastIndex(e => e.type === type);

/** The chef's last question to the user, if no turn was opened after it. */
export function openQuestions(logsDir, conductor) {
  const evs = parse(tailLines(path.join(logsDir, `${conductor}.jsonl`)).lines);
  const res = lastIndexOfType(evs, 'result');
  if (res < 0 || res < lastIndexOfType(evs, 'user_prompt')) return [];
  const q = TurnCore.questionOf(evs[res].result);
  return q ? [q] : [];
}

/**
 * The chef's questions to the user still open, one per reply that asks one. A question is
 * closed only by a message the USER typed, and only the questions the classifier model
 * (routage.classifier, no keyword rule) says that message answers. Machine prompts
 * (callback, alert, wake-up), unrelated messages, time and the registry's `answeredAt`
 * close nothing; a classifier failure closes nothing either. ONE classifier call for all the
 * messages that follow the first question (never one call per message: a restoration must not
 * wait minutes behind an old unanswered question).
 */
export async function openQuestionsAfterAnswers({ root, logsDir, conductor, oneShot = null, onIncomplete = null }) {
  const evs = parse(tailLines(path.join(logsDir, `${conductor}.jsonl`)).lines);
  const thread = evs.flatMap((e, i) => {
    if (e.type === 'result') { const q = TurnCore.questionOf(e.result); return q ? [{ kind: 'question', id: `q${i}`, text: q }] : []; }
    return e.type === 'user_prompt' && isUserMessage(e) ? [{ kind: 'message', id: `m${i}`, text: String(e.text || '') }] : [];
  });
  const relevant = thread.slice(Math.max(0, thread.findIndex(x => x.kind === 'question')));
  const questions = relevant.filter(x => x.kind === 'question');
  const messages = relevant.filter(x => x.kind === 'message');
  if (!questions.length) return [];
  if (!messages.length) return questions.map(q => q.text);
  const { answeredQuestionsInThread } = await import('./pipeline-classify.mjs');
  const r = await answeredQuestionsInThread({ root, thread: relevant, oneShot });
  if (!r.ok) {
    for (const m of messages) onIncomplete?.({ kind: 'réponse de l’utilisateur', text: m.text }); // kept, not lost
    return questions.map(q => q.text);
  }
  const closed = new Set(r.pairs.map(p => p.question));
  return questions.filter(q => !closed.has(q.id)).map(q => q.text);
}

/** A `user_prompt` typed by the user: no machine marker, no source of the server or a musician. */
function isUserMessage(ev) {
  return !TurnCore.machinePrompt(ev) && !ev.callback && (!ev.source || ev.source === 'user');
}

const oneLine = (t, n = 200) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
export const IN_PROGRESS = 'en cours';
export const TO_TRANSMIT = 'résultat à transmettre';

/**
 * Every execution that must wake the conductor, read from the owners' files (nothing written):
 * turns opened with a callback to the conductor (log of each project), verifications
 * (--wake / --callback), pipeline runs, queued tasks, detached tasks. A permanent service
 * a task launches is not one. → [{ id, project, label, state, endedAt }] (state: en cours |
 * résultat à transmettre; endedAt: ISO or null).
 */
export function collectPromises({ root, logsDir, conductor, config }) {
  const names = (config.projects || []).map(p => p.name).filter(Boolean);
  const item = (id, project, label, ended, endedAt = null) => ({ id, project, label: oneLine(label), state: ended ? TO_TRANSMIT : IN_PROGRESS, endedAt: ended ? endedAt : null });
  const out = []; // local accumulator, confined to this function (one source after the other)
  for (const name of names.filter(n => n !== conductor)) {
    const evs = parse(tailLines(path.join(logsDir, `${name}.jsonl`)).lines);
    evs.forEach((e, i) => {
      if (e.type !== 'user_prompt' || e.callback !== conductor) return;
      const end = evs.slice(i + 1).findIndex(x => x.type === 'user_prompt' || x.type === 'result');
      const res = end >= 0 && evs[i + 1 + end].type === 'result' ? evs[i + 1 + end] : null;
      out.push(item(`turn:${name}:${e.timestamp || i}`, name, e.text, !!res, res?.timestamp || null));
    });
    const queue = readJson(path.join(logsDir, 'queue', `${name}.json`));
    for (const q of Array.isArray(queue) ? queue : []) if (q?.callback === conductor) out.push(item(`queue:${name}:${q.id}`, name, q.prompt || q.head || '', false));
  }
  for (const j of readJobs(root)) {
    if (!(j.wake === 'chef' || j.callback === conductor)) continue;
    out.push(item(`verify:${j.id}`, j.project, `vérification « ${j.label || j.command} »`, j.state === 'done', j.endedAt || null));
  }
  const runsDir = path.join(logsDir, 'runs');
  for (const run of refreshRunIndex(runsDir).entries.keys()) {
    const r = readJson(path.join(runsDir, run, 'run.json'));
    if (!r || r.callback !== conductor || !r.project) continue;
    const ended = !['running', 'paused'].includes(r.status);
    out.push(item(`run:${run}`, r.project, `pipeline ${r.pipeline || ''}`, ended, r.endedAt || r.updatedAt || null));
  }
  const services = readDeclaredServices(config.projects);
  for (const e of readBgEntries(root)) {
    if (e.callback !== conductor || ['verify-job', 'pipeline-run'].includes(e.kind)) continue; // those have their own source above
    if ((services[e.project] || []).some(d => d.process && String(e.command || '').includes(d.process))) continue; // a service, never a promise
    out.push(item(`bg:${e.id}`, e.project, e.label || e.kind, e.state !== 'running', e.closure?.at || e.endedAt || e.closedAt || null));
  }
  return out;
}

const resolvedPath = (logsDir, conductor) => path.join(logsDir, `${conductor}.promises-resolved.json`);
const readResolved = (logsDir, conductor) => readJson(resolvedPath(logsDir, conductor)) || {};

/** Explicit resolution of a promise by its id (kept with who and when). → { ok } | { ok:false, why } */
export function resolvePromise({ root, logsDir, conductor, config, id, by = null }) {
  const known = collectPromises({ root, logsDir, conductor, config }).some(p => p.id === id) || watchKnows(logsDir, conductor, id);
  if (!known) return { ok: false, why: `promesse inconnue : ${id}` };
  const next = { ...readResolved(logsDir, conductor), [id]: { by, at: new Date().toISOString() } };
  writeFileAtomic(resolvedPath(logsDir, conductor), JSON.stringify(next, null, 2));
  return { ok: true };
}

/**
 * The chef's promises still owed: running executions, and finished ones whose result no reply of
 * the chef communicated yet (decided by the classifier model, never a keyword rule) and that no
 * explicit resolution closed. A classifier that fails closes nothing.
 */
export async function openPromises({ root, logsDir, conductor, config, oneShot = null, onIncomplete = null }) {
  const resolved = readResolved(logsDir, conductor);
  const owed = collectPromises({ root, logsDir, conductor, config }).filter(p => !resolved[p.id]);
  const timed = owed.filter(p => p.state === TO_TRANSMIT && Date.parse(p.endedAt));
  if (!timed.length) return owed;
  const first = Math.min(...timed.map(p => Date.parse(p.endedAt)));
  const replies = parse(tailLines(path.join(logsDir, `${conductor}.jsonl`)).lines)
    .filter(e => e.type === 'result' && Date.parse(e.timestamp) > first)
    .map(e => ({ at: e.timestamp, text: String(e.result || '') }));
  if (!replies.length) return owed;
  const { communicatedPromises } = await import('./pipeline-classify.mjs');
  const latest = Math.max(...replies.map(r => Date.parse(r.at)));
  const items = timed.filter(p => Date.parse(p.endedAt) < latest).map(p => ({ id: p.id, text: `${p.label} — ${p.project}` }));
  const r = await communicatedPromises({ root, items, replies, oneShot });
  if (!r.ok) onIncomplete?.({ kind: 'réponses du chef', text: replies.map(x => x.text).join('\n---\n') });
  const communicated = r.ids || []; // what the calls that did answer said; a failed call closes nothing
  return owed.filter(p => !communicated.includes(p.id));
}

function readManual(dir) {
  try { return fs.readFileSync(path.join(dir, MANUAL_FILE), 'utf8'); } catch { return null; }
}

/** The whole restoration block (string) for a fresh session of the conductor. */
export function buildRestoration({ root, config, conductor, reason, questions: given = null, promises: givenPromises = null, exchanges = '' }) {
  const logsDir = path.join(root, 'logs');
  const names = (config.projects || []).map(p => p.name).filter(Boolean);
  const inWindow = given ?? openQuestions(logsDir, conductor);
  let outOfWindow = [];
  try { outOfWindow = questionsOutOfWindow(logsDir, conductor).filter(q => !inWindow.includes(q)); } catch { /* watch unreadable: alerts say so */ }
  const questions = [...outOfWindow, ...inWindow];
  const promises = givenPromises ?? collectPromises({ root, logsDir, conductor, config });
  let items = [];
  try { items = collectActivity(root, { config, alive: holderAlive }).items.filter(i => i.project !== conductor); } catch { /* collector unavailable: said below */ }
  const queues = names.map(n => [n, queueLengthOf(n, logsDir)]).filter(([, n]) => n > 0);
  const conductorProject = (config.projects || []).find(p => p.name === conductor);
  const manual = conductorProject?.path ? readManual(conductorProject.path) : null;

  const parts = [`${RESTORE_MARK} — RESTAURATION, ${reason}]`, 'Session neuve : voici ce que le code voit, puis ton fichier manuel.', ''];
  parts.push('## Questions ouvertes à l\'utilisateur (état automatique)');
  parts.push(...(questions.length ? questions.map(q => `- ${q}`) : ['- aucune']), '');
  parts.push('## Promesses en attente (état automatique)');
  parts.push(...(promises.length ? promises.map(p => `- ${p.project} : ${p.label} [${p.state}]`) : ['- aucune']), '');
  parts.push('## Exécutions en cours par projet (état automatique)');
  parts.push(...(items.length ? items.map(i => `- ${i.project} : ${i.label}`) : ['- aucune']), '');
  parts.push('## Files par projet (état automatique)');
  parts.push(...(queues.length ? queues.map(([n, c]) => `- ${n} : ${c} en file`) : ['- aucune']), '');
  if (exchanges) parts.push('## Derniers échanges (session précédente)', exchanges, '');
  parts.push(`## Fichier manuel ${MANUAL_FILE}`);
  const head = parts.join('\n') + '\n';
  const tail = manual === null ? `(${MANUAL_FILE} introuvable dans le dossier du conducteur)\n` : manual;
  return `${head}${tail}\n[FIN DE LA RESTAURATION]\n\n`;
}

// ---------- compression (compact_boundary) tracking --------------------------
// The marker records how far the chef's log had been read when a turn that carried
// (or did not need) the restoration ended well. A compact_boundary event after that
// offset means the model lost its context since: the next turn gets the block again.
// A failed launch never writes the marker, so the block comes back by itself.

const markerPath = (logsDir, conductor) => path.join(logsDir, `${conductor}.restored.json`);

/** Current size of the conductor's log (the offset a successful turn will record). */
export function logOffset(logsDir, conductor) {
  try { return fs.statSync(path.join(logsDir, `${conductor}.jsonl`)).size; } catch { return 0; }
}

function isCompactBoundary(line) {
  if (!line.includes('compact_boundary')) return false; // cheap filter before parsing
  try { const e = JSON.parse(line); return e.type === 'system' && e.subtype === 'compact_boundary'; } catch { return false; }
}

/** True when a compact_boundary event was logged after the last delivered offset. */
export function compressedSinceDelivery(logsDir, conductor) {
  let from = 0;
  try { from = Number(JSON.parse(fs.readFileSync(markerPath(logsDir, conductor), 'utf8')).offset) || 0; } catch { /* no marker: read it all */ }
  const file = path.join(logsDir, `${conductor}.jsonl`);
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const size = fs.fstatSync(fd).size;
    if (size <= from) return false;
    const buf = Buffer.alloc(size - from);
    fs.readSync(fd, buf, 0, buf.length, from);
    return buf.toString('utf8').split('\n').some(isCompactBoundary);
  } catch { return false; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}

/** Record a delivered turn: everything logged up to `offset` is accounted for. */
export function markDelivered(logsDir, conductor, offset) {
  try { fs.writeFileSync(markerPath(logsDir, conductor), JSON.stringify({ offset, at: new Date().toISOString() })); } catch { /* best effort: worst case the block is repeated */ }
}

// ---------- vanished items (nothing the chef owes disappears silently) ----------
// Every open question and promise seen is remembered in logs/<conductor>.chef-watch.json
// (plus a last-valid copy, .bak). An item that is no longer in its sources without proof of
// resolution (explicit resolution or acknowledgement by id, a queue entry that became a
// turn) stays in that state and raises ONE alert, shown at every turn until acknowledged or
// resolved. An unreadable source holds its items back (« collecte incomplète »); text the
// classifier could not analyse is kept in an alert (« analyse à compléter »).

const SELF = fileURLToPath(import.meta.url);
const TAIL_WINDOW = 256 * 1024; // same window as tailLines: a question may age out of it
export const AGED_MAX = 30; // questions that left the chef's log window still followed (most recent first)
const watchPath = (logsDir, conductor) => path.join(logsDir, `${conductor}.chef-watch.json`);
const shortHash = (t) => createHash('sha1').update(String(t).replace(/\s+/g, ' ').trim()).digest('hex').slice(0, 10);

/** @returns {{ state: object|null, damaged: string|null }} state null: none yet. */
function readWatch(logsDir, conductor) {
  const file = watchPath(logsDir, conductor);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (e) { return e.code === 'ENOENT' ? { state: null, damaged: null } : { state: null, damaged: `${file} illisible (${e.code})` }; }
  try { return { state: JSON.parse(raw), damaged: null }; } catch { /* below */ }
  const kept = `${file}.unreadable-${Date.now()}`;
  try { fs.writeFileSync(kept, raw); } catch { /* best effort */ }
  const bak = readJson(`${file}.bak`);
  return { state: bak && typeof bak === 'object' ? bak : null, damaged: `texte conservé dans ${path.basename(kept)}` };
}

function watchKnows(logsDir, conductor, id) {
  const { state } = readWatch(logsDir, conductor);
  return !!(state && (state.seen?.[id] || state.alerts?.[id]));
}

/** Bullets of the Questions / Promesses sections of the manual file, multi-line kept. */
function manualItems(text) {
  const out = [];
  let kind = null, cur = null;
  const flush = () => { if (cur) out.push({ kind: cur.kind, text: cur.lines.join('\n').trim() }); cur = null; };
  for (const line of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s*(.+)$/.exec(line);
    if (h) { flush(); kind = /question/i.test(h[1]) ? 'question' : /promesse/i.test(h[1]) ? 'promise' : null; continue; }
    if (!kind) continue;
    if (/^\s*[-*]\s+/.test(line)) { flush(); cur = { kind, lines: [line.replace(/^\s*[-*]\s+/, '')] }; }
    else if (cur && line.trim()) cur.lines.push(line.trim());
    else flush();
  }
  flush();
  return out.filter(b => b.text);
}

/** JSON files that exist but cannot be parsed, by source (relative path). */
function unreadableSources(logsDir, extra) {
  const bad = [];
  const test = (f, label) => { try { JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') bad.push(label); } };
  const each = (dir, fn) => { try { for (const n of fs.readdirSync(dir)) fn(n); } catch { /* no such folder */ } };
  for (const sub of ['queue', 'verify-jobs', 'bg-processes']) each(path.join(logsDir, sub), n => { if (n.endsWith('.json')) test(path.join(logsDir, sub, n), `logs/${sub}/${n}`); });
  each(path.join(logsDir, 'runs'), n => test(path.join(logsDir, 'runs', n, 'run.json'), `logs/runs/${n}/run.json`));
  for (const f of extra) test(f.file, f.label);
  return bad;
}

function observe({ root, logsDir, conductor, config }) {
  const items = {}; // local accumulator, filled by add() before being returned; never shared
  const add = (id, kind, project, text, extra = {}) => { items[id] = { id, kind, project, text, ...extra }; };
  // The state is remembered: a promise last seen finished WITH its result is not « gone without a result » when its owner purges it.
  for (const p of collectPromises({ root, logsDir, conductor, config })) add(p.id, 'promise', p.project, `${p.project} : ${p.label}`, { state: p.state });
  // local list of this call (unreadableSources returns a fresh array), completed below
  const unreadable = unreadableSources(logsDir, [{ file: resolvedPath(logsDir, conductor), label: `logs/${conductor}.promises-resolved.json` }]);
  const logFile = path.join(logsDir, `${conductor}.jsonl`);
  let log = { exists: false, size: 0, readable: true };
  try {
    log = { exists: fs.existsSync(logFile), size: fs.existsSync(logFile) ? fs.statSync(logFile).size : 0, readable: true };
    for (const e of parse(tailLines(logFile).lines)) {
      const q = e.type === 'result' ? TurnCore.questionOf(e.result) : null;
      if (q) add(`question:${shortHash(q)}`, 'question', null, q);
    }
  } catch { log = { ...log, readable: false }; unreadable.push(`logs/${conductor}.jsonl`); }
  const conductorProject = (config.projects || []).find(p => p.name === conductor);
  let manualReadable = true;
  if (conductorProject?.path) {
    try {
      for (const b of manualItems(fs.readFileSync(path.join(conductorProject.path, MANUAL_FILE), 'utf8'))) add(`manual:${b.kind}:${shortHash(b.text)}`, 'manual', null, b.text);
    } catch (e) { if (e.code !== 'ENOENT') { manualReadable = false; unreadable.push(`${MANUAL_FILE} (fichier manuel)`); } }
  }
  const promiseHeld = unreadable.some(u => u.startsWith('logs/') && !u.endsWith('.jsonl'));
  return { items, unreadable, log, held: { promise: promiseHeld, manual: !manualReadable, question: !log.readable } };
}

/** Oldest timestamp and result timestamps of the tail window of a musician's log (null: no log). */
function turnWindow(logsDir, project) {
  try {
    const file = path.join(logsDir, `${project}.jsonl`);
    if (!fs.existsSync(file)) return null;
    const evs = parse(tailLines(file).lines);
    const times = evs.map(e => Date.parse(e.timestamp)).filter(Number.isFinite);
    return { start: times.length ? Math.min(...times) : null, results: evs.filter(e => e.type === 'result').map(e => Date.parse(e.timestamp)).filter(Number.isFinite) };
  } catch { return null; }
}

/**
 * A callback turn absent from the musician's log tail because it is OLDER than the window (a
 * single turn can exceed the 256 KB read): 'ended' when a result came after it, 'running' when
 * none did; null when it is not older (then it really vanished) or cannot be dated.
 */
function turnAgedOut(win, stamp) {
  const at = Date.parse(stamp);
  if (!win || win.start === null || !Number.isFinite(at) || at >= win.start) return null;
  return win.results.some(t => t > at) ? 'ended' : 'running';
}

/**
 * Compare what the sources hold now with what was seen. → { alerts } (active, unacknowledged,
 * oldest first). `analyses`: [{ kind, text }] the classifier could not analyse (kept as alerts).
 */
export function checkDisappearances({ root, logsDir, conductor, config, analyses = [], openNow = null }) {
  const { state: prev, damaged } = readWatch(logsDir, conductor);
  const now = new Date().toISOString();
  const seen = prev?.seen || {};
  const resolved = readResolved(logsDir, conductor);
  const acked = prev?.acked || {};
  const cur = observe({ root, logsDir, conductor, config });
  const done = (id) => !!(resolved[id] || acked[id]);

  let alerts = Object.fromEntries(Object.entries(prev?.alerts || {}).filter(([id]) => !done(id)));
  const raise = (a) => { if (!alerts[a.id] && !done(a.id)) alerts = { ...alerts, [a.id]: { ...a, at: now } }; };

  // New turns opened for a project: the proof a queue entry of that project was launched.
  // launched: local counter, consumed below (one launch proves one queue entry); never shared
  const launched = {};
  for (const id of Object.keys(cur.items)) { const m = /^turn:([^:]+):/.exec(id); if (m && !seen[id]) launched[m[1]] = (launched[m[1]] || 0) + 1; }

  // nextSeen and alerts are local copies (never the objects read from disk): the deletes below
  // only edit these copies before they are persisted.
  let nextSeen = { ...seen };
  let nextAged = Object.fromEntries(Object.entries(prev?.aged || {}).filter(([id]) => !done(id)));
  const windows = {}; // local cache of this call: one read of a musician's log tail per project
  const windowOf = (project) => (windows[project] ??= turnWindow(logsDir, project));
  for (const [id, it] of Object.entries(seen)) {
    if (cur.items[id]) { delete alerts[id]; continue; } // present (again)
    if (done(id)) { delete nextSeen[id]; continue; }
    if (cur.held[it.kind]) continue; // source unreadable: keep, say so below
    // Aged out of the chef's log window: no longer followed (the watch state must not grow forever).
    // Leaving the window is no proof of resolution: the question moves to `aged`, still restored to a fresh session.
    // A question last classified as answered (open === false) is simply dropped.
    if (it.kind === 'question' && cur.log.exists && cur.log.size >= (prev.logSize || 0) && cur.log.size > TAIL_WINDOW) {
      if (it.open !== false) nextAged = { ...nextAged, [id]: { ...it, agedAt: now } };
      delete nextSeen[id]; continue;
    }
    // Last seen finished with its result: its owner purged the record (verify-job KEEP_DONE, bg KEEP_CLOSED).
    if (it.kind === 'promise' && it.state === TO_TRANSMIT) { delete nextSeen[id]; continue; }
    const turn = /^turn:([^:]+):(.+)$/.exec(id);
    const aged = turn && turnAgedOut(windowOf(turn[1]), turn[2]);
    if (aged === 'ended') { delete nextSeen[id]; continue; } // left the musician's log window, a result came after it
    if (aged === 'running') continue; // left the window, no result yet: still followed, nothing vanished
    const queue = /^queue:([^:]+):/.exec(id);
    if (queue && launched[queue[1]] > 0) { launched[queue[1]] -= 1; delete nextSeen[id]; continue; }
    const reason = it.kind === 'manual' ? 'retrait manuel à vérifier : puce absente du fichier manuel sans résolution liée'
      : it.kind === 'question' ? 'question disparue du journal du chef sans réponse prouvée'
      : 'disparue de sa source (fichier, file ou processus) sans résultat ni résolution';
    raise({ id, kind: it.kind, project: it.project, text: it.text, reason });
  }
  // A question's `open` flag comes from the last classified reading (openNow); kept when none is given.
  const flagged = Object.fromEntries(Object.entries(cur.items).map(([id, it]) => [id, it.kind !== 'question' ? it
    : Array.isArray(openNow) ? { ...it, open: openNow.includes(it.text) }
    : seen[id]?.open !== undefined ? { ...it, open: seen[id].open } : it]));
  nextSeen = { ...nextSeen, ...flagged };
  // Bounded: only the AGED_MAX most recently aged questions are kept (the oldest are the least likely still open).
  nextAged = Object.fromEntries(Object.entries(nextAged).sort(([, a], [, b]) => String(b.agedAt || '').localeCompare(String(a.agedAt || ''))).slice(0, AGED_MAX));

  for (const [id, a] of Object.entries(alerts)) if (a.kind === 'incomplete' && !a.sticky && !cur.unreadable.some(u => `incomplete:${u}` === id)) delete alerts[id];
  for (const u of cur.unreadable) raise({ id: `incomplete:${u}`, kind: 'incomplete', project: null, text: u, reason: `collecte incomplète : ${u} illisible, ses éléments sont conservés` });
  if (damaged) raise({ id: 'incomplete:état du suivi', kind: 'incomplete', sticky: true, project: null, text: damaged, reason: `collecte incomplète : état du suivi illisible (${damaged}), dernière copie valide reprise` });
  for (const x of analyses) raise({ id: `analysis:${shortHash(x.text)}`, kind: 'analysis', project: null, text: String(x.text), reason: `analyse à compléter (${x.kind}) : classement indisponible, texte non analysé conservé` });

  const next = { version: 1, seen: nextSeen, aged: nextAged, alerts, acked, logSize: cur.log.size, checkedAt: now };
  persistWatch(logsDir, conductor, next);
  return { alerts: Object.values(alerts).sort((a, b) => String(a.at).localeCompare(String(b.at))) };
}

/**
 * Questions the chef asked that the log window no longer shows, with no proof of resolution
 * (no acknowledgement, no explicit resolution): followed in the watch state (`seen` before
 * the first check that saw them leave, `aged` after). A fresh session must still receive them.
 */
export function questionsOutOfWindow(logsDir, conductor) {
  const { state } = readWatch(logsDir, conductor);
  if (!state) return [];
  const resolved = readResolved(logsDir, conductor);
  const inWindow = new Set();
  for (const e of parse(tailLines(path.join(logsDir, `${conductor}.jsonl`)).lines)) {
    const q = e.type === 'result' ? TurnCore.questionOf(e.result) : null;
    if (q) inWindow.add(`question:${shortHash(q)}`);
  }
  const done = (id) => !!(resolved[id] || state.acked?.[id]);
  return Object.entries({ ...state.seen, ...state.aged })
    .filter(([id, it]) => it?.kind === 'question' && !inWindow.has(id) && !done(id))
    .map(([, it]) => String(it.text));
}

function persistWatch(logsDir, conductor, state) {
  const file = watchPath(logsDir, conductor);
  const body = JSON.stringify(state, null, 2);
  try { fs.mkdirSync(logsDir, { recursive: true }); writeFileAtomic(file, body); writeFileAtomic(`${file}.bak`, body); } catch { /* best effort: next turn collects again */ }
}

/** Acknowledge an alert by id (kept with who and when); the item is no longer followed. */
export function ackAlert({ logsDir, conductor, id, by = null }) {
  const { state } = readWatch(logsDir, conductor);
  if (!state?.alerts?.[id] && !state?.aged?.[id]) return { ok: false, why: `alerte inconnue : ${id}` };
  const { [id]: _a, ...alerts } = state.alerts || {};
  const { [id]: _s, ...seen } = state.seen || {};
  const { [id]: _g, ...aged } = state.aged || {};
  persistWatch(logsDir, conductor, { ...state, alerts, seen, aged, acked: { ...(state.acked || {}), [id]: { by, at: new Date().toISOString() } } });
  return { ok: true };
}

/** The alert block placed at the head of the chef's prompt ('' when none). */
export function renderAlerts(alerts) {
  if (!alerts?.length) return '';
  const lines = alerts.map(a => `- ${a.id} (${a.kind}) : ${a.reason}\n${String(a.text).split('\n').map(l => `    ${l}`).join('\n')}`);
  return `[ALERTES ÉTAT DU CHEF — ${alerts.length} élément(s) sans preuve de résolution, conservés dans l'état]\n${lines.join('\n')}\n` +
    `Acquitter : node "${SELF}" ack <id> ; résoudre une promesse : node "${SELF}" resolve <id>\n[FIN DES ALERTES]\n\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const [cmd, id] = process.argv.slice(2);
  const root = path.resolve(path.dirname(SELF), '..');
  const config = readJson(path.join(root, 'config.json')) || { projects: [] };
  const conductor = config.conductor || 'chef';
  const logsDir = path.join(root, 'logs');
  const res = cmd === 'ack' ? ackAlert({ logsDir, conductor, id, by: 'chef' })
    : cmd === 'resolve' ? resolvePromise({ root, logsDir, conductor, config, id, by: 'chef' })
    : cmd === 'show' ? { ok: true, text: renderAlerts(checkDisappearances({ root, logsDir, conductor, config }).alerts) || 'aucune alerte' }
    : { ok: false, why: 'usage : chef-state.mjs show | ack <id> | resolve <id>' };
  console.log(res.text || (res.ok ? 'ok' : res.why));
  process.exit(res.ok ? 0 : 1);
}
