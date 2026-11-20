#!/usr/bin/env node
// ============================================================================
// scripts/_test_artifacts.mjs — the « Artefacts » panel of each musician lists
// what it produced for the user, and NEVER source code, secrets or sensitive data
// (0.186.0)
// ============================================================================
// User request (2026-11-19, verbatim): « Orchestrateur: dans chaque onglet
// musicien, un panel artefact : tous les liens et les téléchargeables (apk,
// images créés, emails rédigés, ... pas de code source ! ) ».
//
// Protects scripts/artifacts.mjs (whitelist of deliverable types, refused folders,
// sensitive data, link cleaning, extraction from the turns' results and Write
// calls, incremental log reading, no duplicate, newest first, serving by id only)
// and the wiring of the route and of the tab. FICTIVE data in a temporary folder.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let pass = 0, fail = 0;
const ok = (c, m, d) => { if (c) { pass++; console.log(`  ✓ ${m}`); } else { fail++; console.log(`  ✗ ${m}${d !== undefined ? `\n      ${String(d).slice(0, 600)}` : ''}`); } };
const section = (s) => console.log(`── ${s}`);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const A = await import(pathToFileURL(path.join(ROOT, 'scripts', 'artifacts.mjs')).href);
const { kindOfFile, fileVerdict, cleanUrl, extractFromText, createArtifactIndex, KIND_EXTENSIONS } = A;

const CODE = ['a.js', 'a.mjs', 'a.cjs', 'a.ts', 'a.tsx', 'a.py', 'a.kt', 'a.kts', 'a.java', 'a.css', 'a.scss', 'a.html', 'a.htm',
  'a.json', 'a.yml', 'a.yaml', 'a.toml', 'a.gradle', 'a.sh', 'a.ps1', 'a.bat', 'a.go', 'a.rs', 'a.c', 'a.cpp', 'a.h', 'a.cs',
  'a.rb', 'a.php', 'a.sql', 'a.xml', 'a.svg', 'a.vue', 'a.properties', 'a.lock', 'a.env', 'a.ini', 'a.jsonl', 'a.log', 'a.zip'];

// ---------------------------------------------------------------------------
section('1. Types : une liste blanche de livrables, le code source n’y est jamais');
for (const n of CODE) ok(kindOfFile(n) === null, `pas un livrable : ${n}`);
const want = { 'app-release.apk': 'apk', 'x.aab': 'apk', 'affiche.PNG': 'image', 'photo.jpeg': 'image', 'film.mp4': 'video',
  'clip.mkv': 'video', 'voix.mp3': 'audio', 'son.wav': 'audio', 'cr.pdf': 'document', 'mail.docx': 'document',
  'brouillon-mail.md': 'document', 'whatsapp.txt': 'document', 'tableau.xlsx': 'document', 'message.eml': 'document' };
for (const [n, k] of Object.entries(want)) ok(kindOfFile(n) === k, `${n} → ${k}`, kindOfFile(n));
const listed = Object.values(KIND_EXTENSIONS).flat();
ok(!listed.some(e => CODE.map(c => c.split('.').pop()).includes(e)), 'aucune extension de code dans la liste blanche', listed.join(','));

// ---------------------------------------------------------------------------
section('2. Chemins refusés : code, tests, dépendances, secrets, données sensibles, docs du dépôt');
const R = ['I:\\Dev'];
const refused = [
  'I:\\Dev\\p\\src\\app.mjs', 'I:\\Dev\\p\\src\\logo.png', 'I:\\Dev\\p\\app\\src\\main\\res\\drawable\\ic.png',
  'I:\\Dev\\p\\tests\\fixture.pdf', 'I:\\Dev\\p\\node_modules\\x\\doc.pdf', 'I:\\Dev\\p\\public\\img\\fond.png',
  'I:\\Dev\\p\\.env', 'I:\\Dev\\p\\.env.local', 'I:\\Dev\\p\\secrets\\cle.txt', 'I:\\Dev\\p\\credentials.pdf', 'I:\\Dev\\p\\cookies.txt',
  'I:\\Dev\\p\\.git\\x.md', 'I:\\Dev\\psyprofile-data\\seance.pdf', 'I:\\psyprofile-data\\seances\\anonymise\\s1.txt',
  'I:\\Dev\\p\\.prive\\cr.pdf', 'I:\\Dev\\p\\notes.prive.md', 'I:\\Dev\\p\\dossier-privé\\a.pdf',
  'I:\\Dev\\p\\README.md', 'I:\\Dev\\p\\CHANGELOG.md', 'I:\\Dev\\p\\CLAUDE.md', 'I:\\Dev\\p\\TODO_LIST.md', 'I:\\Dev\\p\\docs\\USER_REQUIREMENTS.md',
  'I:\\Dev\\p\\docs\\TESTS.md', 'I:\\Dev\\p\\requirements.txt', 'I:\\Dev\\p\\.orchestrateur-callback.md',
  'I:\\Dev\\p\\.orchestrateur\\runs\\p-1\\plan.md', 'I:\\Dev\\p\\changelog.d\\t.md', 'C:\\Windows\\a.pdf', 'I:\\Dev\\p\\..\\x.pdf',
];
for (const p of refused) ok(!fileVerdict(p, { roots: R }).ok, `refusé : ${p}`, JSON.stringify(fileVerdict(p, { roots: R })));
for (const n of CODE) ok(!fileVerdict(`I:\\Dev\\p\\livrables\\${n}`, { roots: R }).ok, `code refusé même hors de src : ${n}`);
const accepted = ['I:\\Dev\\p\\livrables\\affiche.png', 'I:\\Dev\\p\\docs\\compte-rendu-reunion.md', 'I:\\Dev\\p\\brouillons\\mail-client.docx',
  'I:\\Dev\\p\\app\\build\\outputs\\apk\\release\\app-release.apk', 'I:\\Dev\\p\\.orchestrateur\\runs\\p-1\\image.png', 'I:\\Dev\\p\\out\\film.mp4'];
for (const p of accepted) ok(fileVerdict(p, { roots: R }).ok, `listé : ${p}`, JSON.stringify(fileVerdict(p, { roots: R })));

// ---------------------------------------------------------------------------
section('3. Liens : nettoyés, cliquables, jamais un fichier de code ni un secret');
ok(cleanUrl('https://exemple.org/page.html).') === 'https://exemple.org/page.html', 'ponctuation et parenthèse finales retirées', cleanUrl('https://exemple.org/page.html).'));
ok(cleanUrl('https://fr.wikipedia.org/wiki/A_(b)') === 'https://fr.wikipedia.org/wiki/A_(b)', 'parenthèse appariée gardée');
ok(cleanUrl('https://github.com/u/r/blob/main/src/app.mjs') === null, 'lien vers du code source refusé');
ok(cleanUrl('https://raw.githubusercontent.com/u/r/main/server.py') === null, 'fichier .py en ligne refusé');
ok(cleanUrl('http://127.0.0.1:7777/api/version') === null, 'route technique locale refusée');
ok(cleanUrl('javascript:alert(1)') === null && cleanUrl('file:///I:/Dev/a.pdf') === null, 'seuls http(s) et /downloads/ servent');
const tok = cleanUrl('http://100.64.1.2:7777/?token=abcdef0123&vue=film');
ok(tok && !/abcdef0123|token=/.test(tok) && /vue=film/.test(tok), 'paramètre secret retiré, le reste gardé', tok);
ok(cleanUrl('https://user:motdepasse@exemple.org/x') === 'https://exemple.org/x', 'identifiants retirés de l’URL', cleanUrl('https://user:motdepasse@exemple.org/x'));
ok(cleanUrl('/downloads/alpha/apk') === '/downloads/alpha/apk', 'lien /downloads/ gardé');

// ---------------------------------------------------------------------------
section('4. Extraction depuis le texte d’un résultat');
const text = [
  'Livré : `livrables/Compte rendu réunion.docx` et [[fichier:livrables/affiche.png]].',
  'Brouillon du mail : « I:\\Dev\\p\\brouillons\\mail client.md », film : out/film.mp4:12.',
  'Code modifié : `src/app.mjs`, voir https://exemple.org/frise.html, et https://exemple.org/frise.html encore.',
  'APK : /downloads/p/apk — page publiée http://100.64.1.2:8080/films/',
].join('\n');
const ex = extractFromText(text, { base: 'I:\\Dev\\p' });
for (const p of ['I:\\Dev\\p\\livrables\\Compte rendu réunion.docx', 'I:\\Dev\\p\\livrables\\affiche.png', 'I:\\Dev\\p\\brouillons\\mail client.md', 'I:\\Dev\\p\\out\\film.mp4']) {
  ok(ex.paths.includes(p), `chemin trouvé : ${p}`, ex.paths.join(' | '));
}
ok(!ex.paths.some(p => /app\.mjs$/.test(p)), 'un fichier de code cité n’est pas retenu', ex.paths.join(' | '));
ok(ex.urls.filter(u => u === 'https://exemple.org/frise.html').length === 1 && ex.urls.includes('/downloads/p/apk') && ex.urls.includes('http://100.64.1.2:8080/films/'), 'liens trouvés, sans doublon', ex.urls.join(' | '));
ok(!ex.paths.some(p => /exemple\.org/.test(p)), 'une URL n’est jamais prise pour un chemin');
ok(extractFromText('voir `notes/a.pdf`').paths.length === 0, 'chemin relatif sans projet : ignoré');
ok(extractFromText('voir `../autre/a.pdf` et `x/../../b.pdf`', { base: 'I:\\Dev\\p' }).paths.length === 0, 'chemin avec « .. » : jamais résolu');
ok(extractFromText('voir `ab/cd/e.pdf`', { base: 'I:\\Dev\\p' }).paths.length === 1, 'chemin ordinaire à plusieurs dossiers gardé');

// ---------------------------------------------------------------------------
section('5. Index : journaux du musicien + builds/, sans doublon, du plus récent au plus ancien');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'artefacts-'));
try {
  const proj = path.join(tmp, 'projets', 'p');
  const logs = path.join(tmp, 'logs');
  const builds = path.join(tmp, 'builds');
  const put = (rel, body = 'x') => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
  const old = new Date(Date.now() - 3600_000);
  const affiche = put('livrables/affiche.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  fs.utimesSync(affiche, old, old);
  const cr = put('livrables/compte-rendu.docx', 'docx');
  const mail = put('brouillons/mail-client.md', '# Brouillon\nBonjour…');
  put('src/app.mjs', 'export const x = 1;');
  put('.env', 'API_KEY=VALEUR-FICTIVE');
  put('README.md', '# p');
  put('livrables/.prive/journal.pdf', 'pdf');
  put('livrables/psyprofile-data/s.pdf', 'pdf');
  put('livrables/script.py', 'print(1)');
  fs.mkdirSync(path.join(builds, 'p'), { recursive: true });
  fs.writeFileSync(path.join(builds, 'p', 'latest.apk'), 'PK\u0003\u0004');
  fs.writeFileSync(path.join(builds, 'p', 'notes.json'), '{}');
  fs.mkdirSync(logs, { recursive: true });
  const ts = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const L = (evs) => fs.appendFileSync(path.join(logs, 'p.jsonl'), evs.map(e => JSON.stringify(e)).join('\n') + '\n');
  L([
    { type: 'user_prompt', text: 'Rédige le compte rendu de la réunion\n\n---\nRÈGLE DE FIN DE TOUR : …', timestamp: ts(30), orch_turn: 'T1' },
    { type: 'stream_event', event: { type: 'content_block_start' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: cr, content: '…' } }] }, timestamp: ts(29) },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: path.join(proj, 'src', 'app.mjs'), content: '…' } }] }, timestamp: ts(29) },
    { type: 'result', subtype: 'success', num_turns: 4, duration_api_ms: 900, timestamp: ts(28),
      result: `Fait : \`livrables/compte-rendu.docx\`, \`livrables/affiche.png\`, code \`src/app.mjs\`, \`.env\`, \`README.md\`, \`livrables/.prive/journal.pdf\`, \`livrables/psyprofile-data/s.pdf\`, \`livrables/script.py\`, \`livrables/absent.pdf\`. Page : https://exemple.org/frise.html et https://github.com/u/r/blob/main/src/app.mjs` },
    // A phantom result (replayed notification) is never read.
    { type: 'result', subtype: 'success', num_turns: 0, duration_api_ms: 0, result: 'https://exemple.org/fantome.html', timestamp: ts(27) },
  ]);
  let routes = [{ name: 'p', path: proj }];
  const idx = createArtifactIndex({ logsDir: logs, buildsDir: builds, projectsOf: () => routes, roots: [tmp] });
  let l = await idx.list('p');
  const names = l.items.map(i => i.name);
  ok(names.includes('compte-rendu.docx') && names.includes('affiche.png') && names.includes('latest.apk') && names.includes('exemple.org/frise.html'), 'docx, image, APK publiée et lien listés', names.join(', '));
  ok(!l.items.some(i => /\.(mjs|py|env|json)$|README|journal\.pdf|s\.pdf|absent|fantome|github/.test(i.name + (i.url || ''))), 'ni code, ni secret, ni donnée sensible, ni fichier absent, ni result fantôme', names.join(', '));
  ok(new Set(l.items.map(i => i.id)).size === l.items.length && names.filter(n => n === 'compte-rendu.docx').length === 1, 'aucun doublon (cité ET écrit = une entrée)');
  const dates = l.items.map(i => i.date);
  ok(dates.every((d, i) => i === 0 || String(dates[i - 1]) >= String(d)), 'du plus récent au plus ancien', dates.join(' > '));
  const crIt = l.items.find(i => i.name === 'compte-rendu.docx');
  ok(crIt.kind === 'document' && crIt.size === 4 && /Rédige le compte rendu/.test(crIt.origin.prompt) && !/RÈGLE DE FIN/.test(crIt.origin.prompt) && crIt.origin.turnId === 'T1', 'nom, type, taille, tour d’origine (sans les consignes)', JSON.stringify(crIt));
  ok(l.items.find(i => i.name === 'affiche.png').open === 'image' && l.items.find(i => i.name === 'latest.apk').kind === 'apk', 'aperçu d’image, type APK');
  ok(l.counts.link === 1 && l.counts.apk === 1 && l.counts.image === 1 && l.counts.document === 1, 'compte par type', JSON.stringify(l.counts));
  // Incremental: a new turn is read without rereading the log.
  L([{ type: 'user_prompt', text: 'Écris le brouillon du mail au client', timestamp: ts(5) },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: mail } }] }, timestamp: ts(4) },
    { type: 'result', subtype: 'success', num_turns: 2, duration_api_ms: 500, timestamp: ts(3), result: 'Brouillon prêt : `brouillons/mail-client.md`, et de nouveau `livrables/compte-rendu.docx`.' }]);
  l = await idx.list('p');
  const m = l.items.find(i => i.name === 'mail-client.md');
  ok(m && /brouillon du mail/.test(m.origin.prompt) && m.open === 'text', 'nouveau tour lu (brouillon de mail listé, aperçu texte)', JSON.stringify(m));
  ok(l.items.filter(i => i.name === 'compte-rendu.docx').length === 1, 'cité de nouveau : toujours une seule entrée');
  // Serving by id only.
  ok((await idx.find('p', m.id))?.path === mail, 'un artefact listé se retrouve par son id');
  ok(await idx.find('p', 'deadbeefdeadbeef') === null && await idx.find('inconnu', m.id) === null, 'id inconnu ou projet inconnu : rien');
  ok(await idx.list('inconnu') === null, 'projet inconnu : null (404)');
  // A file removed from the disk leaves the list.
  fs.rmSync(cr);
  l = await idx.list('p');
  ok(!l.items.some(i => i.name === 'compte-rendu.docx'), 'fichier supprimé : retiré de la liste');
  // A link (junction) out of the allowed roots is never followed.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'artefacts-dehors-'));
  try {
    fs.writeFileSync(path.join(outside, 'secret.pdf'), 'x');
    let linked = false;
    try { fs.symlinkSync(outside, path.join(proj, 'lien'), 'junction'); linked = true; } catch { /* no junction possible */ }
    if (linked) {
      L([{ type: 'result', subtype: 'success', num_turns: 1, duration_api_ms: 5, timestamp: ts(1), result: 'Voir `lien/secret.pdf`.' }]);
      l = await idx.list('p');
      ok(!l.items.some(i => i.name === 'secret.pdf'), 'fichier derrière une jonction : jamais listé');
      fs.unlinkSync(path.join(proj, 'lien'));
    }
  } finally { fs.rmSync(outside, { recursive: true, force: true }); }
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

// ---------------------------------------------------------------------------
// User request (2026-11-20): « j'essaie d'atteindre les fichiers pour vérifier les mises en
// page, et je suis sur l'application mobile. je ne vois pas d'onglet artefact […] corrige ».
// The layout checks were cited as FOLDERS, and the PDFs were cited 33 MB before the end
// of a 78 MB log (lost at the next restart with a 16 MB first read).
section('5b. Dossier cité : ses livrables directs ; index gardé sur disque entre deux redémarrages');
{
  const ex2 = extractFromText('Avant : `docs/verif/avant/` (11 images), « out\\x\\ », `a b/`, `../z/`, `/abs/`, `docs/plan.md`', { base: 'I:\\Dev\\p' });
  ok(JSON.stringify(ex2.dirs) === JSON.stringify(['I:\\Dev\\p\\docs\\verif\\avant', 'I:\\Dev\\p\\out\\x']),
    'seul un dossier écrit comme tel (cité, terminé par un séparateur) compte ; ni espace, ni « .. », ni racine', JSON.stringify(ex2.dirs));
  ok(extractFromText('voir `captures/`').dirs.length === 0, 'dossier relatif sans projet : ignoré');
}
const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'artefacts-dossier-'));
try {
  const proj = path.join(tmp2, 'projets', 'p');
  const logs = path.join(tmp2, 'logs');
  const state = path.join(logs, 'artifacts-index');
  const put = (rel, body = 'x') => { const f = path.join(proj, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
  for (let i = 1; i <= 3; i++) put(`docs/verif/avant/0${i}_page.png`, 'png');
  put('docs/verif/avant/rapport.pdf', 'pdf');
  put('docs/verif/avant/script.py', 'print(1)');
  put('docs/verif/avant/sous/cachee.png', 'png');
  put('src/captures/ecran.png', 'png');
  put('livrables/psyprofile-data/a.png', 'png');
  fs.mkdirSync(logs, { recursive: true });
  const ts = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const L = (evs) => fs.appendFileSync(path.join(logs, 'p.jsonl'), evs.map(e => JSON.stringify(e)).join('\n') + '\n');
  L([{ type: 'user_prompt', text: 'Vérifie la mise en page', timestamp: ts(20) },
    { type: 'result', subtype: 'success', num_turns: 3, duration_api_ms: 800, timestamp: ts(19),
      result: 'Captures : `docs/verif/avant/` ; code `src/captures/` ; `livrables/psyprofile-data/` ; dossier absent `docs/nulle-part/`.' }]);
  // Filler pushes the citation out of a small first-read window.
  L(Array.from({ length: 60 }, (_, i) => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { text: 'x'.repeat(200) + i } } })));
  const mk = (window) => createArtifactIndex({ logsDir: logs, buildsDir: path.join(tmp2, 'builds'), projectsOf: () => [{ name: 'p', path: proj }], roots: [tmp2], stateDir: state, window });
  const l = await mk(undefined).list('p');
  const names = l.items.map(i => i.name).sort();
  ok(JSON.stringify(names) === JSON.stringify(['01_page.png', '02_page.png', '03_page.png', 'rapport.pdf']),
    'dossier cité : ses images et son PDF, jamais son code, ni un sous-dossier, ni un dossier de code ou sensible', names.join(', '));
  ok(l.items.every(i => i.how === 'dossier cité' && /Vérifie la mise en page/.test(i.origin.prompt)), 'origine : le tour qui a cité le dossier');
  ok(fs.existsSync(path.join(state, 'p.json')), 'index écrit sous logs/artifacts-index/<projet>.json');
  // A new index (= server restart) with a first-read window that no longer reaches the citation.
  const again = await mk(1024).list('p');
  ok(again.total === 4, 'après un redémarrage, ce qui a été cité avant la fenêtre de lecture reste listé', String(again.total));
  const fresh = await createArtifactIndex({ logsDir: logs, buildsDir: path.join(tmp2, 'builds'), projectsOf: () => [{ name: 'p', path: proj }], roots: [tmp2], window: 1024 }).list('p');
  ok(fresh.total === 0, '(témoin : sans état gardé, la même fenêtre ne le voit pas)', String(fresh.total));
  fs.writeFileSync(path.join(state, 'p.json'), '{illisible');
  ok((await mk(undefined).list('p')).total === 4, 'état illisible : relu depuis le journal, sans erreur');
} finally { fs.rmSync(tmp2, { recursive: true, force: true }); }

// ---------------------------------------------------------------------------
section('6. Câblage : route lecture seule, service par id, onglet du volet');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const route = server.slice(server.indexOf("app.get('/api/project/:name/artifacts/file'"), server.indexOf("app.get('/api/project/:name/journal'"));
ok(/app\.get\('\/api\/project\/:name\/artifacts'/.test(server) && route.length > 0, 'routes GET /api/project/:name/artifacts et …/file');
ok(!/req\.query\.path/.test(route) && /artifactIndex\.find\(/.test(route), 'le fichier servi vient de la liste (id), jamais d’un chemin du client');
ok(!/app\.(post|put|delete)\('\/api\/project\/:name\/artifacts/.test(server), 'aucune route d’écriture');
const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
ok(/data-tab="artifacts"/.test(html) && /dive-pane dive-artifacts/.test(html), 'onglet « Artefacts » du volet d’un musicien');
const salle = fs.readFileSync(path.join(ROOT, 'public', 'salle.js'), 'utf8');
ok(/\/artifacts`/.test(salle) && /rel="noopener noreferrer"/.test(salle) && /download=1/.test(salle), 'liens cliquables (nouvel onglet) et téléchargement');

console.log(`\n${pass} OK, ${fail} KO`);
process.exit(fail ? 1 : 0);
