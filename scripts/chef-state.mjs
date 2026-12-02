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
export function buildRestoration({ root, config, conductor, reason }) {
  const logsDir = path.join(root, 'logs');
  const names = (config.projects || []).map(p => p.name).filter(Boolean);
  const questions = openQuestions(logsDir, conductor);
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
