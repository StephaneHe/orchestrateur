// ============================================================================
// scripts/pending-notices.mjs — end notices waiting for a musician's next turn
// ============================================================================
//
// Defect found by the chef (2026-11-27): the end notice of a background process
// (a detached verification, …) meant for a BUSY musician was queued behind its
// tasks (`--queue-if-busy`), as a turn of its own; such notices were found stale
// in the queue, long after the result had been handled. Now:
//   - musician busy (its main session has a turn) ⇒ the notice waits HERE and the
//     next turn of the main session receives it, at the end of its prompt
//     (dispatch.mjs `takeNotices`), never a queue entry;
//   - musician idle ⇒ the server starts a wake turn (`--pending-notices-only`),
//     which takes the waiting notices; if another turn took them first (already
//     handled), the wake turn ends without running anything.
//
// This module is the ONLY writer of logs/pending-notices/<project>/<id>.json
// (one file per notice: a take claims each file by an atomic rename, so a notice
// added during a take is never lost and never given twice). Never by hand.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.mjs';

const NAME_RE = /^[\w.-]{1,80}$/;
const ID_RE = /^[\w.-]{1,80}$/;
/** At most this many notices are given to one turn (the oldest first). */
export const MAX_PER_TURN = 10;

export const noticesDir = (logsDir, project) => path.join(logsDir, 'pending-notices', project);

/** Records a notice for the next turn of `project`'s main session (idempotent by id). → bool */
export function addNotice(logsDir, project, { id, text, at = new Date().toISOString(), source = null, callback = null } = {}) {
  if (!NAME_RE.test(String(project)) || !ID_RE.test(String(id)) || !String(text || '').trim()) return false;
  const dir = noticesDir(logsDir, project);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  if (fs.existsSync(file)) return true;
  writeFileAtomic(file, JSON.stringify({ id, project, text: String(text), at, source, callback }, null, 2));
  return true;
}

/** Waiting notices, oldest first (read only). */
export function listNotices(logsDir, project) {
  if (!NAME_RE.test(String(project))) return [];
  const dir = noticesDir(logsDir, project);
  let names = [];
  try { names = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return []; }
  const out = [];
  for (const f of names) { try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch { /* being written */ } }
  return out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

/** Projects that have waiting notices. */
export function projectsWithNotices(logsDir) {
  try {
    return fs.readdirSync(path.join(logsDir, 'pending-notices')).filter(p => NAME_RE.test(p) && listNotices(logsDir, p).length);
  } catch { return []; }
}

/** Takes (and removes) the waiting notices of `project`, oldest first, at most `max`. */
export function takeNotices(logsDir, project, { max = MAX_PER_TURN } = {}) {
  const taken = [];
  for (const n of listNotices(logsDir, project).slice(0, max)) {
    const file = path.join(noticesDir(logsDir, project), `${n.id}.json`);
    const claim = `${file}.taken-${process.pid}`;
    try { fs.renameSync(file, claim); } catch { continue; }       // taken by another turn
    try { taken.push(JSON.parse(fs.readFileSync(claim, 'utf8'))); } catch { /* unreadable: dropped */ }
    try { fs.rmSync(claim, { force: true }); } catch { /* removed later */ }
  }
  return taken;
}

/** The block appended to the prompt of the turn that receives them (pure, French: read by the musician). */
export function noticesBlock(notices) {
  if (!notices?.length) return '';
  const parts = notices.map((n, i) => `### Avis ${i + 1}/${notices.length} (${n.at})\n${String(n.text).slice(0, 8000)}`);
  return `\n\n---\nAVIS DE FIN REÇUS PENDANT QUE TU TRAVAILLAIS (processus de fond terminés ; ils ne sont pas mis en file) : ` +
    `prends-les en compte dans ce tour s'ils concernent ta tâche, sinon signale-les dans ton compte rendu.\n\n${parts.join('\n\n')}`;
}
