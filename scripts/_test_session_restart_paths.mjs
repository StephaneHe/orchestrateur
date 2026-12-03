#!/usr/bin/env node
// ============================================================================
// scripts/_test_session_restart_paths.mjs — a big, idle continuation starts a
// fresh session (musician reply and resumed pipeline step)
// ============================================================================
//
// User, 2026-12-03: « Oui » to « des sessions neuves au lieu de sessions
// interminables, pour toute la flotte et pour la session du chef » (measured: 19
// resumes of a cold cache (> 1 h) rewrote 1.18 M tokens).
//
// Protected here (item 2), with the real dispatch.mjs and a claude double:
//   - a real musician continuation (the answer to its question) and a pipeline
//     step resumed after a pause, both big (>= 80 000 tokens) and idle for more
//     than an hour, launch WITHOUT --resume;
//   - the old session file is archived (.bak-*), never deleted;
//   - the model receives a summary of the last exchanges worded for the REAL
//     cause (idle, not « too long »), and the pending question WHOLE (no cut);
//   - the visible text of the user message is unchanged;
//   - user_prompt.context says the cause, the size, the age and the effective
//     thresholds;
//   - the same session, small or recent, is resumed.
//
//   node scripts/_test_session_restart_paths.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { signStepToken } from './pipeline-engine.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-restart-'));
const PROJ = path.join(T, 'proj');
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });
fs.mkdirSync(PROJ, { recursive: true });
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({ conductor: 'chef', defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: PROJ }, { name: 'M', path: PROJ }] }));
const STUB = path.join(T, 'claude-stub.mjs');
const ARGS = path.join(T, 'args.json');
fs.writeFileSync(STUB, `
const a = process.argv.slice(2);
let stdin = ''; try { stdin = (await import('node:fs')).default.readFileSync(0, 'utf8'); } catch {}
(await import('node:fs')).default.writeFileSync(process.env.STUB_ARGS, JSON.stringify({ a, stdin }));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'sid-new', model: 'claude-opus-4-8' });
out({ type: 'assistant', message: { model: 'claude-opus-4-8', content: [{ type: 'text', text: 'fait' }], usage: { input_tokens: 10 } }, session_id: 'sid-new' });
out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 10, result: 'fait', session_id: 'sid-new' });
`);

const NOW = Date.now();
const ago = (s) => new Date(NOW - s * 1000).toISOString();
// A question longer than the 4 000-character cut of an exchange: only its tail proves it is whole.
const TAIL = 'FIN-DE-LA-QUESTION-COMPLETE';
const QUESTION = `${'Quel format d’export faut-il retenir ? '.repeat(150)}${TAIL}`;
const SID = 'old-sid';
const history = (usage, lastAt) => [
  { type: 'user_prompt', text: 'ANCIENNE-TACHE : refaire le menu', timestamp: ago(7300) },
  { type: 'system', subtype: 'init', session_id: SID },
  { type: 'assistant', session_id: SID, timestamp: lastAt, message: { content: [{ type: 'text', text: `Quel format ?\nNEEDS_USER_INPUT: ${QUESTION}` }], usage: { input_tokens: 2, cache_read_input_tokens: usage } } },
  { type: 'result', subtype: 'success', session_id: SID, num_turns: 2, duration_api_ms: 50, result: `Quel format ?\nNEEDS_USER_INPUT: ${QUESTION}` },
];
const jsonl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const readEvents = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };
const clean = () => { for (const f of fs.readdirSync(LOGS)) fs.rmSync(path.join(LOGS, f), { force: true, recursive: true }); };
const INHERITED = ['ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_TURN_ID', 'ORCH_TURN_CALLBACK', 'ORCH_REQUEST_ID', 'ORCH_TEST_LABEL'];
const env = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.includes(k))), ANTHROPIC_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9',
  ORCH_NO_PENDING_RELEASE: '1', ORCH_CONTEXT_MAX_TOKENS: '', DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: STUB, STUB_ARGS: ARGS, ...extra });
function launch(args, text, logFile, extra = {}) {
  const r = spawnSync(process.execPath, [DISPATCH, 'M', ...args, text], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: env(extra) });
  let got = { a: [], stdin: '' }; try { got = JSON.parse(fs.readFileSync(ARGS, 'utf8')); } catch {}
  fs.rmSync(ARGS, { force: true });
  const up = readEvents(logFile).filter(e => e.type === 'user_prompt').pop();
  return { code: r.status, out: `${r.stdout}${r.stderr}`, up, resumed: got.a.includes('--resume') ? got.a[got.a.indexOf('--resume') + 1] : null,
    sent: `${got.a.join(' ')}\n${got.stdin}` };
}

// --- A. a real musician continuation: the answer to its own question ----------
const MLOG = path.join(LOGS, 'M.jsonl'), MSESS = path.join(LOGS, 'M.session');
const musician = (usage, lastAt) => {
  clean();
  fs.writeFileSync(MSESS, SID);
  fs.writeFileSync(MLOG, jsonl(history(usage, lastAt)));
  return launch(['--source', 'chef'], 'Réponse : CSV', MLOG);
};
const backups = (dir, prefix) => fs.readdirSync(dir).filter(f => f.startsWith(prefix));

section('A. Réponse à une question : grosse et inactive depuis plus d’une heure');
{
  const x = musician(100_000, ago(7200));
  ok(x.code === 0 && x.resumed === null, `pas de --resume (${x.resumed})`, x.out.slice(-500));
  const bak = backups(LOGS, 'M.session.bak-');
  ok(bak.length === 1 && fs.readFileSync(path.join(LOGS, bak[0]), 'utf8') === SID, 'l’ancienne session est archivée, jamais effacée');
  ok(/CONTEXTE RÉGÉNÉRÉ/.test(x.sent) && x.sent.includes('ANCIENNE-TACHE'), 'le modèle reçoit le résumé des derniers échanges', x.sent.slice(0, 400));
  ok(/inactiv/i.test(x.sent) && !/trop longue/i.test(x.sent), 'le résumé est libellé selon le motif réel (inactivité, pas « trop longue »)', x.sent.slice(0, 600));
  ok(x.sent.includes(TAIL), 'la question en attente est transmise complète (sans coupe)');
  ok(x.up?.text === 'Réponse : CSV', 'le texte visible du message utilisateur est inchangé', JSON.stringify(x.up?.text).slice(0, 200));
  const c = x.up?.context || {};
  ok(c.resume === false && c.cause === 'idle', 'trace : motif (inactivité)', JSON.stringify(c));
  ok(c.contextTokens === 100_002, 'trace : taille observée', JSON.stringify(c));
  ok(Math.abs(c.idleSeconds - 7200) < 120, 'trace : âge', JSON.stringify(c));
  ok(c.thresholds?.maxIdleSeconds === 3600 && c.thresholds?.idleMinTokens === 80_000 && c.thresholds?.maxTokens === 150_000, 'trace : seuils effectifs', JSON.stringify(c));
  ok(x.up?.archivedSession && /^M\.session\.bak-/.test(x.up.archivedSession), 'trace : session archivée');
}

section('A. La même session, petite ou récente, est reprise');
{
  let x = musician(100_000, ago(60));
  ok(x.resumed === SID && x.up?.context?.resume === true && backups(LOGS, 'M.session.bak-').length === 0, 'grosse mais récente : reprise, rien d’archivé', JSON.stringify(x.up?.context));
  x = musician(50_000, ago(7200));
  ok(x.resumed === SID && x.up?.context?.resume === true && backups(LOGS, 'M.session.bak-').length === 0, 'petite mais inactive : reprise, rien d’archivé', JSON.stringify(x.up?.context));
}

// --- B. a pipeline step resumed after a pause ---------------------------------
const RUN = 'p-20261203T150000-abcd12';
const KEY = '05-vert';
const RUNDIR = path.join(LOGS, 'runs', RUN);
const STEPSESS = path.join(RUNDIR, 'code-i2.session');
const STEPLOG = path.join(RUNDIR, `${KEY}.jsonl`);
const step = (usage, lastAt) => {
  clean();
  fs.mkdirSync(RUNDIR, { recursive: true });
  fs.writeFileSync(STEPSESS, SID);
  // The previous step of the group left its log: that is where the session's last call is read.
  fs.writeFileSync(path.join(RUNDIR, '04-rouge.jsonl'), jsonl(history(usage, lastAt)));
  const token = signStepToken(T, { run: RUN, key: KEY, project: 'M', model: null, provider: null, second: null, exp: Date.now() + 3600_000 });
  return launch(['--pipeline-step', `${RUN}:${KEY}`, '--pipeline-session', 'code-i2', '--no-queue-if-busy'], 'Étape vert : fais passer le test', STEPLOG, { ORCH_STEP_TOKEN: token });
};

section('B. Étape reprise après pause : grosse et inactive depuis plus d’une heure');
{
  const x = step(100_000, ago(7200));
  ok(x.code === 0 && x.resumed === null, `pas de --resume (${x.resumed})`, x.out.slice(-600));
  const bak = backups(RUNDIR, 'code-i2.session.bak-');
  ok(bak.length === 1 && fs.readFileSync(path.join(RUNDIR, bak[0]), 'utf8') === SID, 'l’ancienne session d’étape est archivée, jamais effacée');
  ok(/CONTEXTE RÉGÉNÉRÉ/.test(x.sent) && x.sent.includes('ANCIENNE-TACHE'), 'le modèle reçoit le résumé des derniers échanges', x.sent.slice(0, 400));
  ok(/inactiv/i.test(x.sent) && !/trop longue/i.test(x.sent), 'résumé libellé selon le motif réel (inactivité)', x.sent.slice(0, 600));
  ok(x.sent.includes(TAIL), 'la question en attente est transmise complète (sans coupe)');
  ok(x.up?.text && !/CONTEXTE RÉGÉNÉRÉ/.test(x.up.text), 'le texte visible du message n’a pas le résumé');
  const c = x.up?.context || {};
  ok(c.resume === false && c.cause === 'idle' && c.contextTokens === 100_002 && Math.abs(c.idleSeconds - 7200) < 120
    && c.thresholds?.maxIdleSeconds === 3600 && c.thresholds?.idleMinTokens === 80_000 && c.thresholds?.maxTokens === 150_000,
  'trace : motif, taille, âge, seuils effectifs', JSON.stringify(c));
}

section('B. La même session d’étape, petite ou récente, est reprise');
{
  let x = step(100_000, ago(60));
  ok(x.resumed === SID && backups(RUNDIR, 'code-i2.session.bak-').length === 0, 'grosse mais récente : reprise', x.out.slice(-400));
  x = step(50_000, ago(7200));
  ok(x.resumed === SID && backups(RUNDIR, 'code-i2.session.bak-').length === 0, 'petite mais inactive : reprise', x.out.slice(-400));
}

try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* ignore */ }
console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
