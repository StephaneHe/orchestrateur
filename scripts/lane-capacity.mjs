// ============================================================================
// scripts/lane-capacity.mjs — may a queued task of a musician start NOW? (0.178.0)
// ============================================================================
//
// User request (2026-11-13), verbatim: « Il faudrait que fable 5.2 se penche sur
// la mise en parallele des process au sein d'un meme musicien, s'il peut
// l'ameliorer ».
//
// Before 0.178.0 the server knew one thing about a musician: « is the process
// of its main checkout alive? ». Its queue was drained on the main checkout's
// result only, one entry at a time, and never while that process lived. With
// lanes (0.101.0) that left free lanes unused: a task queued while both lanes
// were busy waited for the MAIN checkout to finish even when the worktree lane
// had been free for an hour, and the end of a worktree lane's task drained
// nothing at all.
//
// This module answers the question on facts only (lock files, task files,
// run.json): which lanes are free, and whether the head of the queue may take
// one. The real decision stays in dispatch.mjs (lane-rules.mjs `decide`): a
// drained task that finds no lane after all goes back to the head of the queue
// (queue-requeue.mjs, 0.144.0). Read-only, no git command, no model.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { laneFiles, lockHolder, maxParallelFor, reservedLanes, exclusiveLockFile, readTask } from './lanes.mjs';

/**
 * Lanes of a musician as the lock files show them.
 * `lane0Busy` lets the caller add what it knows about the main checkout (a
 * process that outlived its result still holds the queue, 0.78.1).
 * → { laned, max, free: [k], busy: [k], reserved: [k], alone }
 */
export function laneCapacity({ logsDir, config, project, conductor = config?.conductor || 'chef', lane0Busy = false }) {
  const max = project && project.name !== conductor ? maxParallelFor(config, project) : 1;
  // A project without a repository never leaves its main checkout (rule no-git).
  const laned = max > 1 && !!project?.path && fs.existsSync(path.join(project.path, '.git'));
  if (!laned) return { laned: false, max: 1, free: [], busy: [], reserved: [], alone: false };
  const reserved = reservedLanes(logsDir, project.name, max).filter(k => k < max);
  const busy = [], free = [];
  for (let k = 0; k < max; k++) {
    const held = !!lockHolder(laneFiles(logsDir, project.name, k).lock, -1) || (k === 0 && lane0Busy);
    (held ? busy : free).push(k);
  }
  return { laned: true, max, free, busy, reserved, alone: !!lockHolder(exclusiveLockFile(logsDir, project.name), -1) };
}

/** Lane a paused pipeline run works in (0 = main checkout), or null when unknown. */
export function runLane(logsDir, run) {
  if (typeof run !== 'string' || !/^p-\d{8}T\d{6}-[a-z0-9]{4,8}$/.test(run)) return null;
  try { return Number(JSON.parse(fs.readFileSync(path.join(logsDir, 'runs', run, 'run.json'), 'utf8')).lane?.k) || 0; } catch { return null; }
}

/**
 * May this queue entry start now? Pure: `cap` from laneCapacity, `ctx` says
 * what the caller knows about the entry.
 *   ctx.pipelineBound  the entry will run as a pipeline run (project in service,
 *                      not « hors pipeline »)
 *   ctx.pipelineLanes  pipeline runs of this project work in lanes (P9 switch)
 *   ctx.runLane        lane of the run the entry resumes (`pipelineResume`)
 *   ctx.pending        launches made a moment ago whose lane lock is not
 *                      visible yet (each one counts as a lane taken)
 * → { ok, lanes: [k], why }
 */
export function headRoom(entry, cap, ctx = {}) {
  const no = (why) => ({ ok: false, lanes: [], why });
  if (!cap?.laned) return no('musicien sans couloirs');
  if (cap.alone) return no('une tâche qui doit tourner seule est en cours');
  const isFree = (k) => cap.free.includes(k);
  const pending = Math.max(0, Number(ctx.pending) || 0);
  const pick = (lanes, why) => {
    const open = lanes.filter(isFree);
    return open.length > pending ? { ok: true, lanes: open, why } : no(open.length ? 'couloir libre déjà promis à une tâche lancée à l’instant' : why);
  };
  const e = entry || {};
  // A task that must run alone waits for every lane.
  if (e.exclusive && ['machine-state', 'migration'].includes(e.exclusive.rule)) {
    return cap.busy.length || pending ? no('tâche à lancer seule : elle attend la fin de tous les couloirs') : { ok: true, lanes: [0], why: 'tous les couloirs sont libres' };
  }
  // Affinity: the answer goes to the lane that holds its task.
  if (Number.isInteger(e.lane)) return pick([e.lane], `le couloir ${e.lane} est occupé`);
  if (e.pipelineResume) {
    const k = ctx.runLane;
    return k == null ? pick([0], 'la copie principale est occupée') : pick([k], `le couloir ${k} de l’exécution est occupé`);
  }
  // The same task continues in the main checkout unless ONE lane waits for an answer.
  if (e.sameTask || e.resumeSession) return pick(cap.reserved.length === 1 ? [cap.reserved[0]] : [0], 'le couloir de cette tâche est occupé');
  const open = [...Array(cap.max).keys()].filter(k => !cap.reserved.includes(k));
  if (ctx.pipelineBound && !ctx.pipelineLanes) return pick([0], 'la copie principale est occupée (pipelines hors couloirs pour ce projet)');
  // Second model outside a pipeline: both branches start from the main checkout (rule dual-mode).
  if (e.secondModel && !ctx.pipelineBound) return pick([0], 'la copie principale est occupée (mode double)');
  return pick(open, cap.reserved.length ? 'les couloirs libres attendent une réponse' : 'tous les couloirs sont occupés');
}

/** Short text for the logs: « 1/2 libre (couloir 1) ». */
export function capacityText(cap) {
  if (!cap?.laned) return 'sans couloirs';
  return `${cap.free.length}/${cap.max} libre${cap.free.length ? ` (couloir${cap.free.length > 1 ? 's' : ''} ${cap.free.join(', ')})` : ''}${cap.reserved.length ? `, ${cap.reserved.length} en attente de réponse` : ''}`;
}

/**
 * True when a line of the musician's log marks the END of a lane task: its end marker, or
 * (2026-11-27) its interruption (reap, recover, manual release), which frees the lane too.
 */
export function isLaneEnd(ev) {
  return !!ev && ev.type === 'system' && ev.subtype === 'lane_task' && Number(ev.lane) >= 1
    && (typeof ev.turnEnd === 'string' || ev.state === 'interrupted');
}

/**
 * May this entry start before heads that wait (a busy lane, a hold)? Only an entry
 * that imposes nothing: no lane, not the same task or session, no run to resume, not
 * held, not exclusive, not dual (those keep their place). Pure.
 */
export function canOvertake(entry) {
  const e = entry || {};
  return !Number.isInteger(e.lane) && !e.sameTask && !e.resumeSession && !e.pipelineResume && !e.heldBy && !e.exclusive && !e.secondModel;
}

/**
 * 2026-11-27 (chef): lane 1 freed, the head waited for the busy lane 0 (`--lane 0`), and
 * q-1795783626432-79ca, without an imposed lane, did not start: the drain only looked at
 * the head. → index of the entry to start now: 0 when the head can, else the first entry
 * that may overtake and has room, else -1. `headBlocked`: the head is held (not a lane
 * matter). `roomOf(entry)` → {ok} | null (null: no lanes, nothing overtakes). Pure.
 */
export function nextRunnable(queue, roomOf, { headBlocked = false } = {}) {
  if (!queue?.length) return -1;
  const head = roomOf(queue[0]);
  if (!head) return headBlocked ? -1 : 0;
  if (head.ok && !headBlocked) return 0;
  for (let i = 1; i < queue.length; i++) {
    if (!canOvertake(queue[i])) continue;
    const r = roomOf(queue[i]);
    if (r?.ok) return i;
  }
  return -1;
}

export { readTask };
