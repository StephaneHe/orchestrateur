// Notices the user must not see (0.247.0). User request 2026-12-02: « Fais en
// sorte que je ne vois pas les messages dont je n'ai pas besoin ou qui sont out
// of date ». Pure rules on the thread messages served by GET /api/conductor-chat;
// they add to TurnCore.isServiceMessage, and like it only FLAG (`service: true`):
// nothing is deleted.
//   1. a PAUSE notice of a run that is no longer paused (resumed: running, or closed:
//      done / failed / abandoned; a run of unknown status is left alone): the limit and
//      chef-pause sources, and the ordinary pause of source `pipeline` (its text opens
//      with « ⏸ »); the run's own result report (✓ / ✕) is never hidden;
//   1b. only the LAST pause notice of a run stays: an earlier one was answered
//      (the run resumed, then paused again) and still says « votre décision est attendue »;
//   2. a process pause settled by the chef: it asks nothing of the user;
//   3. a copy of a run notice already shown (same source, same run, same text, later);
//      messages the user typed (shortcuts) and musician reports are never merged.

import { RUN_ID_RE } from './chat-tags.mjs';

/** Notice sources written by the pipeline engine, about one run. */
export const RUN_NOTICE_SOURCES = Object.freeze(['pipeline', 'pipeline-limit', 'pipeline-chef-pause']);
/** Sources that only carry a pause: once the run is no longer paused (answered, resumed or closed) they wait for nobody. */
const PAUSE_NOTICE_SOURCES = Object.freeze(['pipeline-limit', 'pipeline-chef-pause']);
/** The only run status (state.status of the engine) in which a pause notice still waits for the user. */
export const PAUSED_RUN_STATUS = 'paused';
/** Run statuses after which nothing is awaited from anyone. */
export const CLOSED_RUN_STATUSES = Object.freeze(['done', 'failed', 'abandoned']);

const SETTLED_BY_CHEF_RE = /\(tranché par : chef\)/;

// Fixed wording of the engine (pipeline-engine.mjs pauseText): the header, then « ⏸ ».
const PAUSE_TEXT_RE = /^\[PIPELINE — [^\]]*\]\s*⏸/;

const isRunNotice = (m) => m?.role === 'user' && RUN_NOTICE_SOURCES.includes(m.source) && typeof m.text === 'string';

/** A pause notice: a pause-only source, or an ordinary pause (source `pipeline`, « ⏸ » first). */
export const isPauseNotice = (m) => isRunNotice(m) && (PAUSE_NOTICE_SOURCES.includes(m.source) || PAUSE_TEXT_RE.test(m.text.trimStart()));

/** The run a notice is about: its own header's id, else the first id of the text. */
export function noticeRun(m) {
  const ids = String(m?.text || '').match(new RegExp(RUN_ID_RE.source));
  return ids ? ids[0] : null;
}

/** Why `m` is out of the user's thread, or null. `statusOf(run)` → run.json status or null. */
export function staleReason(m, statusOf) {
  if (!isRunNotice(m)) return null;
  const run = noticeRun(m);
  if (run && isPauseNotice(m) && (st => typeof st === 'string' && st !== '' && st !== PAUSED_RUN_STATUS)(statusOf(run))) return 'run-closed';
  if (m.source === 'pipeline-chef-pause' || SETTLED_BY_CHEF_RE.test(m.text)) return 'settled-by-chef';
  return null;
}

/** A copy of `msgs` where stale notices and repeated events carry `service: true`. */
export function flagStaleNotices(msgs, statusOf = () => null) {
  const flagged = msgs.map(m => (m.service || !staleReason(m, statusOf) ? m : { ...m, service: true }));
  const out = [...flagged];
  // Only the last pause notice of a run stays (the earlier ones were answered).
  const lastPause = new Set();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (!isPauseNotice(m)) continue;
    const run = noticeRun(m);
    if (!run) continue;
    if (lastPause.has(run)) { if (!m.service) out[i] = { ...m, service: true }; } else lastPause.add(run);
  }
  // Latest copy of an event wins (the earlier one is the out-of-date one).
  const seen = new Set();
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (m.service || !isRunNotice(m)) continue;
    const key = `${m.source}\n${String(m.text || '').trim()}`;
    if (seen.has(key)) out[i] = { ...m, service: true };
    else seen.add(key);
  }
  return out;
}
