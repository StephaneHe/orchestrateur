#!/usr/bin/env node
// ============================================================================
// scripts/_test_codex_health.mjs — a broken codex sandbox is told to the chef
// ============================================================================
//
// User request (2026-12-17), verbatim: « Il faudra aussi faire une analyse et
// agir pour que ça ne se reproduise pas » — the codex sandbox was down in
// session 0 for a day; no musician step said so, and it was only found when the
// prod rollout refused ten versions in a row.
//
// Protected (user requirement, never weakened without the user's agreement):
//   1. a `codex sandbox` probe that fails as on 2026-12-17 (« timed out after
//      15000ms connecting runner pipe-in ») sends the chef ONE explicit alert:
//      codex sandbox down in session 0, reboot needed, with the error received;
//   2. no repeat while the outage lasts (also after a server restart); a new
//      outage after a recovery alerts again;
//   3. a healthy sandbox says nothing; a probe that never returns is an outage;
//   4. the server runs the probe periodically by itself (it lives in session 0,
//      like the musicians).
// The codex binary is a double (CODEX_BIN): the real one is never run here.
//
//   node scripts/_test_codex_health.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs'; // no console window for child processes
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const t = (name, ok, extra = '') => { if (ok) { pass++; console.log(`  ✓ ${name}`); } else { fail++; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-health-'));

// The double: behaviour read from a mode file, each call journaled.
const modeFile = path.join(tmp, 'mode');
const callsFile = path.join(tmp, 'calls.ndjson');
const fake = path.join(tmp, 'fake-codex.mjs');
const ERROR = 'windows sandbox failed: timed out after 15000ms connecting runner pipe-in';
fs.writeFileSync(fake, `
import fs from 'node:fs';
fs.appendFileSync(${JSON.stringify(callsFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const mode = fs.readFileSync(${JSON.stringify(modeFile)}, 'utf8');
if (mode === 'ok') { console.log('Microsoft Windows [Version 10.0.26300.9974]'); process.exit(0); }
else if (mode === 'hang') { setTimeout(() => process.exit(0), 20_000); }
else { console.error(${JSON.stringify(ERROR)}); process.exit(1); }
`);
const setMode = (m) => fs.writeFileSync(modeFile, m);
const env = { ...process.env, CODEX_BIN: fake };

console.log('\n── 1. Bac à sable codex en panne : le chef est prévenu');
let H = null;
try { H = await import(pathToFileURL(path.join(ROOT, 'scripts', 'codex-health.mjs')).href); }
catch (e) { if (e.code !== 'ERR_MODULE_NOT_FOUND') throw e; }
t('une sonde de santé du bac à sable codex existe (scripts/codex-health.mjs, sweepCodexHealth)', typeof H?.sweepCodexHealth === 'function',
  'aucune sonde : la panne reste invisible jusqu’au refus de la mise en prod');

if (typeof H?.sweepCodexHealth === 'function') {
  const logsDir = path.join(tmp, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const sent = [];
  const sweep = (dir = logsDir, timeoutMs = 10_000) => H.sweepCodexHealth({
    root: ROOT, logsDir: dir, env, timeoutMs, log: () => {},
    enqueue: (msg) => { sent.push(msg); return `ticket-${sent.length}`; },
  });

  setMode('ko');
  await sweep();
  const calls = fs.existsSync(callsFile) ? fs.readFileSync(callsFile, 'utf8').trim().split('\n').map(JSON.parse) : [];
  t('la sonde lance « codex sandbox » (la commande qui échouait)', calls[0]?.[0] === 'sandbox', JSON.stringify(calls[0]));
  t('une alerte part vers le chef', sent.length === 1, `${sent.length} alerte(s)`);
  const text = sent[0]?.text || '';
  t('… elle nomme la panne : bac à sable codex hors service en session 0', /bac à sable codex hors service/i.test(text) && /session 0/i.test(text), text);
  t('… le remède : redémarrage du PC', /redémarr/i.test(text), text);
  t('… et l’erreur reçue', text.includes('connecting runner pipe-in'), text);

  console.log('\n── 2. Une alerte par panne');
  await sweep();
  await sweep();
  t('la panne qui dure n’est pas répétée (état relu sur disque)', sent.length === 1, `${sent.length} alerte(s)`);
  setMode('ok');
  await sweep();
  t('le rétablissement n’ajoute pas d’alerte de panne', sent.filter(m => /hors service/i.test(m.text)).length === 1);
  const before = sent.length;
  setMode('ko');
  await sweep();
  t('une nouvelle panne après rétablissement est signalée', sent.length === before + 1);

  console.log('\n── 3. Bac à sable sain ou sonde bloquée');
  const n = sent.length;
  setMode('ok');
  await sweep(path.join(tmp, 'logs-ok'));
  t('bac à sable sain : aucun message', sent.length === n);
  setMode('hang');
  await sweep(path.join(tmp, 'logs-hang'), 1_500);
  t('une sonde qui ne revient pas est une panne', sent.length === n + 1 && /hors service/i.test(sent.at(-1)?.text || ''));
}

console.log('\n── 4. Le serveur sonde de lui-même');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
t('server.js appelle la sonde périodiquement', /codex-health\.mjs/.test(server) && /setInterval\(\s*sweepCodexHealth/.test(server));

try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* temp dir */ }
console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
