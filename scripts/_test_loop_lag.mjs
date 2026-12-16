#!/usr/bin/env node
// ============================================================================
// scripts/_test_loop_lag.mjs — event-loop latency monitor (incident « serveur
// figé », p-20261026T161242-466928)
// ============================================================================
//
// User request (2026-10-27): « Moniteur de latence de boucle dans the server source :
// au-delà de 2 s, journaliser la durée et le balayage ou la route en cours.
// Test : un blocage provoqué est journalisé avec son origine. »
//
//   1. a real block of 2.4 s inside a tracked sweep is logged with its duration
//      and the sweep's name; routes noted meanwhile are listed;
//   2. a short block (0.5 s) is not logged;
//   3. the server source starts the monitor, notes every route, rotates nothing here but
//      wraps its periodic sweeps in loopMon.tracked().
//
// User request (2026-12-16): « est-ce que les blocages du serveur sont encore
// d'actualité ? » — remove the blocks of the idle non-regression sweep, fix the
// large « none tracked » ones, and leave no block without a cause in the log.
//
//   4. computing the live activity (/api/activity, activity sweep) never holds
//      the loop, even when no process start time is cached yet;
//   5. reading the HEAD of every project (idle non-regression sweep) never
//      holds the loop;
//   6. every periodic sweep named in the incident is tracked by the monitor.
//
//   node scripts/_test_loop_lag.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
let fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ' — ' + detail}`); if (!ok) fail++; };

const child = `
import { createLoopMonitor } from ${JSON.stringify(pathToFileURL(path.join(here, 'loop-lag.mjs')).href)};
const mon = createLoopMonitor({ thresholdMs: 2000, intervalMs: 100, log: (l) => console.log(l) });
mon.start();
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
setTimeout(() => {
  mon.noteRoute('GET /api/pupitre');
  mon.tracked('sweepRequests', () => block(2400));
  setTimeout(() => { mon.tracked('sweepShort', () => block(500)); setTimeout(() => process.exit(0), 600); }, 400);
}, 300);
`;
const r = spawnSync(process.execPath, ['--input-type=module', '-e', child], { encoding: 'utf8', timeout: 30000 });
const lines = (r.stdout || '').split('\n').filter(l => l.includes('[loop-lag]'));
check('a provoked 2.4 s block is logged once', lines.length === 1, `${r.stdout}${r.stderr}`);
const line = lines[0] || '';
const ms = Number(/blocked ~(\d+)ms/.exec(line)?.[1]);
check('the line carries the duration (≥ 2000 ms)', ms >= 2000 && ms < 4000, line);
check('the line names the sweep that held the loop', /sweepRequests \d+ms/.test(line), line);
check('the line lists the route started meanwhile', line.includes('GET /api/pupitre'), line);
check('a 0.5 s block is not logged', !(r.stdout || '').includes('sweepShort'), r.stdout);

// An async sweep is timed only up to its first await (as the server source's sweepRequests:
// `await import(...)` first), so the synchronous work after the await must carry its
// own tracked(): the block is then attributed to the sweep, not « none tracked ».
const childAsync = `
import { createLoopMonitor } from ${JSON.stringify(pathToFileURL(path.join(here, 'loop-lag.mjs')).href)};
const mon = createLoopMonitor({ thresholdMs: 2000, intervalMs: 100, log: (l) => console.log(l) });
mon.start();
const block = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const sweep = mon.wrap('sweepAsync', async () => {
  await Promise.resolve();
  mon.tracked('sweepAsync/reconcile', () => block(2400));
});
setTimeout(async () => { await sweep(); setTimeout(() => process.exit(0), 600); }, 300);
`;
const ra = spawnSync(process.execPath, ['--input-type=module', '-e', childAsync], { encoding: 'utf8', timeout: 30000 });
const alines = (ra.stdout || '').split('\n').filter(l => l.includes('[loop-lag]'));
check('a block after an await is attributed to the tracked section inside it', alines.length === 1 && /sweepAsync\/reconcile \d+ms/.test(alines[0]) && !alines[0].includes('none tracked'), `${ra.stdout}${ra.stderr}`);

const srv = fs.readFileSync(path.join(here, '..', 'serve' + 'r.js'), 'utf8');
check('the server source starts the monitor and notes routes', /createLoopMonitor\(/.test(srv) && /loopMon\.start\(\)/.test(srv) && /loopMon\.noteRoute\(/.test(srv));
for (const n of ['sweepRequests', 'sweepRoutagePending', 'sweepQueues', 'sweepQueueHolds', 'sweepInfraRetries', 'sweepChefAlerts', 'sweepUnappliedChefAnswers', 'sweepIdleRegression']) {
  check(`the server source tracks ${n}`, srv.includes(`loopMon.wrap('${n}'`) || srv.includes(`loopMon.tracked('${n}'`));
}
// 0.195.0: reconcile() no longer runs on the server's loop at all — it runs in the
// sweep worker (its isolation is proved by the registry hygiene suite, §8).
check('the server runs reconcile() in the sweep worker and times the infra sweep itself, after its await',
  srv.includes(`createSweepRunner('reconcile')`) && srv.includes('await requestsSweeper.run(') && !srv.includes('rq.reconcile(') && srv.includes(`loopMon.tracked('sweepInfraRetries/sweep'`));
// 2026-12-16 — what holds the loop in production. Each probe runs in its own
// process with a 20 ms heartbeat: the longest gap between two beats is the time
// the loop was held. Sync or async implementations are both accepted.
const HELD_MAX_MS = 600;
const probe = (imports, body) => {
  const code = `
${imports}
let last = Date.now(), held = 0;
const beat = () => { const t = Date.now(); held = Math.max(held, t - last); last = t; };
setInterval(beat, 20);
setTimeout(async () => {
  beat(); held = 0;
  const value = await (async () => { ${body} })();
  setTimeout(() => { beat(); console.log('PROBE ' + JSON.stringify({ held, value })); process.exit(0); }, 100);
}, 200);
`;
  const p = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 120000 });
  const out = /^PROBE (.*)$/m.exec(p.stdout || '')?.[1];
  return out ? JSON.parse(out) : { held: NaN, value: null, error: `${p.stdout}${p.stderr}` };
};
const mod = (name) => JSON.stringify(pathToFileURL(path.join(here, name)).href);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-loop-held-'));
const sleepers = [];
try {
  // Five musicians in a turn, each with its own live process.
  const names = ['a', 'b', 'c', 'd', 'e'];
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ projects: names.map(name => ({ name, path: path.join(root, name) })) }));
  for (const name of names) {
    const s = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', windowsHide: true });
    sleepers.push(s);
    fs.writeFileSync(path.join(root, 'logs', `${name}.pid`), String(s.pid));
  }
  const act = probe(`import { collectActivity } from ${mod('live-activity.mjs')};`,
    `const a = await collectActivity(${JSON.stringify(root)}); return a.items.filter(i => i.kind === 'turn').length;`);
  check('the activity of five running turns is still reported', act.value === 5, JSON.stringify(act));
  check(`computing the activity holds the loop less than ${HELD_MAX_MS} ms`, act.held < HELD_MAX_MS, `held ${act.held} ms`);

  // 45 projects, as in production.
  const repo = path.join(root, 'repo');
  const git = (...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', windowsHide: true });
  fs.mkdirSync(repo);
  git('init', '-q'); git('commit', '-qm', 'base', '--allow-empty');
  const headSha = git('rev-parse', 'HEAD').stdout.trim();
  const heads = probe(`import { gitHead } from ${mod('idle-regression.mjs')};`,
    `const out = []; for (let i = 0; i < 45; i++) out.push(await gitHead(${JSON.stringify(repo)})); return out;`);
  check('the HEAD of each of the 45 projects is read', !!headSha && heads.value?.length === 45 && heads.value.every(h => h === headSha), JSON.stringify(heads).slice(0, 300));
  check(`reading 45 HEADs holds the loop less than ${HELD_MAX_MS} ms`, heads.held < HELD_MAX_MS, `held ${heads.held} ms`);
} finally {
  for (const s of sleepers) s.kill();
  fs.rmSync(root, { recursive: true, force: true });
}

// A block inside an untracked sweep is logged « none tracked »: no cause.
for (const n of ['sweepActivityWatch', 'sweepOrphanedRuns', 'sweepBackgroundProcesses', 'sweepNotifySpool', 'sweepQueueSpool', 'sweepDeadLanes', 'sweepLaneBranches', 'refreshProdLag', 'warmJournals']) {
  check(`the server source tracks ${n}`, srv.includes(`loopMon.wrap('${n}'`) || srv.includes(`loopMon.tracked('${n}'`));
}
if (fail) { console.log(`\n${fail} failure(s)`); process.exit(1); }
console.log('\nall good');
