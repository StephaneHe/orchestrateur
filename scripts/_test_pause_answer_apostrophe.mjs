#!/usr/bin/env node
// ============================================================================
// scripts/_test_pause_answer_apostrophe.mjs — a pause answer is recognised
// whatever apostrophe, quotes, case or spacing it was typed with, and reaches
// its paused run even when it came with --pipeline
// ============================================================================
//
// Chef request (2026-12-17, efficiency follow-up): a chef answer to a pause sent
// with a straight apostrophe (« changer d'approche p-… ») was not taken as the
// menu word « changer d’approche »: launched by the Routage with --pipeline dev
// it became a NEW pipeline task, found no free lane (the lane waited for that very
// answer) and was requeued at the head every ~20 s with a new id (~10 requeues).
//
// Protected:
//   1. matchOptionKey / bareMenuAnswer: straight, typographic, backtick and
//      modifier apostrophes, quotes, case and spacing read as the menu word; a
//      request that only starts with the menu word is not a bare answer;
//   2. parseChefDecision: the chef's « changer d'approche — raison » is the
//      option offered as « changer d’approche », reason kept;
//   3. real dispatch.mjs: « changer d'approche <run> » sent WITH --pipeline dev
//      answers the paused run (same run, no new run, no queue entry).
//
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
//
//   node scripts/_test_pause_answer_apostrophe.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { matchOptionKey, bareMenuAnswer } from './pause-diagnosis.mjs';
import { parseChefDecision } from './process-pause.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const KEY = 'changer d’approche';
const RUN_ID = 'p-20261217T112106-a52a31';

// ---------------------------------------------------------------------------
section('1. Apostrophes, guillemets, casse, espaces');
for (const said of ["changer d'approche", 'changer d‘approche', 'changer d`approche', 'changer dʼapproche', 'changer d´approche', 'CHANGER D’APPROCHE', "  Changer   d'Approche  ", 'changer d\'approche']) {
  ok(matchOptionKey(said) === KEY, `« ${said} » → « ${KEY} »`, matchOptionKey(said));
}
for (const said of [`changer d'approche ${RUN_ID}`, `« changer d'approche » ${RUN_ID}`, `“changer d'approche” ${RUN_ID}.`, `[CHEF_ANSWER] changer d'approche ${RUN_ID}`]) {
  ok(bareMenuAnswer(said) === KEY, `réponse seule : « ${said} »`, bareMenuAnswer(said));
}
ok(bareMenuAnswer(`changer d'approche pour le cache de ${RUN_ID}`) === null, 'une demande qui commence par le mot du menu n’est pas une réponse seule');
ok(bareMenuAnswer('ajoute un bouton') === null && bareMenuAnswer('') === null, 'texte ordinaire : aucune réponse');

// ---------------------------------------------------------------------------
section('2. Décision du chef à une pause de processus');
{
  const d = parseChefDecision(`[ANSWER] changer d'approche — la même correction a échoué trois fois`, { options: ['corriger le code', KEY, 'abandonner'] });
  ok(d.ok && d.key === KEY && d.reason === 'la même correction a échoué trois fois', `« changer d'approche — … » : option « ${KEY} », raison gardée`, JSON.stringify(d));
}

// ---------------------------------------------------------------------------
// Throwaway root: a run paused at Livrer, then the answer sent with --pipeline dev.
// ---------------------------------------------------------------------------
section('3. dispatch.mjs : la réponse envoyée avec --pipeline dev reprend l’exécution en pause');
const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-pause-apos-'));
const P = path.join(T, 'proj');
for (const d of [path.join(T, 'logs'), P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
  history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
}));
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');

const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1' };
for (const k of Object.keys(baseEnv)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL)$|^DISPATCH_SLOT$|^FAKE_PIPE_|^ORCH_PIPE_(ITEMS|REVIEW_ROUNDS|GREEN_ATTEMPTS|CRITERIA_ATTEMPTS)$/.test(k)) delete baseEnv[k];
const dispatch = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, windowsHide: true });
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => c.kill(), 240_000);
  c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
});
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const runs = () => { try { return fs.readdirSync(path.join(T, 'logs', 'runs')).filter(r => r.startsWith('p-')); } catch { return []; } };
const runState = (run) => JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8'));
const go = async (args, env) => {
  const n0 = logOf().length;
  const r = await dispatch(args, env);
  const evs = logOf().slice(n0);
  return { ...r, evs, run: evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run };
};
// Livrer refused every attempt (no commit): the run pauses at Livrer.
const LIVRER_KO = { FAKE_PIPE_BAD: 'livrer:99', ORCH_PIPE_CRITERIA_ATTEMPTS: '1' };

let r = await go(['Ajoute le tri des vidéos', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], LIVRER_KO);
const run = r.run;
ok(r.code === 2 && run && runState(run).status === 'paused', `exécution en pause (code ${r.code})`, r.out.slice(-900));
const before = runs().length;
r = await go([`changer d'approche ${run}`, '--pipeline', 'dev'], LIVRER_KO);
ok(runs().length === before, `aucune nouvelle exécution (${before} → ${runs().length})`, r.out.slice(-900));
ok(r.run === run, `la réponse va à l’exécution en pause ${run} (obtenu : ${r.run || '—'})`, r.out.slice(-900));
ok(/répond à la pause de/.test(r.out), 'la reprise est dite (pas de nouvelle exécution dev)', r.out.slice(-600));
ok(!r.evs.some(e => e.subtype === 'queue_entry_held'), 'jamais remise en file');

srv.close();
try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* temp dir */ }
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
