#!/usr/bin/env node
// ============================================================================
// scripts/_test_run_head_guard.mjs — a paused run never moves the branch back
// over commits it did not make (0.185.3)
// ============================================================================
//
// Incident (2026-11-18, fix accepted « oui » 2026-11-19): a Development run
// was paused (« reprendre les items / livrer sans eux »); meanwhile a turn
// outside the pipeline made 4 commits on the same copy (one of them deployed);
// the answer « livrer sans eux » then closed the run with a soft reset to the
// run's last delivered commit: the 4 commits left the branch, and their files
// were listed as the run's own « modifications non enregistrées ».
//
// Protected:
//   - run-head-guard.mjs: headMoved (recorded pause HEAD, or the run's own
//     commits for a run paused by an older engine), safeSoftReset (ancestor
//     of HEAD only), foldTo refuses a non-ancestor;
//   - the scenario replayed on the real engine (answerPausedRun, grouped
//     Review batch): pause → foreign commits → « livrer sans eux » ⇒ the
//     branch keeps every commit, nothing is claimed; without foreign commits
//     the batch is still unfolded as before;
//   - real dispatch.mjs: a pause records `pausedHead`; after foreign commits,
//     « continuer » is refused (65) with nothing moved, the run stays paused;
//     « abandonner » closes it without touching git; close-run.mjs too.
//   - 0.185.4 (false positive, run p-20261119T082115-fc470c): the commit the
//     orchestrator makes itself at the end of the pausing turn (docs/TESTS.md
//     refresh) is accepted on resume (real dispatch, ORCH_TEST_LIST=1);
//     recognition by trailer/legacy line + one parent + only its own files,
//     never by the message alone; a foreign commit still refuses; a folded
//     batch with an automatic commit on top leaves the list unclaimed.
//
//   - chef's task 2026-11-27 (paused run on the main copy, another lane
//     delivered on dev): the resume follows the branch when no file overlaps
//     (rebaseOnResume, pipeline_head_rebased) and delivers on top, the other
//     lane's commit kept below and never claimed; a file in common — even one a
//     foreign `git add` swallowed — still refuses, naming it.
//
// Real engine, real dispatch.mjs, fake claude, throwaway root (never 7777).
//
//   node scripts/_test_run_head_guard.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { headMoved, safeSoftReset, ownedCommits, movedText, autoCommitKind, acceptedAutoCommits, rebaseOnResume, undeliveredStepFiles } from './run-head-guard.mjs';
import { foldTo } from './item-delivery.mjs';
import { answerPausedRun } from './pipeline-engine.mjs';
import { FAST_TEST_COMMAND } from '../tests/fixture-speed.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE = path.join(ROOT, 'tests', 'fake_claude', 'fake_claude.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-head-guard-'));

const repo = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...a], { cwd: dir, encoding: 'utf8' });
  g('init', '-q');
  const commit = (file, text, msg) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); g('add', '-A'); g('commit', '-q', '-m', msg); return g('rev-parse', 'HEAD').stdout.trim(); };
  const head = () => g('rev-parse', 'HEAD').stdout.trim();
  const status = () => g('status', '--porcelain').stdout.split('\n').filter(Boolean);
  const reflog = () => g('reflog', '--format=%gs').stdout;
  return { g, commit, head, status, reflog };
};

// ---------------------------------------------------------------------------
section('1. Garde : HEAD attendu, reset vers un ancêtre seulement');
{
  const r = repo(path.join(TMP, 'g1'));
  const B = r.commit('a.txt', 'a\n', 'base');
  const D = r.commit('b.txt', 'b\n', 'item 1 delivered');
  ok(headMoved(path.join(TMP, 'g1'), { pausedHead: D }) === null, 'HEAD = commit laissé à la pause : rien n’a bougé');
  const F = r.commit('c.txt', 'c\n', 'feat: foreign work');
  const mv = headMoved(path.join(TMP, 'g1'), { pausedHead: D });
  ok(mv && mv.commits.length === 1 && mv.commits[0].sha === F && !mv.diverged, 'un commit d’un autre tour par-dessus : signalé', JSON.stringify(mv));
  ok(/ne sont pas de cette exécution/.test(movedText(mv)) && /foreign work/.test(movedText(mv)), 'message : les commits étrangers sont nommés');
  const legacy = { base: B, lastDelivered: D, delivered: [{ group: 1, commit: D }] };
  ok(ownedCommits(legacy).includes(D), 'exécution d’un ancien moteur : ses commits connus');
  const mvl = headMoved(path.join(TMP, 'g1'), legacy);
  ok(mvl && mvl.commits.length === 1 && mvl.commits[0].sha === F, 'sans pausedHead : le commit étranger seul (pas ceux de l’exécution)', JSON.stringify(mvl));
  r.g('checkout', '-q', '-b', 'other', B);
  const O = r.commit('d.txt', 'd\n', 'other line');
  ok(safeSoftReset(path.join(TMP, 'g1'), F) === false && r.head() === O, 'reset vers un commit qui n’est pas un ancêtre de HEAD : refusé');
  ok(foldTo(path.join(TMP, 'g1'), D) === false && r.head() === O, 'foldTo aussi');
  ok(safeSoftReset(path.join(TMP, 'g1'), B) === true && r.head() === B, 'vers un ancêtre : permis (comportement d’avant)');
}

// ---------------------------------------------------------------------------
// Scenario on the real engine: grouped Review batch, pause, foreign commits.
// ---------------------------------------------------------------------------
const RUN = 'p-20261118T185329-c62965';
function scenario(name, { foreign, legacy = false }) {
  const T = path.join(TMP, name), P = path.join(T, 'proj'), LOGS = path.join(T, 'logs');
  fs.mkdirSync(path.join(LOGS, 'runs', RUN), { recursive: true });
  const r = repo(P);
  const B = r.commit('src/a.mjs', 'export const a = 1;\n', 'init');
  const D = r.commit('src/item1.mjs', 'export const i1 = 1;\n', 'release: v1.50.2');
  const P1 = r.commit('src/item2.mjs', 'export const i2 = 2;\n', 'wip(item 2): provisional batch commit');
  const F = foreign ? [
    r.commit('src/hors.mjs', 'export const h = 1;\n', 'feat: hors pipeline 1'),
    r.commit('package.json', '{"version":"1.51.0"}\n', 'release: v1.51.0'),
  ] : [];
  const state = { run: RUN, project: 'vu', pipeline: 'dev', mode: 'complet', status: 'paused', base: B, itemDelivery: true,
    lastDelivered: D, delivered: [{ group: 1, commit: D }], releases: [{ commit: D, version: '1.50.2' }],
    batch: { seq: [{ group: 2, commit: P1 }] }, aside: [{ group: 3, patch: 'logs/runs/x/aside-item-3.patch', files: ['src/item3.mjs'] }],
    pausedLimit: 'items_blocked', question: 'vu : reprendre les items / livrer sans eux',
    ...(legacy ? {} : { pausedHead: P1 }) };
  fs.writeFileSync(path.join(LOGS, 'runs', RUN, 'run.json'), JSON.stringify(state, null, 2));
  return { T, P, LOGS, r, B, D, P1, F };
}
const lastText = (LOGS) => {
  const evs = fs.readFileSync(path.join(LOGS, 'vu.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { evs, text: evs.filter(e => e.type === 'result').pop()?.result || '' };
};

section('2. Scénario de l’incident : pause → commits d’un autre tour → « livrer sans eux »');
{
  const s = scenario('s2', { foreign: true });
  const code = await answerPausedRun({ logsDir: s.LOGS, project: { path: s.P }, projectName: 'vu', run: RUN, answer: 'livrer sans eux', promptForLog: 'livrer sans eux' });
  const st = JSON.parse(fs.readFileSync(path.join(s.LOGS, 'runs', RUN, 'run.json'), 'utf8'));
  ok(code === 0 && st.status === 'abandoned', `exécution close (${code}, ${st.status})`);
  ok(s.r.head() === s.F.at(-1), 'la branche garde les commits de l’autre tour (HEAD inchangé)', `${s.r.head()} vs ${s.F.at(-1)}`);
  ok(!/reset: moving/.test(s.r.reflog()), 'aucun reset dans le reflog', s.r.reflog());
  ok(s.r.status().length === 0, 'aucun fichier ne devient « modifié » ou « non suivi »', s.r.status().join(' | '));
  const { evs, text } = lastText(s.LOGS);
  ok(!/Les modifications déjà faites restent dans le projet/.test(text), 'les fichiers de ces commits ne sont pas revendiqués par l’exécution', text);
  ok(/ne sont pas de cette exécution/.test(text) && /rien déplacé ni annulé dans git/.test(text), 'le message dit pourquoi git n’est pas touché', text);
  ok(evs.some(e => e.subtype === 'pipeline_head_moved' && e.commits?.length === 2), 'événement pipeline_head_moved (2 commits)');
  ok(st.batch.seq.length === 1 && !st.batch.folded, 'le lot provisoire n’est pas replié');
}

section('3. Même scénario, exécution en pause d’un ancien moteur (sans pausedHead)');
{
  const s = scenario('s3', { foreign: true, legacy: true });
  await answerPausedRun({ logsDir: s.LOGS, project: { path: s.P }, projectName: 'vu', run: RUN, answer: 'livrer sans eux', promptForLog: 'livrer sans eux' });
  ok(s.r.head() === s.F.at(-1) && s.r.status().length === 0, 'branche intacte, rien de revendiqué');
}

// A keeping answer (« livrer sans eux », KEEPING_KEYS, commit 72799f9) never folds:
// the fold is exercised with « abandonner », and 4b checks the keeping answer.
section('4. Sans autre tour : la clôture replie le lot comme avant');
{
  const s = scenario('s4', { foreign: false });
  await answerPausedRun({ logsDir: s.LOGS, project: { path: s.P }, projectName: 'vu', run: RUN, answer: 'abandonner', promptForLog: 'abandonner' });
  ok(s.r.head() === s.D, 'retour au dernier commit livré (son propre commit provisoire seulement)');
  ok(s.r.status().some(l => l.includes('src/item2.mjs')), 'le travail non relu redevient une modification non commitée', s.r.status().join(' | '));
  ok(/Les modifications déjà faites restent dans le projet/.test(lastText(s.LOGS).text), 'listé comme travail de l’exécution');
}

section('4b. « livrer sans eux » garde les commits provisoires (jamais replié)');
{
  const s = scenario('s4b', { foreign: false });
  await answerPausedRun({ logsDir: s.LOGS, project: { path: s.P }, projectName: 'vu', run: RUN, answer: 'livrer sans eux', promptForLog: 'livrer sans eux' });
  ok(s.r.head() === s.P1 && s.r.status().length === 0, 'HEAD reste sur le commit provisoire, rien ne redevient modifié', s.r.status().join(' | '));
}

section('5. close-run.mjs : même garde');
{
  const s = scenario('s5', { foreign: true });
  fs.writeFileSync(path.join(s.T, 'config.json'), JSON.stringify({ projects: [{ name: 'vu', path: s.P }] }));
  const c = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'close-run.mjs'), RUN, '--by', 'test'], { env: { ...process.env, DISPATCH_ROOT_FOR_TESTS: s.T }, encoding: 'utf8' });
  ok(c.status === 0, `close-run : close (${c.status})`, c.stderr);
  ok(s.r.head() === s.F.at(-1) && s.r.status().length === 0, 'branche intacte');
}

// ---------------------------------------------------------------------------
section('6. Vrai dispatch : pause enregistrée, reprise refusée, abandon sans toucher git');
const srv = http.createServer((req, res) => { req.resume(); req.on('end', () => res.end('{}')); });
await new Promise(r => srv.listen(0, '127.0.0.1', r));
{
  const T = path.join(TMP, 'd'), P = path.join(T, 'proj'), LOGS = path.join(T, 'logs');
  for (const d of [LOGS, P, path.join(T, 'chef')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-haiku-5-5', allowedTools: 'Read,Edit,Write,Bash', provider: 'claude' },
    projects: [{ name: 'chef', path: path.join(T, 'chef') }, { name: 'P', path: P }],
  }));
  fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
    version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' }, ...Object.fromEntries(['comprendre', 'concevoir', 'liste-tests', 'rouge', 'vert', 'refactor', 'revue', 'livrer'].map(s => [`dev.${s}`, { provider: 'anthropic', model: 'claude-sonnet-5-5' }])) },
    history: [], enforcement: { projects: ['P'], pipelines: ['discussion', 'dev'] },
  }));
  const r = repo(P);
  fs.writeFileSync(path.join(P, 'package.json'), JSON.stringify({ name: 'p', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n');
  for (const d of ['test', 'src', 'docs', '.orchestrateur']) fs.mkdirSync(path.join(P, d));
  fs.writeFileSync(path.join(P, 'test', 'base.test.mjs'), "import { test } from 'node:test';\ntest('base', () => {});\n");
  fs.writeFileSync(path.join(P, 'test', 'pipe.test.mjs'), "import { test } from 'node:test';\ntest('pipe', () => {});\n");
  fs.writeFileSync(path.join(P, 'src', 'pipe.mjs'), 'export const id = (x) => x;\n');
  fs.writeFileSync(path.join(P, 'CHANGELOG.md'), '# Changelog\n\n## [1.0.0] - 2026-10-01\n- début\n');
  fs.writeFileSync(path.join(P, 'docs', 'USER_REQUIREMENTS.md'), '| date | demande | test | version |\n|---|---|---|---|\n');
  fs.writeFileSync(path.join(P, '.orchestrateur', 'pipeline.json'), JSON.stringify({ testCommand: FAST_TEST_COMMAND, testGlobs: ['test/**'], versionFiles: ['package.json'], changelog: 'CHANGELOG.md', requirements: 'docs/USER_REQUIREMENTS.md' }));
  r.g('add', '-A'); r.g('commit', '-q', '-m', 'init');

  const env = { ...process.env, DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: FAKE, FAKE_CLAUDE_PIPELINE: '1', FAKE_CLAUDE_ECHO_MODEL: '1', FAKE_CLAUDE_LATENCY_MS: '5', FAKE_CLAUDE_TOOL_USES: '0',
    ORCH_PERM_DISABLE: '1', ORCH_PORT: String(srv.address().port), ORCH_PIPE_PROGRESS_MS: '200', ORCH_NO_PENDING_RELEASE: '1' };
  for (const k of Object.keys(env)) if (/^(ANTHROPIC|OPENAI|OPENROUTER|NVIDIA)_API_KEY$|^ORCH_(TURN_PROJECT|TURN_STEP|STEP_TOKEN|OBS_ID|TEST_LABEL|REQUEST_ID)$|^DISPATCH_SLOT$|^FAKE_PIPE_|^ORCH_PIPE_(ITEMS|REVIEW_ROUNDS|GREEN_ATTEMPTS|CRITERIA_ATTEMPTS)$/.test(k)) delete env[k];
  const dispatch = (args, extra = {}) => new Promise(resolve => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'dispatch.mjs'), 'P', ...args], { env: { ...env, ...extra }, windowsHide: true });
    let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; });
    const t = setTimeout(() => c.kill(), 240_000);
    c.on('exit', code => { clearTimeout(t); resolve({ code, out }); });
  });
  const logOf = () => fs.readFileSync(path.join(LOGS, 'P.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const runState = (run) => JSON.parse(fs.readFileSync(path.join(LOGS, 'runs', run, 'run.json'), 'utf8'));

  let res = await dispatch(['Ajoute le tri des vidéos', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], { FAKE_PIPE_BAD: 'livrer:99', ORCH_PIPE_CRITERIA_ATTEMPTS: '1' });
  const run = logOf().find(e => e.type === 'user_prompt' && e.pipeline)?.pipeline.run;
  const s0 = run && runState(run);
  ok(res.code === 2 && s0?.status === 'paused', `en pause (code ${res.code})`, res.out.slice(-900));
  ok(s0?.pausedHead === r.head(), 'la pause enregistre le HEAD qu’elle laisse (pausedHead)', `${s0?.pausedHead} vs ${r.head()}`);

  // Another turn, outside the pipeline, commits on the same copy — over a file
  // the run is changing (a real conflict: since 2026-11-27 a resume follows the
  // branch only when nothing overlaps). `git add` swallows the run's uncommitted
  // change too: the run's own step record still says the file is its own.
  fs.writeFileSync(path.join(P, 'src', 'hors.mjs'), 'export const h = 1;\n');
  fs.appendFileSync(path.join(P, 'src', 'pipe.mjs'), '// hors pipeline\n');
  r.g('add', '--', 'src/hors.mjs', 'src/pipe.mjs'); r.g('commit', '-q', '-m', 'feat: hors pipeline');
  const F1 = r.head();
  const before = r.head();
  const reflogBefore = r.reflog();

  res = await dispatch(['--pipeline-resume', run, 'continuer']);
  ok(res.code === 65, `« continuer » refusé (code ${res.code})`, res.out.slice(-900));
  ok(r.head() === before && before === F1, 'rien n’est déplacé dans git');
  ok(runState(run).status === 'paused', 'l’exécution reste en pause');
  const refusal = logOf().filter(e => e.type === 'result').pop()?.result || '';
  ok(/ne sont pas de cette exécution/.test(refusal) && /reprise refusée/.test(refusal), 'le refus dit pourquoi', refusal);
  ok(/src\/pipe\.mjs/.test(refusal) && !/src\/hors\.mjs/.test(refusal), 'le refus nomme le fichier en commun (celui de l’exécution), pas l’autre', refusal);

  res = await dispatch(['--pipeline-resume', run, 'abandonner']);
  const s2 = runState(run);
  ok(s2.status === 'abandoned', `« abandonner » clôt l’exécution (${s2.status}, code ${res.code})`, res.out.slice(-600));
  ok(r.head() === F1 && r.reflog() === reflogBefore, 'la branche garde le commit de l’autre tour, aucun reset', r.reflog());

  // ── 0.185.4 (DeskZen, p-20261119T082115-fc470c): the dispatch turn that paused
  // refreshes docs/TESTS.md and commits it AFTER the pause: resume accepted.
  const extra = { ORCH_TEST_LIST: '1', ORCH_TEST_LIST_CHECK_MS: '60000' };
  r.g('reset', '-q', '--hard'); r.g('clean', '-fdq'); // what the abandoned run left uncommitted
  // Full mode: items are delivered (commits), then Livrer fails ⇒ pause; the
  // turn moved HEAD, so its end refreshes and commits docs/TESTS.md.
  res = await dispatch(['Ajoute le filtre des vidéos', '--pipeline', 'dev', '--mode', 'complet', '--kind', 'simple'], { ...extra, FAKE_PIPE_ITEMS: '1', FAKE_PIPE_BAD: 'livrer:99', ORCH_PIPE_CRITERIA_ATTEMPTS: '1' });
  const run2 = logOf().filter(e => e.type === 'user_prompt' && e.pipeline).pop()?.pipeline.run;
  const p2 = run2 && runState(run2);
  const top = r.g('log', '-1', '--format=%s%n%b').stdout;
  ok(res.code === 2 && p2?.status === 'paused' && run2 !== run, `2ᵉ exécution en pause (code ${res.code})`, res.out.slice(-900));
  ok(/refresh the list of non-regression tests/.test(top) && /Orchestrator-Auto: test-list/.test(top) && p2.pausedHead !== r.head(),
    'le tour a commité la liste des tests APRÈS la pause (avec la marque Orchestrator-Auto)', top);
  const A = r.head();
  res = await dispatch(['--pipeline-resume', run2, 'continuer'], extra);
  const resumed = logOf().filter(e => e.subtype === 'pipeline_head_moved' || e.subtype === 'pipeline_head_auto_commits').pop();
  ok(res.code !== 65 && !/ne sont pas de cette exécution/.test(logOf().filter(e => e.type === 'result').pop()?.result || ''), `« continuer » accepté (code ${res.code})`, res.out.slice(-900));
  ok(resumed?.subtype === 'pipeline_head_auto_commits' && resumed.commits?.[0]?.sha === A && resumed.commits[0].kind === 'test-list', 'le commit automatique est nommé, accepté (pipeline_head_auto_commits)', JSON.stringify(resumed));
  // Livrer folds back to the last delivered item before its release commit: the
  // generated list is then part of the release (never lost, never left modified).
  const st2 = runState(run2);
  ok(st2.status === 'done' && r.g('cat-file', '-e', 'HEAD:docs/TESTS.md').status === 0 && !r.status().some(l => l.includes('docs/TESTS.md')),
    `l’exécution se termine, la liste des tests reste commitée (${st2.status})`, r.status().join(' | '));

  // ── Chef's task 2026-11-27: another lane delivers on the copy during the pause,
  // on files the run never touched ⇒ the resume follows the branch and delivers on top.
  section('6b. Autre couloir livré pendant la pause, sans fichier en commun : la reprise se recale');
  r.g('reset', '-q', '--hard'); r.g('clean', '-fdq');
  // The 1st run's code went into the foreign commit above: back to the start, so this run's test fails first.
  r.commit('src/pipe.mjs', 'export const id = (x) => x;\n', 'chore: retour au départ');
  r.commit('test/pipe.test.mjs', "import { test } from 'node:test';\ntest('pipe', () => {});\n", 'chore: retour au départ (test)');
  res = await dispatch(['Ajoute le tri inverse', '--pipeline', 'dev', '--mode', 'leger', '--kind', 'simple'], { FAKE_PIPE_BAD: 'livrer:99', ORCH_PIPE_CRITERIA_ATTEMPTS: '1' });
  const run3 = logOf().filter(e => e.type === 'user_prompt' && e.pipeline).pop()?.pipeline.run;
  ok(res.code === 2 && run3 !== run2 && runState(run3).status === 'paused', `3ᵉ exécution en pause (code ${res.code})`, res.out.slice(-900));
  fs.mkdirSync(path.join(P, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(P, 'lib', 'couloir.mjs'), 'export const c = 1;\n');
  r.g('add', '--', 'lib/couloir.mjs'); r.g('commit', '-q', '-m', 'feat: livré par un autre couloir');
  const L1 = r.head();
  res = await dispatch(['--pipeline-resume', run3, 'continuer']);
  const st3 = runState(run3);
  const rebased = logOf().filter(e => e.subtype === 'pipeline_head_rebased').pop();
  ok(res.code === 0 && st3.status === 'done', `« continuer » accepté, l’exécution livre (code ${res.code}, ${st3.status})`, `${res.out.slice(-600)}
${JSON.stringify(st3.lastPause || st3.question || '').slice(0, 900)}`);
  ok(rebased?.onto === L1 && rebased.commits?.[0] === L1 && st3.rebasedOnto?.[0]?.onto === L1, 'le recalage est tracé (pipeline_head_rebased, rebasedOnto)', JSON.stringify(rebased));
  ok(r.g('merge-base', '--is-ancestor', L1, 'HEAD').status === 0 && r.head() !== L1, 'le commit de l’autre couloir reste sous la livraison (jamais replié ni réécrit)');
  const delivered = r.g('diff', '--name-only', `${L1}..HEAD`).stdout;
  ok(!/lib\/couloir\.mjs/.test(delivered) && /src\/pipe\.mjs/.test(delivered), 'la livraison ne revendique pas les fichiers de l’autre couloir', delivered);
}
srv.close();

// ---------------------------------------------------------------------------
section('7. Commit automatique reconnu de façon fiable (pas seulement par son message)');
{
  const d = path.join(TMP, 'g7'), r = repo(d);
  r.commit('src/a.mjs', 'a\n', 'base');
  const D = r.commit('src/b.mjs', 'b\n', 'item delivered');
  const autoMsg = 'docs(tests): refresh the list of non-regression tests\n\nGenerated by the orchestrator (scripts/test-catalog.mjs).\n\nOrchestrator-Auto: test-list';
  const A = r.commit('docs/TESTS.md', '# Tests\n', autoMsg);
  ok(autoCommitKind(d, A) === 'test-list', 'marque + seul docs/TESTS.md : commit automatique');
  ok(headMoved(d, { pausedHead: D }) === null, 'pause → rafraîchissement automatique : la reprise est permise');
  ok(acceptedAutoCommits(d, { pausedHead: D }).map(c => c.sha).join() === A, 'acceptedAutoCommits le nomme');
  const L = r.commit('docs/TESTS.md', '# Tests v2\n', 'docs(tests): refresh the list of non-regression tests\n\nGenerated by the orchestrator (scripts/test-catalog.mjs).');
  ok(autoCommitKind(d, L) === 'test-list', 'ancien format (sans marque, ligne fixe du générateur) : reconnu');
  // Same message, but it also changes code: foreign.
  fs.writeFileSync(path.join(d, 'docs', 'TESTS.md'), '# Tests v3\n'); fs.writeFileSync(path.join(d, 'src', 'evil.mjs'), 'x\n');
  r.g('add', '-A'); r.g('commit', '-q', '-m', autoMsg);
  const X = r.head();
  ok(autoCommitKind(d, X) === null, 'même message mais touche du code : PAS automatique');
  const mv = headMoved(d, { pausedHead: D });
  ok(mv && mv.commits.length === 1 && mv.commits[0].sha === X && mv.auto.length === 2, 'reprise refusée : le commit étranger seul est nommé', JSON.stringify(mv));
  ok(/automatique/.test(movedText(mv)), 'le message signale aussi les commits automatiques acceptés');
  const subj = r.commit('src/c.mjs', 'c\n', 'docs(tests): refresh the list of non-regression tests');
  ok(autoCommitKind(d, subj) === null, 'sujet seul, sans marque ni fichier attendu : PAS automatique');
}

section('7b. rebaseOnResume : se recaler seulement sans conflit réel');
{
  const r = repo(path.join(TMP, 'rb'));
  const d = path.join(TMP, 'rb');
  const B = r.commit('a.txt', 'a\n', 'init');
  const F = r.commit('b.txt', 'b\n', 'feat: autre couloir');
  const mv = headMoved(d, { pausedHead: B });
  const st = { base: B, pausedHead: B, steps: [{ id: 'vert', changed: ['c.txt'] }] };
  const okRb = rebaseOnResume(d, st, mv, { pending: ['c.txt'], now: 'T' });
  ok(okRb.ok && okRb.onto === F && okRb.patch.base === F && okRb.patch.pausedHead === null && okRb.patch.rebasedOnto[0].from === B, 'aucun fichier en commun : base et pause recalées sur la branche', JSON.stringify(okRb));
  ok(st.base === B && !st.rebasedOnto, 'l’état reçu n’est pas modifié (copie)');
  const clash = rebaseOnResume(d, st, mv, { pending: undeliveredStepFiles({ steps: [{ changed: ['b.txt'] }] }) });
  ok(!clash.ok && clash.files.join() === 'b.txt', 'fichier en commun (même avalé par le commit étranger) : refusé, nommé', JSON.stringify(clash));
  ok(rebaseOnResume(d, st, mv, { pending: ['b.txt'], generated: ['b.txt'] }).ok, 'un fichier régénéré (liste des tests) ne compte pas');
  ok(!rebaseOnResume(d, { base: B, lastDelivered: B, pausedHead: B, checkpoints: 2 }, mv).ok, 'commits provisoires non livrés sous la branche : refusé (le repli les emporterait)');
  ok(!rebaseOnResume(d, { base: B }, headMoved(d, { base: B })).ok, 'exécution d’un ancien moteur (sans pausedHead) : refusé comme avant');
  ok(!rebaseOnResume(d, st, { ...mv, diverged: true }).ok, 'historique divergent : refusé');
  const del = undeliveredStepFiles({ delivered: [{ group: 1 }], aside: [{ group: 2, item: { n: 2 } }], steps: [{ item: 1, changed: ['x'] }, { item: 2, changed: ['y'] }, { item: 3, changed: ['z'] }, { changed: ['w'] }] });
  ok(del.sort().join() === 'w,z', 'fichiers des étapes non livrées : ni items livrés, ni items mis de côté', del.join());
}

section('8. Clôture d’un lot replié avec un commit automatique par-dessus');
{
  const s = scenario('s8', { foreign: false });
  fs.mkdirSync(path.join(s.P, 'docs'), { recursive: true });
  s.r.commit('docs/TESTS.md', '# Tests (auto)\n', 'docs(tests): refresh the list of non-regression tests\n\nOrchestrator-Auto: test-list');
  await answerPausedRun({ logsDir: s.LOGS, project: { path: s.P }, projectName: 'vu', run: RUN, answer: 'abandonner', promptForLog: 'abandonner' });
  ok(s.r.head() === s.D, 'le lot est replié comme avant (le commit automatique n’empêche rien)');
  ok(!s.r.status().some(l => l.includes('docs/TESTS.md')) && s.r.status().some(l => l.includes('src/item2.mjs')), 'la liste régénérée n’est pas revendiquée par l’exécution', s.r.status().join(' | '));
}

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
console.log(`\n${fail ? '✗' : '✓'} ${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
