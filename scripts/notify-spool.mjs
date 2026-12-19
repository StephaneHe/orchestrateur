// ============================================================================
// scripts/notify-spool.mjs — a message to the server is never lost while it
// restarts (0.199.0)
// ============================================================================
//
// Turns now outlive the server (scripts/turn-survival.mjs). A turn that ends
// while the server is down still posts its report (notify.mjs, the musician's
// callback) or a notice (dispatch.mjs, the pipeline engine) to /api/notify.
// Refused connection or no answer in time ⇒ the message is written to
// `logs/notify-spool/` and the server delivers it at boot and every 30 s.
//
// No double: every message carries a `notifyId`; the server writes it on the
// event, and a spooled message whose id is already in the target log (the
// server took it, then failed to answer in time) is dropped, not written again.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { writeFileAtomic } from './atomic-file.mjs';

export const SPOOL_DIR = 'notify-spool';
export const NOTIFY_ID_RE = /^n-\d{13}-[0-9a-f]{8}$/;

export const spoolDir = (logsDir) => path.join(logsDir, SPOOL_DIR);
export const newNotifyId = (now = Date.now()) => `n-${now}-${crypto.randomBytes(4).toString('hex')}`;

/** Writes one message to the spool (atomic). → file path. */
export function spoolNotify(logsDir, payload, now = Date.now()) {
  const id = NOTIFY_ID_RE.test(payload?.notifyId || '') ? payload.notifyId : newNotifyId(now);
  const dir = spoolDir(logsDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.json`);
  writeFileAtomic(file, JSON.stringify({ ...payload, notifyId: id, spooledAt: new Date(now).toISOString() }));
  return file;
}

/** Is this orchestrator root a throwaway one (under the system temp folder)? */
const isTempRoot = (root) => {
  const rel = path.relative(path.resolve(os.tmpdir()), path.resolve(root));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/**
 * POST /api/notify, else spool. root: the orchestrator root (its logs/ and
 * .token); payload: {project, text, source?, about?}. → { delivered, spooled,
 * status, file?, notifyId }. Only a network failure (refused, reset, timeout)
 * spools: an HTTP refusal (400, 404, 413…) is the server's answer, returned.
 * A throwaway root with no port asked for (ORCH_PORT or `port`) never posts to
 * the default 7777, the production: a test suite running the real engine wrote
 * its notices in the chef's real thread (incident 2026-12-16). It spools in its own root.
 */
export function postNotifyOrSpool({ root, payload, port = Number(process.env.ORCH_PORT) || null, timeoutMs = 4000, token = null }) {
  const notifyId = NOTIFY_ID_RE.test(payload?.notifyId || '') ? payload.notifyId : newNotifyId();
  const full = { ...payload, notifyId };
  let tok = token;
  if (tok == null) { try { tok = fs.readFileSync(path.join(root, '.token'), 'utf8').trim(); } catch { tok = ''; } }
  const body = Buffer.from(JSON.stringify(full), 'utf8');
  const spool = (why) => {
    try { return { delivered: false, spooled: true, status: 0, why, notifyId, file: spoolNotify(path.join(root, 'logs'), full) }; }
    catch (e) { return { delivered: false, spooled: false, status: 0, why: `${why} ; mise en attente impossible : ${e.message}`, notifyId }; }
  };
  if (!port && isTempRoot(root)) return Promise.resolve(spool('racine temporaire sans port demandé : jamais la production'));
  return new Promise((resolve) => {
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const req = http.request({ hostname: '127.0.0.1', port: port || 7777, path: '/api/notify', method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, ...(tok ? { 'X-Orchestrator-Token': tok } : {}) } },
    (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; });
      res.on('end', () => done({ delivered: res.statusCode === 200 || res.statusCode === 202, spooled: false, status: res.statusCode, data, bytes: body.length, notifyId }));
    });
    req.on('error', (e) => done(spool(`serveur injoignable (${e.code || e.message})`)));
    req.setTimeout(timeoutMs, () => { try { req.destroy(); } catch { /* gone */ } done(spool(`pas de réponse en ${Math.round(timeoutMs / 1000)} s`)); });
    req.end(body);
  });
}

/** The spooled messages, oldest first: [{ file, payload }] (unreadable files are listed with payload null). */
export function listSpool(logsDir) {
  let names;
  try { names = fs.readdirSync(spoolDir(logsDir)).filter(n => n.endsWith('.json')).sort(); } catch { return []; }
  return names.map(n => {
    const file = path.join(spoolDir(logsDir), n);
    try { return { file, payload: JSON.parse(fs.readFileSync(file, 'utf8')) }; } catch { return { file, payload: null }; }
  });
}

/** The last `maxBytes` of a log as text, or null when it cannot be read. */
function tailText(logPath, maxBytes) {
  let fd;
  try {
    const size = fs.statSync(logPath).size;
    const want = Math.min(size, maxBytes);
    const buf = Buffer.alloc(want);
    fd = fs.openSync(logPath, 'r');
    fs.readSync(fd, buf, 0, want, size - want);
    return buf.toString('utf8');
  } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch { /* closed */ } }
}

/** Is a message with this id already in the log (last `maxBytes`)? */
export function alreadyDelivered(logPath, notifyId, maxBytes = 4 * 1024 * 1024) {
  if (!NOTIFY_ID_RE.test(notifyId || '')) return false;
  return !!tailText(logPath, maxBytes)?.includes(`"notifyId":"${notifyId}"`);
}

/** The delivered `user_prompt` event carrying this id in the log (last `maxBytes`), or null. */
export function deliveredEvent(logPath, notifyId, maxBytes = 4 * 1024 * 1024) {
  if (!NOTIFY_ID_RE.test(notifyId || '')) return null;
  const needle = `"notifyId":"${notifyId}"`;
  for (const line of (tailText(logPath, maxBytes) || '').split('\n')) {
    if (!line.includes(needle)) continue;
    try { return JSON.parse(line); } catch { /* partial first line of the window */ }
  }
  return null;
}

/**
 * Delivers the spool (server side). deliver(payload) → { ok, status, error? }
 * (the /api/notify logic); logPathOf(project) → its log, for the double check.
 * A delivered message, or one already in its log, leaves the spool; a refused
 * one (unknown project, empty text) is moved to `rejected/` with the reason;
 * a failure to write stays for the next pass. → { delivered, duplicates, rejected, kept }.
 */
export function drainSpool(logsDir, { deliver, logPathOf, log = () => {} }) {
  const out = { delivered: 0, duplicates: 0, rejected: 0, kept: 0 };
  for (const { file, payload } of listSpool(logsDir)) {
    const reject = (why) => {
      const dir = path.join(spoolDir(logsDir), 'rejected');
      try { fs.mkdirSync(dir, { recursive: true }); fs.renameSync(file, path.join(dir, path.basename(file))); fs.writeFileSync(path.join(dir, path.basename(file, '.json') + '.why.txt'), why); } catch { /* left in place */ }
      out.rejected++; log(`[notify-spool] ${path.basename(file)} refusé : ${why}`);
    };
    if (!payload) { reject('fichier illisible'); continue; }
    if (payload.project && alreadyDelivered(logPathOf(payload.project), payload.notifyId)) {
      try { fs.rmSync(file, { force: true }); } catch { /* next pass */ }
      out.duplicates++; log(`[notify-spool] ${payload.notifyId} déjà dans le journal de ${payload.project} : pas de doublon`);
      continue;
    }
    const r = deliver(payload);
    if (r.ok) { try { fs.rmSync(file, { force: true }); } catch { /* next pass: the id check prevents a double */ } out.delivered++; log(`[notify-spool] ${payload.notifyId} livré à ${payload.project} (mis en attente ${payload.spooledAt || '?'})`); continue; }
    if (r.status >= 400 && r.status < 500) { reject(r.error || `HTTP ${r.status}`); continue; }
    out.kept++;
  }
  return out;
}
