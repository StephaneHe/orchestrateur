#!/usr/bin/env node
// ============================================================================
// scripts/_test_doc_site.mjs — the fleet's documents web server (0.192.0)
// ============================================================================
// User requests (2026-11-20, verbatim): « Tu viens de me donner accès à un fichier
// index.html et je peux l'ouvrir quand je click dessus. A part que je ne peux l'ouvrir
// que comme fichier texte. Il faut, quand c'est ce genre de fichier, me le servir en
// http, ou le montrer en html. Il faut que je puisse le parcrourir et naviguer s'il
// contient des liens. » and « Pour les fichiers index.html et compagnies, peut-être que
// l'orchestrateur peut avoir un serveur web, donc le répertoire racine à servir
// contiendrait des liens symboliques (ou équivalent windows) dans un répertoire
// spécifique par musicien. […] Toutes les documentations, écritures, ... sauf code
// (équivalent des artefacts en fait) doivent apparaitre ici »
//
// Protects scripts/doc-site.mjs and its wiring in server.js: one folder per musician
// made of junctions to its documents folders (never its root, never its code), a
// junction removed without ever emptying its target, the http server on its own port
// (rendered pages with relative resources, listings without code, sandbox CSP, read-only,
// network guard, no traversal, no planted link, no secret), the URL of a cited page kept
// on the client's host. FICTIVE data only, in temporary folders.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}${d !== undefined ? `\n      ${String(d).slice(0, 600)}` : ''}`); } };
const section = (s) => console.log(`── ${s}`);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const D = await import(pathToFileURL(path.join(ROOT, 'scripts', 'doc-site.mjs')).href);
const SECRET = 'VALEUR-FICTIVE-JAMAIS-SERVIE';

const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'doc-site-')));
const roots = Object.freeze([tmp]);
const orch = path.join(tmp, 'orch');
const builds = path.join(orch, 'builds');
const psy = path.join(tmp, 'Dev', 'psy');
const other = path.join(tmp, 'Dev', 'autre');
const w = (p, s) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const maq = path.join(psy, 'docs', 'interfaces', '2026-11-20');
w(path.join(maq, 'index.html'), '<!doctype html><link rel="stylesheet" href="style.css"><h1>Maquettes</h1><a href="maquettes/ecran.html">écran</a>');
w(path.join(maq, 'style.css'), 'h1{color:red}');
w(path.join(maq, 'maquettes', 'ecran.html'), '<h2>Écran</h2><a href="../index.html">retour</a>');
fs.writeFileSync(path.join(maq, 'capture.png'), PNG);
w(path.join(maq, 'assets', 'app.js'), 'window.x = 1;');
w(path.join(psy, 'docs', 'CONCEPTION.md'), '# Conception fictive');
w(path.join(psy, 'docs', 'notes.py'), 'print(1)');
w(path.join(psy, 'docs', '.env'), `KEY=${SECRET}`);
w(path.join(psy, 'docs', 'src', 'code.js'), 'code');
w(path.join(psy, 'docs', 'privé', 'a.md'), 'données');
w(path.join(psy, 'docs', 'sans-index', 'a.pdf'), '%PDF-1.4 fictif');
w(path.join(psy, 'src', 'main.js'), 'source');
w(path.join(psy, 'README.md'), '# psy');
w(path.join(psy, 'out', 'rapport.pdf'), '%PDF-1.4 rapport');
w(path.join(psy, 'out', 'gros.mp4'), Buffer.alloc(1000, 7));
w(path.join(builds, 'psy', 'latest.apk'), 'apk');
w(path.join(other, 'docs', 'x.md'), '# autre');
w(path.join(other, 'secret.md'), SECRET);
const projects = [{ name: 'psy', path: psy }, { name: 'autre', path: other }];

// ---------------------------------------------------------------------------
section('1. Quels dossiers un musicien expose');
const o = { buildsDir: builds, roots };
const fv = (f) => D.folderVerdict(projects[0], f, o);
ok(fv(path.join(psy, 'docs')).ok && fv(path.join(psy, 'docs')).rel === 'docs', 'docs/ exposé');
ok(fv(path.join(builds, 'psy')).ok && fv(path.join(builds, 'psy')).rel === 'builds', 'builds/<musicien> exposé sous « builds »');
ok(!fv(psy).ok && /racine/.test(fv(psy).reason), 'jamais le dossier racine du projet', JSON.stringify(fv(psy)));
ok(!fv(path.join(psy, 'src')).ok && !fv(path.join(psy, 'docs', 'src')).ok && !fv(path.join(psy, 'node_modules', 'x')).ok && !fv(path.join(psy, 'tests')).ok, 'jamais un dossier du code, des tests ou des dépendances');
ok(!fv(path.join(psy, 'docs', 'privé')).ok, 'jamais des données sensibles');
ok(!fv(path.join(other, 'docs')).ok && !fv(path.join(builds, 'autre')).ok, 'jamais le dossier d’un autre musicien');
ok(!fv(path.join(psy, 'builds')).ok, 'nom « builds » réservé');
const plan = D.linkPlan(projects[0], [path.join(psy, 'docs', 'interfaces'), path.join(psy, 'docs'), path.join(psy, 'out'), path.join(psy, 'src'), psy, path.join(builds, 'psy')], o);
ok(JSON.stringify(plan.map(p => p.rel)) === JSON.stringify(['builds', 'docs', 'out']), 'un dossier couvre ses sous-dossiers ; refusés écartés', JSON.stringify(plan));

// ---------------------------------------------------------------------------
section('2. Adresses, en-têtes, plages');
const parsed = D.parseSitePath('/psy/docs/a%20b.html?x=1');
ok(parsed && parsed.segments.join('/') === 'psy/docs/a b.html' && !parsed.dir, 'chemin décodé, requête ignorée');
ok(D.parseSitePath('/psy/docs/').dir && D.parseSitePath('/').segments.length === 0, 'dossier à sa barre finale ; racine');
for (const bad of ['/psy/../x', '/psy/%2e%2e/x', '/psy/a%5c..%5cx', '/psy/a%2f..%2fx', '/psy/C%3A%5CWindows', '/psy/a//b', '/psy/./a', '/psy/a%00', '/psy/%E0%A4%A', '/psy/a.', 'x']) {
  ok(D.parseSitePath(bad) === null, `refusé : ${bad}`);
}
ok(D.siteUrl('100.1.2.3', 7790, ['psy', 'docs', 'a b.html']) === 'http://100.1.2.3:7790/psy/docs/a%20b.html' && D.siteUrl('::1', 1, ['p'], { dir: true }) === 'http://[::1]:1/p/', 'adresse sur l’hôte du client');
const csp = D.siteHeaders({ origin: 'http://127.0.0.1:7790', kind: 'page' })['Content-Security-Policy'];
ok(/^sandbox allow-scripts allow-popups allow-modals allow-downloads;/.test(csp) && !/allow-same-origin|allow-forms|allow-top-navigation/.test(csp), 'page : origine opaque, ni formulaire ni navigation du parent', csp);
ok(/connect-src 'none'/.test(csp) && /form-action 'none'/.test(csp) && /default-src 'none'/.test(csp) && csp.includes("img-src http://127.0.0.1:7790 data: blob:"), 'aucune requête de script ; ressources du site seulement');
ok(/^sandbox;/.test(D.siteHeaders({ origin: 'x', kind: 'listing' })['Content-Security-Policy']) && /^sandbox;/.test(D.siteHeaders({ origin: 'x', kind: 'file' })['Content-Security-Policy']), 'liste et fichiers : bac à sable sans script');
ok(!('Cross-Origin-Resource-Policy' in D.siteHeaders({ origin: 'x', kind: 'page' })), 'pas de CORP : une page en origine opaque charge ses propres CSS et images');
ok(JSON.stringify(D.parseRange('bytes=0-9', 100)) === '{"start":0,"end":9}' && JSON.stringify(D.parseRange('bytes=-10', 100)) === '{"start":90,"end":99}' && D.parseRange('bytes=200-', 100).invalid && D.parseRange('x', 100) === null, 'plages d’octets');

// ---------------------------------------------------------------------------
section('3. Jonctions : créées, retirées sans jamais vider leur cible');
const site = D.createDocSite({ root: orch, buildsDir: builds, projectsOf: () => projects, roots,
  foldersOf: async (p) => p.name === 'psy' ? [path.join(psy, 'out'), path.join(psy, 'src'), psy] : [] });
await site.syncAll();
const psyDir = path.join(orch, 'docs-site', 'psy');
const links = D.existingLinks(psyDir).map(l => l.rel).sort();
ok(JSON.stringify(links) === JSON.stringify(['builds', 'docs', 'out']), 'jonctions docs, builds, dossier d’un artefact', JSON.stringify(links));
ok(fs.lstatSync(path.join(psyDir, 'docs')).isSymbolicLink() && fs.existsSync(path.join(psyDir, 'docs', 'CONCEPTION.md')), 'docs-site/psy/docs → docs du projet');
ok(D.existingLinks(path.join(orch, 'docs-site', 'autre')).map(l => l.rel).join() === 'docs', 'autre musicien : son docs seulement');
// Removing a project from the fleet unlinks its folder; its files stay.
const before = fs.readdirSync(path.join(other, 'docs')).join();
await D.createDocSite({ root: orch, buildsDir: builds, projectsOf: () => [projects[0]], roots, foldersOf: async () => [path.join(psy, 'out')] }).syncAll();
ok(!fs.existsSync(path.join(orch, 'docs-site', 'autre')) && fs.readdirSync(path.join(other, 'docs')).join() === before && fs.existsSync(path.join(other, 'docs', 'x.md')), 'musicien retiré : son dossier du site part, ses fichiers restent');
// A vanished target: the link goes, nothing else.
const tmpDocs = path.join(psy, 'out2');
w(path.join(tmpDocs, 'a.md'), 'a');
D.syncProjectLinks(path.join(orch, 'docs-site'), projects[0], D.linkPlan(projects[0], [tmpDocs], o), o);
ok(fs.existsSync(path.join(psyDir, 'out2', 'a.md')), 'jonction ajoutée à la demande');
fs.rmSync(tmpDocs, { recursive: true });
D.syncProjectLinks(path.join(orch, 'docs-site'), projects[0], [], o);
ok(!fs.existsSync(path.join(psyDir, 'out2')) && fs.existsSync(path.join(psy, 'docs', 'CONCEPTION.md')), 'cible disparue : jonction retirée, rien d’autre');
ok(D.removeLink(path.join(psyDir, 'out')) && fs.existsSync(path.join(psy, 'out', 'rapport.pdf')), 'retirer une jonction ne touche jamais sa cible');
await site.syncAll();
// On demand: the folder of a cited page.
w(path.join(psy, 'maquettes-hors-docs', 'p.html'), '<p>x</p>');
const segs = site.exposeFile(path.join(psy, 'maquettes-hors-docs', 'p.html'));
ok(segs && segs.join('/') === 'psy/maquettes-hors-docs/p.html', 'page citée hors des dossiers exposés : son dossier exposé', JSON.stringify(segs));
ok(site.exposeFile(path.join(psy, 'docs', 'interfaces', '2026-11-20', 'index.html')).join('/') === 'psy/docs/interfaces/2026-11-20/index.html', 'page sous docs/ : déjà couverte');
ok(site.exposeFile(path.join(psy, 'index.html')) === null && site.exposeFile(path.join(psy, 'src', 'x.html')) === null && site.exposeFile(path.join(tmp, 'ailleurs.html')) === null, 'jamais : racine du projet, dossier du code, hors de tout musicien');

// ---------------------------------------------------------------------------
section('4. Serveur HTTP : pages rendues, navigation, refus');
const port = await site.listen(0, '127.0.0.1');
ok(Number.isInteger(port) && port > 0, `écoute sur son propre port (${port})`);
const base = `http://127.0.0.1:${port}`;
const get = async (u, init) => { const r = await fetch(base + u, { redirect: 'manual', ...init }); return { status: r.status, h: r.headers, body: await r.text() }; };
let r = await get('/');
ok(r.status === 200 && /href="psy\/"/.test(r.body) && /Jamais de code source/.test(r.body), 'racine : un dossier par musicien', r.body.slice(0, 300));
r = await get('/psy/');
ok(r.status === 200 && /href="docs\/"/.test(r.body) && /href="builds\/"/.test(r.body) && /href="out\/"/.test(r.body), 'dossier du musicien : ses dossiers exposés');
r = await get('/psy/docs/interfaces/2026-11-20');
ok(r.status === 301 && r.h.get('location') === '2026-11-20/', 'dossier sans barre finale : redirigé (liens relatifs justes)');
r = await get('/psy/docs/interfaces/2026-11-20/');
ok(r.status === 200 && /<h1>Maquettes<\/h1>/.test(r.body) && /text\/html/.test(r.h.get('content-type')), 'dossier avec index.html : la page rendue');
ok(/^sandbox allow-scripts/.test(r.h.get('content-security-policy')) && r.h.get('content-security-policy').includes(`img-src ${base} data:`) && r.h.get('referrer-policy') === 'no-referrer', 'page : bac à sable et ressources de ce site seulement', r.h.get('content-security-policy'));
r = await get('/psy/docs/interfaces/2026-11-20/style.css');
ok(r.status === 200 && r.body === 'h1{color:red}' && /text\/css/.test(r.h.get('content-type')), 'CSS relative servie');
r = await get('/psy/docs/interfaces/2026-11-20/maquettes/ecran.html');
ok(r.status === 200 && /Écran/.test(r.body), 'lien vers une autre page suivi');
r = await get('/psy/docs/interfaces/2026-11-20/capture.png');
ok(r.status === 200 && r.h.get('content-type') === 'image/png', 'image relative servie');
r = await get('/psy/docs/interfaces/2026-11-20/assets/app.js');
ok(r.status === 200 && /javascript/.test(r.h.get('content-type')), 'ressource de page (assets/) servie');
r = await get('/psy/docs/interfaces/2026-11-20/?liste');
ok(r.status === 200 && /index\.html/.test(r.body) && /capture\.png/.test(r.body) && /maquettes\//.test(r.body), '?liste : la liste du dossier', r.body);
ok(!/style\.css/.test(r.body), 'liste : jamais les ressources de page (css, js)');
r = await get('/psy/docs/');
ok(r.status === 200 && /CONCEPTION\.md/.test(r.body) && /sans-index\//.test(r.body) && !/notes\.py/.test(r.body) && !/\.env/.test(r.body) && !/href="src\//.test(r.body) && !/priv/.test(r.body), 'liste de docs : documents seulement, ni code, ni secret, ni sensible', r.body);
r = await get('/psy/docs/sans-index/');
ok(r.status === 200 && /a\.pdf/.test(r.body), 'dossier sans index.html : sa liste');
r = await get('/psy/docs/sans-index/a.pdf');
ok(r.status === 200 && r.h.get('content-type') === 'application/pdf' && !r.h.get('content-security-policy'), 'PDF servi (lecteur du navigateur)');
r = await get('/psy/out/gros.mp4', { headers: { Range: 'bytes=10-19' } });
ok(r.status === 206 && r.h.get('content-range') === 'bytes 10-19/1000' && r.body.length === 10, 'vidéo : plage d’octets');
r = await get('/psy/builds/latest.apk');
ok(r.status === 200 && /android/.test(r.h.get('content-type')), 'APK de builds/');
for (const [u, want, what] of [
  ['/psy/docs/notes.py', 404, 'fichier de code (.py)'], ['/psy/docs/.env', 403, 'secret'], ['/psy/docs/src/code.js', 403, 'dossier du code'],
  ['/psy/docs/privé/a.md', 403, 'données sensibles'], ['/psy/docs/../README.md', 404, '« .. »'], ['/psy/docs/%2e%2e/README.md', 404, '« .. » encodé'],
  ['/psy/docs/..%5cREADME.md', 404, 'séparateur encodé'], ['/psy/README.md', 404, 'racine du projet'], ['/psy/src/main.js', 404, 'code hors des dossiers exposés'],
  ['/autre/secret.md', 404, 'fichier à la racine d’un autre musicien'], ['/inconnu/', 404, 'musicien inconnu']]) {
  r = await get(u);
  ok(r.status === want && !r.body.includes(SECRET), `refusé (${want}) : ${what}`, `${r.status} ${r.body.slice(0, 120)}`);
}
r = await get('/psy/docs/CONCEPTION.md', { method: 'POST', body: 'x' });
ok(r.status === 405, 'lecture seule : POST refusé');
r = await get('/psy/docs/CONCEPTION.md', { method: 'HEAD' });
ok(r.status === 200 && r.body === '', 'HEAD servi sans corps');
// A link planted by hand (not one we would make) is never followed.
fs.symlinkSync(other, path.join(psyDir, 'piege'), 'junction');
r = await get('/psy/piege/secret.md');
ok(r.status === 403 && !r.body.includes(SECRET), 'jonction plantée vers un autre dossier : refusée');
D.removeLink(path.join(psyDir, 'piege'));
ok(fs.existsSync(path.join(other, 'secret.md')), 'sa cible intacte après retrait');
// The network guard of the dashboard.
const closed = D.createDocSite({ root: orch, buildsDir: builds, projectsOf: () => projects, roots, isAllowed: () => false });
const p2 = await closed.listen(0, '127.0.0.1');
const r2 = await fetch(`http://127.0.0.1:${p2}/psy/docs/CONCEPTION.md`);
ok(r2.status === 403, 'client hors boucle locale / Tailscale : 403');
// URL of a cited page: on the host the client used.
ok(site.urlOf(path.join(maq, 'index.html'), '100.64.1.2') === `http://100.64.1.2:${port}/psy/docs/interfaces/2026-11-20/index.html`, 'adresse d’une page citée : hôte du client, port du site');
ok(site.urlOf(path.join(psy, 'docs', 'notes.py'), '127.0.0.1') === null && site.projectUrl('psy', '127.0.0.1') === `http://127.0.0.1:${port}/psy/`, 'pas d’adresse pour du code ; adresse du dossier du musicien');

// ---------------------------------------------------------------------------
section('5. Branchement dans le serveur et le bac à sable');
const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/import \{ createDocSite, DEFAULT_DOC_PORT, isHtmlFile \} from '\.\/scripts\/doc-site\.mjs'/.test(srv) && !/html-view/.test(srv) && !/app\.use\(VIEW_PREFIX/.test(srv), 'serveur : site des documents, plus de route /view/ sur le port du tableau de bord');
ok(/isAllowed: \(addr\) => networkGuard\.isAllowed\(addr\)/.test(srv), 'même garde réseau que le tableau de bord');
ok(/docSite\.urlOf\(f\.path, req\.hostname\)/.test(srv) && /res\.json\(withView\(hit\.body\)\)/.test(srv), 'identify : adresse calculée à chaque requête (jamais celle d’un autre client en cache)');
ok(/docSite: docSite\.projectUrl\(/.test(srv) && /app\.get\('\/api\/doc-site'/.test(srv), 'artefacts et menu : lien vers le dossier du musicien');
ok(/ORCH_DOC_PORT: '0'/.test(fs.readFileSync(path.join(ROOT, 'scripts', '_regression_sandbox.mjs'), 'utf8')), 'bac à sable : port libre, jamais celui de la prod');
ok(/^docs-site\/$/m.test(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')), 'docs-site/ ignoré par git');
const idl = fs.readFileSync(path.join(ROOT, 'public', 'id-links.js'), 'utf8');
ok(/idov-page/.test(idl) && /\^https\?:/.test(idl), 'tableau de bord : « Ouvrir la page » vers le site');

await new Promise(r => setTimeout(r, 50));
try { D.removeLink(path.join(orch, 'docs-site', 'psy', 'docs')); } catch {}
console.log(`\n${pass} OK, ${fail} KO`);
// Clean: unlink every junction first, then the temporary folder.
for (const d of ['psy', 'autre']) for (const l of D.existingLinks(path.join(orch, 'docs-site', d))) D.removeLink(l.linkPath);
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(fail ? 1 : 0);
