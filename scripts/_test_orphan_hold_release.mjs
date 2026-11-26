#!/usr/bin/env node
// ============================================================================
// scripts/_test_orphan_hold_release.mjs — an old orphaned run never holds a
// musician's queue, and a lane run its lane released is never relaunched in a
// loop and can be closed without touching git
// ============================================================================
//
// Incident (2026-11-26, chef's direct task): the queue of orchestrateur-dev (13
// tasks) did not start although the musician was free and its checkout clean.
// The head was held (« paused-run ») by p-20261126T071231-6088ed, orphaned in
// the main checkout; three runs of 2026-11-24 paused on a usage limit in lane 1
// were « relancées automatiquement (fin de la limite) » every 30 min (111
// times) while dispatch.mjs refused each resume (lane released, exit 65).
// Chef's demand: « une exécution orpheline de plus de 24 h ne doit jamais
// retenir la file ni être relancée en boucle ».
//
// Protected:
//   1. staleOrphan: an orphaned pause older than 24 h is stale, a recent one or
//      any other pause is not;
//   2. heldBlocks releases a head held by a stale orphan, keeps a recent one;
//   3. startBlocker never holds a new run behind a stale orphan;
//   4. pausedPipelineRuns gives the main checkout's orphan date;
//   5. infra-retry drops (never relaunches) a lane run its lane released, and
//      still relaunches one its lane holds;
//   6. close-run.mjs closes a released-lane run (status abandoned, nothing in
//      git touched, provisional commits not unfolded) and still refuses a run
//      its lane holds (64).
// ============================================================================

import './no-window.cjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { staleOrphan, heldBlocks, startBlocker, ORPHAN_HOLD_MAX_MS } from './queue-requeue.mjs';
import { dueRetries, laneReleased } from './infra-retry.mjs';
import { pausedPipelineRuns } from './lanes.mjs';
import { gitSync } from './git-run.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
let fails = 0, n = 0;
const ok = (c, m) => { n++; if (c) console.log(`  ok  ${m}`); else { fails++; console.log(`  KO  ${m}`); } };

const now = Date.parse('2026-11-26T22:00:00Z');
const ago = (h) => new Date(now - h * 3600_000).toISOString();
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orphan-hold-'));
const logs = path.join(root, 'logs');
const writeRun = (id, st) => { const d = path.join(logs, 'runs', id); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'run.json'), JSON.stringify({ id, ...st }, null, 2)); };
const readRun = (id) => JSON.parse(fs.readFileSync(path.join(logs, 'runs', id, 'run.json'), 'utf8'));

try {
  console.log('1. staleOrphan');
  ok(staleOrphan({ pausedLimit: 'orphaned', orphaned: { at: ago(25) } }, now), 'orpheline depuis 25 h : périmée');
  ok(!staleOrphan({ pausedLimit: 'orphaned', orphaned: { at: ago(2) } }, now), 'orpheline depuis 2 h : retient encore');
  ok(!staleOrphan({ pausedLimit: 'review', orphaned: { at: ago(50) } }, now), 'pause ordinaire : jamais périmée par cette règle');
  ok(staleOrphan({ pausedLimit: 'orphaned', orphanedAt: ago(30) }, now), 'entrée de pausedPipelineRuns (orphanedAt) reconnue');
  ok(ORPHAN_HOLD_MAX_MS === 24 * 3600_000, 'seuil = 24 h');

  console.log('2. heldBlocks');
  writeRun('p-20261125T100000-aaaaaa', { project: 'demo', status: 'paused', pausedLimit: 'orphaned', orphaned: { at: ago(36) } });
  writeRun('p-20261126T200000-bbbbbb', { project: 'demo', status: 'paused', pausedLimit: 'orphaned', orphaned: { at: ago(1) } });
  const old = heldBlocks({ heldBy: { kind: 'paused-run', run: 'p-20261125T100000-aaaaaa' } }, { logsDir: logs, now });
  ok(!old.blocked && /orpheline/.test(old.released || ''), `tête relâchée derrière une orpheline ancienne (${old.released})`);
  const fresh = heldBlocks({ heldBy: { kind: 'paused-run', run: 'p-20261126T200000-bbbbbb' } }, { logsDir: logs, now });
  ok(fresh.blocked, 'tête retenue derrière une orpheline récente');

  console.log('3. startBlocker');
  ok(startBlocker({ pausedRun: { run: 'p-20261125T100000-aaaaaa', pausedLimit: 'orphaned', orphanedAt: ago(36) }, dirty: [], now }) === null, 'aucune retenue derrière une orpheline ancienne');
  ok(startBlocker({ pausedRun: { run: 'p-20261126T200000-bbbbbb', pausedLimit: 'orphaned', orphanedAt: ago(1) }, dirty: [], now })?.kind === 'paused-run', 'retenue derrière une orpheline récente');

  console.log('4. pausedPipelineRuns');
  const lane0 = pausedPipelineRuns(logs, 'demo').find(c => c.lane === 0);
  ok(lane0?.run === 'p-20261126T200000-bbbbbb' && lane0.orphanedAt === ago(1), `date d’orpheline transmise (${JSON.stringify(lane0)})`);

  console.log('5. infra-retry');
  const lane = (task) => ({ k: 1, task, branch: `lane/1/${task}`, integration: 'dev' });
  writeRun('p-20261124T113524-cccccc', { project: 'demo', status: 'paused', pausedLimit: 'infra', lane: lane('t-gone') });
  writeRun('p-20261124T150603-dddddd', { project: 'demo', status: 'paused', pausedLimit: 'infra', lane: lane('t-held') });
  fs.writeFileSync(path.join(logs, 'infra-retry.json'), JSON.stringify({ runs: [
    { run: 'p-20261124T113524-cccccc', project: 'demo', cause: 'limit', at: ago(50), retryAt: ago(1), tries: 111 },
    { run: 'p-20261124T150603-dddddd', project: 'demo', cause: 'limit', at: ago(50), retryAt: ago(1), tries: 3 },
  ] }));
  fs.mkdirSync(path.join(logs, 'lanes', 'demo'), { recursive: true });
  // No task file yet: lane 1 released for both.
  ok(laneReleased(logs, readRun('p-20261124T113524-cccccc')), 'couloir libéré reconnu');
  ok(!laneReleased(logs, { project: 'demo', lane: null }), 'copie principale : jamais « couloir libéré »');
  fs.writeFileSync(path.join(logs, 'lanes', 'demo', '1.task.json'), JSON.stringify({ task: 't-held', state: 'input' }));
  const { due, stale } = dueRetries(logs, { now });
  ok(stale.includes('p-20261124T113524-cccccc') && !due.some(d => d.run === 'p-20261124T113524-cccccc'), 'exécution d’un couloir libéré : retirée, jamais relancée');
  ok(due.some(d => d.run === 'p-20261124T150603-dddddd'), 'exécution que son couloir tient : toujours relancée');

  console.log('6. close-run.mjs');
  // A fake git repo whose HEAD must not move (provisional commits never unfolded).
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => gitSync(a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q'); git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
  const head0 = git('rev-parse', 'HEAD').stdout.trim();
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ projects: [{ name: 'demo', path: repo }] }));
  fs.writeFileSync(path.join(logs, 'demo.jsonl'), '');
  writeRun('p-20261124T214033-eeeeee', { project: 'demo', status: 'paused', pausedLimit: 'infra', lane: lane('t-gone'), batch: { seq: [{ commit: head0, group: 1 }] }, question: 'q' });
  const close = (id) => spawnSync(process.execPath, [path.join(here, 'close-run.mjs'), id, '--by', 'chef', '--reason', 'essai'], { env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: root }, encoding: 'utf8' });
  const r1 = close('p-20261124T214033-eeeeee');
  ok(r1.status === 0 && readRun('p-20261124T214033-eeeeee').status === 'abandoned', `couloir libéré : close (code ${r1.status} ${r1.stderr.trim()})`);
  ok(git('rev-parse', 'HEAD').stdout.trim() === head0, 'git intouché (HEAD identique)');
  ok(/couloir 1 déjà libéré/.test(fs.readFileSync(path.join(logs, 'demo.jsonl'), 'utf8')), 'journal : couloir libéré et branche dits');
  const r2 = close('p-20261124T150603-dddddd');
  ok(r2.status === 64 && readRun('p-20261124T150603-dddddd').status === 'paused', 'couloir qui la tient : toujours refusé (64)');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

console.log(`\n${n - fails}/${n} ok`);
process.exit(fails ? 1 : 0);
