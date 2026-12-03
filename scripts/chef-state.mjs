// ============================================================================
// scripts/chef-state.mjs — restoration block of the main chef's fresh session
// ============================================================================
//
// User request (2026-12-03): « Ce qui m'intéresse c'est de ne rien perdre quand on
// compresse ». The chef restarts from an empty session often; its first turn must
// receive what the code can see (open questions to the user, pending promises,
// executions and queues per project) followed by the manual ETAT_COURANT.md of the
// conductor's folder, byte for byte. No registry of another module is written here; the only file written
// besides the delivery marker is logs/<conductor>.promises-resolved.json (explicit
// resolutions of promises, see resolvePromise).
//
// The block goes to the model only (never into the thread's `user_prompt` text).
// Tests: scripts/_test_chef_state.mjs, _test_chef_state_answers.mjs,
// _test_chef_state_promises.mjs.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { tailLines } from './fleet-status-core.mjs';
import { queueLengthOf } from './queue-hold.mjs';
import { collectActivity, readDeclaredServices } from './live-activity.mjs';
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
 * close nothing; a classifier failure closes nothing either.
 */
export async function openQuestionsAfterAnswers({ root, logsDir, conductor, oneShot = null }) {
  const evs = parse(tailLines(path.join(logsDir, `${conductor}.jsonl`)).lines);
  let open = [];
  for (const [i, e] of evs.entries()) {
    if (e.type === 'result') {
      const q = TurnCore.questionOf(e.result);
      if (q) open = [...open, { id: `q${i}`, text: q }];
    } else if (e.type === 'user_prompt' && open.length && isUserMessage(e)) {
      const { answeredQuestions } = await import('./pipeline-classify.mjs');
      const r = await answeredQuestions({ root, questions: open, message: e.text, oneShot });
      if (r.ok) open = open.filter(q => !r.ids.includes(q.id));
    }
  }
  return open.map(q => q.text);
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
  const out = [];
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
  if (!collectPromises({ root, logsDir, conductor, config }).some(p => p.id === id)) return { ok: false, why: `promesse inconnue : ${id}` };
  const next = { ...readResolved(logsDir, conductor), [id]: { by, at: new Date().toISOString() } };
  writeFileAtomic(resolvedPath(logsDir, conductor), JSON.stringify(next, null, 2));
  return { ok: true };
}

/**
 * The chef's promises still owed: running executions, and finished ones whose result no reply of
 * the chef communicated yet (decided by the classifier model, never a keyword rule) and that no
 * explicit resolution closed. A classifier that fails closes nothing.
 */
export async function openPromises({ root, logsDir, conductor, config, oneShot = null }) {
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
  return r.ok ? owed.filter(p => !r.ids.includes(p.id)) : owed;
}

function readManual(dir) {
  try { return fs.readFileSync(path.join(dir, MANUAL_FILE), 'utf8'); } catch { return null; }
}

/** The whole restoration block (string) for a fresh session of the conductor. */
export function buildRestoration({ root, config, conductor, reason, questions: given = null, promises: givenPromises = null }) {
  const logsDir = path.join(root, 'logs');
  const names = (config.projects || []).map(p => p.name).filter(Boolean);
  const questions = given ?? openQuestions(logsDir, conductor);
  const promises = givenPromises ?? collectPromises({ root, logsDir, conductor, config });
  let items = [];
  try { items = collectActivity(root, { config }).items.filter(i => i.project !== conductor); } catch { /* collector unavailable: said below */ }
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
