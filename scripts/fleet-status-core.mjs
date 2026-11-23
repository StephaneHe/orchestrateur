// ============================================================================
// scripts/fleet-status-core.mjs — shared fleet state/stall/silence logic.
// ============================================================================
//
// SINGLE SOURCE OF TRUTH for "what is each musician doing right now?". Both the
// CLI supervisor (scripts/fleet-status.mjs) and the server's live desk view
// (/api/pupitre in server.js) import from here, so the two never diverge.
//
// A musician is any project with a logs/<name>.jsonl stream — the conductor
// (chef) included; it is treated exactly like the others.
//
// "Stalled" = state is live/think AND no non-partial event for >= STALL_SILENCE_MS
// AND no terminal `result` written. (A dead PID while still in-flight is an
// additional, stronger stall signal, surfaced separately as pidAlive === false.)
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../public/turn-core.js';
import { queueLengthOf, queueHoldOf } from './queue-hold.mjs';   // pose globalThis.TurnCore

const TurnCore = globalThis.TurnCore;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DEFAULT_LOGS = path.join(ROOT, 'logs');

export const STALL_SILENCE_MS = 60_000;   // live/think without progress → suspect
const TAIL_BYTES = 256 * 1024;            // only scan the last 256 KB

/**
 * « Result fantôme » : un `result` à 0 tour et 0 ms d'API n'est PAS une fin de
 * tour. Le CLI claude en émet un au `--resume` quand la session précédente a
 * laissé une notification de tâche d'arrière-plan tuée (`system/
 * task_notification` status "stopped") : il « rejoue » cette notification en
 * mini-tour vide, AU MILIEU du nouveau tour — après son user_prompt et son
 * system/init — puis traite le vrai prompt. Même session_id, même coût cumulé
 * que le result précédent, `stop_reason: null`.
 *
 * Le prendre pour une fin de tour réveillait le chef avec l'ancien texte,
 * consommait l'attente `--callback` du vrai tour (dont la fin ne réveillait
 * donc plus personne), vidait la file en plein tour et fermait le ticket de
 * chef en cours (25/09/2026, TranslateOverlay et vuBox ; 181 dans chef.jsonl).
 *
 * Les result synthétiques écrits par dispatch.mjs / le serveur portent
 * `num_turns: 1` ou `synthetic: true` : ils ne tombent jamais ici. On exige les
 * DEUX champs à 0 exactement, pour qu'un result sans ces champs reste un vrai.
 */
export function isPhantomResult(ev) {
  return ev?.type === 'result' && !ev.synthetic &&
    ev.num_turns === 0 && ev.duration_api_ms === 0;
}

/**
 * Does the end of an awaited turn wake the chef, and how (server pump)?
 * `expected` is the `callback` of the turn's opening user_prompt. A turn ending
 * on a question to the USER does not wake it (the question bubble already
 * reaches its thread), EXCEPT a pipeline run in pause (2026-10-22: the chef
 * launched the run and must see each pause, « ⇄ attend ta décision »).
 * Returns null, or {outcome, awaitingChef, pipelinePause?}.
 */
export function awaitedWake({ expected, conductor, name, newState, awaitingChef = false, ev = null }) {
  if (!expected || expected !== conductor || name === conductor) return null;
  // A run held on a usage limit (2026-11-22) asks nothing and resumes by itself:
  // no wake now, the relaunched run (same callback) reports after the reset.
  if (ev?.type === 'result' && ev.limit_hold) return null;
  if (newState === 'error') return { outcome: 'failed', awaitingChef: false };
  if (newState === 'unread') return { outcome: awaitingChef ? 'ask_chef' : 'done', awaitingChef: !!awaitingChef, ...(ev?.pipeline_paused ? { pipelinePause: true } : {}) };
  if (newState === 'input' && ev?.type === 'result' && ev.pipeline_paused) return { outcome: 'ask_chef', awaitingChef: true, pipelinePause: true };
  return null;
}

/**
 * Acquittement d'une question (0.25.0). Écrit par POST /api/question/:p/resolve
 * dans le log DU MUSICIEN, juste après le result qui a posé la question.
 * Pourquoi un événement de log plutôt qu'un sidecar : tous les réducteurs lisent
 * déjà ce log dans l'ordre, donc « ignoré si un nouveau tour a démarré depuis »
 * est gratuit (un user_prompt/init postérieur reprend la main), l'acquittement
 * survit au redémarrage, part au dashboard par le SSE existant et reste visible
 * dans le journal du panneau — sans rapprocher des horodatages que les
 * événements du CLI ne portent pas.
 * Règle unique pour tous les réducteurs : il ne fait passer que `input` → `idle`.
 */
export function isQuestionResolved(ev) {
  return ev?.type === 'notification' && ev.subtype === 'question_resolved';
}

// 0.31.0 — « vu » (acquittement d'un échec / arrêt) et arrêt par le chef. Les
// définitions vivent dans public/turn-core.js, partagé avec le navigateur.
export const isAcknowledged  = TurnCore.isAcknowledged;
export const isConductorStop = TurnCore.isConductorStop;
export const stopInfo        = TurnCore.stopInfo;
export const createJournal   = TurnCore.createJournal;

/** Read the last TAIL_BYTES of a file and split into full JSON lines (dropping
 *  a partial head line that may be cut mid-object). */
export function tailLines(filePath) {
  let st; try { st = fs.statSync(filePath); } catch { return { lines: [], mtimeMs: 0, size: 0 }; }
  const size = st.size;
  const fd = fs.openSync(filePath, 'r');
  const want = Math.min(TAIL_BYTES, size);
  const buf = Buffer.alloc(want);
  try { fs.readSync(fd, buf, 0, want, size - want); } finally { fs.closeSync(fd); }
  // Filter NUL bytes that crashed writes can leave behind on Windows.
  const text = buf.toString('utf8').replace(/\u0000+/g, '');
  const raw = text.split('\n');
  // Only a window that STARTS mid-file can begin with a partial line: a log that
  // fits entirely keeps its first event (before 0.29.0 it was always dropped).
  if (want < size && raw.length > 1) raw.shift();
  return { lines: raw.filter(Boolean), mtimeMs: st.mtimeMs, size };
}

/** Battement de dispatch.mjs (0.47.2) : « j'attends le fournisseur ». */
export function isHeartbeat(ev) { return ev?.type === 'system' && ev.subtype === 'heartbeat'; }

export function lastMeaningful(lines) {
  // Walk backwards for the most recent non-partial, parseable event.
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const ev = JSON.parse(lines[i]);
      if (!ev || typeof ev !== 'object') continue;
      if (ev.type === 'stream_event') continue; // partials are not "progress"
      if (isHeartbeat(ev)) continue;            // un signe de vie n'est pas un progrès
      if (isPhantomResult(ev)) continue;        // not a turn end (see above)
      return ev;
    } catch { /* skip corrupt */ }
  }
  return null;
}

/** Dernier battement postérieur au dernier vrai événement, ou null. */
export function lastHeartbeat(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    let ev; try { ev = JSON.parse(lines[i]); } catch { continue; }
    if (!ev || typeof ev !== 'object' || ev.type === 'stream_event') continue;
    if (isHeartbeat(ev)) return ev;
    return null;
  }
  return null;
}

// Un fournisseur sans flux (codex, passerelle) peut se taire plusieurs minutes
// par appel : tant que ses battements arrivent, ce n'est pas un stall… jusqu'à
// ce plafond, au-delà duquel une attente devient anormale.
export const PROVIDER_WAIT_MAX_MS = 20 * 60_000;

export function lastAny(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const ev = JSON.parse(lines[i]);
      if (ev && typeof ev === 'object') return ev;
    } catch { /* skip */ }
  }
  return null;
}

/** Mirror of public/app.js Musician.transition for the bits we need here:
 *  is a turn running, when did it start, and what model/provider is in use? */
export function deriveState(lines) {
  let state = 'idle';
  let lastAssistantText = '';
  let turnStartTs = null;     // ts of the in-flight turn's opening event, else null
  // 0.134.0: last turn opening seen, finished or not — a question asked before
  // it is no longer awaited (TurnCore.questionOpen).
  let lastTurnStartAt = null;
  let model = null;
  let provider = null;
  // Finished, but blocked on a CHEF decision (NEEDS_CHEF_INPUT). The state stays
  // `unread` — the vocabulary is locked — so this additive flag is what lets a
  // card say "attend le chef" instead of the misleading "terminé".
  let awaitingChef = false;
  // Dernier acquittement de question vu dans la fenêtre (null sinon).
  let resolution = null;
  // 0.31.0 : arrêt par le chef du dernier tour (null sinon) et dernier « vu ».
  let stopped = null;
  let acknowledged = null;
  // 0.45.0 : demandes d'autorisation sans décision du tour en cours. Le tour est
  // en PAUSE volontaire (il attend l'utilisateur) : ni bloqué, ni au repos.
  const permPending = new Map();
  // 0.47.2 : le dernier tour est-il un essai (dispatch.mjs --test) ?
  let testRun = null;

  for (const ln of lines) {
    let ev; try { ev = JSON.parse(ln); } catch { continue; }
    if (isPhantomResult(ev)) continue;   // mini-tour rejoué par le CLI, pas une fin de tour
    if (ev?.type === 'user_prompt' && !ev.source) testRun = TurnCore.testInfo(ev);
    if (ev?.type === 'system' && ev.subtype === 'permission_request' && ev.permission?.id) {
      permPending.set(ev.permission.id, { id: ev.permission.id, tool: ev.permission.tool, preview: ev.permission.preview || '',
        toolUseId: ev.permission.toolUseId || null, deadline: ev.permission.deadline || null, risk: ev.permission.risk || null });
      continue;
    }
    if (ev?.type === 'notification' && ev.subtype === 'permission_decision') {
      if (ev.permission?.id) permPending.delete(ev.permission.id);
      continue;
    }
    if (ev?.type === 'user' && permPending.size) {
      for (const b of ev.message?.content || []) {
        if (b?.type !== 'tool_result') continue;
        for (const [id, p] of permPending) if (p.toolUseId && p.toolUseId === b.tool_use_id) permPending.delete(id);
      }
    }
    if (ev?.type === 'result' || (ev?.type === 'user_prompt' && !ev.source)) permPending.clear();
    if (isQuestionResolved(ev)) {
      if (state === 'input') { state = 'idle'; resolution = { ts: ev.timestamp || null, note: ev.note || '', question: ev.question || '' }; }
      continue;
    }
    if (isAcknowledged(ev)) {
      if (state === 'error' || state === 'unread') {
        state = 'idle'; awaitingChef = false;
        acknowledged = { ts: ev.timestamp || null, by: ev.by || '', note: ev.note || '' };
      }
      continue;
    }
    // Tout result qui suit un arrêt du chef, avant le tour suivant, est ignoré.
    if (ev?.type === 'result' && stopped && !isConductorStop(ev)) continue;
    const t = ev?.type;

    // Track model/provider as they appear (init, assistant, result all carry them).
    const evModel = ev?.model || ev?.message?.model;
    if (typeof evModel === 'string' && evModel) model = evModel;
    const evProvider = ev?.provider || ev?.message?.provider;
    if (typeof evProvider === 'string' && evProvider) provider = evProvider;

    // Sourced user_prompt (callback / @shortcut / notify) is not a turn start;
    // only a source-less prompt or a system/init is (a --source dispatch emits
    // init too, so real turns are still covered).
    if (TurnCore.isTurnStart(ev)) {
      if (ev.timestamp) lastTurnStartAt = Date.parse(ev.timestamp) || lastTurnStartAt;
      if (state !== 'live' && state !== 'think') {
        state = TurnCore.stateAtTurnStart(state);
        turnStartTs = ev.timestamp ? Date.parse(ev.timestamp) : Date.now();
      }
      // A result without assistant text (pipeline run) must not re-read the
      // previous turn's NEEDS_USER_INPUT.
      lastAssistantText = '';
      awaitingChef = false;   // a new turn clears the pending chef decision
      stopped = null;
    } else if (t === 'assistant') {
      const blocks = ev.message?.content || [];
      let hasTool = false, hasThink = false, gotText = null;
      for (const b of blocks) {
        if (b?.type === 'text')     gotText = b.text || '';
        if (b?.type === 'thinking') hasThink = true;
        if (b?.type === 'tool_use') hasTool = true;
      }
      if (gotText) lastAssistantText = gotText;
      state = hasTool ? 'live' : (hasThink ? 'think' : 'live');
    } else if (t === 'result') {
      const isErr = !!ev.is_error || (typeof ev.subtype === 'string' && ev.subtype.startsWith('error'));
      const needs = TurnCore.questionOf(lastAssistantText);
      if (isConductorStop(ev)) stopped = stopInfo(ev);
      if (isErr && ev.synthetic) state = 'idle';          // crash/restart — no question posed
      else state = isErr ? 'error' : (needs !== null ? 'input' : 'unread');
      awaitingChef = !isErr && needs === null &&
        (/NEEDS_CHEF_INPUT:/i.test(lastAssistantText || '') ||
         (typeof ev.result === 'string' && /NEEDS_CHEF_INPUT:/i.test(ev.result)));
      turnStartTs = null;                                  // turn is over
    }
  }
  // Une demande dont l'échéance est largement passée (tour tué pendant l'attente)
  // ne fait plus « attendre » personne.
  const now = Date.now();
  const waiting = [...permPending.values()].filter(p => !p.deadline || now < p.deadline + 60_000);
  const awaitingPermission = (state === 'live' || state === 'think') && waiting.length
    ? { ...waiting[waiting.length - 1], count: waiting.length } : null;
  return {
    state, lastAssistantText, turnStartTs, lastTurnStartAt, model, provider, awaitingChef, resolution,
    stopped: state === 'error' ? stopped : null, acknowledged, awaitingPermission,
    testRun,
  };
}

export function readPid(project, logsDir = DEFAULT_LOGS) {
  try {
    const v = fs.readFileSync(path.join(logsDir, `${project}.pid`), 'utf8').trim();
    const pid = Number(v);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch { return null; }
}

export function pidAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// ── A turn whose process outlives its `result` (0.78.1) ────────────────────
// User report (2026-10-13): « A partir du moment où quelque chose tourne,
// attaché à un projet, et que ça empêche le projet d'avancer (en l'occurence
// le musicien est affiché comme Prêt), alors c'est un problème » — « toute
// tâche qui tourne attachée à un musicien fait que le musicien est En cours
// […], pas Prêt ». The CLI keeps the turn's process alive after its `result`
// while a background job it started still runs (e.g. a regression). The
// server already treats that musician as busy (dispatchPidAlive holds its
// queue): the displayed state must say the same. Same signal, same 12 h
// staleness bound as server.js `dispatchPidAlive`.
export const PID_STALE_MS = 12 * 3600_000;

/** Process of the musician's turn, from logs/<p>.pid: {pid, alive, ageMs}. */
export function turnProcess(project, logsDir = DEFAULT_LOGS) {
  const file = path.join(logsDir, `${project}.pid`);
  let st;
  try { st = fs.statSync(file); } catch { return null; }
  const pid = readPid(project, logsDir);
  if (!pid) return null;
  const ageMs = Date.now() - st.mtimeMs;
  return { pid, alive: ageMs < PID_STALE_MS && pidAlive(pid), ageMs };
}

/** Background tasks started by the CLI and not finished yet, from its own
 *  `system/task_started` (is_backgrounded) / `system/task_notification`. */
export function openBackgroundTasks(lines) {
  const open = new Map();
  for (const line of lines) {
    if (!line.includes('"task_')) continue;
    let ev; try { ev = JSON.parse(line); } catch { continue; }
    if (ev?.type !== 'system' || !ev.task_id) continue;
    if (ev.subtype === 'task_started' && ev.is_backgrounded) {
      open.set(ev.task_id, { id: ev.task_id, what: String(ev.description || ev.task_type || 'tâche en arrière-plan').slice(0, 160), type: ev.task_type || null, at: ev.timestamp ? Date.parse(ev.timestamp) : null });
    } else if (ev.subtype === 'task_notification') {
      open.delete(ev.task_id);
    }
  }
  return [...open.values()].slice(-5);
}

/** The log says the turn is over, but its process still runs ⇒ busy. */
export function stillRunning(logState, proc) {
  return (logState === 'idle' || logState === 'unread') && !!proc?.alive;
}

export function fmtAge(ms) {
  if (!isFinite(ms) || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, '0')}`;
  const h = Math.floor(m / 60);
  return `${h}h${String(m % 60).padStart(2, '0')}`;
}

/** Compact label of the most recent real activity, e.g. tool_use:bash,
 *  thinking, result:ok, stream_event:thinking_delta. */
export function lastKindOf(meaningful, any) {
  if (meaningful?.type === 'assistant') {
    const b = (meaningful.message?.content || []).slice(-1)[0];
    if (b?.type === 'tool_use') return `tool_use:${(b.name || '?').toLowerCase()}`;
    if (b?.type === 'thinking') return 'thinking';
    if (b?.type === 'text')     return 'text';
    return 'assistant';
  }
  if (meaningful?.type === 'result') return meaningful.is_error ? 'result:error' : 'result:ok';
  if (meaningful?.type === 'user_prompt') return 'user_prompt';
  if (meaningful?.type === 'system')      return `system:${meaningful.subtype || '?'}`;
  if (any?.type === 'stream_event') {
    const dt = any.event?.delta?.type;
    return dt ? `stream_event:${dt}` : 'stream_event';
  }
  return meaningful?.type || any?.type || '—';
}

/** Short human preview of what the musician is doing NOW (for the desk view). */
function activityPreview(meaningful, lastAssistantText) {
  if (meaningful?.type === 'assistant') {
    const blocks = meaningful.message?.content || [];
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (b?.type === 'tool_use') {
        const arg = b.input ? Object.values(b.input).find(v => typeof v === 'string') : '';
        return `${(b.name || 'tool').toLowerCase()}${arg ? ' · ' + String(arg).replace(/\s+/g, ' ').slice(0, 80) : ''}`;
      }
      if (b?.type === 'text' && b.text)     return b.text.replace(/\s+/g, ' ').trim().slice(0, 120);
      if (b?.type === 'thinking')           return '(réflexion…)';
    }
  }
  if (meaningful?.type === 'result') {
    return meaningful.is_error ? (meaningful.subtype || 'échec du tour')
                               : (typeof meaningful.result === 'string' ? meaningful.result.replace(/\s+/g, ' ').trim().slice(0, 120) : 'terminé');
  }
  // Exécution de pipeline ou mode double : l'étape en cours se dit dans le texte.
  if (meaningful?.type === 'system' && /^(pipeline_|dual_)/.test(meaningful.subtype || '') && typeof meaningful.text === 'string') {
    return meaningful.text.replace(/\s+/g, ' ').trim().slice(0, 120);
  }
  if (lastAssistantText) return lastAssistantText.replace(/\s+/g, ' ').trim().slice(0, 120);
  return '';
}

/** Le dernier vrai `result` de la fenêtre (fantômes exclus), réduit à ce que la
 *  vue « Projets » affiche. `costUsd` est le `total_cost_usd` RAPPORTÉ tel quel :
 *  il suit la session Claude, il ne se somme pas d'un tour à l'autre. */
function lastTurnOf(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    let ev; try { ev = JSON.parse(lines[i]); } catch { continue; }
    if (ev?.type !== 'result' || isPhantomResult(ev)) continue;
    const endedAt = ev.timestamp ? Date.parse(ev.timestamp) : NaN;
    return {
      endedAt: Number.isFinite(endedAt) ? endedAt : null,
      durationMs: Number.isFinite(ev.duration_ms) ? ev.duration_ms : null,
      costUsd: Number.isFinite(ev.total_cost_usd) ? ev.total_cost_usd : null,
      isError: !!ev.is_error || (typeof ev.subtype === 'string' && ev.subtype.startsWith('error')),
      subtype: typeof ev.subtype === 'string' ? ev.subtype : null,
      synthetic: !!ev.synthetic,
    };
  }
  return null;
}

/** Le dernier `user_prompt` SANS source (= une vraie demande de tour ; un prompt
 *  sourcé est un callback / @raccourci / notify). null si la fenêtre de 256 Kio
 *  ne le contient pas : on ne l'invente pas. */
function lastMissionPrompt(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    let ev; try { ev = JSON.parse(lines[i]); } catch { continue; }
    if (ev?.type === 'user_prompt' && !ev.source) return ev;
  }
  return null;
}

/** Running lanes of a musician (0.162.2): logs/lanes/<p>/<k>.jsonl + <k>.pid.
 *  Lane 0 is the main copy (logs/<p>.jsonl) and is read by scanProject itself;
 *  the main copy must never mask a lane. Pure read, returns new objects only.
 *  `mainLines` is the main log: the server writes a lane's permission requests
 *  there (not in the lane log), so a pending one means « waiting », not stalled. */
export function scanLanes(name, logsDir = DEFAULT_LOGS, now = Date.now(), mainLines = []) {
  const dir = path.join(logsDir, 'lanes', name);
  let files;
  try { files = fs.readdirSync(dir); } catch { return []; }
  // deriveState only reports pending permissions while a turn is in flight; the
  // main log is idle here, so ask it as if the turn were live.
  const probe = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '' }] } });
  const awaitingPermission = mainLines.length ? deriveState([...mainLines, probe]).awaitingPermission : null;
  return files
    .map(f => /^(\d+)\.jsonl$/.exec(f))
    .filter(Boolean)
    .map(m => Number(m[1]))
    .filter(k => k >= 1)
    .sort((a, b) => a - b)
    .flatMap(k => {
      const { lines, mtimeMs } = tailLines(path.join(dir, `${k}.jsonl`));
      const { state, lastAssistantText, turnStartTs } = deriveState(lines);
      const inFlight = state === 'live' || state === 'think';
      let pid = null, pidMtime = 0;
      try {
        const pf = path.join(dir, `${k}.pid`);
        pidMtime = fs.statSync(pf).mtimeMs;
        const v = Number(fs.readFileSync(pf, 'utf8').trim());
        pid = Number.isFinite(v) && v > 0 ? v : null;
      } catch { /* no pid file */ }
      const alive = pid ? (now - pidMtime < PID_STALE_MS && pidAlive(pid)) : null;
      // Running: a live process, or a log still in flight (a dead process under
      // an in-flight log is reported as `deadInFlight`, like the main copy).
      if (!(alive === true || inFlight)) return [];
      const last = lastMeaningful(lines);
      const lastTs = last?.timestamp ? Date.parse(last.timestamp) : (mtimeMs || 0);
      const silentMs = now - (lastTs || now);
      const sinceMs = turnStartTs ? now - turnStartTs : null;
      const hb = inFlight ? lastHeartbeat(lines) : null;
      const hbTs = hb?.timestamp ? Date.parse(hb.timestamp) : 0;
      const hbFresh = !!hb && now - hbTs < Math.max(2.5 * (hb.intervalMs || 30_000), 90_000);
      const waitingProvider = hbFresh ? { provider: hb.provider || null, sinceMs: (hb.waitingMs || 0) + (now - hbTs) } : null;
      const deadInFlight = inFlight && alive === false;
      const stalled = inFlight && !awaitingPermission && silentMs >= STALL_SILENCE_MS &&
        !(waitingProvider && waitingProvider.sinceMs < PROVIDER_WAIT_MAX_MS);
      const what = activityPreview(last, lastAssistantText) || 'tour en cours';
      return [{
        lane: k,
        state: 'live',
        stalled,
        deadInFlight,
        awaitingPermission: !!awaitingPermission,
        pid,
        silentMs,
        sinceMs,
        activity: `couloir ${k} · ${what}${sinceMs != null ? ` · depuis ${fmtAge(sinceMs)}` : ''}${deadInFlight ? ' · processus perdu' : ''}`,
      }];
    });
}

/**
 * Full snapshot for one project. Used by the CLI table and the live desk view.
 * Includes state, current activity, turn-elapsed, silence, PID liveness,
 * stall, and model/provider.
 */
export function scanProject(name, logsDir = DEFAULT_LOGS) {
  const logPath = path.join(logsDir, `${name}.jsonl`);
  const { lines, mtimeMs, size } = tailLines(logPath);
  const last = lastMeaningful(lines);
  const tail = lastAny(lines);
  const { state, lastAssistantText, turnStartTs, lastTurnStartAt, model, provider, awaitingChef, resolution, stopped, acknowledged, awaitingPermission, testRun } = deriveState(lines);
  const now = Date.now();
  const lastMeaningfulTs = last?.timestamp ? Date.parse(last.timestamp) : (mtimeMs || 0);
  const silentMs = now - (lastMeaningfulTs || now);
  const fileSilentMs = now - (mtimeMs || now);
  const inFlight = state === 'live' || state === 'think';
  // Battement frais = le tour attend son fournisseur (pas un stall), jusqu'au
  // plafond. Battements arrêtés = le silence redevient suspect.
  const hb = inFlight ? lastHeartbeat(lines) : null;
  const hbTs = hb?.timestamp ? Date.parse(hb.timestamp) : 0;
  const hbFresh = !!hb && now - hbTs < Math.max(2.5 * (hb.intervalMs || 30_000), 90_000);
  const waitingProvider = hbFresh
    ? { provider: hb.provider || null, sinceMs: (hb.waitingMs || 0) + (now - hbTs), text: hb.text || null }
    : null;
  // Un tour qui attend une autorisation se tait par construction : pas un stall.
  const stalled = inFlight && !awaitingPermission && silentMs >= STALL_SILENCE_MS &&
    !(waitingProvider && waitingProvider.sinceMs < PROVIDER_WAIT_MAX_MS);
  const pid = readPid(name, logsDir);
  const alive = pid ? pidAlive(pid) : null;
  // 0.78.1 — result written, process still alive: the musician is « En cours ».
  const proc = !inFlight ? turnProcess(name, logsDir) : null;
  const lingers = stillRunning(state, proc);
  const background = lingers ? openBackgroundTasks(lines) : [];
  const lastKind = lastKindOf(last, tail);
  // Seulement si la question est ENCORE ouverte : avant 0.25.0 le texte de la
  // dernière question restait remonté pendant le tour suivant et après un
  // acquittement (fleet-status affichait « needs: … » indéfiniment).
  const needs = state === 'input' ? TurnCore.questionOf(lastAssistantText) : null;
  const turnElapsedMs = inFlight && turnStartTs ? (now - turnStartTs) : null;
  const lastTurn = lastTurnOf(lines);
  // Le `result` du CLI n'est pas horodaté : s'il est le dernier événement, sa
  // fin est l'écriture du log (approximation, signalée par endedAtApprox).
  if (lastTurn && lastTurn.endedAt == null && last?.type === 'result' && mtimeMs) {
    lastTurn.endedAt = mtimeMs;
    lastTurn.endedAtApprox = true;
  }
  const missionEv = lastMissionPrompt(lines);
  const mission = missionEv
    ? (String(missionEv.text || '').split('\n').map(s => s.trim()).find(Boolean) || '').slice(0, 120) || null
    : null;

  const lingering = lingers ? {
    pid: proc.pid,
    sinceMs: lastTurn?.endedAt ? Math.max(0, now - lastTurn.endedAt) : null,
    background,
  } : null;
  // 0.82.0 — that process also holds the musician's queue: say so.
  const queueHeld = lingering ? queueHoldOf(lingering, queueLengthOf(name, logsDir)) : null;
  const lanes = scanLanes(name, logsDir, now, lines);
  const laneBusy = lanes.length > 0 && !inFlight;
  const laneStalled = lanes.some(l => l.stalled);

  return {
    name,
    // 0.162.2: running lanes ([{lane, state, stalled, activity, …}]); a lane
    // running while the main copy is idle makes the musician `live`.
    lanes,
    // 0.78.1: `live` while the turn's process outlives its result (never
    // « Prêt » while something attached to the musician runs). `logState`
    // keeps what the log alone says.
    state: lingering || laneBusy ? 'live' : state,
    logState: state,
    lingering,
    // Additive 0.82.0: {pid, sinceMs, queueLength, background} while queued
    // tasks wait for that lingering process (scripts/queue-hold.mjs).
    queueHeld,
    // Additive: finished but waiting on a chef decision (state stays `unread`).
    awaitingChef,
    // Additif 0.45.0 : {id, tool, preview, deadline, risk, count} tant qu'une
    // demande d'autorisation attend l'utilisateur (l'état reste `live`).
    awaitingPermission,
    // Additifs 0.47.2 : attente d'un fournisseur sans flux (battements), et
    // tour d'essai ({label}) — tous deux affichés neutres, jamais en rouge.
    waitingProvider,
    testRun,
    stalled: stalled || laneStalled,
    // Dead process while the log still says a turn is running — a stronger,
    // separate stall signal (the child was SIGKILLed or crashed silently).
    deadInFlight: (inFlight && pid != null && alive === false) || lanes.some(l => l.deadInFlight),
    lastKind,
    activity: laneBusy && !lingering ? lanes.map(l => l.activity).join(' | ')
      : lingering
      ? `⏳ tour terminé, processus encore actif${lingering.sinceMs != null ? ` depuis ${fmtAge(lingering.sinceMs)}` : ''}` +
        (background.length ? ` : ${background.map(b => b.what).join(' · ')}` : ' (travail en arrière-plan)') +
        (queueHeld ? ` — ⏸ file retenue : ${queueHeld.queueLength} tâche(s) en attente` : '')
      : waitingProvider?.text ? `⏳ ${waitingProvider.text.replace(/depuis .*$/, `depuis ${fmtAge(waitingProvider.sinceMs)}`)}` : activityPreview(last, lastAssistantText),
    silentMs,
    fileSilentMs,
    turnElapsedMs,
    sizeBytes: size,
    pid,
    pidAlive: alive,
    model: model || null,
    provider: provider || null,
    needsInput: needs || null,
    // Additif : dernier acquittement (« répondue via le chef »), pour l'UI.
    questionResolved: resolution,
    // Additif 0.134.0 : début (ms) du dernier tour ouvert dans la fenêtre — une
    // question antérieure n'attend plus de réponse (TurnCore.questionOpen).
    lastTurnStartAt,
    // Additifs 0.31.0 : arrêt par le chef ({by, reason, ts}) tant que l'état
    // est `error`, et dernier « vu » (acquittement d'un échec / arrêt).
    stopped,
    acknowledged,
    // Additifs 0.29.0 (vue « Projets »). `lastActivitySource: 'mtime'` = l'âge
    // n'est qu'une approximation (aucun événement horodaté dans la fenêtre).
    lastActivityAt: lines.length ? (lastMeaningfulTs || null) : null,
    lastActivitySource: !lines.length ? null : (last?.timestamp ? 'event' : 'mtime'),
    lastTurn,
    mission,
    // Rapport promis : seulement pendant le tour qui l'a demandé.
    callbackTo: inFlight && typeof missionEv?.callback === 'string' ? missionEv.callback : null,
  };
}
