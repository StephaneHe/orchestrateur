#!/usr/bin/env node
// _test_android_contract.mjs — protects the user decision of 2026-11-30 (« oui » to « Je
// lance la séparation de l'app Android dans son propre dépôt, avec un musicien dédié
// « orchestrateur-android », un contrat d'API testé côté serveur et l'historique git
// conservé ? »): a server change must not break the companion app silently.
//
// On shipped code (scripts/android-contract.mjs, docs/android-api-contract.json):
//   1. the contract is the app's: at least 50 routes, none twice, each with its method;
//   2. every contract route is still declared by the server (same method, same path);
//   3. the field checker (also used by the HTTP journey `android-contract`) catches a
//      missing key, a missing key in an array element, and accepts an empty array;
//   4. the copy is identical to the app repo's api-contract.json when that repo is
//      reachable (ORCH_ANDROID_ROOT, default I:\Dev\orchestrateur-android);
//   5. the parity document lists no route of the contract among « Routes sans écran ».
// The fields served by a running server: HTTP journey `android-contract` of the non-regression.
// owns: docs/android-api-contract.json
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadContract, serverRoutes, missingRoutes, missingFields, appRepo } from './android-contract.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let fail = 0;
const ok = (c, l, d) => { if (!c) fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d !== undefined ? `\n      ${String(typeof d === 'string' ? d : JSON.stringify(d)).slice(0, 800)}` : ''}`); };

const contract = loadContract(ROOT);
const keys = contract.routes.map(r => `${r.method} ${r.path}`);
console.log('1. contract');
ok(contract.routes.length >= 50, `${contract.routes.length} routes dont dépend l'app`);
ok(new Set(keys).size === keys.length, 'aucune route en double');
ok(contract.routes.every(r => ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(r.method) && r.path.startsWith('/api/')), 'chaque route a sa méthode et un chemin /api');
ok(['GET /api/config', 'GET /api/pupitre', 'GET /api/version', 'GET /api/app-update', 'POST /api/dispatch'].every(k => keys.includes(k)), 'les routes vitales de l\'app sont au contrat (config, pupitre, version, app-update, dispatch)');

console.log('2. every contract route is served');
const missing = missingRoutes(contract, serverRoutes(ROOT));
ok(missing.length === 0, 'chaque route du contrat est encore déclarée par le serveur', `retirée(s) ou renommée(s) : ${missing.join(', ')} — l'app en dépend : garder la route, ou faire évoluer l'app d'abord (dépôt orchestrateur-android)`);
const mutated = missingRoutes({ routes: [{ method: 'GET', path: '/api/version' }, { method: 'GET', path: '/api/plus-servie' }] }, serverRoutes(ROOT));
ok(mutated.length === 1 && mutated[0] === 'GET /api/plus-servie', 'une route disparue est bien signalée', mutated);

console.log('3. field checker');
ok(missingFields({ projects: [{ name: 'a' }] }, ['projects', 'projects[].name']).length === 0, 'champs présents ⇒ rien');
ok(missingFields({ projects: [{ name: 'a' }, { path: 'x' }] }, ['projects[].name']).join() === 'projects[].name', 'un élément sans la clé ⇒ signalé');
ok(missingFields({}, ['version']).join() === 'version', 'clé absente ⇒ signalée');
ok(missingFields({ fleet: [] }, ['fleet', 'fleet[].name']).length === 0, 'tableau vide ⇒ accepté');
ok(missingFields([{ role: 'user' }, { text: 'x' }], ['[].role']).join() === '[].role', 'tableau de premier niveau : élément sans la clé ⇒ signalé');
ok(missingFields({ error: 'x' }, ['[].role']).join() === '[].role', 'objet au lieu du tableau attendu ⇒ signalé');

console.log('4. copy identical to the app repo');
const appFile = path.join(appRepo(), 'api-contract.json');
if (!fs.existsSync(appFile)) console.log(`  – NA : dépôt de l'app absent (${appFile}), copie non comparée`);
else ok(JSON.stringify(JSON.parse(fs.readFileSync(appFile, 'utf8'))) === JSON.stringify(contract), 'docs/android-api-contract.json identique à api-contract.json du dépôt de l\'app', 'recopier le contrat du dépôt de l\'app (c\'est lui qui décide de ce dont l\'app dépend)');

console.log('5. parity document');
const parity = fs.readFileSync(path.join(ROOT, 'docs', 'ANDROID-PARITY.md'), 'utf8');
const noScreen = parity.slice(parity.indexOf('## Routes sans écran')).split('\n').map(l => /^\| `([A-Z]+ \/api\/[^`]+)`/.exec(l)?.[1]).filter(Boolean);
const both = noScreen.filter(r => keys.includes(r));
ok(noScreen.length > 0 && both.length === 0, 'aucune route du contrat n\'est listée « sans écran »', both);

console.log(fail ? `\n${fail} échec(s)` : '\nOK');
process.exit(fail ? 1 : 0);
