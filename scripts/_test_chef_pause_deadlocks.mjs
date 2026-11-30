#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_pause_deadlocks.mjs — a paused run never blocks the work
// in silence, and process matters never reach the user as questions
// ============================================================================
//
// User request of 2026-11-24 (« si c'est interne, pourquoi tu n'y remédies
// pas ? » and « Pourquoi je vois encore ce genre de message ? »), four defects:
//   1. a lane task waited 70 min to integrate into a main checkout held by a
//      PAUSED run (whose resume waited for the lane): nobody was told. The wait
//      must be signalled within minutes, naming the run and the way out.
//      Contract: finishTask logs `system/lane_main_held` {run, text} WHILE it
//      waits, after ORCH_LANE_HELD_SIGNAL_MS (default: a few minutes), and
//      dispatch.mjs forwards that signal to the chef.
//   2. a resume refused « la branche a avancé depuis la pause » although the
//      run had completed no step and modified nothing: it must start again from
//      the current head.
//   3. the chef's « [ANSWER] … » to a musician's process question is internal:
//      relayed to the musician, never shown to the user (at most folded).
//      3b: why the first answer of 2026-11-24 was « not applied »: its relay found
//      the musician's copy busy and waited in place, unseen by the watch; it now
//      goes to the queue, where the watch recognises it.
//   4. a process pause addressed to the chef is never shown to the user as a
//      question waiting for them.
//
// Real lanes.mjs, dispatch.mjs, turn-core.js; fake claude; throwaway roots.
//
//   node scripts/_test_chef_pause_deadlocks.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as lanes from './lanes.mjs';
import { chefAnswerRelay, unappliedChefAnswers } from './chef-relay.mjs';
import { deriveState } from './fleet-status-core.mjs';
import '../public/turn-core.js';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

process.env.ORCH_TEST_LIST = '0';
process.env.ORCH_LANE_MAIN_POLL_MS = '200';
process.env.ORCH_LANE_HELD_SIGNAL_MS = '500';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
const TC = globalThis.TurnCore;
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-pause-deadlock-'));

const g = (dir, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

// ---------------------------------------------------------------------------
section('1. Couloir bloqué par une exécution EN PAUSE sur la copie principale : signalé pendant l’attente');
{
  const T = path.join(TMP, 'l'), LOGS = path.join(T, 'logs'), dirP = path.join(T, 'proj');
  const RUN = 'p-20261124T071316-9e86f2';
  fs.mkdirSync(path.join(LOGS, 'runs', RUN), { recursive: true });
  write(dirP, 'package.json', JSON.stringify({ name: 'p', version: '1.0.0' }, null, 2) + '\n');
  write(dirP, 'CHANGELOG.md', '# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-10-01\n\n### Added\n\n- start\n');
  write(dirP, 'shared.txt', 'base\n');
  g(dirP, 'init', '-q', '-b', 'dev'); g(dirP, 'add', '-A'); g(dirP, 'commit', '-q', '-m', 'init');
  const project = { name: 'P', path: dirP };
  const { dir } = await lanes.ensureLane({ root: T, project, k: 1, trust: false });
  lanes.startTask({ logsDir: LOGS, project, k: 1, dir, task: 't-1', turn: 'turn-1', title: 'Lot 4' });
  write(dir, 'shared.txt', 'lane\n');
  write(dir, 'changelog.d/t-1.md', '---\nbump: patch\n---\n\n### Fixed\n\n- x\n');
  // The paused run of the main checkout left its work uncommitted on the same file.
  fs.writeFileSync(path.join(LOGS, 'runs', RUN, 'run.json'), JSON.stringify({ run: RUN, project: 'P', pipeline: 'dev', status: 'paused', pausedLimit: 'items' }));
  write(dirP, 'shared.txt', 'paused run work\n');

  const events = [];
  const waitMs = 8000;
  lanes.finishTask({ logsDir: LOGS, project, k: 1, dir, turnEnd: 'done', title: 'Lot 4', waitMs, log: (e) => events.push({ ...e, at: Date.now() }) });
  const end = events.find(e => e.subtype === 'lane_main_dirty_wait');
  const held = events.find(e => e.subtype === 'lane_main_held');
  ok(!!end, 'l’intégration a bien attendu la copie principale (mise en place)', JSON.stringify(events));
  ok(held && held.run === RUN, `l’attente est signalée en nommant l’exécution en pause ${RUN}`, JSON.stringify(events.map(e => e.subtype)));
  ok(held && end && end.at - held.at >= waitMs / 2, 'le signal part PENDANT l’attente, pas à son expiration', held && end ? `${end.at - held.at} ms avant la fin` : 'aucun signal');
  ok(held && /--pipeline-resume|abandonner/.test(held.text || ''), 'le signal donne la sortie à prendre', held?.text);
  ok(/lane_main_held/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'dispatch.mjs'), 'utf8')), 'dispatch.mjs transmet ce signal au chef');
}

// ---------------------------------------------------------------------------
section('2. Aucune étape terminée, rien de modifié, la branche a avancé : la reprise repart de la tête actuelle');
const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
{
  const T = path.join(TMP, 'd'), P = path.join(T, 'proj'), LOGS = path.join(T, 'logs');
  for (const d of [LOGS, P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
  }));
  fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
    version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
    history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
  }));
  write(P, 'package.json', JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  write(P, 'test/base.test.mjs', "import { test } from 'node:test';\ntest('base', () => {});\n");
  write(P, 'src/pipe.mjs', 'export const id = (x) => x;\n');
  write(P, 'CHANGELOG.md', '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  write(P, 'docs/USER_REQUIREMENTS.md', '| date | demande | test | version |\n|---|---|---|---|\n');
  write(P, '.orchestrateur/pipeline.json', JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
  g(P, 'init', '-q'); g(P, 'add', '-A'); g(P, 'commit', '-q', '-m', 'init');
  const head = () => g(P, 'rev-parse', 'HEAD').stdout.trim();

  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
    ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1',
    // The first step is refused at once: the run pauses with no step completed.
    FAKE_PIPE_BAD: 'comprendre:99', ORCH_PIPE_CRITERIA_ATTEMPTS: '1' };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|REQUEST_ID)$|^DISPATCH_SLOT$/.test(k)) delete env[k];
  const dispatch = (args) => new Promise(resolve => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    const t = setTimeout(() => c.kill(), 240_000);
    c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
  });
  const logOf = () => fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const runState = (run) => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', run, 'run.json'), 'utf8'));

  let res = await dispatch(['Ajoute le tri des vidéos', '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple']);
  const run = logOf().find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  const s0 = run && runState(run);
  ok(res.code === 2 && s0?.status === 'paused' && !(s0.steps || []).some(s => s.status === 'ok'), `mise en place : en pause sans aucune étape terminée (code ${res.code})`, res.out.slice(-900));
  ok(g(P, 'status', '--porcelain', '--', 'src', 'test', 'package.json').stdout.trim() === '', 'mise en place : rien de modifié dans le projet');

  write(P, 'src/hors.mjs', 'export const h = 1;\n');
  g(P, 'add', '--', 'src/hors.mjs'); g(P, 'commit', '-q', '-m', 'feat: hors pipeline');
  const F = head();

  res = await dispatch(['--pipeline-resume', run, 'continuer']);
  const last = logOf().filter(e => e.type === 'result').pop()?.result || '';
  ok(res.code !== 65 && !/reprise refusée/.test(last), `« continuer » accepté (code ${res.code})`, last || res.out.slice(-900));
  ok(runState(run)?.base === F, 'l’exécution repart de la tête actuelle (base = commit arrivé pendant la pause)', `${runState(run)?.base} vs ${F}`);
  ok(g(P, 'merge-base', '--is-ancestor', F, 'HEAD').status === 0, 'le commit arrivé pendant la pause reste sur la branche');
}
srv.close();

// ---------------------------------------------------------------------------
section('3. Réponse « [ANSWER] » du chef à une question de processus : acheminée au musicien, pas affichée');
{
  const asked = { type: 'user_prompt', source: 'supervision', orch_turn: 't1', timestamp: '2026-11-24T08:00:00Z',
    text: '[NEEDS_CHEF_INPUT_FROM:P] Le musicien « P » te demande une décision :\n\nDécouper ou continuer ?' };
  const answer = { type: 'result', orch_turn: 't1', result: '[ANSWER] découper — plus sûr', timestamp: '2026-11-24T08:01:00Z' };
  const relay = chefAnswerRelay({ lines: [asked, answer], result: answer });
  ok(relay.musician === 'P' && /^\[CHEF_ANSWER\] découper/.test(relay.prompt || ''), 'la réponse est acheminée au musicien', JSON.stringify(relay));
  const kind = TC.machinePrompt(asked)?.kind || null;
  ok(kind === 'question' && TC.chefReplyShown(answer.result, { kind }) === false, 'la réponse du chef n’est pas affichée à l’utilisateur (repliée)', kind);
}

// ---------------------------------------------------------------------------
section('3b. Pourquoi la 1re réponse « [ANSWER] » n’était pas appliquée : le relais attendait sur place, invisible');
{
  // 2026-11-24 07:16: the relay found lane 0 taken 4 s earlier and waited in place (no
  // --queue-if-busy), so the watch saw neither a decided pause nor a queued answer.
  const L = path.join(TMP, 'w'), RUN = 'p-20261124T071316-9e86f2';
  fs.mkdirSync(path.join(L, 'runs', RUN), { recursive: true });
  fs.mkdirSync(path.join(L, 'queue'), { recursive: true });
  fs.writeFileSync(path.join(L, 'runs', RUN, 'run.json'), JSON.stringify({ run: RUN, project: 'P', status: 'paused',
    chefPause: { status: 'pending', n: 1, at: '2026-11-24T07:16:49Z', options: ['corriger le test', 'changer d’approche'] } }));
  const chefEvents = [
    { type: 'user_prompt', orch_turn: 'tq', timestamp: '2026-11-24T07:16:50Z', text: `[NEEDS_CHEF_INPUT_FROM:P] [${RUN} · pause 1] question` },
    { type: 'result', orch_turn: 'tq', timestamp: '2026-11-24T07:16:54Z', result: '[ANSWER] changer d’approche — raison' },
  ];
  const relayed = chefAnswerRelay({ lines: chefEvents, result: chefEvents[1] }).prompt;
  fs.writeFileSync(path.join(L, 'queue', 'P.json'), JSON.stringify([{ id: 'q-1', prompt: relayed, enqueuedAt: '2026-11-24T07:16:55Z' }]));
  const u = unappliedChefAnswers({ logsDir: L, conductor: 'chef', now: Date.parse('2026-11-24T07:19:12Z'), chefEvents });
  ok(u.length === 1 && u[0].queued?.id === 'q-1', 'la réponse relayée qui attend en file est reconnue « en file », pas « non appliquée »', JSON.stringify(u));
  const srvSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const relayFn = srvSrc.slice(srvSrc.indexOf('function maybeRelayChefAnswer'), srvSrc.indexOf('function maybeRelayChefAnswer') + 2000);
  ok(/spawnDirectDispatch\([^;]*queueIfBusy: true/.test(relayFn) && /opts\.queueIfBusy\) args\.push\('--queue-if-busy'\)/.test(srvSrc),
    'le relais d’une réponse du chef passe par la file quand la copie du musicien est occupée');
}

// ---------------------------------------------------------------------------
section('4. Pause de processus adressée au chef : jamais une question qui attend l’utilisateur');
{
  const text = 'alpha en pause : 3 item(s) mis de côté.\n\nNEEDS_CHEF_INPUT: [p-20261124T071316-9e86f2 · pause 1] reprendre les items ou livrer sans eux ?';
  const lines = [
    { type: 'user_prompt', text: 'Ajoute X', timestamp: '2026-11-24T08:00:00Z' },
    { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text }] } },
    { type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 1, pipeline_paused: true, chef_pause: true, result: text },
  ].map(e => JSON.stringify(e));
  const st = deriveState(lines);
  ok(st.state !== 'input' && st.awaitingChef === true, `état neutre « attend le chef », pas « input » (${st.state})`);
  ok(TC.questionOf(text) === null, 'aucune ligne « needs: » pour l’utilisateur');
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
