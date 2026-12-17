#!/usr/bin/env node
// ============================================================================
// scripts/_test_pipeline_gates.mjs — Développement COMPLET, phase 4 (0.49.0)
// ============================================================================
//
// Demande utilisateur (2026-10-09) : « il faut faire en sorte que ces pipelines
// soient obligatoirement utilisés » — phase 4 : la boucle TDD canonique, UN
// test à la fois (Comprendre → Concevoir → Liste de tests → 4a → 4b → 4c par
// item → Revue → Livrer), critères vérifiés par le code, revue → nouveaux items,
// montée léger → complet, et CHAQUE limite prévient l'utilisateur (log,
// dashboard, chef).
//
// VRAI dispatch.mjs, VRAI moteur, doublure de claude (FAKE_CLAUDE_PIPELINE),
// racine jetable ; les notifications vont à un écouteur local (jamais 7777).
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as E from './pipeline-engine.mjs';
import { killProvenTree } from './proc-tree.mjs';
import { deriveState } from './fleet-status-core.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';   // fast fixture runs (0.73.3), same checks

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 700)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

// ---------------------------------------------------------------------------
section('1. Briques : liste de tests, cases, plan complet, périmètre du léger');
const md = '# Liste\n\n- [ ] a vide renvoie 0\n- [x] déjà fait\n* [ ] b deux mots\ntexte libre\n';
const it = E.parseItems(md);
ok(it.length === 3 && it[0].text === 'a vide renvoie 0' && it[1].done && it[2].n === 3, 'parseItems : cases cochées ou non, dans l’ordre');
ok(E.parseItems(E.checkItem(md, 3)).every(i => i.n !== 3 || i.done) && E.parseItems(E.checkItem(md, 3))[0].done === false, 'checkItem coche l’item n et lui seul');
const plan = E.planSteps('dev', { mode: 'complet' }).map(s => s.id);
ok(plan.join() === 'comprendre,concevoir,liste-tests,@loop,livrer', `plan complet : ${plan.join(' → ')}`);
const cat = E.devCatalog({ mode: 'complet' });
ok(cat.vert.chain[0] === 'dev.vert.complexe' && cat.refactor.chain[0] === 'dev.refactor' && cat['liste-tests'].judge && cat.concevoir.chain[0] === 'dev.concevoir.plan', 'cases : 4b complexe, 4c, liste de tests (jugement), concevoir/plan');

// ---------------------------------------------------------------------------
// Racine jetable + écouteur des notifications (chef)
// ---------------------------------------------------------------------------
const notices = [];
const srv = http.createServer((req, res) => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => { try { notices.push({ path: req.url, ...JSON.parse(b) }); } catch {} res.end('{}'); }); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-gates-'));
const P = path.join(T, 'proj');
for (const d of [path.join(T, 'logs'), P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
  conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
  projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
}));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' },
    'dev.comprendre': { provider: 'anthropic', model: 'claude-opus-5-5' },
    'dev.concevoir': { provider: 'anthropic', model: 'claude-opus-5-5' },
    'dev.liste-tests': { provider: 'anthropic', model: 'claude-opus-5-5' },
    'dev.rouge': { provider: 'anthropic', model: 'claude-opus-5-5' },
    'dev.vert': { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    'dev.refactor': { provider: 'anthropic', model: 'claude-sonnet-5-5' },
    'dev.revue': { provider: 'anthropic', model: 'claude-fable-5-1' },
    'dev.livrer': { provider: 'anthropic', model: 'claude-sonnet-5-5' },
  }, history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
}));
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: P, encoding: 'utf8' });
fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
fs.mkdirSync(path.join(P, 'test')); fs.mkdirSync(path.join(P, 'src')); fs.mkdirSync(path.join(P, 'docs')); fs.mkdirSync(path.join(P, '.orchestrateur'));
fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
g('init', '-q'); g('add', '-A'); g('commit', '-q', '-m', 'init');
const H0 = g('rev-parse', 'HEAD').stdout.trim();
const reset = () => { g('reset', '-q', '--hard', H0); g('clean', '-qfd', '-e', '.orchestrateur'); };

const baseEnv = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1',
  FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0', ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200' };
for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'NVIDIA_API_KEY', 'ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'DISPATCH_SLOT', 'ORCH_TEST_LABEL', 'FAKE_PIPE_BAD', 'FAKE_PIPE_REVIEW', 'FAKE_PIPE_ITEMS', 'FAKE_PIPE_BIG', 'FAKE_PIPE_REFACTOR']) delete baseEnv[k];
// Asynchrone : l'écouteur des notifications tourne dans CE processus.
// Everything a dispatch launched (test runner, process listing, test command) is
// closed with it: on its timeout, and when this suite ends, failure included.
// `c.kill()` alone killed dispatch.mjs and left its children running.
const running = new Map();   // pid → spawn time of the dispatches still running (confined state)
const closeTree = (pid, at) => { try { killProvenTree(pid, { notAfter: at }); } catch { /* gone */ } };
process.on('exit', () => { for (const [pid, at] of running) closeTree(pid, at); try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* busy */ } });
for (const ev of ['uncaughtException', 'unhandledRejection']) process.on(ev, (e) => { console.error(e); process.exit(1); });
const dispatch = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...baseEnv, ...env }, windowsHide: true });
  const at = Date.now();
  running.set(c.pid, at);
  let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
  const t = setTimeout(() => { out += '\n[test] dispatch stopped at its 240 s timeout\n'; closeTree(c.pid, at); c.kill(); }, 240_000);
  c.on('exit', code => { clearTimeout(t); running.delete(c.pid); resolve({ code, out }); });
});
const logOf = () => { try { return fs.readFileSync(path.join(T, 'logs', 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };
const runState = (run) => JSON.parse(fs.readFileSync(path.join(T, 'logs', 'runs', run, 'run.json'), 'utf8'));
const go = async (args, env) => { const n0 = logOf().length, k0 = notices.length; const r = await dispatch(args, env); const evs = logOf().slice(n0); return { ...r, evs, run: evs.find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run, done: evs.filter(e => e.subtype === 'pipeline_step_done'), notes: notices.slice(k0) }; };
const seq = (done) => done.map(d => `${d.pipeline.step}${d.status === 'ok' ? '' : `:${d.status}`}`).join(',');

// ---------------------------------------------------------------------------
section('2. Complet : Comprendre → Concevoir → Liste → (4a → 4b → 4c → Revue de l’item) par item → Livrer');
let r = await go(['Ajoute les fonctions de multiplication par deux et par trois', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '2' });
ok(r.code === 0, `exécution terminée (code ${r.code})`, r.out.slice(-1200));
ok(seq(r.done) === 'comprendre,concevoir,liste-tests,rouge,vert,refactor:skipped,revue,rouge,vert,refactor:skipped,revue,livrer', `enchaînement : ${seq(r.done)}`);
const up = r.evs.find(e => e.type === 'user_prompt');
ok(up?.pipeline?.mode === 'complet' && up.pipeline.steps.some(s => s.loop && s.id === 'refactor'), 'user_prompt : mode complet, frise annoncée avec la boucle 4a/4b/4c');
const rouges = r.done.filter(d => d.pipeline.step === 'rouge'), verts = r.done.filter(d => d.pipeline.step === 'vert');
ok(rouges.length === 2 && rouges.every(d => d.test?.ok === false) && verts.every(d => d.test?.ok === true), '4a ÉCHOUE réellement (suite lancée par l’orchestrateur), 4b la rend verte — à chaque item');
ok(r.evs.filter(e => e.subtype === 'pipeline_item_start').length === 2 && r.evs.filter(e => e.subtype === 'pipeline_item_done').length === 2, 'un item à la fois : 2 démarrés, 2 cochés');
const tmd = fs.readFileSync(path.join(P, '.orchestrateur', 'runs', r.run, 'tests.md'), 'utf8');
ok(E.parseItems(tmd).every(i => i.done), 'la boucle s’arrête quand la liste est vide (tout est coché, par le moteur)');
ok(r.done.filter(d => d.pipeline.step === 'refactor').every(d => /seuil/.test(d.why || '')), '4c sautée quand 4b a très peu changé — et c’est dit');
ok(['comprendre', 'concevoir', 'liste-tests'].every(id => r.done.find(d => d.pipeline.step === id)?.served === 'claude-opus-5-5') && verts.every(d => d.served === 'claude-sonnet-5-5'), 'chaque étape sur le model de SA case');
ok(g('rev-list', '--count', `${H0}..HEAD`).stdout.trim() === '3' && fs.existsSync(path.join(P, 'test', 'pipe-1.test.mjs')) && fs.existsSync(path.join(P, 'test', 'pipe-2.test.mjs')), 'un commit par item puis la version (livraison par item, 0.64.0), un test par item');
ok(/Développement complet terminé/.test(r.evs.find(e => e.type === 'result')?.result || '') && /2 item\(s\)/.test(r.evs.find(e => e.type === 'result').result), 'résultat : « Développement complet », 2 items');
reset();

// ---------------------------------------------------------------------------
section('3. Gardiens : 4b qui touche le test refusé ; 4c qui change le code, ou les tests');
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'vert:1' });
const v3 = r.done.filter(d => d.pipeline.step === 'vert');
ok(r.code === 0 && v3[0]?.status === 'refused' && /fichiers de test modifiés/.test(v3[0].why) && v3[1]?.status === 'ok', `4b qui modifie le test de 4a : refusé puis repris (${seq(r.done)})`);
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_REFACTOR: '1', ORCH_PIPE_REFACTOR_MIN: '0' });
const rf = r.done.find(d => d.pipeline.step === 'refactor');
ok(r.code === 0 && rf?.status === 'ok' && rf.test?.ok === true && /valeur/.test(fs.readFileSync(path.join(P, 'src', 'pipe-1.mjs'), 'utf8')), '4c exécutée : code nettoyé, suite verte vérifiée');
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'refactor', ORCH_PIPE_REFACTOR_MIN: '0' });
const rfs = r.done.filter(d => d.pipeline.step === 'refactor');
ok(r.code === 2 && rfs.length === 2 && rfs.every(d => d.status === 'refused' && /test modifiés/.test(d.why)), `4c qui retouche les tests : refusée (2 essais) puis pause (code ${r.code})`);
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'concevoir:1' });
const cv = r.done.filter(d => d.pipeline.step === 'concevoir');
ok(r.code === 0 && cv[0]?.status === 'refused' && /Approche/.test(cv[0].why) && cv[1]?.status === 'ok', 'Concevoir sans les sections attendues : refusé puis repris');
reset();

// ---------------------------------------------------------------------------
section('4. Revue → chaque problème devient un item → retour à la boucle');
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_REVIEW: 'problemes:1' });
const loop = r.evs.find(e => e.subtype === 'pipeline_loop');
ok(r.code === 0 && loop?.pipeline?.to === 'tdd', `revue → retour à la boucle TDD (${loop?.text})`);
ok(seq(r.done).endsWith('revue,rouge,vert,refactor:skipped,revue,livrer'), `l’item de revue a son propre 4a/4b : ${seq(r.done)}`);
ok(E.parseItems(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', r.run, 'tests.md'), 'utf8')).some(i => /^\(revue item 1\)/.test(i.text) && i.done), 'tests.md : la case « (revue item 1) … » ajoutée (rattachée à l’item relu) puis cochée');
reset();

// ---------------------------------------------------------------------------
section('5. Montée léger → complet (garde-fou du plan §4), annoncée');
r = await go(['Ajoute une fonction double', '--mode', 'leger'], { FAKE_PIPE_BIG: '1', FAKE_PIPE_ITEMS: '1' });
const esc = r.evs.find(e => e.subtype === 'pipeline_escalate');
ok(r.code === 0 && esc && /nouveau\(x\) fichier\(s\) de code|fichiers/.test(esc.text), `périmètre dépassé → montée en complet : « ${esc?.text?.slice(0, 110)} »`);
ok(seq(r.done) === 'rouge,vert,liste-tests,revue,rouge,vert,refactor:skipped,revue,livrer', `puis liste de tests (le travail léger relu seul d’abord), et un test à la fois relu juste après : ${seq(r.done)}`);
const res5 = r.evs.find(e => e.type === 'result')?.result || '';
ok(/Monté de léger en complet/.test(res5) && runState(r.run).mode === 'complet' && runState(r.run).escalated, 'dit dans le résultat ; run.json : mode complet, escalated');
reset();
r = await go(['Ajoute une fonction double', '--mode', 'leger']);
ok(r.code === 0 && !r.evs.some(e => e.subtype === 'pipeline_escalate') && seq(r.done) === 'rouge,vert,revue,livrer', 'changement localisé (fichier existant, 2 lignes) : reste léger',
  `code ${r.code} · ${seq(r.done)} · ${[...r.evs.filter(e => e.subtype === 'pipeline_escalate').map(e => e.text), ...r.done.filter(d => d.status !== 'ok').map(d => d.why)].join(' | ')}\n      ${r.out.slice(-400)}`);
reset();

// 0.245.1 — user feedback (2026-12-01): « agent-local : c'est beaucoup trop long pour quelque chose d'aussi petit ».
// Run p-20261201T200309-63166a (remove an SSH skill, add a PowerShell tool) went léger → complet on
// « 12 fichiers, 1988 lignes, 1 nouveau fichier de code »: deletions, line endings rewritten, docs.
{
  const real = E.scopeOfChange({
    numstat: ['123\t125\tREADME.md', '6\t7\trequirements.txt', '0\t0\tskills/.gitkeep', '0\t9\tskills/ssh/SKILL.md', '0\t98\tskills/ssh/ssh.py',
      '0\t8\tskills/ssh_notes.md', '0\t0\tstatic/page.html', '1\t1\ttoolkit.py', '40\t2\ttests/test_powershell.py', '0\t0\tpackage-lock.json'],
    untracked: [{ path: 'tools/powershell.py', lines: 72 }, { path: 'tools/__pycache__/powershell.cpython-312.pyc', lines: 400 }, { path: 'docs/powershell.md', lines: 60 }],
    testGlobs: ['tests/**'],
  });
  ok(!real.over && real.files === 3 && real.lines === 79 && real.newCode === 0, `cas agent-local (suppression massive + petit outil) : reste léger — ${JSON.stringify(real)}`);
  const big = E.scopeOfChange({ numstat: ['120\t3\tsrc/a.py', '40\t0\tsrc/b.py'], untracked: [{ path: 'src/c.py', lines: 30 }] });
  ok(big.over && /190 lignes ajoutées/.test(big.why), `lignes de code ajoutées au-delà de 150 : monte encore (${big.why})`);
  const newBig = E.scopeOfChange({ untracked: [{ path: 'src/engine.py', lines: 101 }] });
  ok(newBig.over && newBig.newCode === 1 && E.scopeOfChange({ untracked: [{ path: 'src/tool.py', lines: 100 }] }).over === false, 'nouveau fichier de code : monte au-delà de 100 lignes, pas en deçà');
  ok(E.scopeOfChange({ numstat: ['5\t0\tsrc/{old => new}/x.py', '3\t1\tsrc/y.py', '1\t0\tz.js', '1\t0\tw.js'] }).files === 4 && E.scopeOfChange({ numstat: ['-\t-\tassets/logo.png'] }).files === 1, 'renommage compté sous son nouveau chemin, binaire compté comme fichier');

  // The same through git: a skill folder removed, a file whose line endings are rewritten, a small new tool.
  const g = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-lightscope-'));
  const run = (...a) => spawnSync('git', ['-C', g, ...a], { encoding: 'utf8', windowsHide: true });
  run('init', '-q'); run('config', 'user.email', 't@t'); run('config', 'user.name', 't'); run('config', 'core.autocrlf', 'false');
  const lf = Array.from({ length: 700 }, (_, i) => `line ${i}`).join('\n') + '\n';
  fs.mkdirSync(path.join(g, 'skills', 'ssh'), { recursive: true });
  fs.writeFileSync(path.join(g, 'page.html'), lf);
  fs.writeFileSync(path.join(g, 'skills', 'ssh', 'ssh.py'), Array.from({ length: 300 }, (_, i) => `x${i} = ${i}`).join('\n') + '\n');
  run('add', '-A'); run('commit', '-q', '-m', 'base');
  const base = run('rev-parse', 'HEAD').stdout.trim();
  fs.rmSync(path.join(g, 'skills'), { recursive: true, force: true });
  fs.writeFileSync(path.join(g, 'page.html'), lf.split('\n').join('\r\n').replace('line 5\r', 'line five\r'));
  fs.mkdirSync(path.join(g, 'tools'));
  fs.writeFileSync(path.join(g, 'tools', 'powershell.py'), Array.from({ length: 60 }, (_, i) => `y${i} = ${i}`).join('\n') + '\n');
  const sc = E.lightScope(g, base, { testGlobs: [] });
  ok(!sc.over && sc.files === 2 && sc.lines === 62, `git : 300 lignes supprimées + 700 fins de ligne réécrites + 1 ligne changée + outil de 60 lignes : reste léger — ${JSON.stringify(sc)}`);
  fs.rmSync(g, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('6. Chaque limite prévient l’utilisateur : log, dashboard (input), chef');
const limitCase = async (label, args, env, want) => {
  const x = await go(args, env);
  const lim = x.evs.find(e => e.type === 'notification' && e.subtype === 'pipeline_limit');
  const input = deriveState(logOf().map(e => JSON.stringify(e))).state === 'input';
  const chef = x.notes.find(n => n.path === '/api/notify' && n.project === 'chef' && n.source === 'pipeline-limit' && /Limite atteinte/.test(n.text));
  // 0.64.0 (per-item delivery): a limit of an item's own sets that item aside;
  // with nothing else to do, the run then pauses « items_blocked » naming its cause.
  const asideLimit = lim?.limit === 'items_blocked' ? runState(x.run).aside?.[0]?.limit : null;
  ok(x.code === 2 && (lim?.limit === want || asideLimit === want) && input && chef, `${label} → pause « ${want} »${asideLimit ? ' (item mis de côté, puis pause qui le nomme)' : ''} : log ${!!lim}, dashboard ${input}, chef ${!!chef}`, x.out.slice(-500));
  reset();
};
await limitCase('liste de tests trop longue (4 > 3)', ['Ajoute beaucoup de choses', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '4', ORCH_PIPE_ITEMS: '3' }, 'items');
await limitCase('4b : 3 essais sans passer', ['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'vert' }, 'green');
await limitCase('critère de 4a refusé 2 fois', ['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'rouge' }, 'criteria');
await limitCase('tours de revue épuisés', ['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_REVIEW: 'problemes', ORCH_PIPE_REVIEW_ROUNDS: '1' }, 'review');
await limitCase('durée maximale', ['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', ORCH_PIPE_RUN_MS: '1' }, 'duration');

// ---------------------------------------------------------------------------
section('7. Classification par le model (0.66.0) : le mode qu’il choisit est suivi ; /léger → léger');
r = await go(['Ajoute une fonction de multiplication'], { FAKE_PIPE_ITEMS: '1', FAKE_CLAUDE_CLASSIFY: JSON.stringify({ pipeline: 'dev', mode: 'complet', nature: 'comportement', raison: 'nouvelle fonctionnalité' }) });
ok(r.code === 0 && r.evs.find(e => e.type === 'user_prompt')?.pipeline?.mode === 'complet', `sans --mode : le mode du model (${r.evs.find(e => e.type === 'user_prompt')?.pipeline?.mode})`);
reset();
r = await go(['/léger ajoute une fonction double']);
ok(r.code === 0 && r.evs.find(e => e.type === 'user_prompt')?.pipeline?.mode === 'leger', '« /léger » force le mode léger');
reset();
r = await go(['x', '--mode', 'moyen']);
ok(r.code === 64, '--mode inconnu refusé (64)');

// ---------------------------------------------------------------------------
section('8. Décision Q10 (« A ») : item DÉJÀ COUVERT — accepté seulement s’il est déclaré, tests seuls, suite verte');
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '2', FAKE_PIPE_COVERED: '2' });
ok(r.code === 0 && seq(r.done) === 'comprendre,concevoir,liste-tests,rouge,vert,refactor:skipped,revue,rouge,vert:skipped,refactor:skipped,revue,livrer', `item 2 couvert : sans 4b ni 4c (${seq(r.done)})`, r.out.slice(-600));
const cov = r.done.filter(d => d.pipeline.step === 'rouge')[1];
ok(cov?.covered === true && cov.test?.ok === true && cov.status === 'ok', '4a de l’item 2 : acceptée « déjà couvert », suite verte vérifiée par l’orchestrateur');
ok(r.done.filter(d => d.status === 'skipped' && d.pipeline.item === 2).every(d => /DEJA_COUVERT/.test(d.why)) && r.evs.some(e => e.subtype === 'pipeline_item_covered'), 'tracé : 4b/4c sautées avec le motif, événement pipeline_item_covered');
ok(fs.existsSync(path.join(P, 'test', 'pipe-2.test.mjs')) && !g('status', '--porcelain').stdout.trim() && E.parseItems(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', r.run, 'tests.md'), 'utf8')).every(i => i.done), 'le test reste (documentation, commité) et l’item est coché');
const rvs = r.done.filter(d => d.pipeline.step === 'revue').map(d => fs.readFileSync(path.join(T, 'logs', 'runs', r.run, d.pipeline.key + '.jsonl'), 'utf8'));
ok(/DÉJÀ COUVERTS/.test(rvs[1] || '') && /multiplier par 3/.test(rvs[1] || '') && !/DÉJÀ COUVERTS/.test(rvs[0] || ''), 'la Revue de l’item déjà couvert reçoit la liste des items déjà couverts, à juger (pas la Revue d’un autre item)');
ok(runState(r.run).coveredItems?.length === 1, 'run.json : coveredItems');
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_COVERED: '1', FAKE_PIPE_NOCLAIM: '1' });
const nc = r.done.filter(d => d.pipeline.step === 'rouge');
ok(r.code === 2 && nc.length === 2 && nc.every(d => d.status === 'refused' && /DEJA_COUVERT/.test(d.why)), 'test qui passe SANS déclaration : refusé (avec l’indication), puis pause — la règle stricte reste par défaut');
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_COVERED: '1', FAKE_PIPE_BAD: 'rouge' });
const bc = r.done.filter(d => d.pipeline.step === 'rouge');
ok(r.code === 2 && bc.every(d => d.status === 'refused' && /hors tests/.test(d.why)), 'DEJA_COUVERT déclaré mais du code modifié : refusé (seuls des tests peuvent changer)');
reset();

// ---------------------------------------------------------------------------
section('9. Durée ACTIVE : l’attente d’une réponse ne compte pas dans les 90 min');
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'vert' });
const pausedRun = r.run;
const f9 = path.join(T, 'logs', 'runs', pausedRun, 'run.json');
const s9 = JSON.parse(fs.readFileSync(f9, 'utf8'));
ok(r.code === 2 && Number(s9.activeMs) > 0 && Number(s9.activeMs) < 10 * 60_000, `pause : temps actif consigné (${Math.round(s9.activeMs / 1000)} s)`);
s9.createdAt = new Date(Date.now() - 3 * 3600_000).toISOString();   // pause de 3 h
fs.writeFileSync(f9, JSON.stringify(s9));
r = await go(['continuer']);
ok(r.code === 0 && r.run === pausedRun && !r.evs.some(e => e.subtype === 'pipeline_limit'), 'reprise après 3 h de pause : aucune limite de durée, exécution terminée');
reset();

// ---------------------------------------------------------------------------
section('10. « continuer » après une limite : UNE allocation de plus, tracée (sinon la reprise retombait aussitôt)');
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '2', ORCH_PIPE_ITEMS: '2', FAKE_PIPE_REVIEW: 'problemes:1' });
const run10 = r.run;
ok(r.code === 2 && r.evs.find(e => e.subtype === 'pipeline_limit')?.limit === 'items' && runState(run10).pausedLimit === 'items', 'revue → 3ᵉ item, au-delà de 2 : pause « items »');
r = await go(['continuer'], { FAKE_PIPE_ITEMS: '2', ORCH_PIPE_ITEMS: '2' });
const ext = r.evs.find(e => e.subtype === 'pipeline_limit_extended');
ok(r.code === 0 && r.run === run10 && ext?.limit === 'items' && ext.to === 4, `reprise : allocation accordée (« ${ext?.text} »), exécution terminée`, r.out.slice(-500));
ok(seq(r.done) === 'rouge,vert,refactor:skipped,revue,livrer' && runState(run10).budgets?.items === 4, `l’item de revue est traité, puis Revue et Livrer (${seq(r.done)})`);
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_REVIEW: 'problemes:2', ORCH_PIPE_REVIEW_ROUNDS: '1' });
const run10b = r.run;
// 0.64.0: the item is set aside first, then the run pauses « items_blocked » for it.
ok(r.code === 2 && (runState(run10b).pausedLimit === 'review' || (runState(run10b).pausedLimit === 'items_blocked' && runState(run10b).aside?.[0]?.limit === 'review')), 'tours de revue épuisés : pause « review » (item mis de côté)');
// Pause écrite par un moteur antérieur à 0.50.0 : pas de pausedLimit dans l'état.
const f10 = path.join(T, 'logs', 'runs', run10b, 'run.json');
const s10 = JSON.parse(fs.readFileSync(f10, 'utf8')); delete s10.pausedLimit; fs.writeFileSync(f10, JSON.stringify(s10));
r = await go(['continuer'], { ORCH_PIPE_REVIEW_ROUNDS: '1' });
ok(r.code === 0 && r.run === run10b && r.evs.some(e => e.subtype === 'pipeline_limit_extended' && ['review', 'items_blocked'].includes(e.limit)), `reprise : un tour de revue de plus, puis livraison (${seq(r.done)})`, r.out.slice(-400));
reset();

// ---------------------------------------------------------------------------
section('11. Constat de revue NON testable (doc, registre, CHANGELOG) : jamais un test, mais il BLOQUE la livraison jusqu’à sa correction (règle du 2026-10-10)');
// 0.50.1 sent such findings to Livrer without blocking; the user rule of 2026-10-10
// « tout problème détecté doit bloquer une livraison et être rapporté immédiatement »
// removed that exception: the finding is corrected (step « vert » in correction mode),
// the item is reviewed again, and only then delivered. What stays from 0.50.1: it
// never becomes a test and never consumes the test limit.
// 0.66.0: the split behaviour / non-testable is the REVIEW model's (items / hors_tdd) — no keyword sorting.
ok(typeof E.isDeliveryFix === 'undefined', 'tri doc / comportement : fait par le model de la Revue (items / hors_tdd), plus par mots-clés');
// Le cas signalé en 0.50.1 : liste pleine (2/2), puis un constat de registre en revue.
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '2', ORCH_PIPE_ITEMS: '2', FAKE_PIPE_REVIEW: 'doc:1' });
const order11 = r.evs.filter(e => (e.subtype === 'pipeline_step_done' && ['revue', 'vert'].includes(e.pipeline.step)) || e.subtype === 'pipeline_item_delivered' || e.subtype === 'pipeline_defect').map(e => e.subtype === 'pipeline_item_delivered' ? `livré${e.pipeline.item}` : e.subtype === 'pipeline_defect' ? 'défaut' : e.pipeline.step).join(',');
ok(r.code === 0 && !r.evs.some(e => e.subtype === 'pipeline_limit') && /^vert,revue,défaut,vert,revue,livré1,/.test(order11), `liste pleine + constat de registre : signalé, corrigé et relu AVANT la livraison de l’item, sans pause (${order11})`, r.out.slice(-400));
ok(runState(r.run).itemsDone === 2 && !E.parseItems(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', r.run, 'tests.md'), 'utf8')).some(i => /registre|USER_REQUIREMENTS/.test(i.text)), 'jamais un test : ni case dans tests.md, ni limite de tests consommée');
const livLog = fs.readFileSync(path.join(T, 'logs', 'runs', r.run, r.done.filter(d => d.pipeline.step === 'livrer').pop().pipeline.key + '.jsonl'), 'utf8');
ok(!r.evs.some(e => e.subtype === 'pipeline_delivery_fixes') && /D'OFFICE la ligne de la demande/.test(livLog), 'plus rien n’est remis à Livrer pour plus tard ; Livrer ajoute toujours d’office la ligne d’exigence');
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_REVIEW: 'hors:1' });
ok(r.code === 0 && r.evs.some(e => e.subtype === 'pipeline_loop' && e.pipeline.to === 'vert') && !r.evs.some(e => e.subtype === 'pipeline_delivery_fixes'), 'revue au nouveau format (hors_tdd) : même traitement — correction avant livraison');
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_REVIEW: 'mixte:1' });
const tm = E.parseItems(fs.readFileSync(path.join(P, '.orchestrateur', 'runs', r.run, 'tests.md'), 'utf8'));
ok(r.code === 0 && tm.filter(i => /^\(revue item 1\)/.test(i.text)).length === 1 && !tm.some(i => /CHANGELOG/.test(i.text)) && !(runState(r.run).deliveryFixes || []).length, 'revue mixte : le défaut de comportement devient un test, le constat CHANGELOG est corrigé avant la livraison (plus remis à Livrer)');
reset();
r = await go(['Ajoute une fonction double', '--mode', 'leger'], { FAKE_PIPE_REVIEW: 'doc:1' });
ok(r.code === 0 && seq(r.done) === 'rouge,vert,revue,vert,revue,livrer', `léger : un constat de doc renvoie à la correction, puis à la relecture, avant Livrer (${seq(r.done)})`);
reset();
// ---------------------------------------------------------------------------
section('12. Retour utilisateur : message de pause compréhensible, et chaque choix fait vraiment quelque chose');
r = await go(['Ajoute beaucoup de choses', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '4', ORCH_PIPE_ITEMS: '3' });
const res12 = r.evs.find(e => e.type === 'result')?.result || '';
const needs = (/^NEEDS_USER_INPUT:\s*(.*)$/m.exec(res12) || [])[1] || '';
// Adapted 0.122.0: the user asked for choices derived from the cause (« Il faudrait un choix plus intelligent »), no generic menu.
ok(r.code === 2 && ['**Cause**', "Ce qui s'est passé", 'Où en est le travail', '« **découper** »', '« **prolonger** »', '« **abandonner** »', 'Je recommande'].every(s => res12.includes(s)) && !res12.includes('« **continuer** »') && !res12.includes('« **changer le model** »'), 'le message dit : la cause, ce qui s’est passé, où en est le travail, chaque choix et sa conséquence, une recommandation');
ok(/0 test\(s\) faits sur 4 prévus, 4 restant\(s\)/.test(res12), `avancement chiffré : « ${(/Où en est le travail\*\* : (.*)/.exec(res12) || [])[1]} »`);
ok(/découper.*prolonger.*abandonner.*je recommande « (découper|prolonger|abandonner) »/.test(needs), `la question elle-même liste les réponses et la recommandation : « ${needs.slice(0, 160)} »`);
ok(!/\b4[abc]\b|@loop|--pipeline-resume|critère de sortie|\bitem/i.test(res12), 'aucun vocabulaire interne (4a/4b/4c, boucle, commande, critère, item)');
ok(/abandonner/.test(needs.slice(0, 160)) && /je recommande « [^»]+ »/.test(needs.slice(0, 160)), 'l’aperçu du dashboard (160 caractères) garde les réponses et la recommandation');
ok(r.notes.some(n => n.project === 'chef' && /Ce qui s'est passé/.test(n.text) && /Je recommande/.test(n.text)), 'le chef reçoit toute l’explication, pas seulement la question');
const run12 = r.run;
r = await go(['changer le model']);
ok(r.code === 2 && runState(run12).status === 'paused' && /page Models/.test(r.evs.find(e => e.type === 'result')?.result || '') && deriveState(logOf().map(e => JSON.stringify(e))).state === 'input', '« changer le model » : dit quelle case changer, et reste en attente de « continuer »');
r = await go(['abandonner']);
const res12b = r.evs.find(e => e.type === 'result')?.result || '';
ok(r.code === 0 && runState(run12).status === 'abandoned' && /Rien n’est livré/.test(res12b) && deriveState(logOf().map(e => JSON.stringify(e))).state !== 'input', '« abandonner » : exécution close, rien de livré, plus de question en attente', `code ${r.code} statut ${runState(run12).status} état ${deriveState(logOf().map(e => JSON.stringify(e))).state} — ${res12b.slice(0, 200)} ${r.out.slice(-300)}`);
reset();
r = await go(['Ajoute la multiplication', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'vert' });
r = await go(['simplifier']);
const res12c = r.evs.find(e => e.type === 'result')?.result || '';
ok(r.code === 0 && /demande plus petite/.test(res12c) && /src\/pipe-1\.mjs|test\/pipe-1\.test\.mjs/.test(res12c), '« simplifier » : clos, et liste les modifications restées dans le projet');
reset();
r = await go(['Ajoute beaucoup de choses', '--mode', 'complet'], { FAKE_PIPE_ITEMS: '4', ORCH_PIPE_ITEMS: '3' });
ok(r.code === 2 && /la liste prévoit 4 tests, plus que le maximum de 3/.test(r.evs.find(e => e.type === 'result')?.result || ''), 'liste trop longue d’emblée : le message le dit tel quel (pas « 0 faits »)');
r = await go(['continuer'], { FAKE_PIPE_ITEMS: '4', ORCH_PIPE_ITEMS: '3' });
ok(r.code === 0 && r.done.filter(d => d.pipeline.step === 'rouge').length === 4, `« continuer » accepte toute la liste : 4 tests faits, puis livraison (code ${r.code})`, r.out.slice(-300));
reset();

srv.close();
fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
