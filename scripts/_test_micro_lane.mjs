#!/usr/bin/env node
// ============================================================================
// scripts/_test_micro_lane.mjs — the « micro » lane of the Development pipeline
// ============================================================================
//
// User request (2026-12-01), verbatim: « créer une voie « micro » pour ces petites
// corrections : un seul appel qui code et teste, contrôlé par le programme, sans revue
// séparée sous un seuil de lignes ». Protects:
//   0. the plan (one call + delivery), the threshold measured like the light scope
//      (scopeOfChange: added lines only, docs / tests / generated files apart) and where
//      a run goes above it; the classifier, the explicit prefix, the dashboard selector
//      and the dispatch options all know the mode;
//   1. end to end (real dispatch.mjs, real engine, fake claude, throwaway root):
//      a small change = one model call then delivery, no Review, program checks;
//      above the micro threshold a Review is added (light); above the light one
//      the run climbs to the full Development.
//
//   node scripts/_test_micro_lane.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { planSteps, pipelineLabel, scopeOfChange, microClimb, MICRO_SCOPE, LIGHT_SCOPE } from './pipeline-engine.mjs';
import { parseClassification, classificationPrompt, routingTaskPrompt, parseTaskClassification } from './pipeline-classify.mjs';
import { pipelineOptsFrom, withPipelinePrefix } from './pipeline-entry-opts.mjs';
import { explicitChoice } from './pipeline-observe.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// ---------------------------------------------------------------------------
section('0. Plan, seuil, classement, sélecteur');
{
  ok(planSteps('dev', { mode: 'micro', kind: 'bugfix' }).map(s => s.id).join() === 'rouge-vert,livrer', 'micro : test + code en UN appel, puis Livrer, sans revue');
  ok(planSteps('dev', { mode: 'micro', kind: 'mecanique' }).map(s => s.id).join() === 'vert,livrer', 'micro mécanique : le code seul, puis Livrer');
  ok(planSteps('dev', { mode: 'leger', kind: 'simple' }).map(s => s.id).join() === 'rouge,vert,revue,livrer', 'léger inchangé');
  ok(pipelineLabel('dev', 'micro') === 'Développement micro', 'libellé « Développement micro »');
  ok(MICRO_SCOPE.files < LIGHT_SCOPE.files && MICRO_SCOPE.lines < LIGHT_SCOPE.lines, `seuil micro sous le seuil léger (${JSON.stringify(MICRO_SCOPE)})`);
  const small = scopeOfChange({ numstat: ['5\t3\tsrc/a.mjs', '200\t0\tdocs/x.md', '30\t0\ttest/a.test.mjs', '0\t400\tsrc/old.mjs'], untracked: [], testGlobs: ['test/**'] });
  ok(small.files === 1 && small.lines === 5 && microClimb(small).to === null, 'mesure du léger : lignes ajoutées seules, docs, tests et suppressions à part → reste micro', JSON.stringify(small));
  const mid = scopeOfChange({ numstat: [`${MICRO_SCOPE.lines + 1}\t0\tsrc/a.mjs`], untracked: [] });
  ok(microClimb(mid).to === 'leger' && /lignes ajoutées/.test(microClimb(mid).why), 'au-delà du seuil micro : une revue est ajoutée (léger)', JSON.stringify(microClimb(mid)));
  const three = scopeOfChange({ numstat: ['1\t0\tsrc/a.mjs', '1\t0\tsrc/b.mjs', '1\t0\tsrc/c.mjs'], untracked: [] });
  ok(microClimb(three).to === 'leger' && /3 fichiers/.test(microClimb(three).why), '3 fichiers de code : léger');
  const big = scopeOfChange({ numstat: ['200\t0\tsrc/a.mjs'], untracked: [] });
  ok(microClimb(big).to === 'complet', 'au-delà du seuil léger : complet');

  const c = parseClassification('{"pipeline":"dev","mode":"micro","nature":"bugfix","raison":"x"}');
  ok(c?.mode === 'micro', 'le classement peut choisir « micro »', JSON.stringify(c));
  ok(parseTaskClassification('{"pipeline":"dev","mode":"micro","nature":"bugfix","raison":"x"}')?.mode === 'micro', 'le classement d’une tâche du Routage aussi');
  ok(/"micro"/.test(classificationPrompt('Corrige le code retour')) && /mode "complet"[^\n]*"micro" for a tiny/.test(classificationPrompt('x')), 'la consigne du classement décrit « micro »');
  ok(/"micro" for a tiny/.test(routingTaskPrompt({ projet: 'p', demande: 'x', titre: 't' })), 'la consigne du Routage aussi');
  ok(explicitChoice({ text: '/dev /micro corrige le code retour' }).mode === 'micro', 'préfixe explicite « /micro »');
  ok(pipelineOptsFrom({ pipeline: 'dev', pipelineMode: 'micro' }).pipelineMode === 'micro', 'option du sélecteur acceptée par /api/dispatch');
  ok(withPipelinePrefix('corrige', { pipeline: 'dev', pipelineMode: 'micro' }) === '/dev /micro corrige', 'vers le chef : préfixe « /dev /micro »');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  ok(/<option value="dev:micro">Dév\. micro<\/option>/.test(html), 'sélecteur « ⇄ auto / … » : option « Dév. micro »');
}

// ---------------------------------------------------------------------------
// Throwaway root + notification listener (chef)
// ---------------------------------------------------------------------------
const notices = [];
const srv = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { try { notices.push(JSON.parse(b)); } catch {} res.end('{}'); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-micro-'));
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
const gitIn = (cwd) => (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd, encoding: 'utf8' });
const g = gitIn(P);
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
const H0 = g('rev-parse', 'HEAD').stdout.trim();
const reset = () => { g('reset', '-q', '--hard', H0); g('clean', '-qfd', '-e', '.orchestrateur'); };

const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
  ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1' };
for (const k of Object.keys(baseEnv)) if (/^FAKE_PIPE_|^ORCH_PIPE_(ITEMS|RUN_MS|REVIEW_ROUNDS)$|_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL)$|^DISPATCH_SLOT$/.test(k)) delete baseEnv[k];
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const go = (env = {}) => new Promise((resolve) => {
  const n0 = logOf().length;
  const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', 'Corrige le code retour de f', '--pipeline', 'dev', '--mode', 'micro', '--kind', 'bugfix'],
    { env: { ...baseEnv, ...env }, windowsHide: true });
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => c.kill(), 300_000);
  c.on('exit', code => {
    clearTimeout(t);
    const evs = logOf().slice(n0);
    const run = evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
    let st = {}; try { st = JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8')); } catch {}
    resolve({ code, out, evs, st, ids: (st.steps || []).filter(x => x.status !== 'skipped').map(x => x.id) });
  });
});

try {
  section('1. Petite correction : un appel, contrôles du programme, aucune revue');
  let r = await go();
  ok(r.code === 0 && r.st.status === 'done', `exécution terminée (${r.st.status})`, r.out.slice(-800));
  ok(r.ids.join() === 'rouge-vert,livrer', `étapes : ${r.ids.join(' → ')}`);
  ok(!r.ids.includes('revue') && r.evs.some(e => e.subtype === 'pipeline_micro_kept'), 'voie micro gardée, dite, sans revue séparée');
  ok(r.evs.some(e => e.subtype === 'pipeline_red_proof'), 'le rouge est prouvé par le programme (code retiré, suite rouge ; code remis, suite verte)');
  ok(JSON.parse(fs.readFileSync(path.join(P, 'package.json'), 'utf8')).version !== '1.0.0' && /\[1\.0\.1\]|\[1\.1\.0\]/.test(fs.readFileSync(path.join(P, 'CHANGELOG.md'), 'utf8')), 'livré : version et CHANGELOG (vérifiés par le programme)');
  ok(r.evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.mode === 'micro', 'mode « micro » dans le journal');
  reset();

  section('2. Au-delà du seuil micro : une revue séparée est ajoutée');
  r = await go({ FAKE_PIPE_RG_LINES: String(MICRO_SCOPE.lines + 5) });
  const up = r.evs.find(e => e.subtype === 'pipeline_escalate');
  ok(up?.pipeline.from === 'micro' && up.pipeline.to === 'leger' && /lignes ajoutées/.test(up.text), `montée micro → léger, dite (${up?.text || '—'})`, r.out.slice(-600));
  ok(r.code === 0 && r.ids.join() === 'rouge-vert,revue,livrer', `étapes : ${r.ids.join(' → ')}`, r.out.slice(-600));
  reset();

  section('3. Au-delà du seuil léger : Développement complet');
  r = await go({ FAKE_PIPE_BIG: '1', FAKE_PIPE_ITEMS: '1' });
  const full = r.evs.find(e => e.subtype === 'pipeline_escalate');
  ok(full?.pipeline.from === 'micro' && full.pipeline.to === 'complet', `montée micro → complet (${full?.text || '—'})`, r.out.slice(-600));
  ok(r.st.mode === 'complet' && r.st.escalated && r.ids.includes('liste-tests'), `étapes : ${r.ids.join(' → ')}`, r.out.slice(-600));
  reset();
} finally {
  srv.close();
  if (!process.env.MICRO_KEEP) fs.rmSync(T, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
