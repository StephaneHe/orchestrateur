// ============================================================================
// scripts/limit-signal.mjs — one line to the chef and the user when a musician
// stops on a usage limit or an unavailable model, one more when work resumes
// ============================================================================
//
// User decision (2026-11-24) « ok »: « Signaler toute pause pour limite, au chef
// et à toi, en une ligne, avec l'heure de reprise. »
//
// server.js reads the musicians' MAIN journals and delivers the signals; a lane
// turn writes in its own journal, so `relayLaneNote` gives the line to copy into
// the main one. Everything else is pure (no I/O).
// ============================================================================

import fs from 'node:fs';

/** A reset time this much later than the known one is another limit window. */
const WINDOW_MARGIN_MS = 10 * 60_000;
/** An open pause nothing ever resumed (run abandoned) stops muting after this. */
const OPEN_MAX_MS = 24 * 3600_000;

const timeOf = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? t : null; };

/** Work resuming, with the models the line says were used. */
function resumed(run, ev) {
  const models = [ev.served, ev.model, ...Object.keys(ev.modelUsage || {})].filter(Boolean);
  return { note: 'resume', run, ...(models.length ? { models } : {}) };
}

/** What a journal line says about a limit: a pause, work resuming, or nothing (null). */
export function limitEventOf(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const run = ev.pipeline?.run || null;
  if (ev.type === 'system' && ev.subtype === 'limit_note') {
    const { note, kind = null, run: noteRun = null, step = null, until = null, knownUntil = null, model = null, models, lane = null } = ev;
    return { note, kind, run: noteRun, step, until, knownUntil, model, ...(models ? { models } : {}), lane };
  }
  if (ev.type === 'system' && ev.subtype === 'pipeline_infra_hold' && ev.infra?.cause === 'limit') {
    return { note: 'pause', kind: 'limit', run, step: ev.infra.step || ev.pipeline?.step || null,
      until: ev.infra.until || ev.infra.retryAt || null, knownUntil: ev.infra.until || null, model: ev.infra.model || null };
  }
  if (ev.type === 'notification' && ev.subtype === 'pipeline_limit' && ev.limit === 'model_unavailable') {
    return { note: 'pause', kind: 'model', run, step: ev.pipeline?.step || null, until: null, knownUntil: null, model: ev.value || null };
  }
  // A program step succeeds without any model: it proves nothing about the limit.
  if (ev.type === 'system' && ev.subtype === 'pipeline_step_done') {
    return ev.status === 'ok' && !ev.byCode ? resumed(run, ev) : null;
  }
  if (ev.type === 'system' && ev.subtype === 'pipeline_summary') return ev.pipeline?.status === 'done' ? { note: 'resume', run } : null;
  if (ev.type !== 'result') return null;
  if (ev.subtype === 'error_limited') {
    const until = /jusqu'à (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/.exec(String(ev.result || ''))?.[1] || null;
    return { note: 'pause', kind: 'limit', run, step: null, until, knownUntil: until, model: null };
  }
  if (ev.subtype === 'error_model_unavailable') {
    const until = ev.limited_until || null;
    return { note: 'pause', kind: until ? 'limit' : 'model', run, step: null, until, knownUntil: until, model: ev.model_requested || null };
  }
  const worked = !ev.is_error && !ev.synthetic && !ev.pipeline_paused && !ev.limit_hold && Number(ev.num_turns) > 0;
  return worked ? resumed(run, ev) : null;
}

/** The line a lane turn copies into the musician's main journal, or null. */
export function laneNote(ev, lane) {
  const info = ev?.subtype === 'limit_note' ? null : limitEventOf(ev);
  return info ? { type: 'system', subtype: 'limit_note', ...info, lane } : null;
}

const pausedRuns = (file) => {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
};

/**
 * laneNote, but a resume only when this run was paused on a limit in this lane:
 * a lane turn without any limit adds nothing to the main journal. The paused
 * runs are kept beside the lane journal, since the resume is another process.
 */
export function relayLaneNote(ev, lane, laneLog) {
  const note = laneNote(ev, lane);
  if (!note) return null;
  const file = laneLog.replace(/.jsonl$/, '.limit-open');
  const paused = pausedRuns(file);
  const run = note.run || '';
  try {
    if (note.note === 'pause') {
      fs.writeFileSync(file, JSON.stringify([...new Set([...paused, run])]));
      return note;
    }
    if (!paused.includes(run)) return null;
    fs.rmSync(file, { force: true });
  } catch {} // unwritable marker: the note itself still goes out
  return note;
}

function resumeTime(iso, now) {
  const d = new Date(iso);
  const hour = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const sameDay = d.toDateString() === new Date(now).toDateString();
  return sameDay ? `à ${hour}` : `le ${d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })} à ${hour}`;
}

const where = ({ run, step, lane }) => [
  run ? `exécution ${run}` : 'tour ordinaire',
  step ? `étape « ${step} »` : null,
  lane ? `couloir ${lane}` : null,
].filter(Boolean).join(', ');

function pauseLine(project, info, now) {
  const cause = info.kind === 'model' ? `model ${info.model || '(inconnu)'} indisponible` : 'limite d’utilisation atteinte';
  const resume = timeOf(info.until) != null ? `reprise prévue ${resumeTime(info.until, now)}` : 'heure de reprise inconnue';
  return `⏸ ${project} en pause (${cause}) — ${where(info)} — ${resume}.`;
}

/** Is this pause already covered by the one signalled for the project? */
function sameLimit(open, info, now) {
  if (!open || open.kind !== info.kind || now - open.at > OPEN_MAX_MS) return false;
  if (info.kind === 'model' && open.model !== info.model) return false;
  const before = timeOf(open.knownUntil);
  const after = timeOf(info.knownUntil);
  return !(before != null && after != null && now > before && after > before + WINDOW_MARGIN_MS);
}

/** An unavailable model blocks its run only: unrelated work says nothing about it. */
function closes(open, info) {
  if (open.kind !== 'model') return true;
  return (!!info.run && info.run === open.run) || !!info.models?.includes(open.model);
}

/**
 * The signals to deliver for these lines of a project's main journal, and the
 * state to keep for the next call: one pause per limit, one resume after it.
 * → { signals: [{ kind: 'pause'|'resume', project, run, step, until, text }], state }
 */
export function limitSignals(events, { project, state = {} } = {}) {
  return (events || []).reduce((acc, ev) => {
    const info = limitEventOf(ev);
    if (!info) return acc;
    const now = timeOf(ev.timestamp) ?? Date.now();
    const { open } = acc.state;
    if (info.note === 'pause') {
      if (sameLimit(open, info, now)) return acc;
      const { kind, run, step, until, knownUntil, model, lane = null } = info;
      return {
        signals: [...acc.signals, { kind: 'pause', project, run, step, until, text: pauseLine(project, info, now) }],
        state: { open: { kind, run, step, knownUntil, model, lane, at: now } },
      };
    }
    if (!open || !closes(open, info)) return acc;
    const run = info.run || open.run;
    const text = `▶ ${project} : le travail reprend — ${where({ run, lane: info.lane || open.lane })}.`;
    return { signals: [...acc.signals, { kind: 'resume', project, run, step: null, until: null, text }], state: { open: null } };
  }, { signals: [], state });
}
