/**
 * 2026-11-26 — user questions « pourquoi tout était inactif au moment où je t'ai
 * posé la question ? » / « Tu as mis en route une correction pour être
 * réveillé ? ». Safety net behind the callback: a musician idle with an empty
 * queue while the chef's TODO_LIST.md still has an unchecked
 * « EN ATTENTE : <project> — … » line wakes the chef once. Nothing is launched.
 *
 * `stateFile` (this module is its only writer) remembers the lines already
 * signalled. server.js turns the item into scheduleConductorWake().
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import { writeFileAtomic } from './atomic-file.mjs';

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const readState = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch { return {}; } };

/** Unchecked « EN ATTENTE : <project> — … » lines (exact project name). */
export function waitingLines(text, project) {
  const re = new RegExp(`^\\s*- \\[ \\] .*EN ATTENTE\\s*:\\s*${escapeRe(project)}\\s+—`);
  return String(text || '').split(/\r?\n/).filter(l => re.test(l)).map(l => l.trim());
}

/** The wake item for scheduleConductorWake, or null (busy, queued, nothing new). */
export function idleWaitingWake({ project, conductor = 'chef', todoFile, stateFile, busy, queueLength, now = Date.now() }) {
  if (!project || project === conductor || busy || queueLength > 0 || !todoFile) return null;
  const lines = waitingLines(readText(todoFile), project);
  if (!lines.length) return null;
  const state = readState(stateFile);
  const seen = new Set(state[project] || []);
  const hashes = lines.map(hash);
  if (hashes.every(h => seen.has(h))) return null;
  writeFileAtomic(stateFile, JSON.stringify({ ...state, [project]: hashes }, null, 2));
  const report = [
    `${project} est libre (aucun tour en cours, file vide) alors que ta TODO a ${lines.length} ligne(s) en attente pour ce projet :`,
    ...lines.map(l => l.slice(0, 300)),
    'Rien n’a été relancé automatiquement.',
  ].join('\n');
  return {
    key: `idle-waiting:${project}:${hash(hashes.join())}`,
    source: project,
    outcome: 'idle',
    summary: `libre, ${lines.length} tâche(s) en attente chez le chef`,
    report,
    wakeGen: 0,
    ts: now,
  };
}
