#!/usr/bin/env node
// ============================================================================
// scripts/_test_step_session_reuse.mjs — the TDD steps of one point share one
// model session, so the project context is not reloaded at every step
// ============================================================================
//
// User decision (2026-11-25), verbatim: « ok pour la conservation de session »,
// answering the chef's proposal: « faire garder une même session à plusieurs
// étapes d'un point, plutôt qu'une session neuve à chaque étape. C'est ce qui
// coûte le plus. »
//
// Protected:
//   1. red → green → refactor of the same item with the same model resume ONE
//      session; another item starts its own; the Review never resumes a session
//      that wrote the code, nor does Livrer;
//   2. another model never resumes the session of the previous step;
//   3. a session too long (existing threshold, ORCH_CONTEXT_MAX_TOKENS) is not
//      resumed: the next step starts fresh;
//   4. a resume the CLI cannot do falls back to a fresh session, without a
//      failed step.
//
// Real dispatch.mjs, real engine, fake claude, throwaway root (never 7777).
//
//   node scripts/_test_step_session_reuse.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// Throwaway root, project and notification listener.
const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-stepsession-'));
const P = path.join(T, 'proj');
for (const d of [path.join(T, 'logs'), P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
const SONNET = 'claude-sonnet-5-5', OPUS = 'claude-opus-5-5';
const routing = (models = {}) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2,
  assignments: {
    'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' },
    ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer']
      .map(s => [`dev.${s}`, { provider: 'anthropic', model: models[s] || SONNET }])),
  },
  history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
}));

const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- start\n');
fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
const H0 = g('rev-parse', 'HEAD').stdout.trim();
const reset = () => { g('reset', '-q', '--hard', H0); g('clean', '-qfd', '-e', '.orchestrateur'); };

// CLI double: the fake claude, plus what these cases need.
//   STUB_RESUME_LOG   every --resume it was asked for
//   STUB_RESUME_FAIL  a --resume ends as the real CLI does on an unknown session
//   STUB_CONTEXT      the turn reports a request of that many context tokens
const STUB = path.join(T, 'claude-stub.mjs');
fs.writeFileSync(STUB, `
import fs from 'node:fs';
const a = process.argv.slice(2);
const val = (n) => (a.indexOf(n) >= 0 ? a[a.indexOf(n) + 1] : null);
const resume = val('--resume');
if (resume && process.env.STUB_RESUME_LOG) fs.appendFileSync(process.env.STUB_RESUME_LOG, resume + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
if (resume && process.env.STUB_RESUME_FAIL === '1') {
  process.stderr.write('No conversation found with session ID: ' + resume + '\\n');
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 0, duration_ms: 5, duration_api_ms: 0, errors: ['No conversation found with session ID: ' + resume], total_cost_usd: 0 });
  process.exit(1);
}
if (process.env.STUB_CONTEXT && !a.join(' ').includes('[CLASSIFY]')) {
  out({ type: 'assistant', message: { model: val('--model'), content: [], usage: { input_tokens: 2, cache_read_input_tokens: Number(process.env.STUB_CONTEXT) } } });
}
await import(${JSON.stringify(pathToFileURL(FAKE).href)});
`);

const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: STUB, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1' };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL',
  'ORCH_CONTEXT_MAX_TOKENS', 'ORCH_REQUEST_ID', 'FAKE_PIPE_BAD', 'FAKE_PIPE_REVIEW', 'FAKE_PIPE_REVIEW_ITEM', 'FAKE_PIPE_ITEMS', 'FAKE_PIPE_BIG', 'FAKE_PIPE_REFACTOR', 'FAKE_PIPE_COVERED']) delete baseEnv[k];

const readJsonl = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const logOf = () => readJsonl(path.join(T, 'logs', 'P.jsonl'));

/** One run; → exit code, output, run state and the session each model step ran in. */
async function go(args, env = {}) {
  const n0 = logOf().length;
  const r = await new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    const t = setTimeout(() => c.kill(), 180_000);
    c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
  });
  const run = logOf().slice(n0).find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  let state = {};
  try { state = JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8')); } catch { /* no run */ }
  const steps = (state.steps || []).filter(x => x.source !== 'code' && x.status !== 'skipped').map(x => ({
    id: x.id, item: x.item ?? null, status: x.status,
    sid: readJsonl(path.join(T, 'logs', 'runs', run, `${x.key}.jsonl`)).filter(e => e.type === 'system' && e.subtype === 'init').pop()?.session_id || null,
  }));
  return { ...r, run, state, steps };
}
const sid = (r, id, item = null) => r.steps.find(x => x.id === id && (item == null || x.item === item))?.sid || null;
const trace = (r) => r.steps.map(x => `${x.id}${x.item != null ? `#${x.item}` : ''}:${x.status}:${String(x.sid).slice(0, 8)}`).join('  ');
const LIGHT = ['Ajoute une multiplication', '--pipeline', 'dev', '--mode', 'leger'];

// ---------------------------------------------------------------------------
section('1. Même item, même model : une seule session de rouge à refactor ; revue neuve');
{
  reset(); routing();
  const r = await go(['Ajoute 2 multiplications', '--pipeline', 'dev', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '2', FAKE_PIPE_REFACTOR: '1', ORCH_PIPE_REFACTOR_MIN: '1' });
  ok(r.code === 0 && r.state.status === 'done', `exécution complète de 2 items terminée (${r.state.status})`, r.out.slice(-800));
  for (const n of [1, 2]) {
    const a = sid(r, 'rouge', n), b = sid(r, 'vert', n), c = sid(r, 'refactor', n);
    ok(!!a && a === b, `item ${n} : Vert reprend la session de Rouge`, trace(r));
    ok(!!a && a === c, `item ${n} : Refactor reprend la même session`, trace(r));
  }
  ok(!!sid(r, 'rouge', 2) && sid(r, 'rouge', 2) !== sid(r, 'rouge', 1), 'item 2 : sa propre session (jamais l’historique de l’item 1)', trace(r));
  const writers = new Set(r.steps.filter(x => ['rouge', 'vert', 'refactor', 'livrer'].includes(x.id)).map(x => x.sid));
  const reviews = r.steps.filter(x => x.id === 'revue');
  ok(reviews.length >= 2 && reviews.every(x => x.sid && !writers.has(x.sid)) && new Set(reviews.map(x => x.sid)).size === reviews.length,
    'Revue : regard neuf, jamais la session qui a écrit le code, une par item', trace(r));
  const tdd = new Set(r.steps.filter(x => ['rouge', 'vert', 'refactor'].includes(x.id)).map(x => x.sid));
  ok(!!sid(r, 'livrer') && !tdd.has(sid(r, 'livrer')), 'Livrer : sa propre session', trace(r));
}

// ---------------------------------------------------------------------------
section('2. Un model différent ne reprend jamais la session d’un autre');
{
  reset(); routing({ vert: OPUS });
  const r = await go(LIGHT);
  ok(r.code === 0 && !!sid(r, 'rouge') && !!sid(r, 'vert') && sid(r, 'rouge') !== sid(r, 'vert'), 'Rouge (sonnet) puis Vert (opus) : deux sessions', `${trace(r)}\n${r.out.slice(-500)}`);
}

// ---------------------------------------------------------------------------
section('3. Session trop longue : l’étape suivante repart à neuf');
{
  reset(); routing();
  let r = await go(LIGHT, { STUB_CONTEXT: '1000', ORCH_CONTEXT_MAX_TOKENS: '5000' });
  ok(r.code === 0 && !!sid(r, 'rouge') && sid(r, 'rouge') === sid(r, 'vert'), 'sous le seuil : Vert reprend la session de Rouge', `${trace(r)}\n${r.out.slice(-500)}`);
  reset();
  r = await go(LIGHT, { STUB_CONTEXT: '900000', ORCH_CONTEXT_MAX_TOKENS: '5000' });
  ok(r.code === 0 && !!sid(r, 'vert') && sid(r, 'rouge') !== sid(r, 'vert'), 'au-delà du seuil (900 000 tokens) : session neuve', `${trace(r)}\n${r.out.slice(-500)}`);
}

// ---------------------------------------------------------------------------
section('4. Reprise impossible : session neuve, sans échec');
{
  reset(); routing();
  const LOG = path.join(T, 'resumes.txt');
  const r = await go(LIGHT, { STUB_RESUME_FAIL: '1', STUB_RESUME_LOG: LOG });
  let asked = []; try { asked = fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean); } catch { /* none */ }
  ok(!!sid(r, 'rouge') && asked.includes(sid(r, 'rouge')), 'la reprise de la session de Rouge a bien été tentée', `${trace(r)}\ndemandées : ${asked.join(', ') || 'aucune'}`);
  ok(r.code === 0 && r.state.status === 'done' && r.steps.every(x => x.status === 'ok') && !!sid(r, 'vert') && sid(r, 'vert') !== sid(r, 'rouge'),
    `la reprise échoue : session neuve, exécution livrée sans étape en échec (${r.state.status})`, `${trace(r)}\n${r.out.slice(-800)}`);
}

srv.close();
try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
