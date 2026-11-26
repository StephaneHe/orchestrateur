#!/usr/bin/env node
// ============================================================================
// scripts/_test_prod_jump_release.mjs — one command for the whole production
// jump: last development tests green, never the full run (0.167.0)
// ============================================================================
//
// User rule (2026-11-07, verbatim): « la mise en prod n'est jamais bloquee par
// un test de non regression. Il faut juste que, historiquement, les derniers
// tests passes lors des developpements, ne soient que verts, aucun rouge. »
// and « les règles doivent être faites respecter par du code ».
//
// Only throw-away git repositories: the real production is never read nor
// restarted. The "server", fleet-status, restart and regression scripts of the
// fake production are doubles that only write markers in a temp folder.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { devTestsVerdict, DEV_TESTS_RULE, USAGE } from './prod-jump.mjs';
import { busyMusicians, fleetWork, waitIdleThenRestart } from './prod-jump-restart.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const g = (repo, args, date) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...args],
  { encoding: 'utf8', windowsHide: true, env: { ...process.env, ...(date ? { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } : {}) } });
const sha = (repo, ref) => g(repo, ['rev-parse', ref]).stdout.trim();

const R = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-jump-'));
const D = path.join(R, 'dev'), P = path.join(R, 'prod'), OUT = path.join(R, 'out');
fs.mkdirSync(path.join(D, 'scripts'), { recursive: true }); fs.mkdirSync(OUT);
const w = (f, s) => { fs.mkdirSync(path.dirname(path.join(D, f)), { recursive: true }); fs.writeFileSync(path.join(D, f), s); };
w('.gitignore', '.regress/\nlogs/\n');
w('config.json', JSON.stringify({ conductor: 'chef', projects: [] }));
w('package.json', JSON.stringify({ name: 'fake', version: '1.0.0' }));
// Doubles of the production scripts (markers outside the repo, in FAKE_OUT).
w('scripts/fleet-status.mjs', `import fs from 'node:fs'; import path from 'node:path';
const out = process.env.FAKE_OUT, seq = JSON.parse(fs.readFileSync(process.env.FAKE_FLEET_SEQ, 'utf8'));
const cf = path.join(out, 'count'); const i = fs.existsSync(cf) ? Number(fs.readFileSync(cf, 'utf8')) : 0; fs.writeFileSync(cf, String(i + 1));
fs.appendFileSync(path.join(out, 'status-cwd'), process.cwd() + '\\n');
process.stdout.write(JSON.stringify({ fleet: seq[Math.min(i, seq.length - 1)] }));\n`);
w('scripts/restart-orchestrateur.mjs', `import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(process.env.FAKE_OUT, 'restarted'), process.cwd()); console.log('[restart] server is up');\n`);
// 0.211.0: the release check runs THIS script in a worktree of the dev at the tag; it
// writes the report the jump judges (results from FAKE_RELEASE_RESULTS).
w('scripts/regression.mjs', `import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
fs.writeFileSync(path.join(process.env.FAKE_OUT, 'REGRESSION-RAN'), process.cwd());
const a = process.argv.slice(2), o = (n) => a[a.indexOf(n) + 1];
const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8', windowsHide: true }).stdout.trim();
const results = JSON.parse(process.env.FAKE_RELEASE_RESULTS || '[]');
fs.appendFileSync(path.join(process.env.FAKE_OUT, 'release-args'), a.join(' ') + '\\n');
fs.writeFileSync(o('--out'), JSON.stringify({ at: new Date().toISOString(), tree, mode: 'targeted', selection: { since: o('--since') }, results }));
process.exit(results.some(r => r.status === 'KO') ? 1 : 0);
// Checks known at the tag (0.180.5: a test absent from the tag is not counted):
// check(S, 'parcours-y', 'Parcours Y');
// check(S, 'model-routing', 'Models par tâche : 20 pipelines (boucles, retours, renvois, une case par étape)');
// check(S, 'parcours-z', 'Parcours Z : l\\'ancien format reste lu');
// const pv = (id, name) => check(S, 'calc-' + id, 'Calculé · ' + name);\n`);
// The suites the reports name exist at the tag (0.180.5).
for (const s of ['_test_a.mjs', '_test_b.mjs', '_test_c.mjs']) w(`scripts/${s}`, '// fake suite\n');
g(D, ['init', '-q']); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'v1'], '2026-11-01T10:00:00Z');
const C0 = sha(D, 'HEAD');
w('a.txt', 'a\n'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'prod'], '2026-11-02T10:00:00Z');
const PROD_HEAD = sha(D, 'HEAD');
spawnSync('git', ['clone', '-q', D, P], { windowsHide: true });
w('a.txt', 'b\n'); w('package.json', JSON.stringify({ name: 'fake', version: '2.0.0' }));
g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'v2'], '2026-11-03T10:00:00Z'); g(D, ['tag', '-a', 'v2.0.0', '-m', 'v2']);
const TAG = sha(D, 'v2.0.0^{commit}');
w('a.txt', 'c\n'); g(D, ['add', '-A']); g(D, ['commit', '-q', '-m', 'after'], '2026-11-04T10:00:00Z');
const AFTER = sha(D, 'HEAD');
const RG = path.join(D, '.regress'); fs.mkdirSync(RG);
const report = (f, commit, at, results) => fs.writeFileSync(path.join(RG, f), JSON.stringify({ label: 'worktree', at, commit, mode: 'targeted', results }));
const res = (name, status, stage = 'suite') => ({ stage, id: `${stage}:${name}`, name, status });
const verdict = () => devTestsVerdict({ dev: D, prodHead: PROD_HEAD, commit: TAG, knownKo: [] });

try {
  console.log('\n── 1. Condition : dernier résultat de chaque test, depuis la prod actuelle');
  let v = verdict();
  ok(!v.ok && v.count === 0 && /aucun test enregistré/.test(v.why), 'aucun test enregistré ⇒ refus', v.why);
  report('report-old.json', C0, '2026-11-01T12:00:00Z', [res('_test_old.mjs', 'KO')]);
  report('report-a.json', PROD_HEAD, '2026-11-02T12:00:00Z', [res('_test_a.mjs', 'KO'), res('_test_b.mjs', 'OK')]);
  report('report-b.json', TAG, '2026-11-03T09:00:00Z', [res('_test_a.mjs', 'OK'), res('parcours-x', 'NA', 'http')]);
  v = verdict();
  ok(v.ok && v.count === 2 && v.green === 2, 'rouge puis vert sur le même test ⇒ vert ; un rapport d’avant la prod est ignoré ; NA ne compte pas', JSON.stringify(v));
  report('report-after.json', AFTER, '2026-11-04T12:00:00Z', [res('_test_a.mjs', 'KO')]);
  ok(verdict().ok, 'un rapport d’un commit postérieur au tag est ignoré');
  fs.writeFileSync(path.join(RG, 'report-idle-full-x.json'), JSON.stringify({ at: '2026-11-03T09:30:00Z', commit: TAG, mode: 'full', results: [res('_test_c.mjs', 'KO')] }));
  ok(verdict().ok, 'complète a posteriori rouge (report-idle-*) : information, jamais une condition');
  report('report-c.json', TAG, '2026-11-03T09:40:00Z', [res('_test_b.mjs', 'KO')]);
  v = verdict();
  ok(!v.ok && v.red.length === 1 && v.red[0].key === 'suite:_test_b.mjs' && /_test_b\.mjs/.test(v.why), 'vert puis rouge ⇒ refus qui cite le test rouge', v.why);
  ok(devTestsVerdict({ dev: D, prodHead: PROD_HEAD, commit: TAG, knownKo: [{ id: 'suite:_test_b.mjs', reason: 'connu' }] }).ok, 'KO listé dans docs/known-ko.json : accepté');
  fs.rmSync(path.join(RG, 'report-c.json'));
  fs.writeFileSync(path.join(RG, 'history.ndjson'), [
    { id: 'r-1', status: 'ko', endedAt: '2026-11-03T08:00:00Z', report: '.regress/report-gone.json', reportAt: '2026-11-03T08:00:00Z', ko: ['http:parcours-y'] },
    { id: 'r-0', status: 'ko', endedAt: '2026-11-01T08:00:00Z', report: '.regress/report-gone.json', ko: ['http:avant-prod'] },
    { id: 'r-2', status: 'ko', endedAt: '2026-11-02T12:00:00Z', report: '.regress/report-a.json', reportAt: '2026-11-02T12:00:00Z', ko: ['suite:_test_a.mjs'] },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  v = verdict();
  ok(!v.ok && v.red.map(t => t.key).join() === 'http:parcours-y', 'KO de l’historique dont le rapport a été écrasé : compté (fenêtre de dates) ; avant la prod ou déjà lu dans son rapport : non', v.why);
  fs.rmSync(path.join(RG, 'history.ndjson'));

  console.log('\n── 1b. Test renommé ou supprimé depuis : plus compté ; un vrai rouge d’un test existant l’est toujours (incident v0.180.4, 2026-11-15)');
  // Real case: two checks renamed in v0.180.0 (« 19 pipelines » → « 20 pipelines »); their
  // old red, kept by history.ndjson only (report overwritten), refused the jump to v0.180.4.
  const OLD19 = 'http:Models par tâche : 19 pipelines (boucles, retours, renvois, étapes faites par le programme), une case par étape et variante, migration de l\'ancien format, ';
  report('report-new.json', TAG, '2026-11-03T09:50:00Z', [{ stage: 'http', id: 'http:model-routing', name: 'Models par tâche : 20 pipelines (boucles, retours, renvois, une case par étape)', status: 'OK' }]);
  const hist = (rows) => fs.writeFileSync(path.join(RG, 'history.ndjson'), rows.map(x => JSON.stringify(x)).join('\n') + '\n');
  hist([{ id: 'r-20261114T111657-37816', status: 'ko', endedAt: '2026-11-03T08:00:00Z', report: '.regress/report-interface.json', reportAt: '2026-11-03T08:00:00Z', ko: [OLD19.slice(0, 160)] }]);
  v = verdict();
  ok(v.ok && v.gone.length === 1 && v.gone[0].key === OLD19.slice(0, 160) && /absent\(s\) du tag/.test(v.why), 'ancien libellé rouge, absent du tag (renommé) : non compté, affiché ⇒ bond accepté', v.why);
  hist([{ id: 'r-3', status: 'ko', endedAt: '2026-11-03T09:55:00Z', report: '.regress/report-gone2.json', reportAt: '2026-11-03T09:55:00Z', ko: ['http:Parcours Z : l\'ancien format reste lu'] }]);
  v = verdict();
  ok(!v.ok && v.red.map(t => t.key).join() === 'http:Parcours Z : l\'ancien format reste lu', 'rouge d’un parcours qui existe au tag (libellé retrouvé, échappement compris) : toujours compté', v.why);
  fs.rmSync(path.join(RG, 'history.ndjson'));
  report('report-id-ko.json', TAG, '2026-11-03T09:58:00Z', [{ stage: 'http', id: 'http:model-routing', name: 'Models par tâche : 21 pipelines (libellé changé)', status: 'KO' }]);
  v = verdict();
  ok(!v.ok && v.red.map(t => t.key).join() === 'http:model-routing', 'rouge identifié par son id, libellé changé depuis : l’id existe au tag ⇒ toujours rouge', v.why);
  report('report-id-ok.json', TAG, '2026-11-03T09:59:00Z', [{ stage: 'http', id: 'http:model-routing', name: 'Models par tâche : 20 pipelines (boucles, retours, renvois, une case par étape)', status: 'OK' }]);
  ok(verdict().ok, 'même id, rouge sous l’ancien libellé puis vert sous le nouveau ⇒ vert (même test)');
  for (const f of ['report-id-ko.json', 'report-id-ok.json']) fs.rmSync(path.join(RG, f));
  // 0.182.0: a lane's reports are read too (its release check runs there), with the same stable ids.
  const LANE = path.join(R, 'lane-1'); fs.mkdirSync(path.join(LANE, '.regress'), { recursive: true });
  report('report-id-ok.json', TAG, '2026-11-03T09:58:00Z', [{ stage: 'http', id: 'http:model-routing', name: 'Models par tâche : 20 pipelines (boucles, retours, renvois, une case par étape)', status: 'OK' }]);
  fs.writeFileSync(path.join(LANE, '.regress', 'report-lane.json'), JSON.stringify({ label: 'worktree', at: '2026-11-03T09:59:00Z', commit: TAG, mode: 'targeted', results: [{ stage: 'http', id: 'http:model-routing', name: 'Models par tâche : 21 pipelines (libellé du couloir)', status: 'KO' }] }));
  v = devTestsVerdict({ dev: D, prodHead: PROD_HEAD, commit: TAG, knownKo: [], extraDirs: [D, LANE] });
  ok(!v.ok && v.red.map(t => t.key).join() === 'http:model-routing' && /lane-1\/report-lane\.json/.test(v.red[0].source), 'rapport d’un couloir lu, même id que la copie principale, plus récent ⇒ rouge cité avec sa source', v.why);
  ok(verdict().ok, 'sans les copies des couloirs : seule la copie principale compte');
  fs.rmSync(path.join(RG, 'report-id-ok.json')); fs.rmSync(LANE, { recursive: true, force: true });
  report('report-rm.json', TAG, '2026-11-03T09:59:30Z', [res('_test_removed.mjs', 'KO'), { stage: 'http', id: 'http:old-route', name: 'Ancienne route', status: 'KO' }]);
  v = verdict();
  ok(v.ok && v.gone.map(t => t.key).sort().join() === 'http:old-route,suite:_test_removed.mjs', 'suite supprimée et parcours dont l’id n’existe plus au tag : non comptés, affichés', v.why);
  report('report-rm.json', TAG, '2026-11-03T09:59:30Z', [res('_test_a.mjs', 'KO')]);
  ok(!verdict().ok, 'suite existante rouge : toujours compté');
  report('report-rm.json', TAG, '2026-11-03T09:59:30Z', [{ stage: 'http', id: 'http:calc-pill', name: 'Calculé · pastille', status: 'KO' }]);
  v = verdict();
  ok(!v.ok && v.red.map(t => t.key).join() === 'http:calc-pill', 'parcours à identifiant calculé (\'calc-\' + id) rouge : réputé exister, toujours compté', v.why);
  hist([{ id: 'r-4', status: 'ko', endedAt: '2026-11-03T09:59:40Z', report: '.regress/report-gone3.json', reportAt: '2026-11-03T09:59:40Z', ko: ['http:Calculé · autre'] }]);
  ok(verdict().red.some(t => t.key === 'http:Calculé · autre'), 'libellé calculé (\'Calculé · \' + nom) rouge dans l’historique : toujours compté');
  fs.rmSync(path.join(RG, 'history.ndjson'));
  for (const f of ['report-rm.json', 'report-new.json']) fs.rmSync(path.join(RG, f));
  ok(/absent de l’arbre du tag/.test(DEV_TESTS_RULE), 'règle affichée : un test absent du tag n’est pas compté');
  ok(/DERNIER résultat/.test(DEV_TESTS_RULE) && /report-idle/.test(DEV_TESTS_RULE) && /aucun test enregistré/.test(DEV_TESTS_RULE), 'définition exacte écrite dans le code (affichée et journalisée)');

  console.log('\n── 2. Inactivité : chef exclu, LIVE / THINK / STALLED occupent');
  ok(busyMusicians([{ name: 'chef', state: 'live' }, { name: 'a', state: 'idle' }, { name: 'b', state: 'done', stalled: true }, { name: 'c', state: 'think' }, { name: 'd', state: 'input' }], 'chef').join() === 'b (STALLED),c (THINK)',
    'occupés : STALLED et THINK ; le chef, prêt et question ne retiennent pas');
  const lines = [];
  let checks = 0, restarted = false;
  const seq = [false, true, true, false, true, true, true];
  let t = 0;
  const r1 = await waitIdleThenRestart({ expect: '2.0.0', check: () => ({ idle: seq[Math.min(checks++, seq.length - 1)], busy: ['x (LIVE)'] }), restart: () => { restarted = true; return { ok: true, out: 'up' }; },
    version: async () => (restarted ? '2.0.0' : null), log: (l) => lines.push(l), intervalMs: 30_000, sleep: async (ms) => { t += ms; }, now: () => t });
  ok(r1.code === 0 && checks === 7 && restarted && t === 6 * 30_000, '3 contrôles AU REPOS D’AFFILÉE exigés (une occupation remet à zéro), espacés de 30 s', JSON.stringify({ r1, checks, t }));
  t = 0; restarted = false;
  const r2 = await waitIdleThenRestart({ check: () => ({ idle: false, busy: ['x (LIVE)'] }), restart: () => { restarted = true; return { ok: true, out: '' }; }, version: null, log: (l) => lines.push(l), sleep: async (ms) => { t += ms; }, now: () => t });
  ok(r2.code === 2 && !restarted && t <= 24 * 3600_000 && lines.some(l => /ABANDON/.test(l)), 'jamais au repos en 24 h ⇒ abandon, aucun redémarrage', JSON.stringify(r2));
  t = 0;
  const r3 = await waitIdleThenRestart({ expect: '2.0.0', check: () => ({ idle: true, busy: [] }), restart: () => ({ ok: true, out: '' }), version: async () => '1.0.0', log: (l) => lines.push(l), sleep: async (ms) => { t += ms; }, now: () => t });
  ok(r3.code === 4 && lines.some(l => /version servie 1\.0\.0, attendue 2\.0\.0/.test(l)), 'mauvaise version servie après redémarrage ⇒ signalée (code 4)');

  console.log('\n── 2b. Release servie à temps : orphelins ignorés, alerte au chef (0.191.0)');
  // Constat 2026-11-20 (prod sur 0.188.1 avec 0.189.0 puis 0.190.0 installées
  // depuis ~20 h ; l'utilisateur : « je ne vois toujours pas le site de gestion
  // des livres traduits dans la liste des artifacts de collection_trad »).
  // Rows shaped like the real fleet-status --json of that morning.
  const deadLane = { lane: 1, state: 'live', stalled: true, deadInFlight: true, pid: 119800 };
  const fleet = [
    { name: 'chef', state: 'live', logState: 'live', pidAlive: true, lanes: [] },
    { name: 'ct', state: 'live', logState: 'idle', stalled: true, deadInFlight: true, pidAlive: null, lingering: null, lanes: [deadLane] },
    { name: 'old', state: 'live', logState: 'live', stalled: true, pidAlive: false, deadInFlight: true, lingering: null, lanes: [] },
    { name: 'busy', state: 'live', logState: 'live', stalled: true, deadInFlight: true, pidAlive: true, lingering: null, lanes: [deadLane] },
    { name: 'linger', state: 'live', logState: 'unread', pidAlive: null, lingering: { pid: 4 }, lanes: [] },
    { name: 'lane2', state: 'live', logState: 'idle', pidAlive: null, lingering: null, lanes: [{ lane: 2, stalled: false, deadInFlight: false }] },
    { name: 'nopid', state: 'think', logState: 'think', pidAlive: null, lingering: null, lanes: [] },
  ];
  const w = fleetWork(fleet, 'chef');
  ok(!w.busy.some(b => /^ct /.test(b)) && w.orphans.includes('ct couloir 1 (processus perdu)'), 'couloir au processus mort : ignoré (orphelin nommé), ne retient plus le redémarrage', JSON.stringify(w));
  ok(!w.busy.some(b => /^old /.test(b)) && w.orphans.includes('old (processus perdu)'), 'tour principal au processus mort : ignoré');
  ok(w.busy.includes('busy (LIVE)'), 'tour vivant à côté d’un couloir mort : retient, sans « STALLED » dû au seul couloir mort', JSON.stringify(w.busy));
  ok(w.busy.some(b => /^linger /.test(b)) && w.busy.includes('lane2 (LIVE, couloir 2)') && w.busy.includes('nopid (THINK)'), 'processus vivant après le result, couloir vivant, tour sans pid connu : retiennent toujours');
  ok(!w.busy.some(b => /^chef /.test(b)) && busyMusicians(fleet, 'chef').join() === w.busy.join(), 'le chef n’est jamais compté ; busyMusicians = mêmes occupés');
  const lines2 = [], alerts2 = [];
  let t2 = 0, restarted2 = false;
  const r4 = await waitIdleThenRestart({ expect: '2.0.0', check: () => ({ idle: false, busy: ['m (LIVE)'], orphans: ['ct couloir 1 (processus perdu)'] }), restart: () => { restarted2 = true; return { ok: true, out: '' }; },
    version: null, log: (l) => lines2.push(l), alert: (txt) => alerts2.push(txt), restartCommand: 'node "P/scripts/restart-orchestrateur.mjs"', sleep: async (ms) => { t2 += ms; }, now: () => t2 });
  ok(r4.code === 2 && !restarted2, 'jamais au repos : aucun redémarrage, aucun tour arrêté sans décision');
  ok(alerts2.length === 4 && r4.alerts === 4, `alerte au chef après 2 h, puis toutes les 6 h (${alerts2.length} en 24 h)`, JSON.stringify(r4));
  ok(/RELEASE NON SERVIE depuis 2 h 00/.test(alerts2[0]) && /2\.0\.0/.test(alerts2[0]) && /m \(LIVE\)/.test(alerts2[0]) && /ct couloir 1/.test(alerts2[0]) && /attendre/.test(alerts2[0]) && /restart-orchestrateur\.mjs/.test(alerts2[0]) && /sans ta décision/.test(alerts2[0]),
    'texte de l’alerte : version, durée, tours qui retiennent, orphelins ignorés, choix attendre / redémarrer maintenant', alerts2[0]);
  ok(lines2.some(l => /ignorés \(processus mort\) : ct couloir 1/.test(l)), 'chaque contrôle journalise les orphelins ignorés');
  const lines3 = [];
  let k3 = 0;
  const r5 = await waitIdleThenRestart({ check: () => ({ idle: false, busy: ['m (LIVE)'] }), restart: () => ({ ok: true, out: '' }), version: null, log: (l) => lines3.push(l),
    superseded: () => (k3++ >= 2 ? 'la prod n’est plus sur v1' : null), sleep: async () => {}, now: () => 0 });
  ok(r5.code === 5 && r5.checks === 3 && lines3.some(l => /attente arrêtée/.test(l)), 'tag remplacé pendant l’attente : arrêt aussitôt (plus deux attentes en parallèle)', JSON.stringify(r5));

  console.log('\n── 3. Commande complète (0.211.0) : la ciblée sur le tag est rouge ⇒ refus, rien touché');
  const seqFile = path.join(R, 'seq.json');
  const busy = [{ name: 'chef', state: 'live' }, { name: 'm', state: 'live' }], idle = [{ name: 'chef', state: 'think' }, { name: 'm', state: 'idle' }];
  fs.writeFileSync(seqFile, JSON.stringify([busy, idle, busy, idle, idle, idle]));
  let version = null;
  const srv = http.createServer((q, s) => { version = fs.existsSync(path.join(OUT, 'restarted')) ? '2.0.0' : null; s.writeHead(version ? 200 : 503, { 'content-type': 'application/json' }); s.end(JSON.stringify({ version })); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/api/version`;
  const env = { ...process.env, FAKE_OUT: OUT, FAKE_FLEET_SEQ: seqFile, ORCH_PROD_JUMP_SYNC: '1', ORCH_PROD_JUMP_WAITER_ARGS: JSON.stringify(['--interval-ms', '20', '--version-url', url, '--no-notify']) };
  const cli = (logName) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'prod-jump.mjs'), '--dev', D, '--tag', 'v2.0.0', '--prod', P, '--from', D, '--apply', '--restart-when-idle', '--log', path.join(R, logName)], { env, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    c.on('close', code => resolve({ code, out }));
  });
  env.FAKE_RELEASE_RESULTS = JSON.stringify([res('_test_a.mjs', 'OK'), { stage: 'http', id: 'http:parcours-y', name: 'Parcours Y', status: 'KO', detail: 'rouge aux deux essais' }]);
  let r = await cli('red.log');
  ok(r.code === 1 && /REFUSÉE/.test(r.out) && /http:parcours-y/.test(r.out) && /non-régression de mise en prod non verte/.test(r.out), 'la ciblée sur le tag est rouge ⇒ refus, test cité', r.out);
  ok(sha(P, 'HEAD') === PROD_HEAD && g(P, ['rev-parse', '-q', '--verify', 'prod-before-v2.0.0']).status !== 0 && !fs.existsSync(path.join(OUT, 'restarted')), 'refus : prod intacte, aucun tag, aucun redémarrage');
  const ranIn = fs.readFileSync(path.join(OUT, 'REGRESSION-RAN'), 'utf8');
  ok(path.resolve(ranIn).startsWith(path.resolve(D, '.regress', 'release')) && !path.resolve(ranIn).startsWith(path.resolve(P)), 'la ciblée tourne dans une copie de la dev au tag, jamais dans la prod', ranIn);
  ok(!fs.existsSync(ranIn) && !g(D, ['worktree', 'list']).stdout.includes('release'), 'copie du tag retirée après la ciblée');
  const args1 = fs.readFileSync(path.join(OUT, 'release-args'), 'utf8');
  ok(new RegExp(`--targeted --since ${PROD_HEAD} --no-express --no-full --no-cap`).test(args1), 'ciblée depuis le commit de la prod, jamais la complète, rien d’écarté par le plafond', args1);

  console.log('\n── 4. Commande complète : ciblée verte sur le tag (historique rouge, complète rouge) ⇒ bond, attente, redémarrage');
  // The history still holds a red (_test_b.mjs, and a TDD Red-step report): it no longer counts (0.211.0).
  report('report-c.json', TAG, '2026-11-03T09:40:00Z', [res('_test_b.mjs', 'KO')]);
  env.FAKE_RELEASE_RESULTS = JSON.stringify([res('_test_a.mjs', 'OK'), res('_test_b.mjs', 'OK'), { stage: 'navigateur', id: 'navigateur:todo-item-notes', name: 'Notes', status: 'OK', flaky: { firstError: 'timeout 5000ms' } }]);
  r = await cli('ok.log');
  const log = fs.existsSync(path.join(R, 'ok.log')) ? fs.readFileSync(path.join(R, 'ok.log'), 'utf8') : '';
  ok(r.code === 0, 'passage accepté alors que la complète a posteriori est rouge', `${r.out.slice(-1500)}\nJOURNAL : ${log.slice(-1500)}`);
  ok(sha(P, 'prod-before-v2.0.0^{commit}') === PROD_HEAD && sha(P, 'HEAD') === TAG, 'point de retour prod-before-v2.0.0 sur l’ancienne prod, puis avance rapide sur le tag');
  ok(fs.existsSync(path.join(OUT, 'restarted')) && Number(fs.readFileSync(path.join(OUT, 'count'), 'utf8')) === 6, 'redémarrage seulement après 3 contrôles au repos d’affilée (6ᵉ contrôle), le chef occupé n’empêche rien', log);
  ok(/historique|non-régression de mise en prod \(lancée/.test(r.out) && /VERTE/.test(r.out), 'historique rouge ignoré : seule la ciblée sur le tag décide', r.out.slice(-1500));
  ok(/instable \(vert au 2ᵉ essai, ne bloque pas\) : navigateur:todo-item-notes/.test(r.out) && /instable \(vert au 2ᵉ essai\) : navigateur:todo-item-notes/.test(log), 'parcours vert au 2ᵉ essai : instable, affiché et journalisé, ne bloque pas');
  ok(fs.readFileSync(path.join(RG, 'flaky.ndjson'), 'utf8').includes('navigateur:todo-item-notes'), 'liste des instables tenue à jour (.regress/flaky.ndjson de la dev)');
  ok(!path.resolve(fs.readFileSync(path.join(OUT, 'REGRESSION-RAN'), 'utf8')).startsWith(path.resolve(P)), 'aucune non-régression lancée dans la prod');
  ok(/condition : Condition unique/.test(log) && /occupé — m \(LIVE\)/.test(log) && /3\/3 d’affilée/.test(log) && /redémarrage fait/.test(log) && /version servie après le redémarrage : 2\.0\.0/.test(log) && /TERMINÉ/.test(log),
    'journal lisible : condition, chaque contrôle, redémarrage, version servie', log);
  ok(fs.readFileSync(path.join(OUT, 'status-cwd'), 'utf8').split('\n')[0].trim() === P, 'fleet-status et le redémarrage sont ceux de la prod visée');
  srv.close();

  console.log('\n── 5. Détachement réel et aide');
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'prod-jump.mjs'), 'utf8');
  // 0.196.0: through wmiCreateScript (no-window.cjs), the same Win32_Process Create with a hidden window.
  // 0.217.0: through THE launch of background processes (recorded; Win32_Process Create by wmiCreateScript).
  ok(/launchDetached\(prod, \{ kind: 'prod-jump-restart'/.test(src.split('export function launchRestartWaiter')[1] || '')
    && /wmiCreateScript\(cmd\)/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'bg-processes.mjs'), 'utf8').split('export function launchDetached')[1] || '')
    && /Win32_Process -MethodName Create/.test(fs.readFileSync(path.join(ROOT, 'scripts', 'no-window.cjs'), 'utf8')),'hors test, l’attente part par Win32_Process Create (survit à l’arrêt du serveur)');
  ok(/--apply --restart-when-idle/.test(USAGE) && /UNE commande/.test(USAGE) && /jamais attendue ni exigée/.test(USAGE), 'aide : une seule commande à lancer, la complète jamais attendue');
  const waiter = fs.readFileSync(path.join(ROOT, 'scripts', 'prod-jump-restart.mjs'), 'utf8');
  ok(!/regression\.mjs['"]|idle-regression/.test(waiter.split('async function main')[1] || ''), 'le processus détaché ne lance aucune non-régression');
} finally {
  if (!process.env.KEEP_JUMP_TMP) fs.rmSync(R, { recursive: true, force: true }); else console.log("tmp:", R);
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
