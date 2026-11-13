// Who a POST /api/notify message is attributed to (user decision 2026-11-13, « 1.B »).
//
// A user_prompt event WITHOUT a `source` is, everywhere in the system, a message
// typed by the user: it opens a turn, it is shown as the user's bubble, and the
// engine trusts its words as an authorisation (`userSaid`). /api/notify is
// reachable by any local process, so a call without a source must never produce
// such an event: it is accepted, and labelled as a notification.

export const UNSOURCED_NOTIFY = 'notification';

const MAX_SOURCE = 64;

/** The `source` written in the log for a notify call: the caller's, or the
 *  "notification" label when none (or an empty / non-string one) was given. */
export function notifySource(source) {
  if (typeof source !== 'string') return UNSOURCED_NOTIFY;
  const s = source.trim().slice(0, MAX_SOURCE);
  return s || UNSOURCED_NOTIFY;
}

/** True when the caller named itself (a desktop notification is only fired then). */
export function notifyHasCaller(source) {
  return typeof source === 'string' && source.trim() !== '';
}
