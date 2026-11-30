// ============================================================================
// scripts/android-contract.mjs — the API contract of the Android companion app (0.238.0)
// ============================================================================
//
// User decision (2026-11-30, « oui »): the app has its own repository
// (I:\Dev\orchestrateur-android) and a server change must not break it silently.
// docs/android-api-contract.json is the server's copy of the app's api-contract.json:
// every /api route the app calls and the response fields it cannot do without (decoding
// fails or a screen goes empty without them). Checked by scripts/_test_android_contract.mjs
// (routes declared by the server, copy identical to the app's) and by the HTTP journey
// `android-contract` of regression.mjs (fields served by a running instance).
//
// Field syntax: `a` = key of the response object; `a[].b` = key b of every element of
// array a; `[].b` = key b of every element of a top-level array.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONTRACT_FILE = path.join('docs', 'android-api-contract.json');
/** The app's repository, where the canonical api-contract.json lives. */
export const appRepo = (env = process.env) => path.resolve(env.ORCH_ANDROID_ROOT || 'I:\\Dev\\orchestrateur-android');

export function loadContract(root = ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, CONTRACT_FILE), 'utf8'));
}

const walk = (d) => fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]) : [];

/** Every `METHOD /api/...` route declared by the server (server.js and the shipped scripts). */
export function serverRoutes(root = ROOT) {
  const files = [path.join(root, 'server.js'), ...walk(path.join(root, 'scripts')).filter(f => /\.mjs$/.test(f) && !/_test_|_regression/.test(path.basename(f)))];
  const routes = new Set();
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    for (const m of src.matchAll(/\bapp\.(get|post|put|delete|patch)\(\s*['"`](\/api\/[^'"`]+)['"`]/g)) routes.add(`${m[1].toUpperCase()} ${m[2]}`);
  }
  return routes;
}

/** Contract routes the server no longer declares (same method, same path). */
export function missingRoutes(contract, routes) {
  return (contract.routes || []).map(r => `${r.method} ${r.path}`).filter(k => !routes.has(k));
}

/** Pure: the contract fields a JSON response lacks (an empty array satisfies `a[].b`). */
export function missingFields(json, fields = []) {
  const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
  return fields.filter((f) => {
    const m = /^(?:(\w+))?\[\]\.(\w+)$/.exec(f);
    if (m) {
      const arr = m[1] ? (isObj(json) ? json[m[1]] : undefined) : json;
      return !Array.isArray(arr) || arr.some(e => !isObj(e) || !(m[2] in e));
    }
    return !isObj(json) || !(f in json);
  });
}
