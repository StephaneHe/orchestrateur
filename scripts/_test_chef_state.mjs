#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_state.mjs — restoration block of the main chef's fresh session
// ============================================================================
//
// Protects the user request of 2026-12-03: « Ce qui m'intéresse c'est de ne rien perdre
// quand on compresse » — the chef's automatic « current state » (open questions, pending
// promises, executions and queues per project) plus the manual ETAT_COURANT.md, handed
// to the model at the first turn of a fresh session.
// On the real scripts/dispatch.mjs with a claude stand-in, in a throwaway root:
//   1. --new-session, or no session sidecar: the prompt received by the model STARTS with
//      the restoration block (automatic state, then the manual file byte for byte);
//   2. the `user_prompt` shown in the thread has no block and carries an injection trace
//      (reason, size);
//   3. a resumed ordinary turn, a musician turn and a chef-N slot turn receive no block.
//
//   node scripts/_test_chef_state.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');

let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-state-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });

const D = path.join(T, 'disp');
const CHEF_DIR = path.join(D, 'chef-dir');
const M_DIR = path.join(D, 'm-dir');
const LOGS = path.join(D, 'logs');
for (const d of [LOGS, CHEF_DIR, M_DIR]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(D, 'config.json'), JSON.stringify({
  conductor: 'chef',
  defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: CHEF_DIR }, { name: 'M', path: M_DIR }],
}));

// The manual file: CRLF, accents, trailing spaces, no final newline — must come back as is.
const MANUAL = '# État courant\r\n\r\n## Questions ouvertes\r\n- Décision à prendre : ça  \r\n\r\n## Décisions\r\n- « garder le blanc » ·  ';
fs.writeFileSync(path.join(CHEF_DIR, 'ETAT_COURANT.md'), MANUAL);

const ARGS_OUT = path.join(D, 'args.json');
const STUB = path.join(D, 'claude-stub.mjs');
fs.writeFileSync(STUB, `
import fs from 'node:fs';
const a = process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(ARGS_OUT)}, JSON.stringify(a));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
out({ type: 'system', subtype: 'init', session_id: 'sid-new', model: a[a.indexOf('--model') + 1] });
setTimeout(() => {
  out({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: 'ok' }] }, session_id: 'sid-new' });
  if (process.env.STUB_FAIL) { out({ type: 'result', subtype: 'error', is_error: true, num_turns: 1, duration_api_ms: 10, result: 'boom', session_id: 'sid-new' }); process.exit(1); }
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 10, result: 'ok', session_id: 'sid-new' });
}, 300);
`);

const now = () => new Date().toISOString();
const jl = (...evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const QUESTION = 'Quel nom pour le module ?\nOption A : alpha\nOption B : bêta';

function seed() {
  for (const f of fs.readdirSync(LOGS)) fs.rmSync(path.join(LOGS, f), { recursive: true, force: true });
  // The chef asked the user a (multi-line) question and nobody answered.
  fs.writeFileSync(path.join(LOGS, 'chef.jsonl'), jl(
    { type: 'user_prompt', text: 'bonjour', timestamp: now() },
    { type: 'result', subtype: 'success', is_error: false, result: `Voilà.\nNEEDS_USER_INPUT: ${QUESTION}`, session_id: 'sid-old', timestamp: now() }));
  // The chef is waiting for musician M (callback to the chef, turn still open).
  fs.writeFileSync(path.join(LOGS, 'M.jsonl'), jl(
    { type: 'user_prompt', text: 'migre la base de données', callback: 'chef', source: 'chef', timestamp: now() },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'je commence' }] }, timestamp: now() }));
}

function run(project, { sidecar, args = [], env = {}, keep = false } = {}) {
  if (!keep) seed(); // keep: the previous turn's files stay (restoration state across turns)
  try { fs.rmSync(ARGS_OUT); } catch {}
  if (sidecar && !keep) fs.writeFileSync(path.join(LOGS, `${project}.session`), sidecar);
  const p = spawnSync(process.execPath, [DISPATCH, project, ...args, 'reprends'], {
    cwd: ROOT, encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, ANTHROPIC_API_KEY: '', NVIDIA_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '', ORCH_TURN_PROJECT: '',
      ORCH_TURN_STEP: '', ORCH_TURN_ID: '', ORCH_TURN_CALLBACK: '', DISPATCH_WAKE_GEN: '', DISPATCH_INTERRUPTED: '', DISPATCH_TRACE_ID: '',
      DISPATCH_ROOT_FOR_TESTS: D, CLAUDE_BIN: STUB, CODEX_BIN: STUB, CODEX_HOME: path.join(D, 'codex-home'), ...env },
  });
  let argv = [];
  try { argv = JSON.parse(fs.readFileSync(ARGS_OUT, 'utf8')); } catch {}
  const prompt = argv[argv.indexOf('--print') + 1] || '';
  const log = path.join(LOGS, `${project}.jsonl`);
  const events = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  const opened = events.filter(e => e.type === 'user_prompt').pop() || null;
  return { code: p.status, err: p.stderr || '', prompt, opened, argv };
}

const MARK = '[ÉTAT DU CHEF';
const noBlock = (t, l) => ok(t.prompt && !t.prompt.includes(MARK) && !t.opened?.restore, l);

console.log('\n1. fresh session of the main chef: --new-session');
let t = run('chef', { sidecar: 'sid-old', args: ['--new-session'] });
ok(t.prompt.startsWith(MARK), `the prompt starts with the restoration block (code ${t.code})`);
ok(t.prompt.includes('Quel nom pour le module ?\nOption A : alpha\nOption B : bêta'), 'open question, whole text (multi-line)');
ok(/promesses/i.test(t.prompt) && /migre la base de données/.test(t.prompt) && /\bM\b/.test(t.prompt), 'promise: M works for the chef (callback), by project and label');
ok(/exécutions/i.test(t.prompt) && /files/i.test(t.prompt), 'executions and queues sections');
const iBlock = t.prompt.indexOf(MANUAL);
ok(iBlock > 0 && iBlock > t.prompt.indexOf('Quel nom pour le module'), 'manual file intact byte for byte, after the automatic state');
ok(t.prompt.indexOf('reprends') > iBlock, 'the turn request comes after the block');
ok(t.opened && !t.opened.text.includes(MARK) && !t.opened.text.includes('Quel nom') && t.opened.text === 'reprends', 'user_prompt text: no block');
ok(t.opened?.restore && typeof t.opened.restore.reason === 'string' && t.opened.restore.reason.length > 0
  && Number.isInteger(t.opened.restore.size) && t.opened.restore.size > MANUAL.length, `injection trace (${JSON.stringify(t.opened?.restore)})`);

console.log('\n2. fresh session: no session sidecar');
t = run('chef');
ok(t.prompt.startsWith(MARK) && t.prompt.includes(MANUAL), 'block as well');
ok(t.opened?.restore?.reason && t.opened.restore.reason !== (run('chef', { sidecar: 'sid-old', args: ['--new-session'] }).opened?.restore?.reason), 'the reason tells the two cases apart');

console.log('\n3. no block elsewhere');
t = run('chef', { sidecar: 'sid-old' });
noBlock(t, 'resumed ordinary chef turn');
t = run('M', { args: ['--new-session'] });
noBlock(t, 'musician turn, even a fresh session');
t = run('M');
noBlock(t, 'musician turn without sidecar');
t = run('chef', { args: ['--pool-assign'], env: { DISPATCH_SLOT: '2' } });
noBlock(t, 'slot chef-2');

console.log('\n4. after a compression (compact_boundary in the chef log, same session)');
// The session is resumed (sidecar present) and the log holds a compact_boundary event.
const compactLine = () => JSON.stringify({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 150000 }, session_id: 'sid-old', timestamp: now() }) + '\n';
t = run('chef', { sidecar: 'sid-old' });
noBlock(t, 'before any compression: no block');
fs.appendFileSync(path.join(LOGS, 'chef.jsonl'), compactLine());
t = run('chef', { keep: true, env: { STUB_FAIL: '1' } });
ok(t.prompt.startsWith(MARK) && t.prompt.includes(MANUAL), 'the turn after the compression receives the full restoration');
ok(/compact/i.test(t.opened?.restore?.reason || '') && t.opened.restore.size > MANUAL.length, `injection trace names the compression (${JSON.stringify(t.opened?.restore)})`);
t = run('chef', { keep: true });
ok(t.prompt.startsWith(MARK), 'the launch failed: the restoration comes back at the next turn');
t = run('chef', { keep: true });
noBlock(t, 'delivered by a successful turn: the next ordinary turn does not repeat it');
t = run('chef', { keep: true });
noBlock(t, 'and the one after neither');
fs.appendFileSync(path.join(LOGS, 'chef.jsonl'), compactLine());
t = run('chef', { keep: true });
ok(t.prompt.startsWith(MARK), 'a new compression brings the restoration back');
t = run('chef', { keep: true });
noBlock(t, 'then it stops again');

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
