#!/usr/bin/env node
// User requirement (2026-10-20): « Fais une nouvelle application android
// Orchestrateur, qui prend en compte toutes les fonctionalites » — the Android
// app must keep parity with the web dashboard.
//
// Since 0.238.0 the app has its own repository (I:\Dev\orchestrateur-android, user
// decision of 2026-11-30, « oui »). docs/ANDROID-PARITY.md stays here as the coverage
// list; the checks that need the app's code (screens path#Symbol, JVM tests, « Plus »
// sections, version) moved to the app repo (tests/_test_parity.mjs). The app's version
// no longer has to be quoted here: it never blocks a server delivery.
//
// Static check of docs/ANDROID-PARITY.md against the server, no Gradle needed:
//  1. every feature row has a status (oui | partiel | non applicable), a reason when it
//     is not « oui », and a screen reference unless it is « non applicable »;
//  2. every dashboard script of public/ is covered by at least one row;
//  3. every /api route of the server is on the app's API contract
//     (docs/android-api-contract.json), or listed in « Routes sans écran » with a reason;
//  4. every route listed « sans écran » still exists on the server.
//
// owns: docs/ANDROID-PARITY.md
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadContract, serverRoutes } from './android-contract.mjs';

const ROOT = process.env.ORCH_PARITY_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = path.join(ROOT, 'docs', 'ANDROID-PARITY.md');

let ok = 0, ko = 0;
const t = (name, cond, extra = '') => { if (cond) ok++; else { ko++; console.log(`  KO  ${name}${extra ? ` — ${extra}` : ''}`); } };

if (!fs.existsSync(DOC)) { console.log('  KO  docs/ANDROID-PARITY.md absent'); process.exit(1); }
const doc = fs.readFileSync(DOC, 'utf8');

// ---- tables -----------------------------------------------------------------
function table(afterHeading) {
  const i = doc.indexOf(afterHeading);
  if (i < 0) return [];
  const lines = doc.slice(i).split('\n').slice(1);
  const rows = [];
  let started = false;
  for (const l of lines) {
    if (/^\s*\|/.test(l)) { started = true; rows.push(l); continue; }
    if (started) break;
    if (/^#{1,3} /.test(l)) break;
  }
  const cells = rows.map(r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim()));
  return cells.slice(2); // header + separator
}
const features = table('## Fonctionnalités');
const routesNoScreen = table('## Routes sans écran');
t('table des fonctionnalités présente et fournie', features.length >= 40, `${features.length} lignes`);

const STATUS = new Set(['oui', 'partiel', 'non applicable']);
const refs = (cell) => (cell.match(/`([^`]+)`/g) || []).map(s => s.slice(1, -1));
const sources = new Set();
for (const [num, feat, src, status, where, , note = ''] of features) {
  const label = `n° ${num} « ${feat} »`;
  t(`${label} : statut connu`, STATUS.has(status), status);
  if (status !== 'oui') t(`${label} : raison donnée pour « ${status} »`, note.replace(/[—-]/g, '').trim().length >= 10);
  refs(src).forEach(s => sources.add(s));
  if (status !== 'non applicable') t(`${label} : au moins un écran référencé`, refs(where).length > 0);
}

// ---- 2. every dashboard script is covered -----------------------------------
const scripts = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.js'));
for (const s of scripts) t(`script public/${s} couvert par au moins une ligne`, sources.has(s) || sources.has(`public/${s}`));

// ---- 3. every /api route on the app's contract or listed with a reason --------
const routes = serverRoutes(ROOT);
const contract = new Set(loadContract(ROOT).routes.map(r => `${r.method} ${r.path}`));
const listed = new Map(routesNoScreen.map(([r, why = '']) => [r.replace(/`/g, ''), why]));
const SKIP = /^(GET|POST) \/api\/llm-gateway\//; // internal gateway of codex runs (scripts/responses-gateway.mjs)
for (const r of routes) {
  if (SKIP.test(r)) continue;
  if (contract.has(r)) { ok++; continue; }
  const why = listed.get(r);
  t(`route ${r} : au contrat d'API de l'app (docs/android-api-contract.json) ou listée dans « Routes sans écran » avec sa raison`, why !== undefined && why.trim().length >= 10);
}
for (const r of listed.keys()) t(`route listée ${r} : existe encore côté serveur`, routes.has(r));

console.log(`\n${ok} ok, ${ko} KO`);
process.exit(ko ? 1 : 0);
