#!/usr/bin/env node
// ============================================================================
// scripts/sci-search.mjs — scientific databases from a musician's turn (0.187.0)
// ============================================================================
//
//   node scripts/sci-search.mjs "<query>" [--limit 8] [--json]
//   node scripts/sci-search.mjs verify <file.md> [--json]
//
// search: asks the orchestrator server (GET /api/sci/search), which holds the
// Semantic Scholar key; the key never reaches this process. Server absent or
// too old → direct keyless calls (shared rate limit, said in the output).
// verify: the same check the engine runs on the Recherche artefacts
// (Crossref / OpenAlex / arXiv need no key).
// ============================================================================

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { searchWorks, resultsMarkdown, verifyReferences } from './sci-sources.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const asJson = argv.includes('--json');
const positional = argv.filter((a, i) => !a.startsWith('--') && !['--limit'].includes(argv[i - 1]));

function viaServer(query, limit) {
  return new Promise((resolve) => {
    let token = '';
    try { token = fs.readFileSync(path.join(ROOT, '.token'), 'utf8').trim(); } catch { /* gate off */ }
    const port = Number(process.env.ORCH_PORT) || 7777;
    const req = http.get({ hostname: '127.0.0.1', port, path: `/api/sci/search?q=${encodeURIComponent(query)}&limit=${limit}`, headers: { 'X-Orchestrator-Token': token } }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => { try { const j = JSON.parse(body); resolve(res.statusCode === 200 && j.ok ? j : null); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(60_000, () => { try { req.destroy(); } catch {} resolve(null); });
  });
}

async function main() {
  if (positional[0] === 'verify') {
    const file = positional[1];
    if (!file || !fs.existsSync(file)) { console.error('usage : sci-search.mjs verify <fichier.md>'); process.exit(64); }
    const v = await verifyReferences(fs.readFileSync(file, 'utf8'));
    if (asJson) { console.log(JSON.stringify(v, null, 2)); process.exit(v.bad.length ? 1 : 0); }
    console.log(`${v.refs} référence(s) : ${v.checked.length} vérifiée(s), ${v.bad.length} introuvable(s) ou incohérente(s), ${v.unverifiable.length} non vérifiable(s) (service indisponible)${v.skipped ? `, ${v.skipped} au-delà de la limite` : ''}`);
    for (const b of v.bad) console.log(`✕ ligne ${b.line} — ${b.label} : ${b.why}`);
    for (const u of v.unverifiable) console.log(`? ligne ${u.line} — ${u.label} : ${u.why}`);
    process.exit(v.bad.length ? 1 : 0);
  }
  const query = positional.join(' ').trim();
  if (!query) { console.error('usage : sci-search.mjs "<requête>" [--limit 8] [--json] | verify <fichier.md>'); process.exit(64); }
  const limit = Math.max(1, Math.min(25, Number(flag('--limit')) || 8));
  let s = await viaServer(query, limit);
  let note = '';
  if (!s) { s = await searchWorks(query, { limit }); note = '(serveur de l’orchestrateur injoignable : appel direct, sans clé)'; }
  if (asJson) { console.log(JSON.stringify({ query: s.query, results: s.results, services: s.services, note: note || undefined }, null, 2)); return; }
  if (note) console.log(note);
  console.log(resultsMarkdown([s]));
}

main().catch((e) => { console.error(`sci-search : ${e.message}`); process.exit(1); });
