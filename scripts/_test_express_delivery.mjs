#!/usr/bin/env node
// Express lane for small changes (0.185.0, scripts/express-delivery.mjs).
// User agreement (2026-11-17), « oui », to « une voie express pour les petites
// modifications : seulement les tests des fichiers touchés, quelques minutes,
// puis la production immédiatement. La vérification large passerait ensuite,
// en arrière-plan ». Complaint: « C'est exessivement long pour juste rajouter
// des fichiers à accepter. Ce n'est pas acceptable du tout ».
// Protects: what « small » means (risk zones, size, direct tests, blast
// radius), the visible decision, the narrowed selection (suites and browser
// checks covering exactly the changed files), the 10-min deadline, the broad
// check after the release (red ⇒ chef told + correction dispatched, never a
// rollback), and the production condition (DEV_TESTS_RULE) with this reduced
// scope: green express tests allow the jump, a later red blocks the next one.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as E from './express-delivery.mjs';
import * as RT from './regression-targets.mjs';
import { devTestsVerdict } from './prod-jump.mjs';

// File names are assembled (N) so that the regression map does not count this suite as testing them.
const N = (stem, ext) => `${stem}.${ext}`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let ko = 0, okN = 0;
const ok = (c, m) => { if (c) { okN++; console.log(`  ✓ ${m}`); } else { ko++; console.log(`  ✗ ${m}`); } };
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-express-'));
process.on('exit', () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* best effort */ } });
const git = (dir, ...a) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@l', ...a], { encoding: 'utf8', windowsHide: true });

console.log('1. Zones à risque');
for (const f of [N('server', 'js'), N('scripts/dispatch', 'mjs'), N('scripts/pipeline-engine', 'mjs'), N('scripts/network-guard', 'mjs'), N('scripts/permission-store', 'mjs'), N('scripts/prod-jump', 'mjs'), N('scripts/auto-release', 'mjs'), N('scripts/regression', 'mjs'), N('scripts/_regression_browser', 'mjs'), N('public/turn-core', 'js'), N('docs/known-ko', 'json'), N('package-lock', 'json')])
  ok(!!E.riskOf(f), `${f} : zone à risque`);
for (const f of [N('public/attach-policy', 'js'), N('scripts/apk-version', 'mjs'), N('downloads', 'json'), N('scripts/regression-perimeters', 'json')]) ok(!E.riskOf(f), `${f} : pas une zone à risque`);

console.log('2. Décision pure');
const suites = [N('scripts/_test_attach_policy', 'mjs'), N('scripts/_test_attach_documents', 'mjs'), N('scripts/_test_other', 'mjs'), ...RT.BASE_SUITES.map(b => `scripts/${b}`)];
const refs = { [N('scripts/_test_attach_documents', 'mjs')]: new Set([N('public/attach-policy', 'js')]), [N('scripts/_test_other', 'mjs')]: new Set([N('scripts/lib', 'mjs')]) };
const src = "const B = 'navigateur';\nawait check(B, 'load', 'x', async () => {});\nawait check(B, 'attach-mkv', 'y', async () => { AttachPolicy.MAX_BYTES });\nawait check(B, 'other', 'z', async () => {});\nawait check('http', 'h1', 'w', async () => { '" + N('attach-policy', 'js') + "' });";
const blocks = E.checkBlocks(src);
ok(blocks.map(b => b.id).join(',') === 'navigateur:load,navigateur:attach-mkv,navigateur:other,http:h1', `parcours lus avec leur étage (${blocks.map(b => b.id).join(',')})`);
ok(E.globalsOf('globalThis.AttachPolicy = {}; window.App = App;').join(',') === 'AttachPolicy,App', 'globales définies par un fichier du navigateur');
const small = E.decideExpress({ changed: [N('public/attach-policy', 'js'), N('scripts/_test_attach_documents', 'mjs'), 'CHANGELOG.md', 'android/x.kt'], lines: { [N('public/attach-policy', 'js')]: 4 }, suites, refs, blocks, globals: { [N('public/attach-policy', 'js')]: ['AttachPolicy'] } });
ok(small.small && !small.why.length, 'ajout d’un type de fichier accepté : PETIT');
const names = small.suites.map(s => s.file);
ok(names.includes(N('_test_attach_policy', 'mjs')) && names.includes(N('_test_attach_documents', 'mjs')) && !names.includes(N('_test_other', 'mjs')), `suites : dédiée + celle qui le nomme, jamais une autre (${names.join(', ')})`);
ok(RT.BASE_SUITES.every(b => names.includes(b)), 'le socle tourne toujours');
const ids = small.checks.map(c => c.id);
ok(ids.includes('navigateur:attach-mkv') && ids.includes('http:h1') && !ids.includes('navigateur:other'), `parcours : ceux qui nomment le fichier ou sa globale seulement (${ids.join(', ')})`);
ok(E.BROWSER_PREREQ.every(p => ids.includes(p)), 'chargement de la page ajouté avant les parcours navigateur');
const no = (o, re, m) => { const d = E.decideExpress({ suites, refs, blocks, ...o }); ok(!d.small && d.why.some(w => re.test(w)), `${m} — « ${d.why.join(' | ').slice(0, 110)} »`); };
no({ changed: [N('scripts/dispatch', 'mjs')] }, /zone à risque/, 'dispatch modifié : jamais express');
no({ changed: [N('scripts/lib', 'mjs')], lines: { [N('scripts/lib', 'mjs')]: 400 } }, /lignes de code/, 'trop de lignes');
no({ changed: [N('a', 'mjs'), N('b', 'mjs'), N('c', 'mjs'), N('d', 'mjs'), N('e', 'mjs'), N('scripts/lib', 'mjs')].map((f, i) => i < 5 ? `scripts/${f}` : f), refs: { ...refs, [N('scripts/_test_other', 'mjs')]: new Set([N('scripts/a', 'mjs'), N('scripts/b', 'mjs'), N('scripts/c', 'mjs'), N('scripts/d', 'mjs'), N('scripts/e', 'mjs'), N('scripts/lib', 'mjs')]) } }, /fichiers de code/, 'trop de fichiers');
const fixture = E.decideExpress({ changed: [N('scripts/lib', 'mjs'), N('tests/lib-fixture', 'mjs')], lines: { [N('scripts/lib', 'mjs')]: 200, [N('tests/lib-fixture', 'mjs')]: 200 }, suites, refs: { ...refs, [N('scripts/_test_other', 'mjs')]: new Set([N('scripts/lib', 'mjs'), N('tests/lib-fixture', 'mjs')]) } });
ok(fixture.small && fixture.stats.codeLines === 200, 'aide de test sous tests/ : ses suites tournent, ses lignes ne comptent pas (comme les suites)');
ok(!!E.riskOf(N('tests/fake_claude/fake_claude', 'mjs')), 'doublure du model : zone à risque');
no({ changed: [N('scripts/orphan', 'mjs')] }, /aucun test direct/, 'fichier sans test direct');
no({ changed: [N('package', 'json')], versionOnlyPkg: false }, /package\.json/, 'dépendances changées');
const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`scripts/_test_m${i}.mjs`, new Set([N('scripts/hub', 'mjs')])]));
no({ changed: [N('scripts/hub', 'mjs')], suites: [...suites, ...Object.keys(many)], refs: { ...refs, ...many } }, /large impact/, 'fichier pivot (12 suites directes) : trop large');
ok(!E.decideExpress({ changed: ['docs/x.md'], suites, refs }).small, 'documentation seule : la ciblée habituelle suffit');
ok(E.planLines(small)[0].includes('OUI') && E.planLines(E.decideExpress({ changed: [N('server', 'js')], suites })).join('\n').includes('zone à risque'), 'décision affichée dans les deux cas (visible)');

console.log('3. Disponibilité : seulement là où la vérification large suit');
ok(!E.expressAvailable({ repo: ROOT, env: { ORCH_AUTO_RELEASE: '0' }, devInstance: () => ({}) }).on, 'mise en prod automatique coupée : pas d’express');
ok(!E.expressAvailable({ repo: ROOT, env: {}, devInstance: () => null }).on, 'pas une instance de dev : pas d’express');
ok(E.expressAvailable({ repo: ROOT, env: {}, devInstance: () => ({}) }).on, 'instance de dev : express possible');
ok(!E.expressAvailable({ repo: ROOT, env: { ORCH_EXPRESS: '0' }, devInstance: () => ({}) }).on, 'ORCH_EXPRESS=0 la coupe');
ok(RT.targetedDeadlineMin({ targeted: true, express: true, noFull: true }) === 10 && RT.targetedDeadlineMin({ targeted: true, express: true, timeoutMin: 30 }) === 30, 'délai d’un passage express : 10 min (une valeur explicite l’emporte)');

console.log('4. Rejeu sur ce dépôt');
const real = E.expressPlan(ROOT, [N('public/attach-policy', 'js'), N('scripts/_test_attach_documents', 'mjs')]);
ok(real.small && real.checks.some(c => c.id === 'navigateur:attach-documents') && real.suites.length <= 10, `accepter un type de pièce jointe : express, ${real.suites.length} suites, ${real.checks.length} parcours`);
const pdf = E.expressPlan(ROOT, [N('public/app', 'js'), N('public/attach-policy', 'js'), N('public/index', 'html'), N('scripts/attach-note', 'mjs'), N('scripts/dispatch', 'mjs'), N('scripts/regression', 'mjs')]);
ok(!pdf.small && pdf.why.some(w => /dispatch\.mjs/.test(w)), 'livraison 0.184.0 telle quelle (dispatch, outillage, app.js) : pas express, raisons données');

console.log('5. Vérification large après la release');
const repo = path.join(TMP, 'dev');
fs.mkdirSync(repo, { recursive: true });
git(repo, 'init', '-q', '-b', 'dev');
fs.writeFileSync(path.join(repo, 'a.txt'), '1');
fs.mkdirSync(path.join(repo, 'scripts'));
for (const n of ['_test_a.mjs', '_test_b.mjs']) fs.writeFileSync(path.join(repo, 'scripts', n), '');
fs.writeFileSync(path.join(repo, 'scripts', '_regression_browser.mjs'), "await check(B, 'x', 'x', async () => {});");
git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'base');
const base = git(repo, 'rev-parse', 'HEAD').stdout.trim();
fs.writeFileSync(path.join(repo, 'a.txt'), '2');
git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'release');
const rel = git(repo, 'rev-parse', 'HEAD').stdout.trim();
const tree = git(repo, 'rev-parse', 'HEAD^{tree}').stdout.trim();
fs.mkdirSync(path.join(repo, '.regress'), { recursive: true });
const calls = [];
const runWith = (results, code) => ({ main, commit, base: b }) => { calls.push({ commit, base: b }); const f = path.join(main, '.regress', N('report-express-after-9.9.9', 'json')); fs.writeFileSync(f, JSON.stringify({ commit, at: new Date().toISOString(), results })); return { code, report: f }; };
const notes = [], asks = [];
const fx = { notify: ({ text }) => { notes.push(text); return true; }, dispatch: ({ musician, text }) => { asks.push({ musician, text }); return true; } };
let r = E.followup({ main: repo, prod: TMP, musician: 'dev', version: '9.9.9', commit: rel, run: runWith([], 0), ...fx });
ok(r.status === 'not-express' && !calls.length, 'livraison habituelle : aucune vérification après coup lancée');
fs.writeFileSync(path.join(repo, '.regress', N('report-worktree', 'json')), JSON.stringify({ tree, commit: rel, mode: 'targeted', selection: { kind: 'express', baseCommit: base }, express: { baseCommit: base }, results: [{ stage: 'suite', id: 'suite:_test_a.mjs', name: '_test_a.mjs', status: 'OK' }] }));
r = E.followup({ main: repo, prod: TMP, musician: 'dev', version: '9.9.9', commit: rel, run: runWith([{ stage: 'suite', id: 'suite:_test_b.mjs', name: '_test_b.mjs', status: 'OK' }], 0), ...fx });
const v1 = devTestsVerdict({ dev: repo, prodHead: base, commit: rel, knownKo: [] });
ok(r.status === 'green' && calls[0]?.base === base && calls[0]?.commit === rel && !asks.length, 'express : vérification large depuis la base express, verte ⇒ rien d’autre');
r = E.followup({ main: repo, prod: TMP, musician: 'dev', version: '9.9.9', commit: rel, run: runWith([{ stage: 'navigateur', id: 'navigateur:x', name: 'x', status: 'KO' }], 1), ...fx });
ok(r.status === 'red' && notes.length === 1 && asks.length === 1 && asks[0].musician === 'dev' && /navigateur:x/.test(asks[0].text), 'rouge ⇒ chef prévenu ET correction envoyée au musicien, avec les tests en échec');
ok(/Jamais de retour en arrière/.test(asks[0].text) && !/reset|revert/i.test(asks[0].text), 'jamais de retour en arrière : la version reste en prod');

console.log('6. Condition de mise en prod avec ce périmètre réduit');
ok(v1.ok, `tests express verts ⇒ mise en prod autorisée (${v1.why})`);
const v2 = devTestsVerdict({ dev: repo, prodHead: rel, commit: rel, knownKo: [] });
ok(!v2.ok && v2.red.some(t => t.key === 'navigateur:x'), 'rouge de la vérification large ⇒ la mise en prod suivante est bloquée tant qu’il n’est pas repassé vert');

console.log('7. Branchements');
const reg = fs.readFileSync(path.join(ROOT, 'scripts', 'regression.mjs'), 'utf8');
ok(/onlyChecks && stage !== 'suite' && !onlyChecks\.has/.test(reg) && reg.includes("'--no-express'"), 'regression.mjs : parcours filtrés en express, --no-express pour la ciblée habituelle');
const ar = fs.readFileSync(path.join(ROOT, 'scripts', 'auto-release.mjs'), 'utf8');
ok(ar.includes('followupForVersion') && ar.includes('EXPRESS_FOLLOWUP_STATUSES'), 'auto-release.mjs : vérification large lancée après la mise en prod');

console.log(`\n${okN} OK, ${ko} KO`);
process.exit(ko ? 1 : 0);
