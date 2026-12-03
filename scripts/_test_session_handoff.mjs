#!/usr/bin/env node
// ============================================================================
// scripts/_test_session_handoff.mjs — a renewal whose turn fails loses nothing
// ============================================================================
//
// User, 2026-12-03: « Oui » to « des sessions neuves au lieu de sessions interminables,
// pour toute la flotte et pour la session du chef » — nothing may be lost.
//
// Protected here (item 4), with the real dispatch.mjs and a claude double, in a throwaway root:
//   - an automatic renewal saves a resume packet BEFORE archiving the session; when the turn
//     fails before its result (even after the CLI wrote a new session id), the next turn
//     injects the SAME packet again, never overwriting it, until a successful turn, which
//     alone acknowledges it; the turn after that carries nothing;
//   - the main chef's renewal that fails gets its restoration block again at the next turn;
//   - an archive that cannot be done cancels the turn (code 66) without launching the CLI.
//
//   node scripts/_test_session_handoff.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { killProvenTree } from './proc-tree.mjs';
import { handoffPath } from './session-handoff.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-handoff-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
const CHEF_DIR = path.join(T, 'chef-dir');
const M_DIR = path.join(T, 'm-dir');
for (const d of [LOGS, path.join(LOGS, 'queue'), CHEF_DIR, M_DIR]) fs.mkdirSync(d, { recursive: true });
const config = { conductor: 'chef', defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: CHEF_DIR }, { name: 'M', path: M_DIR }] };
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify(config));
fs.writeFileSync(path.join(CHEF_DIR, 'ETAT_COURANT.md'), '# État courant\n- rien\n');

// claude double: records what it received; STUB_FAIL=1 writes a new session id then dies without a result.
const STUB = path.join(T, 'claude-stub.mjs');
const ARGS = path.join(T, 'args.json');
fs.writeFileSync(STUB, `
const fs = (await import('node:fs')).default;
const a = process.argv.slice(2);
let stdin = ''; try { stdin = fs.readFileSync(0, 'utf8'); } catch {}
const prev = (() => { try { return JSON.parse(fs.readFileSync(process.env.STUB_ARGS, 'utf8')); } catch { return []; } })();
fs.writeFileSync(process.env.STUB_ARGS, JSON.stringify([...prev, { a, stdin }]));
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sid = process.env.STUB_SID || 'sid-new';
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-4-8' });
if (process.env.STUB_FAIL === '1') { process.stderr.write('API Error: 500 internal\\n'); process.exit(1); }
out({ type: 'assistant', message: { model: 'claude-opus-4-8', content: [{ type: 'text', text: 'fait' }], usage: { input_tokens: 10 } }, session_id: sid });
out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 10, result: 'fait', session_id: sid });
`);

const NOW = Date.now();
const ago = (s) => new Date(NOW - s * 1000).toISOString();
const jsonl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const INHERITED = ['ORCH_TURN_PROJECT', 'ORCH_TURN_STEP', 'ORCH_STEP_TOKEN', 'ORCH_OBS_ID', 'ORCH_TURN_ID', 'ORCH_TURN_CALLBACK', 'ORCH_REQUEST_ID', 'ORCH_TEST_LABEL'];
const env = (extra = {}) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.includes(k))), ANTHROPIC_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '', ORCH_PERM_DISABLE: '1', ORCH_PORT: '9',
  ORCH_NO_PENDING_RELEASE: '1', ORCH_CONTEXT_MAX_TOKENS: '', DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: STUB, STUB_ARGS: ARGS, ...extra });
function launch(target, text, extra = {}) {
  fs.rmSync(ARGS, { force: true });
  const r = spawnSync(process.execPath, [DISPATCH, target, text], { cwd: ROOT, encoding: 'utf8', timeout: 90_000, env: env(extra) });
  let calls = []; try { calls = JSON.parse(fs.readFileSync(ARGS, 'utf8')); } catch {}
  const first = calls[0] || { a: [], stdin: '' };
  return { code: r.status, out: `${r.stdout}${r.stderr}`, calls: calls.length,
    resumed: first.a.includes('--resume') ? first.a[first.a.indexOf('--resume') + 1] : null, sent: `${first.a.join(' ')}\n${first.stdin}` };
}
const packet = (p) => { try { return JSON.parse(fs.readFileSync(handoffPath(path.join(LOGS, `${p}.session`)), 'utf8')); } catch { return null; } };
const backups = (prefix) => fs.readdirSync(LOGS).filter(f => f.startsWith(prefix));
const clean = () => { for (const f of fs.readdirSync(LOGS)) if (f !== 'queue') fs.rmSync(path.join(LOGS, f), { force: true, recursive: true }); };

const EXCHANGE = 'ECHANGE-A-NE-PAS-PERDRE : refaire le menu principal';
/** A session too big to resume (170 000 tokens), with one exchange worth carrying. */
function bigSession(p, sid) {
  fs.writeFileSync(path.join(LOGS, `${p}.session`), sid);
  fs.writeFileSync(path.join(LOGS, `${p}.jsonl`), jsonl([
    { type: 'user_prompt', text: EXCHANGE, timestamp: ago(8000) },
    { type: 'system', subtype: 'init', session_id: sid },
    { type: 'assistant', session_id: sid, timestamp: ago(30), message: { content: [{ type: 'text', text: 'menu refait' }], usage: { input_tokens: 2, cache_read_input_tokens: 170_000 } } },
    { type: 'result', subtype: 'success', session_id: sid, num_turns: 2, duration_api_ms: 50, result: 'menu refait', timestamp: ago(30) },
  ]));
}

section('Musicien : renouvellement dont le tour échoue, deux fois, puis réussit');
clean();
bigSession('M', 'old-sid');
let x = launch('M', 'continue le menu', { STUB_FAIL: '1' });
ok(x.calls >= 1 && x.resumed === null && x.sent.includes(EXCHANGE), 'renouvelé : pas de --resume, le résumé est transmis', x.out.slice(-600));
ok(backups('M.session.bak-').length === 1, 'l’ancienne session est archivée');
const p1 = packet('M');
ok(p1 && p1.delivered === false && p1.brief.includes(EXCHANGE) && p1.sourceSession === 'old-sid', 'un paquet de reprise en attente est enregistré', JSON.stringify(p1));
ok(x.code !== 0, `le tour a échoué (code ${x.code})`);

x = launch('M', 'continue le menu (2)', { STUB_FAIL: '1', STUB_SID: 'sid-new-2' });
ok(x.sent.includes(EXCHANGE), 'tour suivant, même s’il existe un nouvel identifiant de session : le paquet est réinjecté', x.out.slice(-600));
const p2 = packet('M');
ok(p2 && p2.delivered === false && p2.createdAt === p1.createdAt && p2.brief === p1.brief, 'le paquet n’est pas écrasé', JSON.stringify(p2));
ok(backups('M.session.bak-').length === 1, 'aucun nouvel archivage');

x = launch('M', 'continue le menu (3)');
ok(x.code === 0 && x.sent.includes(EXCHANGE), 'le tour qui réussit porte encore le paquet', x.out.slice(-600));
const p3 = packet('M');
ok(p3 && p3.delivered === true && p3.deliveredAt && p3.brief === p1.brief, 'seul le tour réussi l’acquitte', JSON.stringify(p3));

x = launch('M', 'continue le menu (4)');
ok(x.code === 0 && !x.sent.includes(EXCHANGE), 'le tour d’après ne le porte plus', x.sent.slice(0, 400));

section('Chef principal : renouvellement dont le tour échoue');
clean();
bigSession('chef', 'old-chef');
x = launch('chef', 'Bonjour chef', { STUB_FAIL: '1' });
ok(x.resumed === null && x.sent.includes('[ÉTAT DU CHEF') && x.sent.includes(EXCHANGE), 'bloc de restauration avec les derniers échanges', x.sent.slice(0, 500));
x = launch('chef', 'Bonjour chef (2)', { STUB_SID: 'sid-chef-2' });
ok(x.sent.includes('[ÉTAT DU CHEF') && x.sent.includes(EXCHANGE), 'le tour suivant reçoit de nouveau la restauration et les échanges', x.sent.slice(0, 500));
ok(packet('chef')?.delivered === true, 'acquitté par ce tour réussi');
x = launch('chef', 'Bonjour chef (3)', { STUB_SID: 'sid-chef-2' });
ok(!x.sent.includes(EXCHANGE), 'puis plus rien à réinjecter');

section('Archivage impossible : tour annulé (66) sans lancer le CLI');
clean();
bigSession('M', 'old-sid');
const sessionFile = path.join(LOGS, 'M.session');
// Another process holds the sidecar open, readable but not deletable: the rename fails.
const holder = spawn('powershell', ['-NoProfile', '-Command',
  `$f=[System.IO.File]::Open('${sessionFile.replace(/'/g, "''")}','Open','Read','Read'); 'locked'; Start-Sleep -Seconds 60`], { stdio: ['ignore', 'pipe', 'ignore'] });
await new Promise((res) => { holder.stdout.on('data', d => { if (String(d).includes('locked')) res(); }); setTimeout(res, 15000); });
try {
  x = launch('M', 'continue le menu');
  ok(x.code === 66, `code 66 (${x.code})`, x.out.slice(-600));
  ok(x.calls === 0, 'le CLI n’a pas été lancé');
  ok(fs.readFileSync(sessionFile, 'utf8') === 'old-sid', 'la session est intacte');
} finally { killProvenTree(holder.pid); }

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
