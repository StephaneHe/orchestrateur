// ============================================================================
// scripts/session-handoff.mjs — resume packet of an automatic session renewal
// ============================================================================
//
// User request (2026-12-03): fresh sessions instead of endless ones, for the whole fleet and
// for the chef, without losing anything. When dispatch.mjs renews a session by itself (size
// or idle thresholds of context-policy.mjs), the summary of the old session is saved HERE,
// beside the session sidecar (<sessionPath>.handoff.json), BEFORE the sidecar is archived.
// A turn that fails before its result (even after the CLI wrote a new session id) leaves the
// packet pending: the next turn injects the same packet again, never overwriting it, until a
// successful turn acknowledges it. Local file, out of the thread and of the repository.
// Test: scripts/_test_session_handoff.mjs.
// ============================================================================

import fs from 'node:fs';
import { writeFileAtomic } from './atomic-file.mjs';

export const handoffPath = (sessionPath) => `${sessionPath}.handoff.json`;

function read(sessionPath) {
  try { return JSON.parse(fs.readFileSync(handoffPath(sessionPath), 'utf8')); } catch { return null; }
}

/** The packet not yet delivered by a successful turn, or null. */
export function readPending(sessionPath) {
  const p = read(sessionPath);
  return p && typeof p === 'object' && !p.delivered && typeof p.brief === 'string' ? p : null;
}

/**
 * Save the packet of a renewal (atomic). A pending packet is never overwritten: it is returned
 * as is. Throws when the file cannot be written (the caller then keeps the old session).
 * → { packet, created }
 */
export function savePending(sessionPath, { sourceSession = null, cause = null, brief = '', now = new Date() } = {}) {
  const pending = readPending(sessionPath);
  if (pending) return { packet: pending, created: false };
  const packet = { version: 1, sourceSession, cause, brief, createdAt: now.toISOString(), delivered: false };
  writeFileAtomic(handoffPath(sessionPath), JSON.stringify(packet, null, 2));
  return { packet, created: true };
}

/** A successful turn carried the packet: it is acknowledged (kept, marked delivered). */
export function acknowledge(sessionPath, { now = new Date() } = {}) {
  const p = readPending(sessionPath);
  if (!p) return false;
  writeFileAtomic(handoffPath(sessionPath), JSON.stringify({ ...p, delivered: true, deliveredAt: now.toISOString() }, null, 2));
  return true;
}
