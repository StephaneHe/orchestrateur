// ============================================================================
// scripts/chef-state.mjs — restoration block of the main chef's fresh session
// ============================================================================
//
// User request (2026-12-03): « Ce qui m'intéresse c'est de ne rien perdre quand on
// compresse ». The chef restarts from an empty session often; its first turn must
// receive what the code can see (open questions to the user, pending promises,
// executions and queues per project) followed by the manual ETAT_COURANT.md of the
// conductor's folder, byte for byte. Read-only: no registry is written here.
//
// The block goes to the model only (never into the thread's `user_prompt` text).
// Test: scripts/_test_chef_state.mjs.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { tailLines } from './fleet-status-core.mjs';
import { queueLengthOf } from './queue-hold.mjs';
import { collectActivity } from './live-activity.mjs';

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

/** Turns of other projects opened with a callback to the conductor and not finished. */
export function pendingPromises(logsDir, conductor, projects) {
  const found = [];
  for (const name of projects) {
    if (name === conductor) continue;
    const evs = parse(tailLines(path.join(logsDir, `${name}.jsonl`)).lines);
    const opened = lastIndexOfType(evs, 'user_prompt');
    if (opened < 0 || evs[opened].callback !== conductor) continue;
    if (evs.slice(opened + 1).some(e => e.type === 'result')) continue;
    found.push({ project: name, label: String(evs[opened].text || '').replace(/\s+/g, ' ').trim() });
  }
  return found;
}

function readManual(dir) {
  try { return fs.readFileSync(path.join(dir, MANUAL_FILE), 'utf8'); } catch { return null; }
}

/** The whole restoration block (string) for a fresh session of the conductor. */
export function buildRestoration({ root, config, conductor, reason, questions: given = null }) {
  const logsDir = path.join(root, 'logs');
  const names = (config.projects || []).map(p => p.name).filter(Boolean);
  const questions = given ?? openQuestions(logsDir, conductor);
  const promises = pendingPromises(logsDir, conductor, names);
  let items = [];
  try { items = collectActivity(root, { config }).items.filter(i => i.project !== conductor); } catch { /* collector unavailable: said below */ }
  const queues = names.map(n => [n, queueLengthOf(n, logsDir)]).filter(([, n]) => n > 0);
  const conductorProject = (config.projects || []).find(p => p.name === conductor);
  const manual = conductorProject?.path ? readManual(conductorProject.path) : null;

  const parts = [`${RESTORE_MARK} — RESTAURATION, ${reason}]`, 'Session neuve : voici ce que le code voit, puis ton fichier manuel.', ''];
  parts.push('## Questions ouvertes à l\'utilisateur (état automatique)');
  parts.push(...(questions.length ? questions.map(q => `- ${q}`) : ['- aucune']), '');
  parts.push('## Promesses en attente (état automatique)');
  parts.push(...(promises.length ? promises.map(p => `- ${p.project} : ${p.label}`) : ['- aucune']), '');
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
