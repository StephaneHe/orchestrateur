#!/usr/bin/env node
// ============================================================================
// scripts/_test_project_sites.mjs — the « Artefacts » tab always shows, first,
// the addresses of the project's own sites (management page, local site, API)
// (0.189.0)
// ============================================================================
// User report (2026-11-19, verbatim): « Je vois, par exemple pour
// gestion_demo, le panel Artefacts ne donne pas l'url du site créé en local
// pour sa gestion. C'est necessaire ».
//
// Protects scripts/project-sites.mjs: a site declared only by « default port
// NNNN » in the README (the gestion_demo case) is listed with a readable name;
// a local URL cited long ago (beyond the artifacts' 16 MB window) stays listed;
// declared services, tailscale serve (phone address), bound address and probe
// give the phone address and the state; no token ever in an address; tool output
// (test servers) and the orchestrator's own ports are not sites. Plus the wiring
// of the route and of the tab. FICTIVE data in a temporary folder.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}${d !== undefined ? `\n      ${String(d).slice(0, 600)}` : ''}`); } };
const section = (s) => console.log(`── ${s}`);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const S = await import(pathToFileURL(path.join(ROOT, 'scripts', 'project-sites.mjs')).href);
const { hostKind, cleanSiteUrl, docMentions, servicesOf, citedInEvent, serveMappings, listeners, mergeSites, createSiteIndex } = S;
const { LOG_WINDOW } = await import(pathToFileURL(path.join(ROOT, 'scripts', 'artifacts.mjs')).href);

const MACHINE = ['stephane', 'desktop-fictif'];
const DNS = 'stephane.tailnet-fictif.ts.net';

// The README line of gestion_demo (verbatim form), and other real shapes.
const README_GESTION = [
  '# Collection', '', '## Usage', '', '| Command | Purpose |', '|---------|---------|',
  '| `build-all`, `validate-ready` | Full build, gates |',
  '| `web [--host H] [--port P]` | Local dashboard (default port 8766) |', '',
].join('\n');
const README_OTHER = [
  '# Montage', '### Identification page (who is who)',
  'A local page. Address: **http://127.0.0.1:8642/** (bound to `127.0.0.1` only; port 8642).',
  '**On the phone (tailnet only)**: **https://stephane.tailnet-fictif.ts.net:8444/** — published by `tailscale serve`',
  '```', '# open http://localhost:4173/?token=SECRET-FICTIF', '```',
  'Orchestrator at http://127.0.0.1:7777/ and ephemeral http://127.0.0.1:54321/',
].join('\n');

// ---------------------------------------------------------------------------
section('1. Hôtes et adresses : ce PC seulement, jamais de jeton');
ok(hostKind('127.0.0.1') === 'loopback' && hostKind('localhost') === 'loopback' && hostKind('[::1]') === 'loopback', 'boucle locale');
ok(hostKind('stephane', { machineNames: MACHINE }) === 'machine' && hostKind('Stephane', { machineNames: MACHINE }) === 'machine', 'nom de ce PC');
ok(hostKind('100.113.1.2') === 'tailnet' && hostKind(DNS) === 'tailnet', 'adresse Tailscale');
ok(hostKind('exemple.org') === null && hostKind('192.168.1.10') === null && hostKind('100.1.2.3') === null, 'autre machine : pas un site du projet');
const c1 = cleanSiteUrl('http://user:pass@127.0.0.1:8766/gestion/?token=SECRET-FICTIF&page=2#access_token=XYZ', { machineNames: MACHINE });
ok(c1 && c1.port === 8766 && !/SECRET|XYZ|user|pass|token/.test(c1.url) && /page=2/.test(c1.url), 'jeton, identifiants et fragment secret retirés', c1?.url);
ok(cleanSiteUrl('http://0.0.0.0:3001/').url === 'http://127.0.0.1:3001/', '0.0.0.0 devient 127.0.0.1');
ok(cleanSiteUrl('ftp://127.0.0.1:21/') === null && cleanSiteUrl('https://exemple.org/') === null, 'non http(s) ou autre site : refusé');

// ---------------------------------------------------------------------------
section('2. README : « default port 8766 » de gestion_demo, URL locales, nom lisible');
const dc = docMentions(README_GESTION, 'README.md');
ok(dc.length === 1 && dc[0].port === 8766 && dc[0].name === 'Local dashboard' && dc[0].where === 'README.md:8', 'cas signalé ([projet]) : port 8766 nommé « Local dashboard »', JSON.stringify(dc));
const dm = docMentions(README_OTHER, 'README.md', { machineNames: MACHINE });
const ports = dm.map(m => m.port);
ok(dm.some(m => m.port === 8642 && m.name === 'Identification page'), 'nom tiré du titre de section', JSON.stringify(dm));
ok(dm.some(m => m.kind === 'tailnet' && m.port === 8444), 'adresse Tailscale gardée (port public de tailscale serve)');
ok(ports.includes(4173) && !JSON.stringify(dm).includes('SECRET'), 'adresse dans un bloc de code gardée, sans jeton');
ok(!ports.includes(54321), 'port éphémère (serveur de test) ignoré');

// ---------------------------------------------------------------------------
section('3. Services déclarés, journal, tailscale serve, netstat');
const sv = servicesOf({ operations: { services: { 'gestion-server': { argv: ['cmd', '/c', 'schtasks', '/Run', '/TN', 'gestion-server'], check: { url: 'http://127.0.0.1:7788/api/version' } } } } });
ok(sv.length === 1 && sv[0].port === 7788 && sv[0].name === 'gestion-server' && sv[0].task === 'gestion-server', 'service et tâche planifiée', JSON.stringify(sv));
const evResult = { type: 'result', result: 'Site prêt : http://stephane:3001/remote/ et http://127.0.0.1:3001/settings/?key=SECRET-FICTIF' };
const evTool = { type: 'user', message: { content: [{ type: 'tool_result', content: 'listening on http://127.0.0.1:39999/' }] } };
const evWrite = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { content: 'fetch("http://127.0.0.1:39998/")' } }, { type: 'text', text: 'Voir http://localhost:5000/' }] } };
const cr = citedInEvent(evResult, { machineNames: MACHINE });
ok(cr.length === 2 && cr.every(c => c.port === 3001) && !JSON.stringify(cr).includes('SECRET'), 'résultat d’un tour : adresses locales, sans secret', JSON.stringify(cr));
ok(citedInEvent(evTool).length === 0, 'sortie d’un outil (serveur de test) : jamais un site');
ok(citedInEvent(evWrite).map(c => c.port).join() === '5000', 'texte du model seulement, pas le code écrit');
const serve = serveMappings({ TCP: { 443: { HTTPS: true }, 8444: { HTTPS: true } }, Web: {
  [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:7788' } } },
  [`${DNS}:8444`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:8642' } } } } });
ok(serve.length === 2 && serve.find(s => s.target === 7788).front === `https://${DNS}/` && serve.find(s => s.target === 8642).front === `https://${DNS}:8444/`, 'tailscale serve : port public → port local', JSON.stringify(serve));
const ls = listeners('  TCP    0.0.0.0:3001   0.0.0.0:0   LISTENING   12\n  TCP    127.0.0.1:8642  0.0.0.0:0  LISTENING  13\n  TCP    [::]:5000  [::]:0  LISTENING  14\n  TCP    127.0.0.1:50000  127.0.0.1:3001  ESTABLISHED 15\n');
ok(ls.get(3001).has('all') && ls.get(8642).has('loopback') && ls.get(5000).has('all') && !ls.has(50000), 'adresses d’écoute lues', JSON.stringify([...ls].map(([p, s]) => [p, [...s]])));

// ---------------------------------------------------------------------------
section('4. Fusion par port : nom, adresse du téléphone, état');
const merged = mergeSites({
  project: 'demo', services: sv, docs: [...dc, ...dm], cited: [...cr, { ...cleanSiteUrl('http://127.0.0.1:7777/downloads/'), lastAt: '2026-01-01T00:00:00Z' }],
  serve, listening: ls, dnsName: DNS, probes: new Map([[3001, true], [8766, false]]),
});
const by = (p) => merged.find(s => s.port === p);
ok(by(7788)?.name === 'gestion-server' && by(7788).phoneUrl === `https://${DNS}/` && merged[0].port === 7788, 'service déclaré en tête, adresse https de tailscale serve');
ok(by(8642)?.phoneUrl === `https://${DNS}:8444/` && !merged.some(s => s.port === 8444), 'port public 8444 rattaché à son service local 8642');
ok(by(3001)?.state === 'up' && by(3001).phoneUrl === `http://${DNS}:3001/` && /vérifié/.test(by(3001).phoneHow) && by(3001).paths.map(p => p.path).join() === '/remote/,/settings/', 'écoute sur le réseau : adresse du téléphone vérifiée, pages citées', JSON.stringify(by(3001)));
ok(by(8766)?.state === 'down' && by(8766).name === 'Local dashboard' && by(8766).url === 'http://127.0.0.1:8766/' && /non vérifié/.test(by(8766).phoneHow), 'service arrêté : affiché « ne répond pas », adresse du téléphone non vérifiée');
ok(!merged.some(s => s.port === 7777), 'port de l’orchestrateur jamais attribué à un autre projet');
ok(mergeSites({ project: 'orchestrateur-dev', cited: [cleanSiteUrl('http://127.0.0.1:7778/')] }).length === 1, '… mais gardé pour l’orchestrateur lui-même');
const loop = mergeSites({ project: 'demo', docs: [{ port: 9100, url: null, kind: 'loopback', path: '/', name: null, where: 'README.md:1' }], listening: new Map([[9100, new Set(['loopback'])]]), dnsName: DNS });
ok(loop[0].phoneUrl === null && /127\.0\.0\.1/.test(loop[0].phoneNote) && loop[0].name === 'demo — port 9100', 'lié à 127.0.0.1 : pas d’adresse de téléphone, explication ; nom de repli');
ok(!/SECRET|token=|key=/.test(JSON.stringify(merged)), 'aucun secret dans les adresses');

// ---------------------------------------------------------------------------
section('5. Index réel : README du projet + journal ENTIER (citation ancienne), état mémorisé');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-sites-'));
try {
  const proj = path.join(tmp, 'projects', 'gestion_demo');
  fs.mkdirSync(path.join(proj, '.orchestrateur'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'README.md'), README_GESTION);
  fs.writeFileSync(path.join(proj, '.orchestrateur', 'pipeline.json'), '{"testCommand":"python -m pytest -q"}');
  const logs = path.join(tmp, 'logs');
  fs.mkdirSync(logs);
  const old = JSON.stringify({ type: 'result', subtype: 'success', result: 'Gestion : http://127.0.0.1:8770/admin/?token=SECRET-FICTIF', timestamp: '2026-01-02T03:04:05Z' });
  const filler = JSON.stringify({ type: 'stream_event', event: { delta: 'x'.repeat(4000) } });
  const lines = [old, ...Array.from({ length: Math.ceil((LOG_WINDOW + 1_000_000) / filler.length) }, () => filler)];
  fs.writeFileSync(path.join(logs, 'gestion_demo.jsonl'), lines.join('\n') + '\n');
  ok(fs.statSync(path.join(logs, 'gestion_demo.jsonl')).size > LOG_WINDOW, 'citation plus ancienne que la fenêtre des artefacts (16 Mo)');
  let probed = [];
  const env = { netstat: async () => '', tailscaleServe: async () => null, tailscaleStatus: async () => ({ Self: { DNSName: `${DNS}.`, HostName: 'stephane' } }),
    probe: async (u) => { probed.push(u); return false; } };
  const stateDir = path.join(logs, 'artifacts-sites');
  const projectsOf = () => [{ name: 'gestion_demo', path: proj }];
  const idx = createSiteIndex({ logsDir: logs, stateDir, projectsOf, env, firstScanWaitMs: 60_000 });
  const r = await idx.list('gestion_demo');
  const s8766 = r.sites.find(s => s.port === 8766), s8770 = r.sites.find(s => s.port === 8770);
  ok(r.historyScan === 'à jour' && s8766?.name === 'Local dashboard' && s8766.url === 'http://127.0.0.1:8766/', 'gestion_demo : l’adresse de gestion apparaît (README)', JSON.stringify(r.sites));
  ok(s8770 && s8770.paths[0]?.path === '/admin/' && s8770.lastCitedAt === '2026-01-02T03:04:05Z', 'adresse citée il y a longtemps toujours visible, avec sa date', JSON.stringify(s8770));
  ok(!JSON.stringify(r).includes('SECRET') && !/token=/.test(JSON.stringify(r)), 'pas de jeton dans l’URL');
  ok(s8766.state === 'down' && probed.includes('http://127.0.0.1:8766/'), 'état sondé sur l’adresse du PC');
  ok(fs.existsSync(path.join(stateDir, 'gestion_demo.json')), 'lecture de l’historique mémorisée (pas relue à chaque affichage)');
  ok((await idx.list('nope')) === null, 'projet inconnu : null');
  // A new process (server restart) reads the remembered state, then only the new lines.
  fs.appendFileSync(path.join(logs, 'gestion_demo.jsonl'), JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'API : http://localhost:8771/' }] }, timestamp: '2026-11-19T10:00:00Z' }) + '\n');
  const idx2 = createSiteIndex({ logsDir: logs, stateDir, projectsOf, env, firstScanWaitMs: 60_000 });
  const r2 = await idx2.list('gestion_demo');
  ok(r2.sites.some(s => s.port === 8770) && r2.sites.some(s => s.port === 8771), 'après redémarrage : ancienne citation gardée, nouvelle ajoutée');
  const st = JSON.parse(fs.readFileSync(path.join(stateDir, 'gestion_demo.json'), 'utf8'));
  ok(st.cited['http://127.0.0.1:8770/admin/']?.count === 1, 'lecture incrémentale : la ligne ancienne n’est pas recomptée', JSON.stringify(st.cited));
  // A first scan of a long history never holds the answer.
  const idx3 = createSiteIndex({ logsDir: logs, stateDir: path.join(logs, 'other-state'), projectsOf, env, firstScanWaitMs: 0 });
  const r3 = await idx3.list('gestion_demo');
  ok(r3.sites.some(s => s.port === 8766), 'première lecture en cours : le README est servi sans attendre', JSON.stringify(r3));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
section('6. Branchement : route des artefacts et onglet');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/createSiteIndex\(/.test(server) && /sites: sites\.sites/.test(server), 'GET /api/project/:name/artifacts sert « sites »');
const salle = fs.readFileSync(path.join(ROOT, 'public', 'salle.js'), 'utf8');
ok(/pane\.innerHTML = sitesHtml\(st\.data\) \+/.test(salle), 'adresses affichées en tête de l’onglet, avant les artefacts');
ok(/ds-pc/.test(salle) && /ds-phone/.test(salle) && /noopener noreferrer/.test(salle), 'adresse du PC et du téléphone cliquables');

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
