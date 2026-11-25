#!/usr/bin/env node
// ============================================================================
// scripts/_test_pipeline_close_truth.mjs — the pause `items_blocked` and the
// closing messages tell the truth about the batch
// ============================================================================
//
// Incident (2026-11-24, run p-20261124T133856-86833f): the pause said « les
// autres sont livrés » while nothing was delivered, its menu promised delivery,
// and a close that folded provisional commits did not say it moved the branch.
//
// Protected:
//   - cause: never « les autres sont livrés » without a delivered item;
//   - menu: provisional commits are named, « arrêter en conservant les commits
//     provisoires » is offered without promising their delivery;
//   - every close that folds (abandonner, simplifier, close-run, failure) says
//     HEAD before, HEAD after and the commits removed.
//
// Real engine (runPipeline, answerPausedRun), real close-run.mjs, throwaway
// repositories, no model call.
//
//   node scripts/_test_pipeline_close_truth.mjs
// ============================================================================

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import '../tests/fixture-speed.mjs';
import { fileURLToPath } from 'node:url';
import { gitSync } from './git-run.mjs';
import { answerPausedRun, runPipeline } from './pipeline-engine.mjs';
import { matchOptionKey, OPTION_KEYS } from './pause-diagnosis.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-close-truth-'));
const RUN = 'p-20261124T133856-86833f';
const KEEP = 'arrêter en conservant les commits provisoires';
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} });

/** A paused run; `provisional` commits sit on top of the last delivered one. */
function scenario(name, { deliveredItem = false, provisional = true, extra = {} } = {}) {
  const T = path.join(TMP, name), P = path.join(T, 'proj'), LOGS = path.join(T, 'logs');
  fs.mkdirSync(path.join(LOGS, 'runs', RUN), { recursive: true });
  fs.mkdirSync(path.join(P, 'src'), { recursive: true });
  fs.mkdirSync(path.join(P, '.orchestrateur'), { recursive: true });
  const git = (...a) => {
    const r = gitSync(['-C', P, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file, message) => { fs.writeFileSync(path.join(P, file), `// ${message}\n`); git('add', '-A'); git('commit', '-q', '-m', message); return git('rev-parse', 'HEAD'); };
  git('init', '-q');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: 'node --test' }));
  const base = commit('src/a.mjs', 'init');
  const delivered = deliveredItem ? commit('src/item1.mjs', 'feat(item 1): delivered') : null;
  const first = provisional ? commit('src/item2.mjs', 'feat(item 2): provisional') : null;
  const second = provisional ? commit('src/item3.mjs', 'feat(item 3): provisional') : null;
  const state = {
    run: RUN, project: 'vu', pipeline: 'dev', mode: 'complet', kind: 'comportement', status: 'paused', base, itemDelivery: true, tuning: {},
    lastDelivered: delivered || base, delivered: delivered ? [{ group: 1, commit: delivered }] : [],
    batch: provisional ? { seq: [{ group: 2, commit: first }, { group: 3, commit: second }], groups: [2, 3], reviewed: [] } : null,
    aside: [{ group: 4, limit: 'review', text: 'item quatre', why: 'défaut', patch: 'logs/runs/x/aside-item-4.patch', files: ['src/item4.mjs'] }],
    pausedLimit: 'items_blocked', question: 'vu : en pause', pausedHead: second || delivered || base,
    plan: ['@aside', 'livrer'], index: 0, steps: [], reviewRounds: 0, request: 'demande',
    ...extra,
  };
  const stateFile = path.join(LOGS, 'runs', RUN, 'run.json');
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ projects: [{ name: 'vu', path: P }] }));
  const events = () => fs.readFileSync(path.join(LOGS, 'vu.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const report = () => events().filter(e => e.type === 'result').pop()?.result || '';
  const runState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const answer = (word) => answerPausedRun({ logsDir: LOGS, project: { path: P }, projectName: 'vu', run: RUN, answer: word, promptForLog: word });
  const resume = (more = {}) => runPipeline({ root: T, logsDir: LOGS, project: { name: 'vu', path: P }, projectName: 'vu', prompt: 'x', promptForLog: 'x',
    dispatchScript: path.join(ROOT, 'scripts', 'dispatch.mjs'), resumeRun: RUN, ...more });
  return { T, P, git, base, delivered, first, second, events, report, runState, answer, resume };
}

/** What a close that folds must say. */
function assertFoldSaid(text, s, label) {
  const short = (c) => c.slice(0, 7);
  assert.ok(text.includes(`HEAD avant ${short(s.second)}`), `${label}: HEAD before\n${text}`);
  assert.ok(text.includes(`HEAD après ${short(s.delivered || s.base)}`), `${label}: HEAD after\n${text}`);
  assert.match(text, /commits? retirés? de la branche/, `${label}: says commits were removed\n${text}`);
  for (const c of [s.first, s.second]) assert.ok(text.includes(short(c)), `${label}: names the removed commit ${short(c)}\n${text}`);
  assert.doesNotMatch(text, /aucun commit n’a été fait/, `${label}: does not deny the commits`);
}

test('the pause items_blocked tells what is delivered and what is provisional, and offers to keep the commits', async () => {
  // Nothing delivered, two provisional commits.
  const s = scenario('pause-provisional', { extra: { pausedLimit: 'orphaned' } });
  assert.equal(await s.resume(), 2, 'the run pauses again');
  const st = s.runState();
  assert.equal(st.pausedLimit, 'items_blocked');
  const { cause, options, recommend } = st.diagnosis;
  assert.doesNotMatch(cause, /les autres sont livrés/, cause);
  const keys = options.map(o => o.key);
  assert.ok(keys.includes(KEEP), `offers « ${KEEP} »: ${keys.join(', ')}`);
  assert.ok(keys.includes('reprendre les items'), keys.join(', '));
  assert.ok(!keys.includes('livrer sans eux'), `no promise of delivery: ${keys.join(', ')}`);
  const keep = options.find(o => o.key === KEEP).does;
  for (const c of [s.first, s.second]) assert.ok(keep.includes(c.slice(0, 7)), `the menu names ${c.slice(0, 7)}: ${keep}`);
  assert.match(keep, /non livrés/, keep);
  assert.ok(keys.includes(recommend.key), recommend.key);
  assert.equal(OPTION_KEYS[KEEP], 'abandon');
  assert.equal(matchOptionKey(`${KEEP} ${RUN}`), KEEP);
  // Answering it keeps the commits.
  assert.equal(await s.answer(KEEP), 0);
  assert.equal(s.git('rev-parse', 'HEAD'), s.second, 'HEAD unchanged');
  assert.deepEqual(s.runState().batch.seq.map(x => x.commit), [s.first, s.second]);

  // Nothing delivered, nothing provisional.
  const n = scenario('pause-nothing', { provisional: false, extra: { pausedLimit: 'orphaned' } });
  assert.equal(await n.resume(), 2);
  assert.doesNotMatch(n.runState().diagnosis.cause, /les autres sont livrés/, n.runState().diagnosis.cause);
  assert.ok(n.runState().diagnosis.options.some(o => o.key === 'livrer sans eux'), 'without provisional commits the usual word stays');
});

test('every close that folds the batch says HEAD before, HEAD after and the commits removed', async () => {
  for (const word of ['abandonner', 'simplifier']) {
    const s = scenario(`close-${word}`);
    assert.equal(await s.answer(word), 0);
    assert.equal(s.git('rev-parse', 'HEAD'), s.base, `${word} folds as before`);
    assertFoldSaid(s.report(), s, word);
  }

  const d = scenario('close-delivered', { deliveredItem: true });
  assert.equal(await d.answer('abandonner'), 0);
  assertFoldSaid(d.report(), d, 'abandonner after a delivered item');

  const c = scenario('close-run');
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'close-run.mjs'), RUN, '--by', 'test'],
    { env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: c.T }, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assertFoldSaid(r.stdout, c, 'close-run console');
  assertFoldSaid(c.events().find(e => e.subtype === 'pipeline_summary').text, c, 'close-run event');

  // Failure: « tâche directe » whose relaunch cannot be recorded ends the run in error.
  const f = scenario('close-failure', { extra: { pausedLimit: 'structural', diagnosis: { options: [{ key: 'tâche directe', does: 'x', effect: { direct: true } }] } } });
  process.env.ORCH_BASCULE_RECORD = f.T; // a folder: the record cannot be written
  try { assert.equal(await f.resume({ pauseOption: 'tâche directe' }), 1); }
  finally { delete process.env.ORCH_BASCULE_RECORD; }
  assert.equal(f.git('rev-parse', 'HEAD'), f.base);
  assertFoldSaid(f.report(), f, 'failed run');
});
