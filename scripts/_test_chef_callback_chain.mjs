#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_callback_chain.mjs — the chef is woken at the end of a
// chain of turns, and when a musician goes idle while the chef still has work
// waiting for it (2026-11-26)
// ============================================================================
// User questions (2026-11-26, verbatim): « pourquoi tout était inactif au moment
// où je t'ai posé la question ? » then « Tu as mis en route une correction pour
// être réveillé ? ». A detached verification launched by a « callback chef »
// turn woke the musician without the callback: the chef got a plain
// notification only, and the musician stayed idle for 2 h 30.
//
// Permanent requirement test:
//   1. the callback of a turn is handed on to what that turn launches: real
//      dispatch.mjs turn, real verify-job.mjs launched from inside it WITHOUT
//      --callback, real wake turn ⇒ the server wakes the chef at its end; a turn
//      without callback hands on none;
//   2. safety net (scripts/chef-idle-waiting.mjs): a musician idle with an empty
//      queue while the chef's TODO_LIST.md has an unchecked « EN ATTENTE :
//      <project> — … » line wakes the chef once, with the lines, launching
//      nothing.
//
//   node scripts/_test_chef_callback_chain.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as V from './verify-job.mjs';
import { addNotice } from './pending-notices.mjs';
import { awaitedWake, scanProject } from './fleet-status-core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DISPATCH = path.join(HERE, 'dispatch.mjs');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-cb-chain-'));
const P = path.join(T, 'proj');
const LOGS = path.join(T, 'logs');
const CHEF = path.join(T, 'chef');
for (const d of [LOGS, P, CHEF]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: CHEF }, { name: 'P', path: P }],
}));

// Fake claude of this suite: records what the turn's tools inherit and, on demand,
// runs the real verify-job.mjs from inside the turn, then plays the usual fake.
const WRAPPER = path.join(T, 'claude_in_turn.mjs');
const TURN_ENV = path.join(T, 'turn-env.jsonl');
fs.writeFileSync(WRAPPER, `
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const launch = process.env.TEST_VERIFY_LAUNCH;
let out = null;
if (launch) {
  const r = spawnSync(process.execPath, [${JSON.stringify(path.join(HERE, 'verify-job.mjs'))}, 'launch', ...JSON.parse(launch)], { encoding: 'utf8', windowsHide: true });
  out = { status: r.status, text: String(r.stdout || '') + String(r.stderr || '') };
}
fs.appendFileSync(${JSON.stringify(TURN_ENV)}, JSON.stringify({ callback: process.env.ORCH_TURN_CALLBACK || null, launch: out }) + '\\n');
await import(${JSON.stringify(pathToFileURL(FAKE).href)});
`);

const baseEnv = { ...process.env };
for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_|STEP_TOKEN|OBS_ID|TEST_LABEL|REQUEST_ID|SUITE_LOCK_HELD|VERIFY_)|^DISPATCH_(SLOT|TICKET|WAKE_GEN|REPORT_ONLY)$|^FAKE_(PIPE|CLAUDE)_/.test(k)) delete baseEnv[k];
Object.assign(baseEnv, { DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: WRAPPER, FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: '1', ORCH_NO_PENDING_RELEASE: '1', ORCH_VERIFY_ROOT: T, ORCH_VERIFY_JOB_LAUNCH_LOG: path.join(T, 'verify-launch.log'), ORCH_SUITE_LOCK_DIR: path.join(T, 'locks') });

const node = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, args, { env: { ...baseEnv, ...env }, windowsHide: true });
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => c.kill(), 120_000);
  c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
});
const dispatch = (args, env) => node([DISPATCH, 'P', ...args], env);
const events = () => { try { return fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const lastOf = (type) => events().filter(e => e.type === type).pop();
const turnEnvs = () => { try { return fs.readFileSync(TURN_ENV, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
// What the server pump decides at the end of the last turn.
const serverWake = () => awaitedWake({ expected: lastOf('user_prompt')?.callback || null, conductor: 'chef', name: 'P', newState: scanProject('P', LOGS).state, ev: lastOf('result') });
const jobIdIn = (text) => (/v-\d{8}T\d{6}-[0-9a-f]{6}/.exec(text || '') || [])[0];
// Runs the recorded job (no real command) and returns what it would wake with.
const finishJob = async (id) => {
  let woke = null;
  // Since 2026-11-27 the musician's wake turn only takes the notice waiting for it (pending-notices.mjs):
  // the stub leaves it there exactly like verify-job's own wake does, then the test runs the wake turn.
  await V.runJob(T, id, { lock: (fn) => fn({}), runCommand: () => ({ ok: true, code: 0, ms: 5, out: 'vert' }), wake: async (_r, job) => {
    woke = job;
    addNotice(LOGS, job.project, { id: job.id, text: V.wakeText(job), source: 'verification', callback: job.callback || null });
    return { ok: true, how: 'test' };
  } });
  return woke;
};
const LAUNCH = ['P', '--label', 'ciblée', '--', 'node', '-e', '0'];

try {
  section('1. le « callback chef » d’un tour se transmet à ce qu’il lance');
  const first = await dispatch(['lance la vérification', '--source', 'chef', '--callback', 'chef'], { TEST_VERIFY_LAUNCH: JSON.stringify(LAUNCH) });
  const inTurn = turnEnvs().pop();
  const id = jobIdIn(inTurn?.launch?.text);
  ok(first.code === 0 && inTurn?.launch?.status === 0 && !!id, 'tour « callback chef » : vérification détachée lancée depuis le tour, sans --callback', first.out + JSON.stringify(inTurn));
  const job = id ? V.readJob(T, id) : null;
  ok(job?.callback === 'chef', 'la vérification porte le rappel du tour qui l’a lancée (repris par le code)', JSON.stringify(job?.callback));

  const woke = id ? await finishJob(id) : null;
  const wakeArgv = woke ? V.wakeArgs(woke, { dispatchPath: DISPATCH }) : null;
  const second = wakeArgv ? await node(wakeArgv) : { code: null, out: 'aucun réveil' };
  const prompt = lastOf('user_prompt');
  ok(second.code === 0 && prompt?.source === 'verification' && prompt?.callback === 'chef', 'le tour de réveil du musicien porte « callback chef »', second.out + JSON.stringify(prompt && { source: prompt.source, callback: prompt.callback }));
  ok(serverWake()?.outcome === 'done', 'sa fin réveille le chef ([CALLBACK_WAKE]), pas une simple notification', JSON.stringify(serverWake()));
  ok(turnEnvs().pop()?.callback === 'chef', 'et le rappel reste transmissible au maillon suivant', JSON.stringify(turnEnvs().pop()));

  // A turn nobody awaits hands on nothing, even if its parent process had one.
  const alone = await dispatch(['sans rappel'], { TEST_VERIFY_LAUNCH: JSON.stringify(LAUNCH), ORCH_TURN_CALLBACK: 'chef' });
  const aloneEnv = turnEnvs().pop();
  const aloneId = jobIdIn(aloneEnv?.launch?.text);
  ok(alone.code === 0 && aloneEnv?.callback === null && !!aloneId && V.readJob(T, aloneId).callback === null, 'tour sans rappel : rien n’est transmis (aucun rappel hérité d’un autre tour)', alone.out + JSON.stringify(aloneEnv));

  section('2. filet : musicien libre, file vide, « EN ATTENTE » chez le chef');
  let M = null;
  try { M = await import('./chef-idle-waiting.mjs'); } catch (e) { ok(false, 'module scripts/chef-idle-waiting.mjs présent', e.message); }
  if (M) {
    const todoFile = path.join(CHEF, 'TODO_LIST.md');
    const stateFile = path.join(LOGS, 'chef-idle-waiting.json');
    const todo = [
      '# TODO',
      '- [ ] (2026-11-26 07:00) EN ATTENTE : P — reprendre la réutilisation de session',
      '- [ ] 2026-11-26 — EN ATTENTE : P — mesurer les tokens',
      '- [x] (2026-11-25) EN ATTENTE : P — déjà faite',
      '- [~] (2026-11-25) EN ATTENTE : P — en cours',
      '- [ ] (2026-11-25) EN ATTENTE : P-dev — autre projet',
      '- [ ] (2026-11-25) à voir plus tard pour P',
    ].join('\n') + '\n';
    fs.writeFileSync(todoFile, todo);
    const lines = M.waitingLines(todo, 'P');
    ok(lines.length === 2 && /réutilisation de session/.test(lines[0]) && /mesurer les tokens/.test(lines[1]), 'seules les lignes non cochées « EN ATTENTE : P — … » comptent', JSON.stringify(lines));

    const base = { project: 'P', conductor: 'chef', todoFile, stateFile, busy: false, queueLength: 0 };
    ok(M.idleWaitingWake({ ...base, busy: true }) === null, 'musicien en cours : pas de réveil');
    ok(M.idleWaitingWake({ ...base, queueLength: 1 }) === null, 'file non vide : pas de réveil');
    ok(M.idleWaitingWake({ ...base, project: 'chef' }) === null, 'jamais le chef pour lui-même');
    const logBefore = events().length;
    const item = M.idleWaitingWake(base);
    ok(!!item && item.source === 'P' && !!item.key && /libre/i.test(item.report) && /réutilisation de session/.test(item.report) && /mesurer les tokens/.test(item.report) && !/déjà faite|autre projet/.test(item.report),
      'libre + file vide : un réveil du chef, rapport court avec les lignes en attente', JSON.stringify(item));
    ok(M.idleWaitingWake(base) === null, 'une seule fois pour les mêmes lignes (mémorisé sur disque)');
    ok(fs.readFileSync(todoFile, 'utf8') === todo && events().length === logBefore && !fs.existsSync(path.join(LOGS, 'queue', 'P.json')), 'aucune tâche relancée : ni dispatch, ni file, TODO du chef intacte');
    ok(M.idleWaitingWake({ ...base, todoFile: path.join(CHEF, 'absente.md') }) === null, 'pas de TODO du chef : rien');

    const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
    ok(/chef-idle-waiting\.mjs/.test(server) && /idleWaitingWake\(/.test(server), 'branché dans le serveur (server.js)');
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
