// ============================================================================
// scripts/turn-survival.mjs — turns survive a server restart (0.199.0)
// ============================================================================
//
// User request (2026-11-23): « il faut une manière plus souple de relancer le
// serveur orchestrateur. Devoir attendre que tous les musiciens soient à
// l'arrêt est une contrainte trop grosse. Il faut que toute file lancée puisse
// continuer même en cas d'arrêt du serveur orchestrateur, et que lorsque le
// serveur redémarre, les fils sont récupérés. »
//
// Why turns died: (1) server.js spawned dispatch.mjs NOT detached, and libuv
// puts every non-detached child of a node process in a job object that kills
// it when node exits — whatever stopped the server, its turns died; (2)
// restart-orchestrateur.mjs used `taskkill /T`, which walks the parent-pid
// tree and kills every turn anyway. Why their end was lost: the server read
// each log from its END at boot, so a result written while it was down was
// absorbed silently — no card to the chef, no wake, no queue drain, no relay.
//
// This module holds the pure rules and the small files:
//   - the pump cursor `logs/pump-cursor.json` (offset of the last line the
//     server PROCESSED in each musician's log) and where the pump restarts;
//   - the stop plan of a restart: the server processes and their helpers die,
//     a turn (dispatch.mjs and everything under it) never does;
//   - a chef ticket whose turn ended while the server was down is closed, not
//     launched again.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.mjs';
import { isPhantomResult } from './fleet-status-core.mjs';

export const CURSOR_FILE = 'pump-cursor.json';
// Beyond these, the pump starts at the end of the log as before (said in the console).
export const REPLAY_MAX_BYTES = 64 * 1024 * 1024;
export const REPLAY_MAX_AGE_MS = 7 * 24 * 3600_000;

/** Served by /api/version: the running server spawned its turns detached (prod-jump may restart without waiting). */
export const SURVIVAL_CAPABILITY = 'turnsSurviveRestart';

export const cursorPath = (logsDir) => path.join(logsDir, CURSOR_FILE);

/** → { savedAt, projects: { name: offset } } or null (absent / unreadable). */
export function readPumpCursor(logsDir) {
  try {
    const v = JSON.parse(fs.readFileSync(cursorPath(logsDir), 'utf8'));
    if (!v || typeof v.projects !== 'object' || !v.projects) return null;
    return { savedAt: typeof v.savedAt === 'string' ? v.savedAt : null, projects: v.projects };
  } catch { return null; }
}

/**
 * With a `writer` (state-writer.mjs: the server) the snapshot is taken at once and published off
 * the event loop, in submission order, and no offset goes below the one already submitted unless
 * its log is named in `truncated`. Without a writer, written at once as given.
 */
export function writePumpCursor(logsDir, projects, now = Date.now(), { writer = null, truncated = [] } = {}) {
  const file = cursorPath(logsDir);
  const state = (offsets) => ({ version: 1, savedAt: new Date(now).toISOString(), projects: offsets });
  if (!writer) { writeFileAtomic(file, JSON.stringify(state(projects))); return; }
  const current = writer.get(file)?.projects ?? {};
  writer.set(file, state(Object.fromEntries(Object.entries(projects).map(
    ([name, offset]) => [name, !truncated.includes(name) && current[name] > offset ? current[name] : offset],
  ))));
}

/**
 * Where a musician's pump starts at boot (pure). size: current log size;
 * saved: the cursor's offset for this log (or undefined); savedAt: ISO date of
 * the cursor file. → { offset, replay: bytes to replay (0 = none), why }.
 */
export function replayStart({ size, saved, savedAt, now = Date.now(), maxBytes = REPLAY_MAX_BYTES, maxAgeMs = REPLAY_MAX_AGE_MS }) {
  if (!Number.isFinite(saved) || saved < 0) return { offset: size, replay: 0, why: 'aucune position enregistrée : lecture depuis la fin (comme avant)' };
  if (saved > size) return { offset: size, replay: 0, why: `journal plus court que la position enregistrée (${saved} > ${size}) : lecture depuis la fin` };
  const age = savedAt ? now - Date.parse(savedAt) : Infinity;
  if (!(age <= maxAgeMs)) return { offset: size, replay: 0, why: `position enregistrée trop ancienne (${Number.isFinite(age) ? Math.round(age / 3600_000) + ' h' : 'date illisible'}) : lecture depuis la fin` };
  const gap = size - saved;
  if (gap > maxBytes) return { offset: size, replay: 0, why: `${gap} octets écrits pendant l'arrêt (> ${maxBytes}) : lecture depuis la fin` };
  return { offset: saved, replay: gap, why: gap ? `${gap} octets écrits pendant l'arrêt du serveur : relus une fois` : 'rien d’écrit pendant l’arrêt' };
}

/** Offset of the last COMPLETE line read by a pump (the partial tail is read again next time). */
export const processedOffset = (offset, partial) => offset - Buffer.byteLength(partial || '', 'utf8');

/** Does this line carry an event whose effects must never be repeated? */
export function effectfulLine(line) {
  return line.includes('"type":"result"') || line.includes('NEEDS_CHEF_INPUT') || line.includes('"ticket"') || line.includes('"subtype":"lane_task"');
}

// ---------------------------------------------------------------------------
// A chef ticket whose turn ended while the server was down
// ---------------------------------------------------------------------------

/** Reads at most the last `maxBytes` of a file as complete lines. */
function tailEvents(file, maxBytes) {
  let fd;
  try {
    const size = fs.statSync(file).size;
    const want = Math.min(size, maxBytes);
    const buf = Buffer.alloc(want);
    fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, want, size - want);
    const lines = buf.toString('utf8').split(/\r?\n/);
    if (want < size) lines.shift();
    return lines.filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

/**
 * The result that ended the turn of `ticketId` in a chef slot's log, or null
 * (turn not found, or not ended). The stamped user_prompt opens the turn; the
 * first real (non-phantom) result after it closes it.
 */
export function ticketResultInLog(logPath, ticketId, { maxBytes = 8 * 1024 * 1024 } = {}) {
  if (!ticketId) return null;
  const evs = tailEvents(logPath, maxBytes);
  let start = -1;
  for (let i = evs.length - 1; i >= 0; i--) if (evs[i].type === 'user_prompt' && evs[i].ticket === ticketId) { start = i; break; }
  if (start < 0) return null;
  for (let i = start + 1; i < evs.length; i++) {
    const e = evs[i];
    if (e.type === 'user_prompt' && !e.source) return null;   // another turn opened: this one never ended in the log
    if (e.type === 'result' && !isPhantomResult(e)) return e;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Stopping a server without stopping its turns
// ---------------------------------------------------------------------------

// The stop plan lives in server-instance.mjs (kept free of imports: tests copy it alone).
export { isTurnProcess, stopPlan } from './server-instance.mjs';
