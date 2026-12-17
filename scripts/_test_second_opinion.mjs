#!/usr/bin/env node
// ============================================================================
// scripts/_test_second_opinion.mjs — a second opinion is never given by the
// model family of the pass it reviews
// ============================================================================
//
// User rule (2026-12-17): « Je ne veux pas que le deuxième avis qui était donné
// à Codex soit donné à Claude en cas de panne. Ça n'a pas de sens de demandé
// deux fois la même chose au même modèle. »
//
// Protects: when the second-opinion model is the same as the first pass's,
// missing (case left empty, so the
// project's default model would take over) or unavailable (codex outage), the
// step is marked as not done with its reason, the chef is told, no other model
// replaces it, and the run goes on. Also when the FIRST pass ran on codex, the
// second-opinion case is empty and Claude is limited (case 4): the named project
// default is imposed, so codex never gives the second opinion on its own review.
//
// Real dispatch.mjs, real engine, claude double, codex doubles (a failing one for
// cases 1-3, an answering one for case 4), throw-away root
// (DISPATCH_ROOT_FOR_TESTS), dead notification port.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 700)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-2nd-'));
fs.mkdirSync(path.join(T, 'logs'));
fs.mkdirSync(path.join(T, 'chef'));
const g = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });

function repo(name) {
  const dir = path.join(T, name);
  for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', type: 'module' }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
  fs.writeFileSync(path.join(dir, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
  fs.writeFileSync(path.join(dir, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- start\n');
  fs.writeFileSync(path.join(dir, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(dir, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'],
    versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md', scanCommands: ['node -e "console.log(\'SCAN\')"'] }));
  g(dir, 'init', '-q'); g(dir, 'add', '-A'); g(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

const NAMES = ['A', 'B', 'C', 'D'];
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, ...NAMES.map(n => ({ name: n, path: path.join(T, n) }))],
}));
const routing = (extra = {}) => fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, history: [], enforcement: { projects: NAMES, pipelines: ['audit'] },
  assignments: { 'audit.revue-manuelle': { provider: 'anthropic', model: 'claude-opus-5-5' }, ...extra },
}, null, 2));

// A codex that is down: every call fails.
const DEAD_CODEX = path.join(T, 'dead_codex.mjs');
fs.writeFileSync(DEAD_CODEX, "process.stdin.resume();\nprocess.stdin.on('end', () => { console.error('codex sandbox unavailable'); process.exit(1); });\n");

const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, CODEX_BIN: DEAD_CODEX, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1',
  FAKE_CLAUDE_LATENCY_MS: '5', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9', ORCH_PIPE_PROGRESS_MS: '200',
  ORCH_BACKOFF_STEP_MS: '5', ORCH_BACKOFF_MAX_TIERS: '1' };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'CODEX_HOME', 'GITLEAKS_BIN']) delete env[k];

const jsonLines = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
const chefNotices = () => {
  const dir = path.join(T, 'logs', 'notify-spool');
  try { return fs.readdirSync(dir).map(n => JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8'))).filter(p => p.project === 'chef'); } catch { return []; }
};

/** One audit run on a fresh repo. */
function run(name) {
  repo(name);
  const seen = path.join(T, `seen-${name}.log`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), name, 'fais un audit de sécurité', '--pipeline', 'audit', '--test', 'règle utilisateur'],
    { env: { ...env, FAKE_PIPE_SEEN_LOG: seen }, encoding: 'utf8', timeout: 240_000, windowsHide: true });
  const evs = jsonLines(path.join(T, 'logs', `${name}.jsonl`));
  const run = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  let st = null;
  try { st = JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8')); } catch { /* no run */ }
  const second = (st?.steps || []).filter(s => s.id === 'second-avis');
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { r, seen, evs, run, st, second, out };
}

/** One audit run, then the checks common to every outage case. */
function audit(name) {
  const { r, seen, evs, run: id, st, second, out } = run(name);
  ok(!jsonLines(seen).some(s => s.step === 'second-avis'), 'aucun autre model (Claude) ne fait le second avis à la place', JSON.stringify(second));
  ok(second.length > 0 && second.at(-1).status === 'skipped', 'étape « second avis » marquée non faite (skipped)', JSON.stringify(second));
  const skip = evs.find(e => e.subtype === 'pipeline_second_opinion_skipped');
  ok(skip && String(skip.why || '').length > 0, 'le journal du musicien dit que le second avis n’a pas été fait, avec la raison', out.slice(-600));
  ok(chefNotices().some(p => /second avis[^\n]*non (fait|réalisé)/i.test(p.text) && p.text.includes(id)), 'le chef est prévenu', JSON.stringify(chefNotices().map(p => p.text)).slice(0, 500));
  ok(r.status === 0 && st?.status === 'done', `l’exécution continue sans le second avis (code ${r.status}, ${st?.status})`, out.slice(-700));
  ok(/second avis[^\n]*non (fait|réalisé)/i.test(evs.filter(e => e.type === 'result').at(-1)?.result || ''), 'le résultat final le dit');
}

section('1. Case « second avis » vide : le model par défaut (même famille que la revue) ne la remplace pas');
routing();
audit('A');

section('2. Panne codex : le second avis confié à codex n’est pas donné à Claude');
routing({ 'audit.second-avis': { provider: 'openai', model: 'gpt-6-astra' } });
audit('B');

section('3. Même model que la première revue : on ne lui demande pas deux fois la même chose');
routing({ 'audit.second-avis': { provider: 'anthropic', model: 'claude-opus-5-5' } });
audit('C');

section('4. Première revue sur codex, case vide, Claude limité : codex ne rend pas le second avis à la place du model par défaut');
// A codex that writes each step's artefact; its manual review also sets the fleet-wide Claude limit.
const LIVE_CODEX = path.join(T, 'live_codex.mjs');
fs.writeFileSync(LIVE_CODEX, `import fs from 'node:fs';
import path from 'node:path';
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  const step = (/^PIPELINE_STEP=(\\S+)/m.exec(input) || [])[1];
  const artefact = (/^ARTEFACT=(.+)$/m.exec(input) || [])[1];
  fs.appendFileSync(${JSON.stringify(path.join(T, 'codex-steps.log'))}, step + '\\n');
  if (artefact) fs.writeFileSync(artefact.trim(), JSON.stringify({ findings: [], remaining: [] }));
  if (artefact && step === 'corriger') fs.writeFileSync(artefact.trim(), 'RIEN_A_CORRIGER');
  if (step === 'revue-manuelle') {
    const logs = ${JSON.stringify(path.join(T, 'logs'))};
    fs.writeFileSync(path.join(logs, 'claude-limited.until'), new Date(Date.now() + 3600000).toISOString());
    // A fresh check: dispatch.mjs keeps the marker without probing the account again.
    fs.writeFileSync(path.join(logs, 'claude-limit.json'), JSON.stringify({ lastProbe: { at: new Date().toISOString() } }));
  }
  process.exit(0);
});
`);
env.CODEX_BIN = LIVE_CODEX;
const codex = { provider: 'openai', model: 'gpt-6-astra' };
routing({ 'audit.revue-manuelle': codex, 'audit.corriger': codex, 'audit.reverifier': codex });
const d = run('D');
const codexSteps = fs.readFileSync(path.join(T, 'codex-steps.log'), 'utf8').split('\n');
ok(codexSteps.includes('revue-manuelle'), 'la première revue a bien tourné sur codex', d.out.slice(-700));
ok(!codexSteps.includes('second-avis'), 'codex ne fait pas le second avis de sa propre revue', JSON.stringify(d.second));
ok(d.second.length > 0 && d.second.at(-1).status === 'skipped', 'étape « second avis » marquée non faite (skipped)', JSON.stringify(d.second));
const artDirD = path.join(T, 'D', '.orchestrateur', 'runs', String(d.run));
ok(fs.existsSync(artDirD) && !fs.existsSync(path.join(artDirD, 'second-avis.json')), 'aucun artefact de second avis n’est retenu');
ok(chefNotices().some(p => /second avis[^\n]*non (fait|réalisé)/i.test(p.text) && p.text.includes(d.run)), 'le chef est prévenu', d.out.slice(-700));

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} ✓  ${fail} ✗`);
process.exit(fail ? 1 : 0);
