#!/usr/bin/env node
// ============================================================================
// scripts/_test_queue_dirty_release.mjs — a task held in the queue for an
// uncommitted file leaves by itself as soon as the checkout is clean again
// (2026-11-30)
// ============================================================================
//
// Defect seen by the chef (2026-11-30 09:37): the task q-1796031453116-0ee6 of
// « courrier » was held (« copie principale avec fichier non commité », cause
// gmail-ro.prototype.mjs). The file was deleted, the musician was free for more
// than a minute, yet the task did not start: it had to be removed and
// dispatched again. The announced rule is « elle repartira d'elle-même quand la
// cause aura disparu »; the 'dirty' hold was only retried after 10 minutes or on
// the musician's next result.
//
// Protected (shipped code: scripts/queue-requeue.mjs, server.js):
//   1. heldBlocks with dirtyNow: a dirty hold whose checkout is clean is
//      released at once; still dirty, or git unanswered (null), it keeps waiting
//      for its delay; a throwing reader never releases; other kinds ignore it;
//      the lane of the hold is the one looked at;
//   2. treeDirt on a real git repository: the stray file is seen, deleting it
//      gives [], machine-local files (.claude/, .orchestrateur/runs/) never
//      count, a folder outside git gives null (never a false « clean »);
//   3. the whole scenario: held with the file, released once it is deleted;
//   4. server.js wires it: every held-head verdict goes through heldVerdict with
//      dirtyNow, the sweep drains a head whose hold just ended without one more
//      stall period, and dispatch.mjs records the lane of a dirty hold.
// ============================================================================

import './no-window.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldBlocks, treeDirt, startBlocker } from './queue-requeue.mjs';
import { gitSync } from './git-run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let fails = 0, n = 0;
const ok = (c, m) => { n++; if (c) console.log(`  ok  ${m}`); else { fails++; console.log(`  KO  ${m}`); } };

const now = Date.parse('2026-11-30T09:37:00Z');
const heldAt = new Date(now - 90_000).toISOString();   // held 1 min 30 ago: well under the 10-min retry
const dirtyHead = (lane = 0) => ({ id: 'q-1796031453116-0ee6', heldBy: { kind: 'dirty', lane, durable: true, files: 1, at: heldAt,
  why: 'la copie principale a 1 fichier(s) non commité(s) qu’aucune exécution en pause n’explique (gmail-ro.prototype.mjs) : à commiter ou ranger' } });
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-dirty-'));
const logs = path.join(root, 'logs');

try {
  console.log('1. heldBlocks with dirtyNow');
  const opts = { logsDir: logs, now, reason: 'sweep', retryMs: 10 * 60_000 };
  const clean = heldBlocks(dirtyHead(), { ...opts, dirtyNow: () => [] });
  ok(!clean.blocked && /propre/.test(clean.released), `copie redevenue propre : libérée tout de suite (${clean.released})`);
  ok(heldBlocks(dirtyHead(), { ...opts, dirtyNow: () => ['?? gmail-ro.prototype.mjs'] }).blocked, 'fichier toujours là : la tâche attend encore');
  ok(heldBlocks(dirtyHead(), { ...opts, dirtyNow: () => null }).blocked, 'git sans réponse (null) : jamais un faux « propre », la règle du délai reste');
  ok(heldBlocks(dirtyHead(), { ...opts, dirtyNow: () => { throw new Error('boom'); } }).blocked, 'lecteur en erreur : la tâche attend encore');
  ok(heldBlocks(dirtyHead(), opts).blocked, 'sans lecteur (ancien appel) : comportement d’avant, attente du délai');
  ok(!heldBlocks(dirtyHead(), { ...opts, now: now + 10 * 60_000, dirtyNow: () => ['?? x'] }).blocked, 'délai de 10 min écoulé : nouvel essai comme avant');
  const seen = [];
  heldBlocks(dirtyHead(2), { ...opts, dirtyNow: (lane) => { seen.push(lane); return []; } });
  ok(seen.length === 1 && seen[0] === 2, 'le couloir de la retenue est celui qu’on regarde (couloir 2)');
  const cap = { id: 'q-x', heldBy: { kind: 'capacity', lane: 0, at: heldAt, why: 'couloirs occupés' } };
  let called = false;
  ok(heldBlocks(cap, { ...opts, retryMs: 60 * 60_000, dirtyNow: () => { called = true; return []; } }).blocked && !called, 'autre motif (capacity) : la copie n’est pas regardée');
  ok(startBlocker({ dirty: ['?? a.mjs'], needsClean: true, lane: 3 }).lane === 3, 'startBlocker garde le couloir qu’on lui donne');

  console.log('2. treeDirt on a real repository');
  const repo = path.join(root, 'courrier');
  fs.mkdirSync(repo, { recursive: true });
  const g = (...a) => gitSync(['-C', repo, ...a], { encoding: 'utf8', windowsHide: true });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't'); g('config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
  g('add', '-A'); g('commit', '-qm', 'init');
  ok(Array.isArray(treeDirt(repo)) && treeDirt(repo).length === 0, 'copie propre : []');
  fs.mkdirSync(path.join(repo, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.claude', 'settings.local.json'), '{}');
  ok(treeDirt(repo).length === 0, 'fichier local à la machine (.claude/) : ne compte pas');
  const stray = path.join(repo, 'gmail-ro.prototype.mjs');
  fs.writeFileSync(stray, 'export {}\n');
  const d = treeDirt(repo);
  ok(d.length === 1 && d[0].endsWith('gmail-ro.prototype.mjs'), `fichier non commité vu : ${JSON.stringify(d)}`);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-dirty-nogit-'));
  ok(treeDirt(outside) === null, 'dossier hors git : null (jamais « propre »)');
  fs.rmSync(outside, { recursive: true, force: true });

  console.log('3. scenario of 2026-11-30');
  const live = { ...opts, dirtyNow: () => treeDirt(repo) };
  ok(heldBlocks(dirtyHead(), live).blocked, 'fichier présent : retenue');
  fs.rmSync(stray);
  const v = heldBlocks(dirtyHead(), live);
  ok(!v.blocked, `fichier supprimé, 1 min 30 après la retenue : libérée (${v.released})`);

  console.log('4. wiring in server.js and dispatch.mjs');
  const server = fs.readFileSync(path.join(here, '..', 'server.js'), 'utf8');
  const direct = (server.match(/QueueRequeue\.heldBlocks\(/g) || []).length;
  ok(direct === 1 && /function heldVerdict[\s\S]{0,600}dirtyNow[\s\S]{0,200}QueueRequeue\.heldBlocks\(/.test(server), 'un seul appel à heldBlocks, dans heldVerdict, avec dirtyNow');
  ok(/QueueRequeue\.treeDirt\(/.test(server), 'le serveur lit la copie par treeDirt');
  ok(/heldV && !heldV\.blocked[\s\S]{0,300}drainQueue\(name, 'sweep'\)/.test(server), 'balayage : une tête libérée part tout de suite, sans nouvelle période d’attente');
  const dispatch = fs.readFileSync(path.join(here, 'dispatch.mjs'), 'utf8');
  ok(/startBlocker\(\{ dirty: pipeEngine\.uncommittedFiles\(WORK_DIR\), needsClean: true, lane: LANE\?\.k \|\| 0 \}\)/.test(dispatch), 'dispatch.mjs note le couloir de la retenue « fichier non commité »');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${n - fails} ok, ${fails} KO`);
process.exit(fails ? 1 : 0);
