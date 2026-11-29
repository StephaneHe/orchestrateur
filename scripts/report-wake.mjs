// ============================================================================
// scripts/report-wake.mjs — a musician's report never stays silent (0.219.0)
// ============================================================================
//
// User complaint (2026-11-27), verbatim: « Tu ne me l'as pas dit donc
// j'attendais. Il faut corriger ce problème de communication ». A lane task
// ended its turn at 09:41 with steps for the user to do; the chef was only
// woken at the end of the lane's INTEGRATION (release check, 20–60 min later),
// and the musician's own report went through notify.mjs, which wakes nobody.
//
// Rules held here (pure, no I/O; server.js turns an item into scheduleConductorWake):
//   1. the end of a lane TURN wakes the chef at once with the turn's report,
//      before the integration (`lane_turn_end` marker of the main log, written by
//      dispatch.mjs finishLane through lanes.mjs laneTurnEndMarker); the
//      integration keeps its own, separate end notice;
//   2. a musician's report posted with notify.mjs to the chef wakes it, unless
//      the standard wake of the turn will carry it (a turn awaited by the chef:
//      a lane turn always, a main-copy turn when it asks the user nothing — the
//      main copy does not wake the chef on a question to the user);
//   3. a report that expects something of the user (NEEDS_USER_INPUT, or a line
//      `ACTION_UTILISATEUR: …` — a sentinel, never guessed from the words) is
//      flagged as such to the chef.
// ============================================================================

import '../public/turn-core.js';

/** Sentinel line a musician writes for steps the user must do himself. */
export const USER_ACTION_SENTINEL = 'ACTION_UTILISATEUR:';
const ACTION_RE = /^\s*ACTION_UTILISATEUR:\s*(.*)$/gm;

/**
 * What the report expects of the user, or null: { question, steps }.
 * The question comes from the one shared reader (TurnCore.questionOf).
 */
export function userActionOf(text) {
  const s = String(text || '');
  const question = globalThis.TurnCore.questionOf(s);
  const steps = [...s.matchAll(ACTION_RE)].map(m => m[1].trim()).filter(Boolean);
  return question != null || steps.length ? { question: question ?? null, steps } : null;
}

/** The line put in front of a wake item that expects something of the user. */
export function userActionLabel(action) {
  if (!action) return '';
  const what = [action.question != null ? 'une question' : null, action.steps.length ? `${action.steps.length} étape(s) à faire` : null].filter(Boolean).join(' et ');
  return `⚠ ACTION ATTENDUE DE L'UTILISATEUR (${what}) — dis-le-lui explicitement, il attend ton message`;
}

const wakeGenOf = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * The wake of the chef for the `lane_turn_end` marker of a lane turn awaited by
 * the chef (its --callback), or null. Fires before the integration.
 */
export function laneTurnWakeItem(ev, { project, conductor = 'chef', now = Date.now() } = {}) {
  if (!ev || ev.type !== 'system' || ev.subtype !== 'lane_turn_end' || !project || project === conductor) return null;
  if (!(Number(ev.lane) >= 1) || ev.callback !== conductor || ev.limitHeld) return null;
  const action = userActionOf(ev.report);
  const title = oneLine(ev.title, 140);
  const failed = ev.turnEnd === 'error';
  const lines = [
    `Fin du TOUR de la tâche du couloir ${ev.lane}${title ? ` « ${title} »` : ''}${failed ? ' : en échec' : ''}. Son intégration ${failed ? 'ne suit pas' : `(${ev.integration ? `vers ${ev.integration}, ` : ''}contrôle de release) commence maintenant et fera l'objet de son propre avis`}.`,
    ...(action ? [userActionLabel(action)] : []),
    '',
    String(ev.report || '').trim() || '(tour sans texte final)',
  ];
  return {
    key: `lane-turn:${project}:${ev.task || '?'}:${ev.turnId || ev.timestamp || ''}`,
    source: project,
    outcome: failed ? 'failed' : action?.question != null ? 'question' : 'done',
    summary: `couloir ${ev.lane} : fin du tour${action ? ' — action attendue de l’utilisateur' : ''}`,
    report: lines.join('\n'),
    ...(action ? { userAction: action } : {}),
    ...(typeof ev.turnId === 'string' && /^t-[\w-]{6,64}$/.test(ev.turnId) ? { events: [`turn:${ev.turnId}`] } : {}),
    wakeGen: wakeGenOf(ev.wakeGen),
    ts: now,
  };
}

/**
 * The wake of the chef for a report a musician posted with notify.mjs, or null.
 * `turnCallback` / `lane`: what the sending turn declared (ORCH_TURN_CALLBACK,
 * ORCH_TURN_LANE); absent for a detached process, which is never awaited.
 */
export function notifyWakeItem({ target, text, source, conductor = 'chef', fleet = [], turnCallback = null, lane = null, notifyId = null, events = [], mergeOnly = [], now = Date.now() } = {}) {
  if (target !== conductor || !source || source === conductor || !fleet.includes(source)) return null;
  const action = userActionOf(text);
  const awaited = turnCallback === conductor;
  // The standard wake of the turn carries the report: a lane turn always, a main-copy turn unless it asks the user.
  if (awaited && (Number(lane) >= 1 || !action)) return null;
  return {
    key: `notify:${source}:${notifyId || now}`,
    source,
    outcome: action?.question != null ? 'question' : 'done',
    summary: `compte rendu de ${source}${action ? ' — action attendue de l’utilisateur' : ''}`,
    report: [...(action ? [userActionLabel(action)] : []), String(text || '').trim()].join('\n'),
    ...(action ? { userAction: action } : {}),
    // 2026-11-28 (chef-wake-triage.mjs): the sending turn / verification — merged with the other notices of that event.
    ...(Array.isArray(events) && events.length ? { events: [...events] } : {}),
    ...(Array.isArray(mergeOnly) && mergeOnly.length ? { mergeOnly: [...mergeOnly] } : {}),
    ts: now,
  };
}
