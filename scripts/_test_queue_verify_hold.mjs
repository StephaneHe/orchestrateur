#!/usr/bin/env node
// ============================================================================
// scripts/_test_queue_verify_hold.mjs — the queue never starts a task in the
// main checkout while a detached verification or a delivery uses it (0.232.0)
// ============================================================================
//
// Point 9 of the chef's series (2026-11-30). Real case replayed (2026-11-29,
// anonymized): the suite 4de969 started from the queue while the detached
// verification of 0.226.0 ran on the main checkout — the content changed under
// it, the verification was stale; then the « video » rename and the run
// p-45b163 started between two deliveries.
//
// Protected:
//   1. queue-requeue.mjs (pure): holdsMainCopy / verifyBlocker — an active job of
//      the main checkout (queued, waiting, running, runner alive) holds; a lane's
//      job, a finished check, a dead runner, another project never hold; a
//      delivery that just committed holds for DELIVERY_WAKE_GRACE_MS; heldBy
//      `verifying` validated (job id required); heldBlocks waits while the job is
//      active — even on a musician's result — and releases at its end;
//   2. end to end, real dispatch.mjs launched as the server's drain does
//      (--no-queue-if-busy), musician without lanes: the head goes back to the
//      HEAD of the queue (heldBy verifying, job named), nothing written in the
//      checkout or the log but a queue_entry_held notification, no classifier call;
//   3. a dispatch with --queue-if-busy (the chef) is held too;
//   4. never held: no verification (or a finished one), a lane's verification,
//      a chef answer;
//   5. musician with lanes: a free worktree lane takes the task (lane 1, main
//      checkout untouched); every worktree lane busy ⇒ held `verifying`, not
//      `capacity`;
//   6. server.js / salle.js: the queue view carries heldBy, the queue panel
//      shows the reason (static).
//
//   node scripts/_test_queue_verify_hold.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as RQ from './queue-requeue.mjs';
import * as E from './pipeline-engine.mjs';
import { FAST_TEST_COMMAND, FIXTURE_GIT_ENV } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const JOB = 'v-20261129T201500-4de969';
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-verify-hold-'));
const LOGS = path.join(T, 'logs');
const P = path.join(T, 'P');
const L = path.join(T, 'L');
fs.mkdirSync(path.join(LOGS, 'verify-jobs'), { recursive: true });
fs.mkdirSync(path.join(T, 'chef'), { recursive: true });
fs.writeFileSync(path.join(T, '.token'), 'a'.repeat(64));
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  // P: no lanes (as in production before lanes); L: two lanes, not in pipeline service (ordinary turns).
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P, maxParallel: 1 }, { name: 'L', path: L, maxParallel: 2 }],
}));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({ version: 2, history: [], assignments: {},
  enforcement: { projects: ['P'], pipelines: E.ENGINE_PIPELINES } }, null, 2));
const gitEnv = { ...process.env, ...FIXTURE_GIT_ENV };
for (const dir of [P, L]) {
  fs.mkdirSync(path.join(dir, '.orchestrateur'), { recursive: true });
  const g = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8', windowsHide: true, env: gitEnv });
  g('init', '-q'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND }));
  fs.writeFileSync(path.join(dir, 'app.mjs'), 'export const v = 1;\n');
  g('add', '-A'); g('commit', '-q', '-m', 'init');
}
const appOf = (dir) => fs.readFileSync(path.join(dir, 'app.mjs'), 'utf8');
const statusOf = (dir) => spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8', windowsHide: true, env: gitEnv }).stdout.trim();

// A verify-job record as verify-job.mjs writes it; runnerPid = this process (alive).
const writeJob = (patch = {}) => {
  const job = { id: JOB, project: 'P', cwd: P, lane: false, label: 'vérification de la 0.226.0', command: 'node run-checks.mjs --targeted',
    commit: 'feat: 0.226.0', state: 'running', runnerPid: process.pid, createdAt: new Date(Date.now() - 600_000).toISOString(),
    startedAt: new Date(Date.now() - 500_000).toISOString(), ...patch };
  fs.writeFileSync(path.join(LOGS, 'verify-jobs', `${job.id}.json`), JSON.stringify(job, null, 2));
  return job;
};
const clearJobs = () => { for (const f of fs.readdirSync(path.join(LOGS, 'verify-jobs'))) fs.rmSync(path.join(LOGS, 'verify-jobs', f), { force: true }); };

const posted = [];
const srv = http.createServer((req, res) => {
  let b = '';
  req.on('data', d => { b += d; });
  req.on('end', () => {
    const held = req.url.startsWith('/api/queue-held');
    if (held || req.url.startsWith('/api/dispatch')) { try { posted.push({ ...JSON.parse(b), url: req.url }); } catch { /* ignore */ } }
    res.writeHead(202, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ queued: true, position: 1, id: `q-test-${posted.length}`, ...(held ? { held: true } : {}) }));
  });
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const CLASSIFY_LOG = path.join(T, 'classify.log');
const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1',
  ORCH_PORT: String(srv.address().port), ORCH_NO_PENDING_RELEASE: '1', FAKE_CLAUDE_CLASSIFY_LOG: CLASSIFY_LOG, ORCH_TEST_LIST: '0',
  FAKE_CLAUDE_CLASSIFY: JSON.stringify({ pipeline: 'dev', mode: 'leger', nature: 'comportement', raison: 'r' }), ...FIXTURE_GIT_ENV };
for (const k of ['ANTHROPIC_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'DISPATCH_TICKET', 'DISPATCH_REPORT_ONLY', 'ORCH_TEST_LABEL', 'ORCH_REQUEST_ID', 'FAKE_CLAUDE_CLASSIFY_MAP', 'ORCH_TURN_LANE']) delete env[k];
const logOf = (name = 'P') => { try { return fs.readFileSync(path.join(LOGS, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };
const dispatch = (project, text, extra = [], { fromQueue = true } = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), project, text, ...(fromQueue ? ['--no-queue-if-busy'] : []), '--source', 'chef', ...extra], { env, windowsHide: true });
  let stderr = '', stdout = '';
  c.stderr.on('data', d => { stderr += d; });
  c.stdout.on('data', d => { stdout += d; });
  const t = setTimeout(() => c.kill(), 180_000);
  c.on('close', (status) => { clearTimeout(t); resolve({ status, stderr, stdout }); });
});
const lastPost = (before) => (posted.length > before ? posted.at(-1) : null);

try {
  // -------------------------------------------------------------------------
  section('1. queue-requeue.mjs : la copie principale est-elle utilisée par une vérification ? (pur)');
  {
    const now = Date.now();
    const alive = () => true, dead = () => false;
    const base = { id: JOB, project: 'P', lane: false, runnerPid: 4242, createdAt: new Date(now - 600_000).toISOString() };
    for (const state of ['queued', 'waiting', 'running']) ok(RQ.holdsMainCopy({ ...base, state }, { now, alive }), `vérification « ${state} » de la copie principale ⇒ elle l’utilise`);
    ok(!RQ.holdsMainCopy({ ...base, state: 'running', lane: true }, { now, alive }), 'vérification d’un couloir ⇒ jamais la copie principale');
    ok(!RQ.holdsMainCopy({ ...base, state: 'running' }, { now, alive: dead }), 'processus de vérification mort ⇒ plus rien ne la retient');
    ok(RQ.holdsMainCopy({ ...base, state: 'queued', runnerPid: null, createdAt: new Date(now - 30_000).toISOString() }, { now, alive: dead }), 'tout juste lancée (processus pas encore démarré) ⇒ retient déjà');
    ok(!RQ.holdsMainCopy({ ...base, state: 'done', outcome: 'ok', endedAt: new Date(now - 10_000).toISOString() }, { now, alive }), 'vérification sans commit terminée ⇒ libérée');
    const delivered = { ...base, state: 'done', outcome: 'ok', commit: 'feat: x', endedAt: new Date(now - 10_000).toISOString() };
    ok(RQ.holdsMainCopy(delivered, { now, alive }), 'livraison commitée à l’instant ⇒ le réveil du musicien passe d’abord');
    ok(!RQ.holdsMainCopy({ ...delivered, endedAt: new Date(now - RQ.DELIVERY_WAKE_GRACE_MS - 1).toISOString() }, { now, alive }), '… plus après le délai de grâce');
    ok(!RQ.holdsMainCopy({ ...delivered, outcome: 'cancelled' }, { now, alive }), 'livraison annulée ⇒ libérée');
    const h = RQ.verifyBlocker({ jobs: [{ ...base, state: 'running', commit: 'feat: 0.226.0', label: 'vérification de la 0.226.0' }], project: 'P', now, alive });
    ok(h?.kind === 'verifying' && h.job === JOB && h.lane === 0 && h.durable === false && /livraison v-20261129T201500-4de969 « vérification de la 0\.226\.0 » utilise la copie principale \(en cours\)/.test(h.why), 'retenue « verifying » : la livraison nommée, la raison lisible', JSON.stringify(h));
    ok(RQ.verifyBlocker({ jobs: [{ ...base, state: 'running' }], project: 'Autre', now, alive }) === null, 'vérification d’un autre projet ⇒ rien');
    ok(RQ.verifyBlocker({ jobs: [], project: 'P', now, alive }) === null, 'aucune vérification ⇒ rien');
    ok(RQ.cleanHeldBy({ kind: 'verifying', why: 'w' }) === null && RQ.cleanHeldBy({ kind: 'verifying', job: 'pas-un-job' }) === null, 'heldBy verifying sans identifiant valide refusé');
    const c = RQ.cleanHeldBy({ kind: 'verifying', job: JOB, lane: 0, why: 'w', durable: false, extra: 1 });
    ok(c?.kind === 'verifying' && c.job === JOB && !('extra' in c), 'heldBy verifying validé, identifiant gardé');
    writeJob();
    ok(RQ.heldBlocks({ heldBy: c }, { logsDir: LOGS, reason: 'result' }).blocked, 'vérification en cours ⇒ tête retenue, même à la fin d’un tour du musicien');
    writeJob({ state: 'done', outcome: 'ok', commit: null, endedAt: new Date().toISOString() });
    const rel = RQ.heldBlocks({ heldBy: c }, { logsDir: LOGS, reason: 'sweep' });
    ok(!rel.blocked && /terminée \(ok\)/.test(rel.released), 'vérification terminée ⇒ tête libérée', JSON.stringify(rel));
    clearJobs();
    ok(!RQ.heldBlocks({ heldBy: c }, { logsDir: LOGS }).blocked, 'vérification disparue ⇒ libérée (jamais bloquée pour toujours)');
    ok(RQ.heldEvent(c, { front: true, title: 't' }).held.job === JOB, 'la notification du journal nomme la vérification');
  }

  // -------------------------------------------------------------------------
  section('2. Rejeu du cas du 29/11 : la suite part pendant la vérification détachée — elle attend en tête de file');
  writeJob();
  {
    const n0 = logOf().length, before = posted.length;
    try { fs.rmSync(CLASSIFY_LOG, { force: true }); } catch {}
    const r = await dispatch('P', 'Suite de la série : corrige le point 4de969', ['--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple']);
    const p = lastPost(before);
    const evs = logOf().slice(n0);
    ok(r.status === 0, 'dispatch sort en 0 (aucun refus)', `${r.status}\n${r.stderr}`);
    ok(p?.url === '/api/queue-held' && p.front === true && p.heldBy?.kind === 'verifying' && p.heldBy.job === JOB, 'remise EN TÊTE de file, retenue par la vérification nommée', JSON.stringify(p));
    ok(p?.pipeline === 'dev' && /4de969/.test(p.prompt || ''), 'la tâche garde son texte et son pipeline');
    ok(!evs.some(e => e.type === 'user_prompt' || e.type === 'result' || e.subtype === 'pipeline_start'), 'rien n’est lancé dans la copie principale', JSON.stringify(evs).slice(0, 600));
    ok(evs.some(e => e.type === 'notification' && e.subtype === 'queue_entry_held' && e.held?.kind === 'verifying' && e.held.job === JOB && /utilise la copie principale/.test(e.text || '')), 'notification visible dans le journal du musicien, avec la raison');
    ok(appOf(P) === 'export const v = 1;\n' && !statusOf(P), 'contenu vérifié intact (copie propre, fichier inchangé)');
    ok(!fs.existsSync(CLASSIFY_LOG) || !fs.readFileSync(CLASSIFY_LOG, 'utf8').trim(), 'aucun appel au model de classement pour une tâche retenue');
  }

  // -------------------------------------------------------------------------
  section('3. Le chef dépose une tâche (--queue-if-busy) pendant la vérification : retenue aussi');
  {
    const before = posted.length;
    const r = await dispatch('P', 'Renomme le pipeline video', ['--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple', '--queue-if-busy'], { fromQueue: false });
    const p = lastPost(before);
    ok(r.status === 0 && p?.url === '/api/queue-held' && p.heldBy?.kind === 'verifying' && p.front !== true, 'mise en file retenue (pas en tête : elle n’en venait pas)', `${r.status} ${JSON.stringify(p)}\n${r.stderr}`);
  }

  // -------------------------------------------------------------------------
  section('4. Jamais retenu : réponse du chef, vérification d’un couloir, vérification terminée');
  {
    const before = posted.length;
    await dispatch('P', '[CHEF_ANSWER] oui, garde le nom actuel\n[RELAIS: question]', []);
    ok(!posted.slice(before).some(p => p.heldBy?.kind === 'verifying'), 'réponse du chef : jamais retenue par une vérification');
  }
  writeJob({ lane: true, cwd: path.join(T, 'lanes', 'P', '1') });
  {
    const before = posted.length, n0 = logOf().length;
    const r = await dispatch('P', 'Ajoute une option', ['--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple']);
    ok(!posted.slice(before).some(p => p.heldBy), 'vérification dans un couloir : la copie principale est libre, la tâche part', r.stderr);
    ok(logOf().slice(n0).some(e => e.type === 'user_prompt' && /Ajoute une option/.test(e.text || '')), '… et son tour s’ouvre');
  }
  spawnSync('git', ['-C', P, 'reset', '-q', '--hard', 'HEAD'], { windowsHide: true, env: gitEnv });
  spawnSync('git', ['-C', P, 'clean', '-qfd', '-e', '.orchestrateur'], { windowsHide: true, env: gitEnv });
  writeJob({ state: 'done', outcome: 'ok', commit: null, endedAt: new Date().toISOString() });
  {
    const before = posted.length;
    const r = await dispatch('P', 'Ajoute une seconde option', ['--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple']);
    ok(!posted.slice(before).some(p => p.heldBy?.kind === 'verifying'), 'vérification terminée : la tâche part normalement', r.stderr);
  }

  // -------------------------------------------------------------------------
  section('5. Musicien à couloirs : un couloir libre prend la tâche, sinon elle attend (verifying, pas capacity)');
  const LJOB = 'v-20261129T201500-45b163';
  writeJob({ id: LJOB, project: 'L', cwd: L });
  {
    const before = posted.length;
    const r = await dispatch('L', 'Écris un résumé dans notes.md', []);
    const laneLog = (() => { try { return fs.readFileSync(path.join(LOGS, 'lanes', 'L', '1.jsonl'), 'utf8'); } catch { return ''; } })();
    ok(!posted.slice(before).some(p => p.heldBy), 'aucune retenue : un couloir libre existe', `${r.status}\n${r.stderr}`);
    ok(/couloir 1/.test(r.stdout) && /Écris un résumé/.test(laneLog), 'la tâche est partie dans le couloir 1 (copie de travail à part)', `${r.stdout.slice(-600)}\n${r.stderr.slice(-600)}`);
    ok(!/Écris un résumé/.test(JSON.stringify(logOf('L').filter(e => e.type === 'user_prompt'))) && appOf(L) === 'export const v = 1;\n', 'rien n’est écrit dans la copie principale');
  }
  // Lane 1 busy (held by this live process): only lane 0 would remain.
  const lane1Lock = path.join(LOGS, 'lanes', 'L', '1.turnlock');
  fs.mkdirSync(path.dirname(lane1Lock), { recursive: true });
  fs.writeFileSync(lane1Lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), turn: 'test' }));
  {
    const before = posted.length;
    const r = await dispatch('L', 'Écris un second résumé', []);
    const p = lastPost(before);
    ok(r.status === 0 && p?.url === '/api/queue-held' && p.front === true && p.heldBy?.kind === 'verifying' && p.heldBy.job === LJOB, 'tous les couloirs occupés : retenue par la vérification (pas « capacity »), en tête', `${r.status} ${JSON.stringify(p)}\n${r.stderr}`);
  }
  fs.rmSync(lane1Lock, { force: true });

  // -------------------------------------------------------------------------
  section('6. Serveur et tableau de bord : la raison est visible dans la file');
  {
    const s = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    const ui = fs.readFileSync(path.join(ROOT, 'public', 'salle.js'), 'utf8');
    ok(/heldBy: e\.heldBy \|\| null/.test(s), 'GET /api/queue/:projet : chaque entrée porte heldBy');
    ok(/⏸ retenue : \$\{e\.heldBy\.kind === "verifying"/.test(ui) && /row\("Retenue", e\.heldBy/.test(ui), 'panneau de la file : « ⏸ retenue : vérification … » et la raison dans le détail');
  }
} finally {
  srv.close();
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
