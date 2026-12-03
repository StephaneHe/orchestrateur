#!/usr/bin/env node
// ============================================================================
// scripts/_test_close_keeps_delivered.mjs
// Protects: closing / abandoning a paused run (close-run.mjs --by chef) and the
// batch fold (unfoldBatch) NEVER take the commit of an item already delivered
// off the branch (incident 2026-12-03: orchestrateur-dev p-20261202T222758-bf1efa,
// dev brought back from c497df3 to d9fc990, items 7, 8, 9 lost from history).
// Real engine and real close-run on a throwaway git repo.
//   node scripts/_test_close_keeps_delivered.mjs
// ============================================================================
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs';
import { unfoldBatch } from './pipeline-engine.mjs';
import { closePausedRun } from './close-run.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-closekeep-'));
const G = path.join(T, 'proj');
fs.mkdirSync(G, { recursive: true });
const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: G, encoding: 'utf8' });
const head = () => g('rev-parse', 'HEAD').stdout.trim();
const commit = (file, msg) => { fs.writeFileSync(path.join(G, file), `${msg}\n`); g('add', '-A'); g('commit', '-q', '-m', msg); return head(); };

g('init', '-q');
const BASE = commit('a.txt', 'base');
const D7 = commit('item7.txt', 'item 7 delivered');
const D8 = commit('item8.txt', 'item 8 delivered');
const PROV = commit('item9.txt', 'item 9 provisional');

// The state as the incident left it: items delivered, but lastDelivered lags behind them.
const mkState = () => ({
  project: 'p', pipeline: 'dev', mode: 'complet', status: 'paused', base: BASE, lastDelivered: BASE, itemDelivery: true,
  delivered: [{ group: 7, commit: D7 }, { group: 8, commit: D8 }],
  batch: { seq: [{ commit: PROV, group: 9 }], groups: [9], reviewed: [] },
});

console.log('\n── unfoldBatch');
{
  const r = unfoldBatch(G, mkState());
  ok(g('merge-base', '--is-ancestor', D8, 'HEAD').status === 0 && g('merge-base', '--is-ancestor', D7, 'HEAD').status === 0,
    'les commits des items livrés restent dans l’historique de la branche', `HEAD=${head()} D7=${D7} D8=${D8}`);
  ok(head() === D8, 'le repli s’arrête sur le dernier commit livré (pas sur lastDelivered périmé)', `HEAD=${head()} attendu ${D8}`);
  ok(fs.existsSync(path.join(G, 'item9.txt')) && /item9\.txt/.test(g('status', '--porcelain').stdout), 'le commit provisoire redevient une modification non commitée');
  ok(r && !r.removed.some(c => [D7, D8].includes(c.sha)), 'le rapport du repli ne cite aucun item livré');
}

console.log('\n── close-run --by chef');
{
  g('reset', '-q', '--hard', PROV);
  const root = path.join(T, 'root');
  const logsDir = path.join(root, 'logs');
  const run = 'p-20261203T000000-abcdef';
  fs.mkdirSync(path.join(logsDir, 'runs', run), { recursive: true });
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ projects: [{ name: 'p', path: G }] }));
  fs.writeFileSync(path.join(logsDir, 'runs', run, 'run.json'), JSON.stringify({ ...mkState(), run }));
  const r = closePausedRun({ root, logsDir, run, by: 'chef', alive: () => false });
  ok(r.code === 0, 'la clôture réussit', JSON.stringify(r));
  ok(g('merge-base', '--is-ancestor', D8, 'HEAD').status === 0 && g('merge-base', '--is-ancestor', D7, 'HEAD').status === 0,
    'close-run --by chef ne retire aucun commit d’item livré de la branche', `HEAD=${head()}`);
}

fs.rmSync(T, { recursive: true, force: true });
console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
