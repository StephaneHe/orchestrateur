#!/usr/bin/env node
// ============================================================================
// scripts/_test_release_check.mjs — the production condition of 0.211.0: ONE
// targeted run on the tag's exact content; HTTP / browser checks replayed once
// ============================================================================
//
// User decision (2026-11-25, « oui ») on the chef's proposal: « juger sur UNE
// non-régression ciblée lancée sur le contenu EXACT du tag à livrer […] les
// résultats de l'étape Rouge du TDD ne comptent jamais », « Un parcours
// navigateur ou HTTP qui échoue est rejoué une fois automatiquement ; vert au
// second essai = noté « instable » […] ne bloque pas ; rouge deux fois =
// bloque », « Liste des tests instables récurrents (depuis l'historique) ».
// Covers release-check.mjs (verdict), flaky-tests.mjs (replay, list) and the
// wiring in regression.mjs / regression-targets.mjs. The whole command runs in
// _test_prod_jump_release.mjs (throw-away repositories).
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { releaseVerdict, releaseArgs, isRedStep, RELEASE_TESTS_RULE, ensureReleaseCheck, reportName, dropWorktree, runReleaseCheck, rescuedOutputPath } from './release-check.mjs';
import { runCheck, recurringUnstable, recordFlaky, unstableLines, retryable } from './flaky-tests.mjs';
import { selectTargets, MAX_COVERING_SUITES } from './regression-targets.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 700)}` : ''}`); };

const TREE = 'a'.repeat(40), PROD = 'b'.repeat(40);
const base = (over = {}) => ({ tree: TREE, mode: 'targeted', selection: { since: PROD }, results: [{ stage: 'suite', id: 'suite:_test_a.mjs', name: '_test_a.mjs', status: 'OK' }], ...over });
const V = (r, o = {}) => releaseVerdict(r, { tree: TREE, prodHead: PROD, knownKo: [], ...o });

console.log('\n── 1. Verdict : seule la ciblée sur le contenu exact du tag, depuis la prod, compte');
ok(V(base()).ok, 'ciblée verte, arbre du tag, base = la prod ⇒ verte');
ok(!V(null).ok && /aucune non-régression/.test(V(null).why), 'aucun rapport ⇒ non verte');
ok(!V(base({ tree: 'c'.repeat(40) })).ok, 'rapport d’un autre contenu (arbre ≠ tag) ⇒ ne compte pas');
ok(!V(base({ selection: { since: 'd'.repeat(40) } })).ok, 'base de la sélection ≠ commit de la prod ⇒ ne compte pas');
ok(V(base({ selection: { since: 'v1.0.0' } }), { same: (a, b) => a === 'v1.0.0' && b === PROD }).ok, 'base écrite comme une référence qui désigne la prod ⇒ compte');
ok(V(base({ mode: 'full', selection: undefined })).ok, 'une complète sur le tag compte aussi');
ok(!V(base({ mode: 'partial' })).ok, 'partielle (quelques suites) ⇒ ne compte pas');
ok(!V(base({ stale: { at: 'x' } })).ok && !V(base({ timeout: { limitMin: 120 } })).ok, 'périmée ou arrêtée au délai ⇒ ne compte pas');
const red = V(base({ results: [...base().results, { stage: 'http', id: 'http:x', name: 'X', status: 'KO' }] }));
ok(!red.ok && red.red[0].id === 'http:x' && /http:x/.test(red.why), 'un rouge (deux essais) ⇒ refus qui le cite', red.why);
ok(V(base({ results: [...base().results, { stage: 'http', id: 'http:x', name: 'X', status: 'KO' }] }), { knownKo: [{ id: 'http:x', reason: 'connu' }] }).ok, 'KO listé dans docs/known-ko.json : accepté');
const fl = V(base({ results: [...base().results, { stage: 'navigateur', id: 'navigateur:y', name: 'Y', status: 'OK', flaky: { firstError: 'timeout' } }] }));
ok(fl.ok && fl.flaky.length === 1 && /instable/.test(fl.why), 'vert au 2ᵉ essai : instable, ne bloque pas, cité', fl.why);
ok(!V(base({ results: [{ stage: 'suite', id: 'suite:a', status: 'NA' }] })).ok, 'aucun test exécuté ⇒ non verte');

console.log('\n── 2. Les rouges voulus de l’étape Rouge du TDD ne comptent jamais');
ok(isRedStep('05-rouge') && isRedStep('12-rouge-vert') && !isRedStep('07-vert') && !isRedStep(null), 'étapes Rouge reconnues (rouge, rouge-vert), pas Vert');
ok(!V(base({ launchedBy: { project: 'p', step: '05-rouge' } })).ok, 'rapport lancé par une étape Rouge, même vert et sur le tag : jamais un verdict');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-relchk-'));
try {
  fs.mkdirSync(path.join(D, '.regress'));
  // A red TDD report and a red history: never read; only the release run's own report decides.
  fs.writeFileSync(path.join(D, '.regress', 'report-worktree.json'), JSON.stringify(base({ results: [{ stage: 'suite', id: 'suite:_test_a.mjs', status: 'KO' }], launchedBy: { step: '05-rouge' } })));
  fs.writeFileSync(path.join(D, '.regress', 'history.ndjson'), JSON.stringify({ id: 'r-1', ko: ['suite:_test_a.mjs'], endedAt: new Date().toISOString() }) + '\n');
  let runs = 0;
  const run = () => { runs++; fs.writeFileSync(path.join(D, '.regress', reportName('v9.9.9')), JSON.stringify(base())); return { code: 0, out: '', report: base() }; };
  let v = ensureReleaseCheck({ dev: D, tag: 'v9.9.9', tree: TREE, prodHead: PROD, run });
  ok(v.ok && v.ran && runs === 1, 'aucune ciblée de mise en prod : lancée, puis jugée sur son propre rapport (historique et Rouge ignorés)', v.why);
  v = ensureReleaseCheck({ dev: D, tag: 'v9.9.9', tree: TREE, prodHead: PROD, run });
  ok(v.ok && !v.ran && runs === 1, 'ciblée verte déjà faite sur le même contenu et la même base : réutilisée');
  fs.writeFileSync(path.join(D, '.regress', reportName('v9.9.9')), JSON.stringify(base({ results: [{ stage: 'http', id: 'http:x', status: 'KO' }] })));
  v = ensureReleaseCheck({ dev: D, tag: 'v9.9.9', tree: TREE, prodHead: PROD, run });
  ok(v.ok && v.ran && runs === 2, 'ciblée rouge déjà faite : jamais réutilisée, relancée (rollout --retry après correction)');

  console.log('\n── 3. Rejeu des parcours HTTP / navigateur, une fois');
  let n = 0;
  let r = await runCheck('http', async () => { if (++n === 1) throw new Error('fetch failed'); return 'ok'; });
  ok(r.status === 'OK' && r.flaky?.firstError === 'fetch failed' && n === 2 && /vert au 2ᵉ essai/.test(r.detail), 'échec puis vert ⇒ OK « instable », 1ᵉʳ échec gardé', JSON.stringify(r));
  n = 0;
  r = await runCheck('navigateur', async () => { n++; throw new Error(`boom ${n}`); });
  ok(r.status === 'KO' && n === 2 && /deux essais/.test(r.detail) && /boom 1/.test(r.detail) && /boom 2/.test(r.detail), 'rouge deux fois ⇒ KO, les deux erreurs citées', r.detail);
  n = 0;
  r = await runCheck('suite', async () => { n++; throw new Error('x'); });
  ok(r.status === 'KO' && n === 1, 'une suite n’est jamais rejouée');
  n = 0;
  class NotApplicable extends Error {}
  r = await runCheck('http', async () => { n++; throw new NotApplicable('absent'); }, { isNA: (e) => e instanceof NotApplicable });
  ok(r.status === 'NA' && n === 1, 'NA : jamais rejoué');
  ok(!retryable('http', { ORCH_REGRESS_NO_RETRY: '1' }), 'ORCH_REGRESS_NO_RETRY=1 coupe le rejeu');
  n = 0;
  r = await runCheck('http', async () => { n++; return 'd'; });
  ok(r.status === 'OK' && !r.flaky && n === 1, 'vert du premier coup : pas instable');

  console.log('\n── 4. Liste des instables récurrents (depuis l’historique)');
  const RG = path.join(D, '.regress');
  const now = Date.parse('2026-11-25T12:00:00Z');
  fs.writeFileSync(path.join(RG, 'history.ndjson'), [
    { id: 'h1', ko: ['navigateur:Notes de l’item', 'suite:_test_x.mjs'], endedAt: '2026-11-24T10:00:00Z' },
    { id: 'h2', ko: ['navigateur:Notes de l’item', 'http:attach-documents'], endedAt: '2026-11-25T10:00:00Z' },
    { id: 'h3', ko: ['http:vieux'], endedAt: '2026-10-01T10:00:00Z' },
    { id: 'h4', ko: ['http:vieux'], endedAt: '2026-10-02T10:00:00Z' },
    { id: 'h5', ko: ['http:attach-documents'], endedAt: '2026-11-25T11:00:00Z', report: '.regress/report-idle-full-x.json' },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  recordFlaky(RG, [{ id: 'http:attach-documents', name: 'Pièce jointe', flaky: { firstError: 'timeout' } }], { at: '2026-11-25T11:30:00Z' });
  const list = recurringUnstable(RG, { now });
  ok(list.map(x => x.key).join() === 'http:attach-documents,navigateur:Notes de l’item' || list.map(x => x.key).sort().join() === ['http:attach-documents', 'navigateur:Notes de l’item'].sort().join(), 'instables récurrents : HTTP / navigateur, ≥ 2 fois, 14 jours, suites et complètes a posteriori exclues', JSON.stringify(list));
  const ad = list.find(x => x.key === 'http:attach-documents');
  ok(ad && ad.flaky === 1 && ad.ko === 1, 'compte séparé : vert au 2ᵉ essai et rouge en exécution', JSON.stringify(ad));
  ok(unstableLines(list).length === 2 && /2 fois/.test(unstableLines(list)[0]) && /aucun/.test(unstableLines([])[0]), 'liste affichable');
} finally { fs.rmSync(D, { recursive: true, force: true }); }

console.log('\n── 5. Branchement : commande de la ciblée, plafond, rejeu dans regression.mjs');
const a = releaseArgs({ since: PROD, out: 'o.json' }).join(' ');
ok(a.includes(`--targeted --since ${PROD}`) && a.includes('--no-full') && a.includes('--no-cap') && a.includes('--no-express') && a.includes('--out o.json'), 'ciblée depuis la prod, jamais la complète, jamais écrêtée, jamais express', a);
ok(/contenu EXACT du tag/.test(RELEASE_TESTS_RULE) && /Rouge du TDD/.test(RELEASE_TESTS_RULE) && /rejoué une fois/.test(RELEASE_TESTS_RULE), 'règle écrite dans le code (affichée et journalisée)');
const rsrc = fs.readFileSync(path.join(ROOT, 'scripts', 'regression.mjs'), 'utf8');
ok(/Flaky\.runCheck\(stage, fn/.test(rsrc) && /cap: !flag\('--no-cap'\)/.test(rsrc) && /launchedBy: \{ project: process\.env\.ORCH_TURN_PROJECT/.test(rsrc), 'regression.mjs : chaque parcours passe par le rejeu, --no-cap transmis, lanceur écrit dans le rapport');
const pj = fs.readFileSync(path.join(ROOT, 'scripts', 'prod-jump.mjs'), 'utf8');
ok(/ensureReleaseCheck\(/.test(pj) && /RELEASE_TESTS_RULE/.test(pj) && /unstableLines\(unstable\)/.test(pj), 'prod-jump : la condition est la ciblée sur le tag, instables récurrents affichés');
// --no-cap: with noFull, more covering suites than the cap are all kept.
const files = ['src/x.mjs', ...Array.from({ length: MAX_COVERING_SUITES + 3 }, (_, i) => `scripts/_test_t${i}.mjs`)];
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-relcap-'));
try {
  fs.mkdirSync(path.join(T, 'src')); fs.mkdirSync(path.join(T, 'scripts'));
  fs.writeFileSync(path.join(T, 'src', 'x.mjs'), 'export const x = 1;\n');
  for (const f of files.slice(1)) fs.writeFileSync(path.join(T, f), "import '../src/x.mjs';\n");
  const capped = selectTargets(T, ['src/x.mjs'], { files, noFull: true });
  const all = selectTargets(T, ['src/x.mjs'], { files, noFull: true, cap: false });
  ok(capped.dropped.length > 0 && all.dropped.length === 0 && all.suites.length === MAX_COVERING_SUITES + 3, '--no-cap : toutes les suites qui couvrent le changement sont gardées', `${capped.suites.length}/${all.suites.length}`);
} finally { fs.rmSync(T, { recursive: true, force: true }); }

// 0.229.1 (chef's task 2026-11-30): 7 reds at the v0.228.0 tag — a junction followed by
// `git worktree remove` emptied the dev's node_modules. dropWorktree unlinks EVERY link first,
// not only its own LOCAL_LINK (here a junction a suite made deeper in the copy).
console.log('dropWorktree never follows a junction');
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-link-'));
  const dev = path.join(root, 'dev'), target = path.join(root, 'target'), dir = path.join(dev, '.regress', 'release', 'v9.9.9');
  try {
    fs.mkdirSync(dev); fs.mkdirSync(target); fs.writeFileSync(path.join(target, 'keep.js'), '1');
    fs.writeFileSync(path.join(dev, '.gitignore'), '.regress/\nnode_modules\nlinks/\n'); fs.writeFileSync(path.join(dev, 'a.txt'), 'a');
    const g = (...a) => spawnSync('git', ['-C', dev, ...a], { encoding: 'utf8', windowsHide: true });
    g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    g('worktree', 'add', '-q', '--detach', dir);
    fs.mkdirSync(path.join(dir, 'links'));
    fs.symlinkSync(target, path.join(dir, 'links', 'nm'), 'junction');
    dropWorktree({ dev, dir });
    ok(!fs.existsSync(dir) && fs.existsSync(path.join(target, 'keep.js')), 'copie de release supprimée, cible d’une jonction imbriquée intacte');
  } finally { try { fs.unlinkSync(path.join(dir, 'links', 'nm')); } catch {} fs.rmSync(root, { recursive: true, force: true }); }
}

// v0.244.1 (chef's task 2026-12-01): the release report cited the output log of a failed suite
// inside the tag's copy, removed with it — the refusal was not diagnosable. The real release run
// (runReleaseCheck, on a fake regression.mjs at the tag) keeps the log in the dev and the report
// points at the kept copy; a log that could not be kept is marked, never cited as if present.
console.log('a failed suite\'s log survives the removal of the tag\'s copy');
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'release-log-'));
  const dev = path.join(root, 'dev'), tag = 'v9.9.8';
  try {
    fs.mkdirSync(path.join(dev, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dev, '.gitignore'), '.regress/\nnode_modules\n');
    fs.writeFileSync(path.join(dev, 'scripts', 'regression.mjs'), `import fs from 'node:fs';
const out = process.argv[process.argv.indexOf('--out') + 1];
fs.mkdirSync('.regress/suite-output/worktree-X', { recursive: true });
fs.writeFileSync('.regress/suite-output/worktree-X/_test_a.mjs.log', 'assertion KO: la preuve');
fs.writeFileSync(out, JSON.stringify({ commit: 'c', results: [
  { id: 'suite:_test_a.mjs', status: 'KO', output: '.regress/suite-output/worktree-X/_test_a.mjs.log' },
  { id: 'suite:_test_b.mjs', status: 'KO', output: '.regress/suite-output/worktree-Y/_test_b.mjs.log' },
  { id: 'suite:_test_c.mjs', status: 'OK' } ] }));
process.exit(1);
`);
    const g = (...a) => spawnSync('git', ['-C', dev, ...a], { encoding: 'utf8', windowsHide: true });
    g('init', '-q'); g('add', '-A'); g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'); g('tag', tag);
    const logs = [];
    const r = runReleaseCheck({ dev, tag, prodHead: 'HEAD', timeoutMin: 2, log: (l) => logs.push(l) });
    const a = r.report?.results?.find(x => x.id === 'suite:_test_a.mjs');
    const b = r.report?.results?.find(x => x.id === 'suite:_test_b.mjs');
    ok(!fs.existsSync(path.join(dev, '.regress', 'release', tag)), 'copie du tag supprimée après la ciblée', logs.join(' | '));
    ok(a?.output === `.regress/suite-output/release-${tag}/worktree-X/_test_a.mjs.log`, 'le rapport cite le log rapatrié dans la dev', a);
    ok(a && fs.readFileSync(path.join(dev, a.output), 'utf8') === 'assertion KO: la preuve', 'le log rapatrié est lisible et complet');
    ok(b && /non rapatrié/.test(b.outputLost || ''), 'un log introuvable est signalé perdu, jamais cité comme présent', b);
    const onDisk = JSON.parse(fs.readFileSync(path.join(dev, '.regress', reportName(tag)), 'utf8'));
    ok(onDisk.results[0].output === a?.output, 'le rapport sur disque est réécrit (lu par prod-jump et le chef)');
    ok(rescuedOutputPath('.regress\\suite-output\\w\\f.log', tag) === `.regress/suite-output/release-${tag}/w/f.log` && rescuedOutputPath('ailleurs/f.log', tag) === null, 'chemin rapatrié : séparateurs Windows acceptés, hors suite-output refusé');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
