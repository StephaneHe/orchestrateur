#!/usr/bin/env node
// ============================================================================
// scripts/_test_session_usage_report.mjs — before / after report of the session rules
// ============================================================================
//
// User, 2026-12-03: « Oui » to « des sessions neuves au lieu de sessions interminables,
// pour toute la flotte et pour la session du chef », measured over one week.
//
// Protected here (item 6), on the shipped session-usage-report.mjs and synthetic logs in a
// throwaway folder: exact totals per project, for the chef apart (with its slot) and for the
// fleet, over two disjoint seven-day UTC windows around the activation instant; resumed, fresh
// and « unknown » turns told apart; no `total_cost_usd` added; a turn present in two logs counted
// once; a model call split in several events counted once; an unknown model not priced; an
// incomplete window marked provisional; nothing written into the logs read.
//
//   node scripts/_test_session_usage_report.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { buildReport } from './session-usage-report.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-usage-report-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
fs.mkdirSync(LOGS, { recursive: true });

const jsonl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const up = (at, context) => ({ type: 'user_prompt', text: 'demande', timestamp: at, ...(context ? { context } : {}) });
const init = (sid) => ({ type: 'system', subtype: 'init', session_id: sid });
const call = (id, model, usage, extra = {}) => ({ type: 'assistant', message: { id, model, content: [{ type: 'text', text: 'x' }], usage }, ...extra });
const res = (sid, extra = {}) => ({ type: 'result', subtype: 'success', is_error: false, session_id: sid, total_cost_usd: 999, modelUsage: { x: { costUSD: 999 } }, ...extra });
const OPUS = 'claude-opus-5-5', SONNET = 'claude-sonnet-5-5', HAIKU = 'claude-haiku-5-5';

const T3 = [up('2026-12-11T09:00:00Z', { resume: false, cause: 'idle', reason: 'inactive' }), init('B'),
  call('m3', OPUS, { input_tokens: 5000, cache_creation_input_tokens: 3000, output_tokens: 100 }), res('B')];
const FILES = {
  'M.jsonl': [
    up('2026-11-20T10:00:00Z'), init('A0'), call('m0', OPUS, { input_tokens: 7 }), res('A0'), // outside both windows
    up('2026-12-05T10:00:00Z'), init('A'),
    call('m1', OPUS, { input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }),
    call('m1', OPUS, { input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 50 }), // same call, second event
    call('sub', OPUS, { input_tokens: 999999 }, { parent_tool_use_id: 'toolu_1' }),               // a sub-agent: not the turn's context
    res('A'),
    up('2026-12-06T10:00:00Z'), init('A'), call('m2', OPUS, { input_tokens: 10, cache_read_input_tokens: 2000, output_tokens: 20 }), res('A'),
    ...T3,
    up('2026-12-11T10:00:00Z', { resume: true, reason: 'suite' }), init('B'), call('m4', 'modele-inconnu', { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 }),
    res('B', { is_error: true, subtype: 'error_during_execution' }),
  ],
  'M.lane-1.jsonl': T3, // the same turn in a second log
  'N.jsonl': [up('2026-12-04T10:00:00Z', { resume: true, reason: 'suite' }), init('N1'), call('n1', HAIKU, { input_tokens: 200, output_tokens: 20 }), res('N1')],
  'chef.jsonl': [
    up('2026-12-05T08:00:00Z'), call('c1', SONNET, { input_tokens: 1000, output_tokens: 100 }), res(null, { total_cost_usd: 50 }),
    up('2026-12-12T08:00:00Z', { resume: false, cause: 'size' }), init('C2'), call('c2', SONNET, { input_tokens: 10, cache_creation_input_tokens: 40000, output_tokens: 10 }), res('C2'),
  ],
  'chef-2.jsonl': [up('2026-12-12T09:00:00Z'), init('Z'), call('c3', HAIKU, { input_tokens: 100, output_tokens: 10 }), res('Z')],
};
for (const [f, evs] of Object.entries(FILES)) fs.writeFileSync(path.join(LOGS, f), jsonl(evs));
const fingerprint = () => Object.fromEntries(fs.readdirSync(LOGS).map(f => { const p = path.join(LOGS, f); return [f, `${createHash('sha1').update(fs.readFileSync(p)).digest('hex')}:${fs.statSync(p).mtimeMs}`]; }));
const before = fingerprint();

const r = await buildReport({ logsDir: LOGS, activation: '2026-12-10T00:00:00Z', now: '2026-12-13T00:00:00Z', conductor: 'chef' });
const [B, A] = r.windows;

console.log('\n1. two disjoint UTC windows of seven days around the activation');
ok(B.window.start === '2026-12-03T00:00:00.000Z' && B.window.end === '2026-12-10T00:00:00.000Z' && A.window.start === '2026-12-10T00:00:00.000Z' && A.window.end === '2026-12-17T00:00:00.000Z', 'bornes exactes', JSON.stringify([B.window, A.window]));
ok(B.window.provisional === false && A.window.provisional === true && near(A.window.coverage, 0.429), 'la fenêtre incomplète est provisoire (couverture 3/7)', JSON.stringify(A.window));

console.log('\n2. exact totals per project');
const M0 = B.projects.M;
ok(M0.turns === 2 && M0.calls === 2, `M avant : 2 tours, 2 appels (un appel en deux événements compté une fois, sous-agent exclu) — ${M0.turns}/${M0.calls}`, JSON.stringify(M0));
ok(M0.tokens.input === 110 && M0.tokens.cacheRead === 3000 && M0.tokens.output === 70 && M0.tokens.cacheWrite === 0, 'M avant : tokens exacts', JSON.stringify(M0.tokens));
ok(M0.reprises === 1 && M0.neuves === 1 && M0.inconnues === 0, 'sans décision tracée : par identifiant de session (A0 puis A : neuve ; A puis A : reprise)', JSON.stringify(M0));
ok(near(M0.estimatedCostUsd, 0.0038), `coût estimé de M avant (${M0.estimatedCostUsd}), jamais total_cost_usd`);
const M1 = A.projects.M;
ok(M1.turns === 2 && M1.neuves === 1 && M1.reprises === 1 && M1.renewalCauses.idle === 1 && M1.failed === 1, 'M après : une neuve (inactivité), une reprise en échec', JSON.stringify(M1));
ok(M1.unpricedModels.includes('modele-inconnu') && M1.unpricedCalls === 1 && near(M1.estimatedCostUsd, 0.04625), `modèle inconnu non chiffré (${M1.estimatedCostUsd})`, JSON.stringify(M1));
ok(r.duplicatesIgnored === 1, 'le tour présent dans deux journaux est compté une fois', JSON.stringify(r.duplicatesIgnored));

console.log('\n3. the chef apart, the fleet');
ok(B.chef.turns === 1 && B.chef.inconnues === 1 && near(B.chef.estimatedCostUsd, 0.0045), 'chef avant', JSON.stringify(B.chef));
ok(A.chef.turns === 2 && A.chef.neuves === 1 && A.chef.inconnues === 1 && A.chef.renewalCauses.size === 1 && near(A.chef.estimatedCostUsd, 0.15033), 'chef après, avec son slot chef-2', JSON.stringify(A.chef));
ok(B.flotte.turns === 3 && B.flotte.reprises === 2 && B.flotte.neuves === 1 && B.flotte.inconnues === 0 && near(B.flotte.estimatedCostUsd, 0.0041), 'flotte avant (M et N, sans le chef)', JSON.stringify(B.flotte));
ok(A.flotte.turns === 2 && !('chef' in A.projects ? false : true) && A.projects['chef-2']?.turns === 1, 'le détail par projet garde le chef et son slot', JSON.stringify(Object.keys(A.projects)));
ok(A.chef.firstCallContext.median !== null && B.flotte.firstCallContext.p95 === 2010, `contexte du premier appel (p95 flotte avant ${B.flotte.firstCallContext.p95})`);

console.log('\n4. nothing written into the logs read');
const cli = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'session-usage-report.mjs'), '--logs', LOGS, '--activation', '2026-12-10T00:00:00Z', '--now', '2026-12-13T00:00:00Z'], { encoding: 'utf8' });
ok(cli.status === 0 && JSON.parse(cli.stdout).windows.length === 2 && /provisoire/.test(cli.stderr), 'la commande sort le rapport (JSON) et un résumé lisible', cli.stderr.slice(0, 400));
ok(JSON.stringify(fingerprint()) === JSON.stringify(before), 'journaux identiques (contenu et date)');

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
