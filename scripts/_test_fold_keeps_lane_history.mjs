#!/usr/bin/env node
// ============================================================================
// scripts/_test_fold_keeps_lane_history.mjs — a pipeline run never takes a lane
// release out of the branch history (0.219.2)
// ============================================================================
//
// Incident (2026-11-27): the lane task t-20261127T093359-d5f1615d was integrated
// into dev (fast-forward to c6e30ba = v0.218.2, tagged) and put in production.
// Run p-20261127T085653-7aa0d6, working uncommitted in the main checkout since
// 82156b1, then delivered its « group 0 »: foldTo(base) soft-reset dev to
// 82156b1 — an ancestor, so the 0.185.3 guard let it — and the lane's commits
// came back as the run's own commit 38c66d8, without their history. Production
// (c6e30ba) was no longer an ancestor of dev: every later release was refused
// (« pas d'avance rapide possible »).
//
// Protected (shipped code: run-head-guard.mjs, item-delivery.mjs, pipeline-engine.mjs):
//   1. the incident replayed: lane branch + tag fast-forwarded into the main
//      checkout under a run's uncommitted work; foldTo(base) + commitWork ⇒
//      the release commit stays an ancestor, the run's commit carries its own
//      files only;
//   2. run checkpoints below a lane merge stay (the lane holds them), those
//      above are folded;
//   3. without any foreign commit the fold goes back to the base as before;
//   4. a commit held only by a tag (lane branch pruned) is kept too; hundreds
//      of refs go through stdin (Windows command-line limit);
//   5. a refused step attempt (restoreFiles) undoes its own writes but never
//      puts back the pre-release content of a file a lane commit brought.
//
//   node scripts/_test_fold_keeps_lane_history.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { foldTo, commitWork, itemCommitMessage } from './item-delivery.mjs';
import { foreignTip, foreignFiles, safeSoftReset } from './run-head-guard.mjs';
import { snapshot, restoreFiles } from './pipeline-engine.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-fold-lane-'));

function repo(name) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'core.autocrlf=false', ...a], { cwd: dir, encoding: 'utf8' });
  g('init', '-q', '-b', 'dev');
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
  const commit = (file, text, msg) => { write(file, text); g('add', '-A', '--', file); g('commit', '-q', '-m', msg, '--', file); return g('rev-parse', 'HEAD').stdout.trim(); };
  const head = () => g('rev-parse', 'HEAD').stdout.trim();
  const anc = (a, b) => g('merge-base', '--is-ancestor', a, b).status === 0;
  const status = () => g('status', '--porcelain').stdout.split('\n').filter(Boolean);
  const files = (sha) => g('diff-tree', '--no-commit-id', '--name-only', '-r', sha).stdout.split('\n').filter(Boolean).sort();
  const show = (spec) => g('show', spec).stdout;
  return { dir, g, write, commit, head, anc, status, files, show };
}

/** A lane task: branch from `from`, its work, its release commit, the tag, fast-forward of dev. */
function laneRelease(r, from, version) {
  r.g('branch', '-q', `lane/1/t-${version}`, from);
  r.g('checkout', '-q', `lane/1/t-${version}`);
  // The lane merges the integration branch first when it moved (finishTask).
  if (from !== r.g('rev-parse', 'dev').stdout.trim()) r.g('merge', '-q', '--no-edit', 'dev');
  r.commit('docs/rog/setup.ps1', `# setup ${version}\n`, 'fix(rog): keep the SSH access');
  const rel = r.commit('package.json', `{"version":"${version}"}\n`, `chore(release): v${version}`);
  r.g('tag', `v${version}`);
  r.g('checkout', '-q', 'dev');
  const ff = r.g('merge', '--ff-only', '-q', `lane/1/t-${version}`);
  return { rel, ff };
}

// ---------------------------------------------------------------------------
section('1. Incident rejoué : release de couloir avancée sous le travail non commité d’une exécution');
{
  const r = repo('incident');
  r.commit('package.json', '{"version":"0.218.1"}\n', 'base');
  const B = r.commit('src/a.mjs', 'export const a = 1;\n', 'fix(server): v0.218.1');
  r.write('src/run-work.mjs', 'export const run = 1;\n');            // the run's uncommitted work
  const { rel, ff } = laneRelease(r, B, '0.218.2');
  ok(ff.status === 0 && r.head() === rel, 'l’intégration du couloir avance dev jusqu’à la release (sous le travail non commité)', ff.stderr);
  ok(foreignTip(r.dir, B) === rel, 'foreignTip : la release (tenue par la branche du couloir et le tag) est nommée');
  foldTo(r.dir, B);
  ok(r.head() === rel, 'foldTo(base) s’arrête sur la release : elle ne quitte pas la branche', `${r.head()} vs ${rel}`);
  const c = commitWork(r.dir, itemCommitMessage({ group: 0, text: '', run: 'p-test', cases: 0 }));
  ok(c.ok && c.commit, 'le travail d’avant la montée en complet est commité', JSON.stringify(c));
  ok(r.anc(rel, 'dev') && r.anc('v0.218.2', 'dev'), 'la release mise en prod reste un ancêtre de dev (avance rapide possible)');
  ok(r.g('rev-parse', `${c.commit}^`).stdout.trim() === rel, 'le commit de l’exécution est posé sur la release');
  ok(r.files(c.commit).join() === 'src/run-work.mjs', 'le commit de l’exécution ne porte que son propre travail', r.files(c.commit).join());
}

section('2. Points d’étape de l’exécution sous et sur une fusion de couloir');
{
  const r = repo('checkpoints');
  const B = r.commit('src/a.mjs', 'a\n', 'base');
  const C1 = r.commit('src/c1.mjs', 'c1\n', '[pipeline p-test] point avant vert');
  const { rel } = laneRelease(r, B, '1.0.1');                         // lane merges dev (C1) then releases
  ok(r.head() === rel && r.anc(C1, rel), 'le couloir a intégré dev (avec le point d’étape) avant sa release');
  const C2 = r.commit('src/c2.mjs', 'c2\n', '[pipeline p-test] point avant revue');
  ok(foldTo(r.dir, B) === true && r.head() === rel, 'le repli s’arrête sur la release du couloir', r.head());
  ok(r.anc(C1, 'dev'), 'le point d’étape tenu par le couloir reste dans l’historique');
  ok(!r.anc(C2, 'dev') && r.status().some(l => l.includes('src/c2.mjs')), 'le point d’étape propre à l’exécution est replié dans l’arbre de travail', r.status().join(' | '));
}

section('3. Sans commit étranger : repli complet, comme avant');
{
  const r = repo('own');
  const B = r.commit('src/a.mjs', 'a\n', 'base');
  r.commit('src/c1.mjs', 'c1\n', '[pipeline p-test] point avant vert');
  const C2 = r.commit('src/c2.mjs', 'c2\n', '[pipeline p-test] point avant revue');
  ok(foreignTip(r.dir, B) === null, 'aucun commit tenu ailleurs');
  ok(foldTo(r.dir, B) === true && r.head() === B, 'retour à la base');
  ok(r.status().length === 2, 'les deux points d’étape reviennent dans l’arbre de travail', r.status().join(' | '));
  r.g('checkout', '-q', '-b', 'other', B);
  const O = r.commit('src/o.mjs', 'o\n', 'other line');
  ok(safeSoftReset(r.dir, C2) === false && r.head() === O, 'un non-ancêtre est toujours refusé');
}

section('4. Commit tenu seulement par un tag, et des centaines de références');
{
  const r = repo('tags');
  const B = r.commit('src/a.mjs', 'a\n', 'base');
  const { rel } = laneRelease(r, B, '2.0.1');
  r.g('branch', '-q', '-D', 'lane/1/t-2.0.1');                         // lane branch pruned, tag kept
  // 700 tags written as packed refs: the refs list exceeds a Windows command line.
  const packed = Array.from({ length: 700 }, (_, i) => `${B} refs/tags/old-release-number-${String(i).padStart(4, '0')}`).join('\n');
  fs.appendFileSync(path.join(r.dir, '.git', 'packed-refs'), `${fs.existsSync(path.join(r.dir, '.git', 'packed-refs')) ? '' : '# pack-refs with: peeled fully-peeled sorted \n'}${packed}\n`);
  ok(r.g('tag').stdout.split('\n').filter(Boolean).length >= 701, '701 tags présents');
  const own = r.commit('src/own.mjs', 'own\n', '[pipeline p-test] point avant livrer');
  ok(foreignTip(r.dir, B) === rel, 'la release tenue par son seul tag est reconnue');
  foldTo(r.dir, B);
  ok(r.head() === rel && r.anc('v2.0.1', 'dev') && !r.anc(own, 'dev'), 'repli jusqu’à la release seulement');
}

section('5. Essai d’étape refusé pendant qu’un couloir avance la copie');
{
  const r = repo('restore');
  r.commit('docs/rog/setup.ps1', '# setup old\n', 'rog');
  const B = r.commit('src/a.mjs', 'a\n', 'base');
  const before = snapshot(r.dir);
  r.write('src/attempt.mjs', 'attempt\n');                           // the attempt's own writes
  r.write('src/a.mjs', 'a changed by the attempt\n');
  const { rel } = laneRelease(r, B, '3.0.1');                         // lane release during the attempt
  const after = snapshot(r.dir);
  ok(foreignFiles(r.dir, B, rel).has('docs/rog/setup.ps1'), 'foreignFiles : fichiers apportés par la release');
  restoreFiles(r.dir, before, after, null);
  ok(!fs.existsSync(path.join(r.dir, 'src', 'attempt.mjs')) && fs.readFileSync(path.join(r.dir, 'src', 'a.mjs'), 'utf8') === 'a\n', 'les écritures de l’essai sont annulées');
  ok(fs.readFileSync(path.join(r.dir, 'docs', 'rog', 'setup.ps1'), 'utf8') === '# setup 3.0.1\n' && fs.readFileSync(path.join(r.dir, 'package.json'), 'utf8') === '{"version":"3.0.1"}\n',
    'le contenu de la release n’est pas défait');
  ok(r.status().length === 0, 'rien ne reste modifié (la release n’est pas revendiquée)', r.status().join(' | '));
  ok(r.head() === rel, 'HEAD reste sur la release');
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
