#!/usr/bin/env node
// ============================================================================
// scripts/_test_pipeline_close_preservation.mjs — « livrer sans eux » never
// folds a commit
// ============================================================================
//
// Incident (2026-11-24, run p-20261124T133856-86833f): with the grouped Review,
// the answer « livrer sans eux » was handled like « abandonner »: the batch's
// provisional commits were folded and dev went back to its starting point,
// while the menu promised that delivered work stays in its commits.
//
// Protected, on a pause `items_blocked` with a provisional batch:
//   - « livrer sans eux » (user, or the chef on a pause of an older engine)
//     moves nothing: HEAD, commits, index and files are identical;
//   - the provisional items stay undelivered and are listed in the report;
//   - a later close-run.mjs does not fold them either.
//
// Real engine (answerPausedRun), real close-run.mjs, throwaway repositories.
//
//   node scripts/_test_pipeline_close_preservation.mjs
// ============================================================================

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';
import { answerPausedRun } from './pipeline-engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-close-keep-'));
const RUN = 'p-20261124T133856-86833f';
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

/** A paused run whose provisional commits sit on top of the last delivered one. */
function scenario(name, { deliveredItem, legacy }) {
  const T = path.join(TMP, name), P = path.join(T, 'proj'), LOGS = path.join(T, 'logs');
  fs.mkdirSync(path.join(LOGS, 'runs', RUN), { recursive: true });
  fs.mkdirSync(path.join(P, 'src'), { recursive: true });
  const git = (...a) => {
    const r = gitSync(['-C', P, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const write = (file, text) => fs.writeFileSync(path.join(P, file), text);
  const commit = (file, message) => { write(file, `// ${message}\n`); git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  const base = commit('src/a.mjs', 'init');
  const delivered = deliveredItem ? commit('src/item1.mjs', 'feat(item 1): delivered') : null;
  const first = commit('src/item2.mjs', 'feat(item 2): provisional');
  const second = commit('src/item3.mjs', 'feat(item 3): provisional');
  // Work not committed at the pause: one staged file, one modified, one untracked.
  write('src/staged.mjs', 'export const s = 1;\n'); git('add', '--', 'src/staged.mjs');
  write('src/a.mjs', '// modified, not staged\n');
  write('src/untracked.mjs', 'export const u = 1;\n');

  const state = {
    run: RUN, project: 'vu', pipeline: 'dev', mode: 'complet', status: 'paused', base, itemDelivery: true,
    lastDelivered: delivered || base, delivered: delivered ? [{ group: 1, commit: delivered }] : [],
    batch: { seq: [{ group: 2, commit: first }, { group: 3, commit: second }], groups: [2, 3], reviewed: [] },
    aside: [{ group: 4, limit: 'review', patch: 'logs/runs/x/aside-item-4.patch', files: ['src/item4.mjs'] }],
    pausedLimit: 'items_blocked', question: 'vu : reprendre les items / livrer sans eux',
    ...(legacy
      ? { chefPause: { status: 'pending', n: 4 }, lastPause: { n: 4, limit: 'items_blocked', sig: 'items_blocked|4:review' } }
      : { pausedHead: second }),
  };
  fs.writeFileSync(path.join(LOGS, 'runs', RUN, 'run.json'), JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ projects: [{ name: 'vu', path: P }] }));

  /** Everything the item says must not change: HEAD, commits, index, files. */
  const snapshot = () => ({
    head: git('rev-parse', 'HEAD'),
    commits: git('log', '--format=%H %s'),
    index: git('ls-files', '--stage'),
    status: git('status', '--porcelain'),
    files: fs.readdirSync(path.join(P, 'src')).sort().map(f => `${f}:${fs.readFileSync(path.join(P, 'src', f), 'utf8')}`),
  });
  const runState = () => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', RUN, 'run.json'), 'utf8'));
  const report = () => fs.readFileSync(path.join(LOGS, 'vu.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.type === 'result').pop()?.result || '';
  const answer = (extra = {}) => answerPausedRun({ logsDir: LOGS, project: { path: P }, projectName: 'vu', run: RUN, answer: 'livrer sans eux', promptForLog: 'livrer sans eux', ...extra });
  return { T, base, delivered, first, second, snapshot, runState, report, answer };
}

/** What must hold after « livrer sans eux », whoever answered. */
function assertKept(s, before) {
  assert.equal(s.snapshot().head, before.head, 'git rev-parse HEAD is unchanged');
  assert.deepEqual(s.snapshot(), before, 'commits, index and files are identical');
  const st = s.runState();
  assert.equal(st.status, 'abandoned', 'the run is closed');
  assert.deepEqual(st.batch.seq.map(x => x.commit), [s.first, s.second], 'the provisional commits stay recorded');
  assert.ok(!st.batch.folded, 'the batch is not marked as folded');
  assert.deepEqual((st.delivered || []).map(d => d.commit), s.delivered ? [s.delivered] : [], 'no provisional item becomes delivered');
  const text = s.report();
  for (const c of [s.first, s.second]) assert.ok(text.includes(c.slice(0, 7)), `the report lists the provisional commit ${c.slice(0, 7)}:\n${text}`);
  assert.match(text, /provisoire/i, 'the report says these commits are provisional');
  assert.doesNotMatch(text, /aucun commit n’a été fait/, 'the report does not deny the commits');
}

test('« livrer sans eux » from the user keeps the provisional commits, and so does a later close-run', async () => {
  const s = scenario('user', { deliveredItem: true, legacy: false });
  const before = s.snapshot();
  assert.equal(await s.answer(), 0);
  assertKept(s, before);
  const c = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'close-run.mjs'), RUN, '--by', 'test'],
    { env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: s.T }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(c.status, 2, `close-run finds the run already closed: ${c.stdout}${c.stderr}`);
  assert.deepEqual(s.snapshot(), before, 'close-run folds nothing');
});

test('« livrer sans eux » from the chef on an older pause, nothing delivered yet, folds nothing', async () => {
  const s = scenario('chef', { deliveredItem: false, legacy: true });
  const before = s.snapshot();
  assert.equal(await s.answer({ chefDecision: { reason: 'the same items would fail again' }, sourceProject: 'chef' }), 0);
  assertKept(s, before);
});
