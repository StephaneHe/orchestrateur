#!/usr/bin/env node
// ============================================================================
// scripts/_test_prod_jump_leftovers.mjs — a release that removes a tracked
// folder never leaves the production dirty, and a refused jump names the
// files that block it (0.240.1)
// ============================================================================
//
// User request (2026-11-30, relayed by the chef after the refusal of v0.239.1):
// « Fais en sorte que ça ne se reproduise pas : la release qui retire un
// dossier suivi doit traiter ses restes non suivis (règle d'ignore ou
// rangement sûr), et prod-jump doit dire QUELS fichiers bloquent (son message
// actuel finit sur « modifications non commitées : » sans liste). »
// v0.238.0 stopped tracking android/; its untracked and formerly ignored
// content stayed in production and made the next jump refuse. Protects:
//   - the jump that removes a folder moves its rest into logs/prod-jump-leftovers/
//     (never deleted), the production stays clean;
//   - a rest left by an earlier jump is tidied before the next fast-forward,
//     not a refusal; a file never tracked is still a refusal;
//   - the refusal names each blocking file on its own line, and the text sent
//     to the chef by auto-release keeps it.
// Imports the shipped prod-jump.mjs and auto-release.mjs; throw-away repos only.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { preflight, applyJump, dirtyEntries, describeDirty, LEFTOVERS_DIR } from './prod-jump.mjs';
import { refusalText } from './auto-release.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };
const g = (repo, ...a) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=NUL', ...a], { encoding: 'utf8', windowsHide: true });
const status = (repo) => g(repo, 'status', '--porcelain').stdout.trim();
const put = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const leftoverRuns = (prod, tag) => { try { return fs.readdirSync(path.join(prod, ...LEFTOVERS_DIR.split('/'))).filter(d => d.startsWith(`${tag}-`)); } catch { return []; } };

const R = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-leftovers-'));
try {
  // DEV v1 tracks android/ with its own .gitignore (build outputs, local.properties).
  const DEV = path.join(R, 'dev');
  put(path.join(DEV, '.gitignore'), '.regress/\nlogs/\n');
  put(path.join(DEV, 'a.txt'), 'v1\n');
  put(path.join(DEV, 'android', '.gitignore'), 'build/\nlocal.properties\n');
  put(path.join(DEV, 'android', 'Main.kt'), 'fun main() {}\n');
  g(DEV, 'init', '-q'); g(DEV, 'add', '-A'); g(DEV, 'commit', '-q', '-m', 'v1');
  const v1 = g(DEV, 'rev-parse', 'HEAD').stdout.trim();
  // v2 removes the tracked folder (the app left for its own repository).
  g(DEV, 'rm', '-q', '-r', 'android'); g(DEV, 'commit', '-q', '-m', 'v2 drop android'); g(DEV, 'tag', '-a', 'v2.0.0', '-m', 'v2');
  put(path.join(DEV, 'a.txt'), 'v3\n'); g(DEV, 'commit', '-qam', 'v3'); g(DEV, 'tag', '-a', 'v3.0.0', '-m', 'v3');
  const withAndroidRest = (prod) => {
    put(path.join(prod, 'android', 'local.properties'), 'sdk.dir=C\\:\\\\sdk\n');
    put(path.join(prod, 'android', 'build', 'app.apk'), 'apk');
  };

  console.log('\n── 1. Le bond qui retire un dossier suivi range ses restes : la prod reste propre');
  const P1 = path.join(R, 'prod1');
  spawnSync('git', ['clone', '-q', DEV, P1], { windowsHide: true });
  g(P1, 'reset', '-q', '--hard', v1);
  withAndroidRest(P1);
  ok(status(P1) === '', 'avant le bond : restes ignorés par android/.gitignore, prod propre', status(P1));
  const p1 = preflight({ dev: DEV, prod: P1, tag: 'v2.0.0', from: DEV });
  ok(p1.ok && p1.plan.some(s => /ranger les restes non suivis des dossiers que v2\.0\.0 retire/.test(s)), 'plan : annonce le rangement des restes du dossier retiré', p1.problems.join(' | '));
  const j1 = applyJump({ prod: P1, tag: 'v2.0.0', from: DEV, keep: p1.keep, leftovers: p1.leftovers, stamp: 's1' });
  ok(j1.ok && !j1.tidyError && j1.tidied.map(m => m.path).join() === 'android', 'bond fait, android rangé', JSON.stringify(j1));
  ok(status(P1) === '' && !fs.existsSync(path.join(P1, 'android')), 'après le bond : prod propre, plus de dossier android/', status(P1));
  const kept1 = path.join(P1, ...LEFTOVERS_DIR.split('/'), 'v2.0.0-s1', 'android', 'local.properties');
  ok(fs.existsSync(kept1) && fs.readFileSync(kept1, 'utf8').startsWith('sdk.dir'), 'rien supprimé : local.properties intact sous logs/prod-jump-leftovers/v2.0.0-s1/android/');

  console.log('\n── 2. Restes laissés par un bond précédent (cas v0.239.1) : rangés avant l’avance rapide, pas un refus');
  const P2 = path.join(R, 'prod2');
  spawnSync('git', ['clone', '-q', DEV, P2], { windowsHide: true });
  g(P2, 'reset', '-q', '--hard', v1);
  withAndroidRest(P2);
  g(P2, 'merge', '-q', '--ff-only', 'v2.0.0'); // the old jump: no tidying
  ok(/\?\? android\//.test(status(P2)), 'situation de l’incident : android/ non suivi dans la prod', status(P2));
  let p2 = preflight({ dev: DEV, prod: P2, tag: 'v3.0.0', from: DEV });
  ok(p2.ok && JSON.stringify(p2.leftovers) === '["android"]' && p2.warnings.some(w => /android\/ \(non suivi\)/.test(w)),
    'pas de refus : android/ reconnu comme reste d’un dossier retiré, avertissement qui le nomme', [...p2.problems, ...p2.warnings].join(' | '));
  ok(p2.plan.findIndex(s => /^ranger android/.test(s)) < p2.plan.findIndex(s => /merge --ff-only/.test(s)) && /tag -a prod-before/.test(p2.plan[0]),
    'plan : tag de retour d’abord, rangement avant l’avance rapide', p2.plan.join(' | '));
  const j2 = applyJump({ prod: P2, tag: 'v3.0.0', from: DEV, keep: p2.keep, leftovers: p2.leftovers, stamp: 's2' });
  ok(j2.ok && status(P2) === '' && g(P2, 'rev-parse', 'HEAD').stdout.trim() === g(DEV, 'rev-parse', 'v3.0.0^{commit}').stdout.trim(),
    'bond fait, prod propre', JSON.stringify(j2));
  ok(fs.existsSync(path.join(P2, ...LEFTOVERS_DIR.split('/'), 'v3.0.0-s2', 'android', 'build', 'app.apk')), 'contenu déplacé, pas supprimé');

  console.log('\n── 3. Un fichier jamais suivi ou modifié reste un refus, et le refus nomme chaque fichier');
  const P3 = path.join(R, 'prod3');
  spawnSync('git', ['clone', '-q', DEV, P3], { windowsHide: true });
  g(P3, 'reset', '-q', '--hard', 'v2.0.0');
  put(path.join(P3, 'a.txt'), 'local edit\n');
  put(path.join(P3, 'notes', 'todo.txt'), 'mine\n');
  const p3 = preflight({ dev: DEV, prod: P3, tag: 'v3.0.0', from: DEV });
  const line = p3.problems.find(x => /modifications non commitées/.test(x)) || '';
  ok(!p3.ok && /a\.txt \(modifié\)/.test(line) && /notes\/ \(non suivi\)/.test(line) && !line.includes('\n'),
    'refus : a.txt (modifié) et notes/ (non suivi) nommés sur la ligne du refus', p3.problems.join(' | '));
  ok(!p3.leftovers.length && fs.existsSync(path.join(P3, 'notes', 'todo.txt')), 'un fichier jamais suivi n’est jamais rangé d’office');
  const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'prod-jump.mjs'), '--tag', 'v3.0.0', '--prod', P3, '--dev', DEV, '--from', DEV], { encoding: 'utf8', windowsHide: true, cwd: ROOT });
  const told = refusalText({ tag: 'v3.0.0', code: cli.status, out: `${cli.stdout}${cli.stderr}` });
  ok(cli.status === 1 && /a\.txt \(modifié\)/.test(told) && /notes\/ \(non suivi\)/.test(told), 'CLI refusé (code 1) et le texte envoyé au chef nomme les fichiers', told);
  ok(/android\/ \(non suivi\)/.test(refusalText({ tag: 'v9', code: 1, out: '[prod-jump] MISE EN PROD REFUSÉE (v9) :\n  - la prod a des modifications non commitées :\n    ?? android/ (non suivi)\nautre ligne' })),
    'texte au chef : les lignes de suite indentées d’un motif sont gardées');
  ok(describeDirty(Array.from({ length: 12 }, (_, i) => ({ code: '??', path: `f${i}` })), 10).endsWith('+2 autre(s)'), 'liste longue : 10 nommés, puis le nombre des autres');
  ok(JSON.stringify(dirtyEntries(P3).map(e => e.path).sort()) === '["a.txt","notes/"]', 'état git lu sans perdre le premier caractère (« M a.txt »)', JSON.stringify(dirtyEntries(P3)));

  console.log('\n── 4. Sans logs/ ignoré dans la prod : rien déplacé, refus qui le dit');
  const P4 = path.join(R, 'prod4');
  spawnSync('git', ['clone', '-q', DEV, P4], { windowsHide: true });
  g(P4, 'reset', '-q', '--hard', v1);
  withAndroidRest(P4);
  g(P4, 'merge', '-q', '--ff-only', 'v2.0.0');
  put(path.join(P4, '.git', 'info', 'exclude'), '');
  fs.writeFileSync(path.join(P4, '.gitignore'), '.regress/\n'); g(P4, 'commit', '-qam', 'unignore logs');
  const p4 = preflight({ dev: DEV, prod: P4, tag: 'v3.0.0', from: DEV });
  ok(!p4.ok && p4.problems.some(x => /restes non suivis/.test(x) && /android\//.test(x)) && fs.existsSync(path.join(P4, 'android', 'local.properties')),
    'refus nommant android/, rien déplacé', p4.problems.join(' | '));
  ok(!leftoverRuns(P4, 'v3.0.0').length, 'aucun dossier de rangement créé');
} finally {
  fs.rmSync(R, { recursive: true, force: true });
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
