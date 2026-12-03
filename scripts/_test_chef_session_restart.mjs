#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_session_restart.mjs — the chef's fresh session loses nothing
// ============================================================================
//
// User, 2026-12-03: « Oui » to « des sessions neuves au lieu de sessions interminables,
// pour toute la flotte et pour la session du chef » (nothing the chef owes may be lost:
// no open question, no promise).
//
// Protected here (item 3), with the real dispatch.mjs and a claude double, in a throwaway root:
//   - the MAIN chef (no slot, or slot 1 as the pool launches it) whose session is too big
//     or idle for more than an hour starts fresh (no --resume, old file archived) and
//     receives the restoration block: open questions, owed promises (a question that
//     left the log window with no proof of resolution included), queues, ETAT_COURANT.md
//     byte for byte, plus a SEPARATE section of the last exchanges;
//   - a secondary slot (chef-2) renewed the same way receives only the summary of its OWN
//     conversation, never the chef's global state;
//   - the thread's user_prompt text stays the original one; a small recent session is resumed.
//
//   node scripts/_test_chef_session_restart.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import '../public/turn-core.js';
import { checkDisappearances, RESTORE_MARK } from './chef-state.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-chef-restart-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
const CHEF_DIR = path.join(T, 'chef-dir');
const M_DIR = path.join(T, 'm-dir');
for (const d of [LOGS, path.join(LOGS, 'queue'), CHEF_DIR, M_DIR]) fs.mkdirSync(d, { recursive: true });
const config = { conductor: 'chef', defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: CHEF_DIR }, { name: 'chef-2', path: CHEF_DIR }, { name: 'M', path: M_DIR }] };
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify(config));
// Manual state file: CRLF, accents, no final newline — must reach the model unchanged.
const MANUAL = '# État courant\r\n- décision manuelle : garder l’export CSV é\r\n\r\nfin sans retour à la ligne';
fs.writeFileSync(path.join(CHEF_DIR, 'ETAT_COURANT.md'), MANUAL);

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
const jsonl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const readEvents = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return {}; } }); } catch { return []; } };
const INHERITED = ['ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_TURN_ID', 'ORCH_TURN_CALLBACK', 'ORCH_REQUEST_ID', 'ORCH_TEST_LABEL'];
const env = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.includes(k))), ANTHROPIC_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9',
  ORCH_NO_PENDING_RELEASE: '1', ORCH_CONTEXT_MAX_TOKENS: '', DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: STUB, STUB_ARGS: ARGS, ...extra });
function launch(target, args, text, extra = {}) {
  const r = spawnSync(process.execPath, [DISPATCH, target, ...args, text], { cwd: ROOT, encoding: 'utf8', timeout: 90_000, env: env(extra) });
  let got = { a: [], stdin: '' }; try { got = JSON.parse(fs.readFileSync(ARGS, 'utf8')); } catch {}
  fs.rmSync(ARGS, { force: true });
  const up = readEvents(path.join(LOGS, `${target}.jsonl`)).filter(e => e.type === 'user_prompt').pop();
  return { code: r.status, out: `${r.stdout}${r.stderr}`, up, resumed: got.a.includes('--resume') ? got.a[got.a.indexOf('--resume') + 1] : null,
    sent: `${got.a.join(' ')}\n${got.stdin}` };
}
const backups = (prefix) => fs.readdirSync(LOGS).filter(f => f.startsWith(prefix));
const clean = () => { for (const f of fs.readdirSync(LOGS)) if (f !== 'queue') fs.rmSync(path.join(LOGS, f), { force: true, recursive: true }); };

const SID = 'old-chef-sid';
const AGED = 'ANCIENNE-QUESTION-SORTIE-DE-FENETRE : quel hébergeur retenir pour le site ?';
const OPEN = 'QUESTION-OUVERTE-RECENTE : on publie la version vendredi ?';
const PROMISE = 'PROMESSE-MIGRATION-EN-COURS';
const EXCHANGE = 'ECHANGE-RECENT-DU-CHEF : refaire le menu';
const SLOT2 = 'CONVERSATION-PROPRE-AU-SLOT-2';

/** A chef log: an old question, > 256 KB of noise (the question leaves the read window), a last exchange. */
function chefState(usage, lastAt) {
  clean();
  fs.writeFileSync(path.join(LOGS, 'chef.session'), SID);
  const chefLog = path.join(LOGS, 'chef.jsonl');
  fs.writeFileSync(chefLog, jsonl([{ type: 'result', subtype: 'success', result: `Voilà.\nNEEDS_USER_INPUT: ${AGED}`, timestamp: ago(90_000) }]));
  checkDisappearances({ root: T, logsDir: LOGS, conductor: 'chef', config }); // the watch sees the question while it is in the window
  const noise = Array.from({ length: 700 }, (_, i) => ({ type: 'system', subtype: 'noise', n: i, text: 'x'.repeat(500) }));
  fs.appendFileSync(chefLog, jsonl([
    ...noise,
    { type: 'user_prompt', text: EXCHANGE, source: 'M', timestamp: ago(8000) },
    { type: 'system', subtype: 'init', session_id: SID },
    { type: 'assistant', session_id: SID, timestamp: lastAt, message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_read_input_tokens: usage } } },
    { type: 'result', subtype: 'success', session_id: SID, num_turns: 2, duration_api_ms: 50, result: `Fait.\nNEEDS_USER_INPUT: ${OPEN}`, timestamp: lastAt },
  ]));
  checkDisappearances({ root: T, logsDir: LOGS, conductor: 'chef', config }); // the log outgrew the window: the question aged out
  fs.writeFileSync(path.join(LOGS, 'M.jsonl'), jsonl([{ type: 'user_prompt', text: PROMISE, callback: 'chef', timestamp: ago(500) }]));
  fs.writeFileSync(path.join(LOGS, 'queue', 'M.json'), JSON.stringify([{ id: 'q1', prompt: 'tâche en file', callback: 'chef' }]));
}

const ALL_STATE = (sent) => [
  [sent.includes(RESTORE_MARK), 'le bloc de restauration est transmis'],
  [sent.includes(OPEN), 'la question ouverte récente est dans le bloc'],
  [sent.includes(AGED), 'la question sortie de la fenêtre du journal (sans preuve de résolution) est dans le bloc'],
  [sent.includes(PROMISE), 'la promesse due est dans le bloc'],
  [/M : 1 en file/.test(sent), 'les files sont dans le bloc'],
  [sent.includes(`## Fichier manuel ETAT_COURANT.md\n${MANUAL}\n[FIN DE LA RESTAURATION]`), 'ETAT_COURANT.md est transmis octet pour octet'],
  [/## Derniers échanges/.test(sent) && sent.indexOf(EXCHANGE, sent.indexOf('## Derniers échanges')) > 0, 'une section distincte porte les derniers échanges'],
];

for (const [label, extra, args] of [
  ['sans slot', {}, []],
  ['en slot 1 (comme le lance le pool)', { DISPATCH_SLOT: '1', DISPATCH_TICKET: 't-1' }, ['--pool-assign']],
]) {
  section(`Chef principal ${label} : session trop grosse`);
  chefState(170_000, ago(30));
  const x = launch('chef', args, 'Bonjour chef', extra);
  ok(x.code === 0 && x.resumed === null, `pas de --resume (${x.resumed})`, x.out.slice(-500));
  ok(backups('chef.session.bak-').length === 1 && fs.readFileSync(path.join(LOGS, backups('chef.session.bak-')[0]), 'utf8') === SID, 'l’ancienne session est archivée, jamais effacée');
  for (const [c, l] of ALL_STATE(x.sent)) ok(c, l, x.sent.slice(0, 700));
  ok(x.up?.text === 'Bonjour chef', 'le texte visible du message est inchangé', JSON.stringify(x.up?.text));
  ok(x.up?.context?.resume === false && x.up.context.cause === 'size' && x.up.restore?.size > 0, 'trace : motif, restauration', JSON.stringify(x.up));
}

section('Chef principal en slot 1 : session grosse et inactive depuis plus d’une heure');
{
  chefState(100_000, ago(7200));
  const x = launch('chef', ['--pool-assign'], 'Bonjour chef', { DISPATCH_SLOT: '1', DISPATCH_TICKET: 't-1' });
  ok(x.code === 0 && x.resumed === null && x.up?.context?.cause === 'idle', `repart à neuf, motif inactivité (${x.resumed})`, JSON.stringify(x.up?.context));
  for (const [c, l] of ALL_STATE(x.sent)) ok(c, l, x.sent.slice(0, 700));
}

section('Chef principal en slot 1 : session petite ou récente reprise');
{
  chefState(100_000, ago(60));
  let x = launch('chef', ['--pool-assign'], 'Bonjour chef', { DISPATCH_SLOT: '1', DISPATCH_TICKET: 't-1' });
  ok(x.resumed === SID && backups('chef.session.bak-').length === 0 && !x.sent.includes(RESTORE_MARK), 'grosse mais récente : reprise, pas de bloc', x.out.slice(-300));
  chefState(50_000, ago(7200));
  x = launch('chef', ['--pool-assign'], 'Bonjour chef', { DISPATCH_SLOT: '1', DISPATCH_TICKET: 't-1' });
  ok(x.resumed === SID && backups('chef.session.bak-').length === 0 && !x.sent.includes(RESTORE_MARK), 'petite mais inactive : reprise, pas de bloc', x.out.slice(-300));
}

section('Slot secondaire du chef (chef-2) renouvelé : seulement sa propre conversation');
{
  chefState(170_000, ago(30)); // the main chef has all its state around
  fs.writeFileSync(path.join(LOGS, 'chef-2.session'), 'sid-slot2');
  fs.writeFileSync(path.join(LOGS, 'chef-2.jsonl'), jsonl([
    { type: 'user_prompt', text: SLOT2, source: 'M', timestamp: ago(8000) },
    { type: 'system', subtype: 'init', session_id: 'sid-slot2' },
    { type: 'assistant', session_id: 'sid-slot2', timestamp: ago(30), message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_read_input_tokens: 170_000 } } },
    { type: 'result', subtype: 'success', session_id: 'sid-slot2', num_turns: 1, duration_api_ms: 5, result: 'Réponse du slot 2.', timestamp: ago(30) },
  ]));
  const x = launch('chef-2', ['--pool-assign'], 'Suite au slot 2', { DISPATCH_SLOT: '2', DISPATCH_TICKET: 't-2' });
  ok(x.code === 0 && x.resumed === null, `pas de --resume (${x.resumed})`, x.out.slice(-500));
  ok(backups('chef-2.session.bak-').length === 1, 'sa session est archivée');
  ok(/CONTEXTE RÉGÉNÉRÉ/.test(x.sent) && x.sent.includes(SLOT2), 'il reçoit le résumé de sa propre conversation', x.sent.slice(0, 500));
  ok(![RESTORE_MARK, OPEN, AGED, PROMISE, 'en file', 'décision manuelle', EXCHANGE].some(s => x.sent.includes(s)), 'aucun état global du chef (ni questions, ni promesses, ni files, ni ETAT_COURANT, ni échanges du chef)', x.sent.slice(0, 700));
}

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
