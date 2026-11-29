/**
 * 0.205.0 — user decision (2026-11-24) « oui »: a lane task that ends WITHOUT
 * integration wakes the chef with its cause, exactly like an ordinary turn the
 * chef awaited. Two batches of work had vanished silently: one failed its
 * release check (recorded in unintegrated.json, a card only), the other was cut
 * by a server restart. A lane turn's result lives in the lane's own log, which
 * the server pump does not read: the `lane_task` marker of the musician's main
 * log is the only end signal it sees — this module reads it.
 *
 * Pure: no I/O. server.js turns the item into scheduleConductorWake().
 */

import { codeFor, codeHead } from './failure-codes.mjs';

const CAUSES = Object.freeze({
  'release-check': 'contrôle de release en échec',
  'release-commit': 'commit de version refusé',
  conflict: "conflit d'intégration",
  'main-dirty': 'copie principale modifiée sur les fichiers de la tâche',
  'integration-branch-changed': "la copie principale a changé de branche",
  'integrate-lock': "intégration d'une autre tâche toujours en cours",
  retries: "branche d'intégration en mouvement constant",
  'turn-error': 'tour en échec',
  'lane-version-edited': 'version ou CHANGELOG modifiés directement',
  'lane-fragment-invalid': 'fragment changelog.d invalide',
});

/**
 * Why this lane marker is an end without integration, or null.
 * - `paused`: the integration stopped (release check, conflict, failed turn…);
 * - `interrupted`: the turn was cut (process gone, restart, killed);
 * - `nothing` after a failed turn: nothing to integrate, the turn failed.
 */
export function laneEndWithoutIntegration(ev) {
  if (!ev || ev.type !== 'system' || ev.subtype !== 'lane_task' || !(Number(ev.lane) >= 1)) return null;
  if (ev.state === 'paused') {
    const label = CAUSES[ev.reason] || (ev.reason ? String(ev.reason) : 'intégration en pause');
    return { kind: 'paused', label, why: ev.why || null };
  }
  // A deliberate stop (kill-stalled --lane, by the chef or the user) is not a silent loss.
  if (ev.state === 'interrupted' && !ev.stopped_by) {
    return { kind: 'interrupted', label: 'tour coupé ou interrompu (processus disparu, redémarrage ou arrêt)', why: ev.cause || ev.text || null };
  }
  if (ev.outcome === 'nothing' && ev.turnEnd === 'error') {
    return { kind: 'failed', label: 'tour en échec, aucune modification à intégrer', why: ev.why || null };
  }
  return null;
}

const oneLine = (s, max) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, max);
// A value pasted inside a double-quoted shell argument: no quote can close it.
const safeArg = (s) => oneLine(s, 400).replace(/["`$\\]/g, "'");

/** The command the chef runs to take the work up again (argv-safe text). */
export function resumeCommand({ root, project, task, branch, integration, cause, conductor = 'chef' }) {
  const dispatch = `${String(root || '.').replace(/\\/g, '/')}/scripts/dispatch.mjs`;
  const into = integration || "la branche d'intégration";
  const ask = branch
    ? `Reprends la tâche ${task} : son travail est sur la branche ${branch}, PAS sur ${into} (cause : ${cause}). Fusionne cette branche dans ta copie, corrige la cause, puis livre.`
    : `Relance la tâche ${task} (cause : ${cause}) ; sa demande d'origine est dans ton journal de couloir.`;
  return `node "${dispatch}" ${project} "${safeArg(ask)}" --source ${conductor} --callback ${conductor}`;
}

/**
 * A turn of the main copy (lane 0) that died without a `result`: server.js
 * closes its log with a synthetic `error_interrupted` result (healOrphanedLogs
 * at boot, closeDeadMainTurn of orphan-turn.mjs periodically while the server
 * runs), which the pump deliberately ignores. This turns it into a ✕ wake of the
 * chef with the cause and the resume command. The key is `ev.at` (the event's own
 * timestamp); `turn` is only the fallback for older logs without it.
 */
export function mainTurnLostWakeItem(ev, { project, root, conductor = 'chef', turn = '', now = Date.now() } = {}) {
  if (!ev || ev.type !== 'result' || !ev.synthetic || ev.subtype !== 'error_interrupted' || !project) return null;
  const cause = 'tour interrompu (serveur redémarré ou processus perdu) avant son résultat';
  const ask = `Reprends ta dernière tâche : ton tour a été interrompu (${cause}). Vérifie l'état de ta copie (git status) puis termine le travail.`;
  const dispatch = `${String(root || '.').replace(/\\/g, '/')}/scripts/dispatch.mjs`;
  const lines = [
    `Le tour de ${project} (copie principale) s'est terminé SANS résultat : ${cause}. Le travail en cours n'a pas été rendu.`,
    `Reprise : node "${dispatch}" ${project} "${safeArg(ask)}" --source ${conductor} --callback ${conductor}`,
  ];
  return {
    key: `main-lost:${project}:${ev.at || turn}`,
    source: project,
    outcome: 'failed',
    summary: `tour interrompu — ${cause}`,
    report: lines.join('\n'),
    wakeGen: 0,
    ts: now,
  };
}

/**
 * The wake item for scheduleConductorWake, or null when the marker is not an
 * end without integration. `key` is stable per task and end, so a replayed
 * marker (restart, cursor) never wakes twice.
 */
export function laneEndWakeItem(ev, { project, root, conductor = 'chef', now = Date.now() } = {}) {
  const end = laneEndWithoutIntegration(ev);
  if (!end || !project) return null;
  const task = ev.task || '?';
  // A failed turn without changes left nothing on its branch: relaunch, nothing to merge.
  const branch = end.kind === 'failed' ? null : (ev.branch || null);
  const title = oneLine(ev.title, 140);
  const integration = ev.integration || null;
  const code = codeFor('lane', ev.reason);
  const lines = [
    ...(code ? [codeHead(code)] : []),
    `Tâche du couloir ${ev.lane}${title ? ` « ${title} »` : ''} terminée SANS intégration : ce travail n'est PAS sur ${integration || "la branche d'intégration"}, donc ni livré ni en prod.`,
    `Cause : ${end.label}${end.why ? ` — ${oneLine(end.why, 600)}` : ''}.`,
    branch ? `Travail conservé sur la branche ${branch}${ev.diff ? ` ; différences : ${ev.diff}` : ''}. Rien n'a été écrasé ni poussé.` : 'Aucune modification à conserver.',
    `Reprise : ${resumeCommand({ root, project, task, branch, integration, cause: end.label, conductor })}`,
    `Branches non intégrées : node scripts/lanes.mjs status ${project}`,
  ];
  const wakeGen = Number(ev.wakeGen);
  return {
    key: `lane-end:${project}:${task}:${end.kind}:${ev.reason || ''}`,
    source: project,
    outcome: 'failed',
    summary: `couloir ${ev.lane} : NON INTÉGRÉE — ${end.label}`,
    report: lines.join('\n'),
    laneEnd: { lane: Number(ev.lane), task, branch, kind: end.kind, reason: ev.reason || null, diff: ev.diff || null },
    wakeGen: Number.isFinite(wakeGen) && wakeGen > 0 ? wakeGen : 0,
    ts: now,
  };
}
