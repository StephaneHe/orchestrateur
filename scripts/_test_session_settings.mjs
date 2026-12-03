#!/usr/bin/env node
// ============================================================================
// scripts/_test_session_settings.mjs — session renewal thresholds, set without a restart
// ============================================================================
//
// User, 2026-12-03: « Oui » to « des sessions neuves au lieu de sessions interminables,
// pour toute la flotte et pour la session du chef ».
//
// Protected here (item 5), on the shipped context-policy.mjs (command and reading) and the real
// dispatch.mjs with a claude double, in a throwaway root (never the real session-policy.json):
//   - the command shows the effective values and their origin;
//   - it refuses an invalid value and writes nothing; it writes a valid one atomically, and
//     the next launch applies it (no restart);
//   - ORCH_CONTEXT_MAX_TOKENS stays first for the ceiling;
//   - an absent or damaged settings file gives the defaults, with a trace;
//   - the switch turned off brings back the earlier rules (no idle rule, the chef out of
//     the thresholds; the ceiling of the musicians stays).
//
//   node scripts/_test_session_settings.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath } from 'node:url';
import { readSessionSettings, SETTINGS_FILE } from './context-policy.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DISPATCH = path.join(ROOT, 'scripts', 'dispatch.mjs');
const POLICY = path.join(ROOT, 'scripts', 'context-policy.mjs');
let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 900)}` : ''}`); };
const section = (n) => console.log(`\n── ${n}`);

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-session-settings-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
const CHEF_DIR = path.join(T, 'chef-dir');
const M_DIR = path.join(T, 'm-dir');
for (const d of [LOGS, path.join(LOGS, 'queue'), CHEF_DIR, M_DIR]) fs.mkdirSync(d, { recursive: true });
const config = { conductor: 'chef', defaults: { model: 'claude-opus-4-8', allowedTools: 'Read', provider: 'claude' },
  projects: [{ name: 'chef', path: CHEF_DIR }, { name: 'M', path: M_DIR }] };
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify(config));
const SETTINGS = path.join(T, SETTINGS_FILE);

const STUB = path.join(T, 'claude-stub.mjs');
const ARGS = path.join(T, 'args.json');
fs.writeFileSync(STUB, `
const fs = (await import('node:fs')).default;
const a = process.argv.slice(2);
let stdin = ''; try { stdin = fs.readFileSync(0, 'utf8'); } catch {}
fs.writeFileSync(process.env.STUB_ARGS, JSON.stringify({ a, stdin }));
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
const cli = (args, extra = {}) => { const r = spawnSync(process.execPath, [POLICY, 'settings', ...args, '--root', T], { encoding: 'utf8', env: env(extra) }); return { code: r.status, out: `${r.stdout}${r.stderr}` }; };
function launch(target, text) {
  fs.rmSync(ARGS, { force: true });
  const r = spawnSync(process.execPath, [DISPATCH, target, text], { cwd: ROOT, encoding: 'utf8', timeout: 90_000, env: env() });
  let got = { a: [] }; try { got = JSON.parse(fs.readFileSync(ARGS, 'utf8')); } catch {}
  const up = readEvents(path.join(LOGS, `${target}.jsonl`)).filter(e => e.type === 'user_prompt').pop();
  return { code: r.status, out: `${r.stdout}${r.stderr}`, up, resumed: got.a.includes('--resume') ? got.a[got.a.indexOf('--resume') + 1] : null };
}
/** A session of `tokens`, its last model call `idle` seconds ago. */
function session(p, tokens, idle) {
  for (const f of fs.readdirSync(LOGS)) if (f.startsWith(`${p}.`)) fs.rmSync(path.join(LOGS, f), { force: true });
  fs.writeFileSync(path.join(LOGS, `${p}.session`), 'old-sid');
  fs.writeFileSync(path.join(LOGS, `${p}.jsonl`), jsonl([
    { type: 'user_prompt', text: 'travail en cours', timestamp: ago(idle + 100) },
    { type: 'system', subtype: 'init', session_id: 'old-sid' },
    { type: 'assistant', session_id: 'old-sid', timestamp: ago(idle), message: { content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 2, cache_read_input_tokens: tokens } } },
    { type: 'result', subtype: 'success', session_id: 'old-sid', num_turns: 1, duration_api_ms: 5, result: 'ok', timestamp: ago(idle) },
  ]));
}

section('La commande affiche les valeurs effectives et leur origine');
let c = cli([]);
ok(c.code === 0 && /maxIdleSeconds = 3600 \(défaut\)/.test(c.out) && /idleMinTokens = 80000 \(défaut\)/.test(c.out) && /maxTokens = 150000 \(défaut\)/.test(c.out) && /enabled = true \(défaut\)/.test(c.out) && /absent/.test(c.out), 'fichier absent : valeurs par défaut', c.out);
c = cli([], { ORCH_CONTEXT_MAX_TOKENS: '120000' });
ok(/maxTokens = 120000 \(ORCH_CONTEXT_MAX_TOKENS\)/.test(c.out), 'l’origine de la surcharge par l’environnement est affichée', c.out);

section('Une valeur invalide est refusée sans rien écrire');
for (const [k, v] of [['maxIdleSeconds', 'abc'], ['maxIdleSeconds', '10'], ['idleMinTokens', '-5'], ['maxTokens', '12.5'], ['enabled', 'peut-être'], ['inconnu', '3']]) {
  c = cli(['set', k, v]);
  ok(c.code !== 0 && !fs.existsSync(SETTINGS), `${k} = ${v} : refusé (code ${c.code}), aucun fichier`, c.out);
}

section('Une valeur valide est écrite et s’applique au lancement suivant, sans redémarrage');
session('M', 100_000, 1200); // idle 20 min: under the default hour
let x = launch('M', 'suite');
ok(x.resumed === 'old-sid', 'défaut (3 600 s) : session reprise', x.out.slice(-400));
c = cli(['set', 'maxIdleSeconds', '600']);
ok(c.code === 0 && /maxIdleSeconds = 600 \(fichier\)/.test(c.out), 'écrite, affichée avec son origine', c.out);
ok(JSON.parse(fs.readFileSync(SETTINGS, 'utf8')).maxIdleSeconds === 600 && !fs.readdirSync(T).some(f => f.startsWith(SETTINGS_FILE) && f !== SETTINGS_FILE), 'fichier JSON complet, aucun fichier temporaire laissé');
session('M', 100_000, 1200);
x = launch('M', 'suite');
ok(x.resumed === null && x.up?.context?.cause === 'idle', 'lancement suivant : la nouvelle valeur s’applique (session neuve)', JSON.stringify(x.up?.context));
ok(x.up?.context?.thresholds?.maxIdleSeconds === 600 && x.up.context.thresholdsOrigin?.maxIdleSeconds === 'fichier', 'la trace donne la valeur et son origine', JSON.stringify(x.up?.context));
c = cli(['set', 'maxTokens', '200000']);
ok(readSessionSettings(T, { ORCH_CONTEXT_MAX_TOKENS: '120000' }).settings.maxTokens === 120000, 'ORCH_CONTEXT_MAX_TOKENS reste prioritaire sur le plafond du fichier');
ok(readSessionSettings(T, {}).settings.maxTokens === 200000 && readSessionSettings(T, {}).settings.maxIdleSeconds === 600, 'sans elle, le fichier s’applique (les autres réglages gardés)');

section('Fichier endommagé : valeurs par défaut, avec une trace');
fs.writeFileSync(SETTINGS, '{ "maxIdleSeconds": 6');
let s = readSessionSettings(T, {});
ok(s.settings.maxIdleSeconds === 3600 && s.file === 'endommagé' && /endommagé/.test(s.problem || ''), 'défauts et problème signalé', JSON.stringify(s));
session('M', 100_000, 1200);
x = launch('M', 'suite');
ok(x.code === 0 && x.resumed === 'old-sid' && x.up?.context?.settingsFile === 'endommagé' && /endommagé/.test(x.up.context.settingsProblem || ''), 'le tour tourne avec les défauts et le dit dans sa trace', JSON.stringify(x.up?.context));
fs.writeFileSync(SETTINGS, JSON.stringify({ version: 1, maxIdleSeconds: 'beaucoup' }));
s = readSessionSettings(T, {});
ok(s.settings.maxIdleSeconds === 3600 && /maxIdleSeconds/.test(s.problem || ''), 'une valeur invalide dans le fichier : défaut pour elle, signalée', JSON.stringify(s));

section('Interrupteur coupé : les règles antérieures');
fs.rmSync(SETTINGS, { force: true });
c = cli(['set', 'enabled', 'false']);
ok(c.code === 0 && /enabled = false \(fichier\)/.test(c.out), 'coupé par la commande', c.out);
session('M', 100_000, 7200);
x = launch('M', 'suite');
ok(x.resumed === 'old-sid', 'grosse continuation inactive depuis 2 h : reprise (pas de règle d’inactivité)', JSON.stringify(x.up?.context));
session('M', 170_000, 30);
x = launch('M', 'suite');
ok(x.resumed === null && x.up?.context?.cause === 'size', 'le plafond des musiciens reste', JSON.stringify(x.up?.context));
session('chef', 170_000, 30);
x = launch('chef', 'Bonjour');
ok(x.resumed === 'old-sid', 'le chef sort des seuils (reprise, comme avant)', x.out.slice(-400));
c = cli(['set', 'enabled', 'true']);
session('chef', 170_000, 30);
x = launch('chef', 'Bonjour');
ok(x.resumed === null, 'rallumé : le chef au-delà du plafond repart à neuf');

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
