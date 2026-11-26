// ============================================================================
// scripts/queue-spool.mjs — a queued task is never lost while the server
// restarts (0.212.0)
// ============================================================================
//
// User question (2026-11-25): « et le mise à jour qui concerne le lancement de
// serveur indépendant des process qui tournent n'est pas en prod ? » — the
// restarts of 24 and 25 November emptied the queue of a musician (7 tasks).
// A drained head that its lane cannot take (paused run, no free lane, busy
// musician) is posted back to the server by dispatch.mjs; with the server
// restarting (connection refused) or answering an error, that post failed and
// the task was gone. Now the post is written to `logs/queue-spool/` and the
// server delivers it at boot and every 30 s, through its own queue route.
//
// No double: every spooled post carries a `spoolId`; the server keeps it on
// the queue entry and answers « already queued » to a second delivery.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { writeFileAtomic } from './atomic-file.mjs';

export const QUEUE_SPOOL_DIR = 'queue-spool';
export const SPOOL_ID_RE = /^qs-\d{13}-[0-9a-f]{8}$/;
/** The routes a spooled post may target (nothing else is replayed). */
export const SPOOL_ROUTES = Object.freeze(['/api/dispatch', '/api/queue-held']);

export const queueSpoolDir = (logsDir) => path.join(logsDir, QUEUE_SPOOL_DIR);
export const newSpoolId = (now = Date.now()) => `qs-${now}-${crypto.randomBytes(4).toString('hex')}`;

/** Did the server fail to take the post (network error = status 0, or 5xx)? Pure. */
export function shouldSpool(status) {
  return !Number.isFinite(status) || status === 0 || status >= 500;
}

/** Writes one queue post to the spool (atomic). → { file, spoolId }. */
export function spoolQueuePost(logsDir, { route, payload }, now = Date.now()) {
  if (!SPOOL_ROUTES.includes(route)) throw new Error(`route non mise en attente : ${route}`);
  const spoolId = SPOOL_ID_RE.test(payload?.spoolId || '') ? payload.spoolId : newSpoolId(now);
  const dir = queueSpoolDir(logsDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${spoolId}.json`);
  writeFileAtomic(file, JSON.stringify({ route, payload: { ...payload, spoolId }, spooledAt: new Date(now).toISOString() }));
  return { file, spoolId };
}

/** Spooled posts, oldest first: [{ file, item }] (item null = unreadable). */
export function listQueueSpool(logsDir) {
  let names;
  try { names = fs.readdirSync(queueSpoolDir(logsDir)).filter(n => n.endsWith('.json')).sort(); } catch { return []; }
  return names.map(n => {
    const file = path.join(queueSpoolDir(logsDir), n);
    try { return { file, item: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return { file, item: null }; }
  });
}

/**
 * Delivers the spool (server side), in order. deliver(route, payload) →
 * Promise<{ status }> (the server posting to its own route). 2xx ⇒ removed;
 * 4xx ⇒ moved to `rejected/` with the reason; anything else ⇒ kept for the
 * next pass. → { delivered, rejected, kept }.
 */
export async function drainQueueSpool(logsDir, { deliver, log = () => {} }) {
  const out = { delivered: 0, rejected: 0, kept: 0 };
  for (const { file, item } of listQueueSpool(logsDir)) {
    const reject = (why) => {
      const dir = path.join(queueSpoolDir(logsDir), 'rejected');
      try { fs.mkdirSync(dir, { recursive: true }); fs.renameSync(file, path.join(dir, path.basename(file))); fs.writeFileSync(path.join(dir, path.basename(file, '.json') + '.why.txt'), why); } catch { /* left in place */ }
      out.rejected++; log(`[queue-spool] ${path.basename(file)} refusé : ${why}`);
    };
    if (!item || !SPOOL_ROUTES.includes(item.route) || !item.payload) { reject('fichier illisible ou route inconnue'); continue; }
    let r;
    try { r = await deliver(item.route, item.payload); } catch (e) { r = { status: 0, error: e.message }; }
    const status = Number(r?.status) || 0;
    if (status >= 200 && status < 300) {
      try { fs.rmSync(file, { force: true }); } catch { /* next pass: the spoolId prevents a double */ }
      out.delivered++; log(`[queue-spool] ${item.payload.spoolId} remis dans la file de ${item.payload.project} (mis en attente ${item.spooledAt || '?'})`);
      continue;
    }
    if (status >= 400 && status < 500) { reject(r?.error || `HTTP ${status}`); continue; }
    out.kept++;
  }
  return out;
}
