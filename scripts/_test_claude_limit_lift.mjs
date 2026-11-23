#!/usr/bin/env node
// ============================================================================
// scripts/_test_claude_limit_lift.mjs — a recorded Claude limit never blocks
// once the quota is back (0.177.0)
// ============================================================================
//
// User requirement (2026-11-12): « Tu etais bloque a cause de
// I:\orchestrateur\logs\claude-limited.until, alors que j'avais reinitialise le
// quota. Tu refusais mes messages en les laissant en queue. Trouves un moyen
// pour que ca n'arrive plus ».
//
// 1. scripts/claude-limit.mjs: real check, lift, throttle, a doubt never lifts.
// 2. The REAL dispatch.mjs in a throwaway root (DISPATCH_ROOT_FOR_TESTS — the
//    marker is fleet-wide, never written in the real logs/), claude stub.
// 3. Runs held on « limit » are relaunched as soon as the limit is lifted.
// 4. Dashboard banner helpers (the ISO marker used to be read as NaN).
// The server side (chef queue relaunched, « Quota rétabli ») is the HTTP
// journey `claude-limit` of the HTTP stage.
//
//   node scripts/_test_claude_limit_lift.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import * as CL from './claude-limit.mjs';
import * as IP from './infra-retry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');
let pass = 0, fail = 0;
const ok = (c, l, extra) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); if (!c && extra) console.log(`      ${String(extra).slice(0, 800)}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-limit-'));
const LOGS = path.join(T, 'logs');
const MARK = path.join(LOGS, CL.LIMIT_FILE);
const STATE = path.join(LOGS, CL.STATE_FILE);
const future = (h = 3) => new Date(Date.now() + h * 3600_000).toISOString();
fs.mkdirSync(LOGS, { recursive: true });

try {
  // -------------------------------------------------------------------------
  section('1. Module : vérification réelle, levée, limitation des appels');
  let calls = 0;
  const runner = (verdict) => async (prompt, opts) => { calls++; return { ...verdict, prompt, model: opts.model }; };
  const freshState = () => { fs.rmSync(STATE, { force: true }); fs.rmSync(path.join(LOGS, CL.JOURNAL_FILE), { force: true }); };

  freshState(); fs.rmSync(MARK, { force: true }); calls = 0;
  let v = await CL.verifyLimit(LOGS, { runner: runner({ ok: true, text: 'OK' }) });
  ok(!v.limited && calls === 0, 'pas de marqueur : aucun appel, rien ne bloque');

  fs.writeFileSync(MARK, new Date(Date.now() - 60_000).toISOString());
  ok(CL.readLimit(LOGS) === null, 'marqueur expiré : pas de limite');

  freshState(); fs.writeFileSync(MARK, future()); calls = 0;
  v = await CL.verifyLimit(LOGS, { runner: runner({ ok: true, text: 'OK' }), by: 'test', model: 'claude-fable-5-2' });
  ok(!v.limited && v.lifted && calls === 1 && !fs.existsSync(MARK), 'marqueur actif, quota disponible : UN appel minimal, marqueur levé', JSON.stringify(v));
  const st = CL.readState(LOGS);
  ok(st.lastProbe?.status === 'available' && st.lastProbe.model === 'claude-fable-5-2' && st.lastLift?.by === 'test', 'vérification et levée enregistrées (model vérifié, auteur)', JSON.stringify(st));
  ok(CL.lastLiftAt(LOGS) > 0 && /"event":"lifted"/.test(fs.readFileSync(path.join(LOGS, CL.JOURNAL_FILE), 'utf8')), 'levée datée et journalisée');

  freshState(); fs.writeFileSync(MARK, future()); calls = 0;
  v = await CL.verifyLimit(LOGS, { runner: runner({ ok: false, why: "You've hit your session limit · resets 3pm" }) });
  ok(v.limited && v.status === 'limited' && fs.existsSync(MARK) && calls === 1, 'limite réelle : le marqueur reste (la protection tient)', JSON.stringify(v));
  v = await CL.verifyLimit(LOGS, { runner: runner({ ok: true, text: 'OK' }) });
  ok(v.limited && v.throttled && calls === 1, 'nouvel appel dans l’intervalle : aucun appel de plus (limité à un par période, pour toute la machine)');
  v = await CL.verifyLimit(LOGS, { runner: runner({ ok: true, text: 'OK' }), now: Date.now() + CL.PROBE_INTERVAL_MS + 1000 });
  ok(!v.limited && calls === 2, 'après l’intervalle : nouvel essai, quota revenu ⇒ levé');

  freshState(); fs.writeFileSync(MARK, future()); calls = 0;
  v = await CL.verifyLimit(LOGS, { runner: runner({ ok: false, why: 'délai dépassé' }) });
  ok(v.limited && v.status === 'unknown' && fs.existsSync(MARK), 'réponse douteuse (délai, CLI absent) : le marqueur reste, jamais levé sur un doute');

  freshState(); fs.writeFileSync(MARK, future()); calls = 0;
  const slow = async () => { calls++; await new Promise(r => setTimeout(r, 300)); return { ok: true, text: 'OK' }; };
  const both = await Promise.all([CL.verifyLimit(LOGS, { runner: slow }), CL.verifyLimit(LOGS, { runner: slow })]);
  ok(calls === 1 && both.some(x => !x.limited), 'deux vérifications simultanées : un seul appel réel');

  ok(CL.probeVerdict({ ok: false, why: 'x', raw: { stdout: '{"result":"Claude usage limit reached"}' } }).status === 'limited', 'limite lue aussi dans la sortie brute du CLI');
  ok(!CL.detectClaudeLimit("You're approaching your session limit"), 'un avertissement « approaching » n’est pas une limite');

  // -------------------------------------------------------------------------
  section('2. Vrai dispatch.mjs : marqueur présent, quota disponible');
  const PROJ = path.join(T, 'proj');
  fs.mkdirSync(PROJ, { recursive: true });
  fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify({
    conductor: 'chef', defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
    projects: [{ name: 'chef', path: PROJ }, { name: 'M', path: PROJ }],
  }));
  const STUB = path.join(T, 'claude-stub.mjs');
  const CALLS = path.join(T, 'stub-calls.ndjson');
  fs.writeFileSync(STUB, `
import fs from 'node:fs';
const a = process.argv.slice(2);
const prompt = a[a.indexOf('--print') + 1] || '';
const probe = /\\[LIMIT_PROBE\\]/.test(prompt);
fs.appendFileSync(${JSON.stringify(CALLS)}, JSON.stringify({ probe, model: a[a.indexOf('--model') + 1] }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const model = a[a.indexOf('--model') + 1];
out({ type: 'system', subtype: 'init', session_id: 'sid-1', model });
if (process.env.STUB_LIMIT === '1') {
  out({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: "You've hit your session limit · resets 3pm" }] }, session_id: 'sid-1' });
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: 1, duration_api_ms: 10, result: "You've hit your session limit · resets 3pm", session_id: 'sid-1' });
  process.exitCode = 1;
} else {
  if (!probe && process.env.STUB_WRITE_MARK) fs.writeFileSync(process.env.STUB_WRITE_MARK, new Date(Date.now() + 3600_000).toISOString());
  out({ type: 'assistant', message: { model, content: [{ type: 'text', text: probe ? 'OK' : 'fait' }] }, session_id: 'sid-1' });
  out({ type: 'result', subtype: 'success', is_error: false, num_turns: 1, duration_api_ms: 10, result: probe ? 'OK' : 'fait', session_id: 'sid-1' });
}
`);
  const LOG = path.join(LOGS, 'M.jsonl');
  const calls2 = () => fs.existsSync(CALLS) ? fs.readFileSync(CALLS, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  const reset = () => { for (const f of [LOG, MARK, STATE, CALLS, path.join(LOGS, 'M.session'), path.join(LOGS, 'no-failover')]) fs.rmSync(f, { force: true }); };
  const run = (args, env = {}) => {
    const r = spawnSync(process.execPath, [DISPATCH, 'M', ...args, 'fais la tâche'], {
      cwd: ROOT, encoding: 'utf8', timeout: 90_000,
      env: { ...process.env, ANTHROPIC_API_KEY: '', NVIDIA_API_KEY: '', DISPATCH_SLOT: '', DISPATCH_TICKET: '', ORCH_TURN_PROJECT: '', ORCH_TURN_STEP: '',
        DISPATCH_ROOT_FOR_TESTS: T, CLAUDE_BIN: STUB, CODEX_BIN: path.join(T, 'no-codex.mjs'), ...env },
    });
    const events = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
    const results = events.filter(e => e.type === 'result');
    return { code: r.status, err: r.stderr || '', events, last: results[results.length - 1] || null };
  };

  reset(); fs.writeFileSync(MARK, future());
  let r = run(['--model', 'claude-fable-5-2']);
  ok(r.last?.subtype === 'success' && !r.events.some(e => e.subtype === 'fallback_refused'), 'model explicite (cas du rapport : claude-fable-5-2) : le tour part normalement, pas de refus', r.err.slice(-600));
  ok(!fs.existsSync(MARK) && r.events.some(e => e.subtype === 'claude_limit_lifted'), 'le marqueur est levé et c’est tracé dans le journal du musicien');
  ok(calls2().filter(c => c.probe).length === 1 && calls2().find(c => c.probe)?.model === 'claude-fable-5-2', 'UNE vérification, avec le model du tour');

  reset(); fs.writeFileSync(MARK, future()); fs.writeFileSync(path.join(LOGS, 'no-failover'), '');
  r = run([]);
  ok(r.last?.subtype === 'success' && !r.events.some(e => e.subtype === 'error_limited' || e.subtype === 'limited-no-failover'), 'sans bascule (no-failover, cas de la prod) : le tour part, plus de result « Claude limité »', r.err.slice(-600));

  reset(); fs.writeFileSync(MARK, future());
  r = run([]);
  ok(r.last?.subtype === 'success' && !r.events.some(e => e.subtype === 'failover'), 'sans model explicite : plus de bascule NVIDIA/codex alors que Claude répond');

  section('3. Vrai dispatch.mjs : limite réelle, la protection tient');
  reset(); fs.writeFileSync(MARK, future());
  r = run(['--model', 'claude-fable-5-2'], { STUB_LIMIT: '1' });
  ok(r.last?.subtype === 'error_model_unavailable' && /limite de session Claude/.test(r.last.result || '') && fs.existsSync(MARK), 'limite confirmée par la vérification : refus comme avant, marqueur gardé', r.err.slice(-600));
  ok(calls2().length === 1 && calls2()[0].probe, 'un seul appel (la vérification), aucun tour lancé');
  r = run(['--model', 'claude-fable-5-2'], { STUB_LIMIT: '1' });
  ok(r.last?.subtype === 'error_model_unavailable' && calls2().length === 1, 'dispatch suivant dans l’intervalle : aucun nouvel appel inutile');

  reset(); fs.writeFileSync(MARK, future()); fs.writeFileSync(path.join(LOGS, 'no-failover'), '');
  r = run([], { STUB_LIMIT: '1' });
  ok(r.last?.subtype === 'error_limited' && fs.existsSync(MARK), 'no-failover et limite réelle : le tour s’arrête comme avant');

  section('4. Vrai dispatch.mjs : un tour Claude réussi lève le marqueur');
  reset();
  r = run([], { STUB_WRITE_MARK: MARK });
  ok(r.last?.subtype === 'success' && !fs.existsSync(MARK) && CL.readState(LOGS).lastLift?.reason === 'tour Claude réussi', 'marqueur posé pendant un tour qui réussit : levé à la fin du tour', r.err.slice(-400));
  reset();
  r = run([]);
  ok(calls2().every(c => !c.probe), 'pas de marqueur : aucune vérification');

  // -------------------------------------------------------------------------
  section('5. Exécutions retenues par la limite : relancées dès sa levée');
  reset();
  const run1 = 'p-20261112T120000-abc123';
  fs.mkdirSync(path.join(LOGS, 'runs', run1), { recursive: true });
  fs.writeFileSync(path.join(LOGS, 'runs', run1, 'run.json'), JSON.stringify({ status: 'paused', pausedLimit: 'infra' }));
  IP.holdForRetry(LOGS, { run: run1, project: 'M', cause: 'limit', until: future(5), now: Date.now() - 60_000 });
  ok(IP.dueRetries(LOGS).due.length === 0, 'limite annoncée dans 5 h, pas levée : pas de relance');
  fs.writeFileSync(MARK, future(5));
  CL.clearLimit(LOGS, { by: 'utilisateur' });
  const due = IP.dueRetries(LOGS).due;
  ok(due.length === 1 && /levée/.test(due[0].why), `levée ⇒ relance due (${due[0]?.why})`);
  const launched = [];
  IP.sweepRetries({ root: T, logsDir: LOGS, launch: (_root, e) => { launched.push(e.run); return { pid: null }; } });
  IP.sweepRetries({ root: T, logsDir: LOGS, launch: (_root, e) => { launched.push(e.run); return { pid: null }; } });
  ok(launched.length === 1, 'relancée une seule fois pour une même levée');

  // -------------------------------------------------------------------------
  section('6. Tableau de bord : bandeau lisible et bouton « Quota rétabli »');
  const src = fs.readFileSync(path.join(ROOT, 'public', 'salle.js'), 'utf8');
  const sandbox = { window: {}, document: { addEventListener() {}, getElementById: () => null }, localStorage: { getItem: () => null, setItem() {} }, location: { hash: '' }, setInterval() {}, setTimeout() {}, console };
  sandbox.window = sandbox;
  try { vm.runInNewContext(src, sandbox); } catch (e) { /* DOM-heavy init: only the pure helpers are needed */ }
  const S = sandbox.Salle;
  ok(S && S.limitUntilMs('2026-11-12T14:40:00.000Z') === Date.parse('2026-11-12T14:40:00.000Z'), 'le marqueur ISO du serveur est lu (il donnait NaN : bandeau jamais affiché)');
  ok(S && /vérifiée à .* toujours limitée/.test(S.limitBannerText(Date.now() + 3600_000, { lastProbe: { at: new Date().toISOString(), status: 'limited' } })), 'le bandeau dit la dernière vérification réelle');
  ok(/data-claude-limit-clear/.test(src) && /\/api\/claude-limit\/clear/.test(src), 'bouton « Quota rétabli » branché sur POST /api/claude-limit/clear');
  const SRV = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  ok(/app\.post\('\/api\/claude-limit\/clear', sameOriginOnly/.test(SRV) && /onClaudeLimitLifted/.test(SRV), 'route serveur protégée (même origine) et relance de ce qui attendait');
  const KT = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'orchestrateur', 'ui', 'fleet', 'FleetScreen.kt'), 'utf8');
  ok(/Quota rétabli/.test(KT) && /clearClaudeLimit\(env\.api\)/.test(KT), 'app Android : même bouton');
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}
console.log(`\n${fail === 0 ? '✓' : '✗'} ${pass} réussis, ${fail} échoués`);
process.exit(fail ? 1 : 0);
