#!/usr/bin/env node
// ============================================================================
// scripts/_test_id_kinds.mjs — identifiers of the knowledge graph, notes,
// messages and requests are read by the dashboard (0.255.6)
// ============================================================================
//
// User request (2026-12-19): « Oui corrige, puis commit », after a survey of the
// identifiers the dashboard does not read yet: f-, k-, s- (knowledge graph),
// n- (notes and notifications), r- (requests registry).
//   1. scripts/id-resolve.mjs (f-/k-/s- through the real `kg.mjs ident` child
//      process) resolves one id of each prefix with its right type, from a
//      throw-away root; a well-formed unknown id stays « inconnu » with a clear
//      message; the shapes are the producers' own (never a copy).
//   1c. the vocabulary served to the dashboard publishes the producer modules' own
//      patterns (same source) and accepts a freshly produced id of each kind.
//   2. public/id-links.js links every such id once the vocabulary is loaded,
//      together with t- and the derived h- ids, and links nothing in ordinary
//      text (short words, hyphenated words, code, URLs, wrong lengths).
//   2b. without the server vocabulary only t- is linked; f-, k-, s-, n-, r- stay text
//      (the browser carries no copy of the patterns); a reloaded vocabulary makes
//      them linkable again.
// Imports the shipped code; nothing outside its temp folder is written.
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0, fail = 0;
const ok = (c, l) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}`); };
const imp = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

const { resolveId, idVocabulary, guessKinds } = await imp('scripts', 'id-resolve.mjs');
const kg = await imp('scripts', 'kg.mjs');
const notify = await imp('scripts', 'notify-spool.mjs');
await imp('public', 'id-links.js');
const L = globalThis.IdLinks;

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'idkinds-'));
const LOGS = path.join(TMP, 'logs');
const KGDIR = path.join(LOGS, 'kg');
// A test sandbox: like the real harness, the host carries the test-root variable, so the kg child targets TMP.
process.env.DISPATCH_ROOT_FOR_TESTS = TMP;
fs.mkdirSync(KGDIR, { recursive: true });
fs.mkdirSync(path.join(LOGS, 'requests'), { recursive: true });

const FACT = 'f-0123456789';
const REQ = 'r-20261219T100000-a1b2c3', NOTIFY = 'n-1766138400000-0a1b2c3d', NOTE = 'n-1a2b3c4d';
const derived = {
  nodes: { 'projet:alpha': { label: 'alpha' }, 'port:7777': { label: 'port 7777' } },
  facts: [{ id: FACT, s: 'projet:alpha', p: 'listens_on', o: 'port:7777', status: 'validated', origin: 'code', authority: 'live', source: { ref: 'config.json:3', key: 'config', quote: null } }],
  conflicts: [{ s: 'projet:alpha', p: 'listens_on', facts: [FACT], hint: 'deux ports annoncés', resolved: false }],
  stale: [{ reason: 'index', s: 'projet:alpha', ref: 'MEMORY.md:4', quote: 'ancienne ligne', truth: { ref: 'MEMORY.md:9' } }],
  pairs: [], coverage: {},
};
// Conflict and stale-line ids are computed by the producer: read them back instead of guessing.
const idx0 = kg.loadIndex(TMP, { derived: structuredClone(derived), events: [] });
const CONFLICT = idx0.derived.conflicts[0].key;
const staleId = kg.reviewQueue(idx0).items.find(i => i.kind === 'index')?.id;
fs.writeFileSync(path.join(TMP, 'model-routing.json'), JSON.stringify({ kg: { mode: 'shadow', ui: true } }));
fs.writeFileSync(path.join(KGDIR, 'derived.json'), JSON.stringify(derived));
fs.writeFileSync(path.join(LOGS, 'requests', `${REQ}.json`), JSON.stringify({ id: REQ, project: 'alpha', text: 'Corrige le bug', state: 'en_cours', kind: 'user', tasks: [], createdAt: '2026-12-19T10:00:00.000Z' }));
fs.mkdirSync(path.join(LOGS, 'notify-spool'), { recursive: true });
fs.writeFileSync(path.join(LOGS, 'notify-spool', `${NOTIFY}.json`), JSON.stringify({ notifyId: NOTIFY, project: 'alpha', text: 'Bonjour' }));

const ctx = { root: TMP, logsDir: LOGS, projects: [{ name: 'alpha', path: TMP }], conductor: 'chef', todoOf: () => [], pipelines: [], assignments: {},
  noteById: (id) => (id === NOTE ? { project: 'alpha', item: 't-aaaaaa', note: { id: NOTE, text: 'Une note', at: '2026-12-19T10:00:00', by: 'utilisateur' } } : null) };

console.log('\n── 1. Résolution côté serveur');
ok(kg.STALE_INDEX_ID_RE.test(staleId || ''), 'le motif s- accepte l’id produit pour la ligne d’index périmée');
ok(kg.CONFLICT_ID_RE.test(CONFLICT || ''), 'le motif k- accepte l’id produit pour le conflit');
const cases = [[FACT, 'fait'], [CONFLICT, 'conflit'], [staleId, 'indexperime'], [NOTIFY, 'notification'], [NOTE, 'note'], [REQ, 'requete']];
for (const [id, kind] of cases) {
  const r = await resolveId(id, '', ctx);
  ok(r.known === true && r.kind === kind && !!r.title, `${id} → ${kind}, connu, titre « ${String(r.title).slice(0, 40)} »`);
  ok(guessKinds(id)[0] === kind, `${id} : type deviné ${kind}`);
}
const unknown = [['f-ffffffffff', 'fait'], ['k-ffffffffff', 'conflit'], ['s-ffffffffff', 'indexperime'], ['n-1766138400000-ffffffff', 'notification'],
  ['n-ffffffff', 'note'], ['r-20200101T000000-ffffff', 'requete']];
for (const [id, kind] of unknown) {
  const r = await resolveId(id, '', ctx);
  ok(r.known === false && r.kind === kind && /ne le trouve pas/.test(r.message), `${id} inconnu mais typé ${kind}, message clair`);
  ok(r.ok === true && !!r.kindLabel && r.message.includes(id), `${id} inconnu : type lisible « ${r.kindLabel} » et message qui cite l’identifiant`);
}
{
  // A message already delivered (the common case: the spool is only a fallback) is no longer in the spool;
  // the overlay must still show its text and recipient, read back from the chef journal.
  const DELIVERED = 'n-1766138500000-1a2b3c4d';
  const TEXT = 'Message déjà remis : relance la livraison du lot 4';
  fs.writeFileSync(path.join(LOGS, 'chef.jsonl'), '\n' + JSON.stringify({ type: 'user_prompt', text: TEXT, timestamp: '2026-12-19T10:05:00.000Z', source: 'chef', notifyId: DELIVERED }) + '\n');
  const r = await resolveId(DELIVERED, '', ctx);
  ok(r.known === true && r.kind === 'notification', `${DELIVERED} remis : connu, type notification`);
  ok(r.title === TEXT && r.title !== 'Message envoyé à un musicien', 'message remis : le titre est le texte du message, pas le titre générique');
  ok(r.project === 'chef' && String(r.summary).includes(TEXT), 'message remis : destinataire et résumé lus dans le journal');
}
{
  // Delivered to a musician other than the chef (deliverNotify writes in the recipient's journal) and gone from the
  // spool: nothing names the recipient any more, so every musician's journal must be searched, not only the chef's.
  const OTHER = 'n-1766138600000-2b3c4d5e';
  const TEXT = 'Message remis à alpha : vérifie la migration';
  fs.writeFileSync(path.join(LOGS, 'alpha.jsonl'), '\n' + JSON.stringify({ type: 'user_prompt', text: TEXT, timestamp: '2026-12-19T10:06:00.000Z', source: 'chef', notifyId: OTHER }) + '\n');
  const r = await resolveId(OTHER, '', ctx);
  ok(r.known === true && r.kind === 'notification', `${OTHER} remis à un autre musicien que le chef : connu, type notification`);
  ok(r.project === 'alpha' && r.title === TEXT, 'message remis à alpha : destinataire alpha et texte lus dans son journal');
}
{
  // The journal search is bounded: a message can only be delivered after its creation, so a journal last modified
  // BEFORE the timestamp inside the id is never read (production has dozens of multi-MiB journals; a click on an
  // unknown id must not read them all on the server's main thread). A recent journal still finds its message.
  const STALE = 'n-1766138700000-3c4d5e6f';
  const old = path.join(LOGS, 'ancien.jsonl');
  fs.writeFileSync(old, '\n' + JSON.stringify({ type: 'user_prompt', text: 'Journal figé', timestamp: '2026-12-19T10:07:00.000Z', source: 'chef', notifyId: STALE }) + '\n');
  const before = new Date(1766138700000 - 86400000);
  fs.utimesSync(old, before, before);
  const r = await resolveId(STALE, '', ctx);
  ok(r.known === false && r.kind === 'notification', `${STALE} : un journal modifié avant la date de l'id n'est pas lu (id annoncé inconnu)`);
  const later = new Date(1766138700000 + 86400000);
  fs.utimesSync(old, later, later);
  const r2 = await resolveId(STALE, '', ctx);
  ok(r2.known === true && r2.project === 'ancien', `${STALE} : le même journal modifié après la date de l'id est lu et le message retrouvé`);
}
ok(kg.FACT_ID_RE.test(kg.factId({ s: 'a', p: 'b', o: 'c' })), 'le motif f- accepte ce que factId produit');
ok(notify.NOTIFY_ID_RE.test(notify.newNotifyId()), 'le motif n- (message) accepte ce que newNotifyId produit');
{
  const store = (await imp('scripts', 'todo-notes.mjs')).createNotesStore(path.join(TMP, 'producer-notes.json'));
  const made = store.add('alpha', 't-aaaaaa', 'note produite').note.id;
  ok((await imp('scripts', 'todo-notes.mjs')).NOTE_ID_RE.test(made), 'le motif n- (note) accepte ce que createNotesStore.add produit (' + made + ')');
  const req = (await imp('scripts', 'requests.mjs')).newRequestId();
  ok((await imp('scripts', 'requests.mjs')).REQUEST_RE.test(req), 'le motif r- accepte ce que newRequestId produit (' + req + ')');
}

{
  // kg.ui = off cuts the Memory tab, the banner and the routes: the identifier overlay must not leak the graph's facts either.
  console.log('\n── 1b. Onglet Mémoire désactivé (kg.ui = off)');
  fs.writeFileSync(path.join(TMP, 'model-routing.json'), JSON.stringify({ kg: { mode: 'shadow', ui: false } }));
  for (const [id, kind] of [[FACT, 'fait'], [CONFLICT, 'conflit'], [staleId, 'indexperime']]) {
    const r = await resolveId(id, '', ctx);
    ok(r.known === false && r.kind === kind, `${id} : avec kg.ui = off, l'overlay ne montre pas le fait (inconnu, typé ${kind})`);
  }
  fs.writeFileSync(path.join(TMP, 'model-routing.json'), JSON.stringify({ kg: { mode: 'shadow', ui: true } }));
  const back = await resolveId(FACT, '', ctx);
  ok(back.known === true, 'kg.ui rallumé : le fait est de nouveau décrit');
}

{
  // The vocabulary served to the dashboard carries the producers' own shapes: a freshly produced id is accepted
  // by the published pattern, which is the producer's pattern source (never a client copy).
  console.log('\n── 1c. Vocabulaire servi');
  const pats = idVocabulary(ctx).patterns || {};
  const fresh = { fait: kg.factId({ s: 'a', p: 'b', o: 'c' }), conflit: CONFLICT, indexperime: staleId, notification: notify.newNotifyId(), requete: (await imp('scripts', 'requests.mjs')).newRequestId() };
  for (const [kind, id] of Object.entries(fresh)) {
    ok(typeof pats[kind] === 'string' && new RegExp(`^(?:${pats[kind]})$`).test(id), `le motif publié « ${kind} » accepte l’id fraîchement produit ${id}`);
  }
  const noteId = (await imp('scripts', 'todo-notes.mjs')).createNotesStore(path.join(TMP, 'vocab-notes.json')).add('alpha', 't-aaaaaa', 'note').note.id;
  ok(typeof pats.note === 'string' && new RegExp(`^(?:${pats.note})$`).test(noteId), `le motif publié « note » accepte l’id de note produit ${noteId}`);
  ok(pats.fait === kg.FACT_ID_RE.source.replace(/^\^|\$$/g, ''), 'le motif publié « fait » est la source du motif du producteur');
  ok(pats.conflit === kg.CONFLICT_ID_RE.source.replace(/^\^|\$$/g, ''), 'le motif publié « conflit » est la source du motif du producteur');
  ok(pats.indexperime === kg.STALE_INDEX_ID_RE.source.replace(/^\^|\$$/g, ''), 'le motif publié « indexperime » est la source du motif du producteur');
  ok(pats.notification === notify.NOTIFY_ID_RE.source.replace(/^\^|\$$/g, ''), 'le motif publié « notification » est la source du motif du producteur');
  ok(pats.note === (await imp('scripts', 'todo-notes.mjs')).NOTE_ID_RE.source.replace(/^\^|\$/g, ''), 'le motif publié « note » est la source du motif du producteur');
  ok(pats.requete === (await imp('scripts', 'requests.mjs')).REQUEST_RE.source.replace(/^\^|\$/g, ''), 'le motif publié « requete » est la source du motif du producteur');
}

console.log('\n── 2. Liens dans le texte');
L.setVocab(idVocabulary(ctx));
const linked = (t) => [...L.linkify(t).matchAll(/data-idref="([^"]+)" data-idref-kind="([^"]*)"/g)].map(m => `${m[1]}|${m[2]}`);
for (const [id, kind] of [...cases, ['t-abc123', 'todo'], ['h-2a3b5c6bda', 'todo']]) {
  ok(linked(`voir ${id} puis`).includes(`${id}|${kind}`), `${id} devient un lien de type ${kind}`);
}
{
  // One displayed text carrying every recognised prefix: each id becomes a link of its own right type.
  const all = [...cases, ['t-abc123', 'todo'], ['h-2a3b5c6bda', 'todo']];
  const got = linked(all.map(([id]) => id).join(' ; '));
  ok(all.every(([id, kind]) => got.includes(`${id}|${kind}`)) && got.length === all.length, 'un texte portant les sept préfixes (t-, h-, f-, k-, s-, n-, r-) : chaque id devient un lien du bon type, sans lien en trop');
}
for (const text of ['un mot comme s-tu ou f-1 et k-ey', 'le non-ordinaire et r-20261219', 'n-12345678901234-ab', 'f-0123456789ab et xf-0123456789',
  '<pre>f-0123456789</pre>', '<a href="#">f-0123456789</a>', 'http://x.test/f-0123456789', 'a-f-0123456789', 'f-ghijklmnop', 'S-0123456789']) {
  ok(linked(text).length === 0, `aucun faux lien dans : ${text}`);
}
// Item 9: ordinary text stays text — short words, hyphenated compounds, code-ish contexts, URLs, wrong lengths.
{
  const real = [FACT, CONFLICT, staleId, REQ, NOTIFY, NOTE, 't-abc123', 'h-2a3b5c6bda'].filter(Boolean);
  for (const id of real) {
    ok(linked(id.slice(0, -1)).length === 0, `longueur incorrecte (un caractère de moins) : ${id.slice(0, -1)} reste du texte`);
    ok(linked(id + '0').length === 0, `longueur incorrecte (un caractère de plus) : ${id}0 reste du texte`);
    ok(linked(`mot-${id}`).length === 0 && linked(`${id}-suite`).length === 0, `mot composé à tiret autour de ${id} : aucun lien`);
    ok(linked(`https://exemple.test/${id}?x=1`).length === 0 && linked(`C:\\dossier\\${id}`).length === 0, `${id} dans une URL ou un chemin : aucun lien`);
  }
  for (const text of ['peut-être, c’est-à-dire, rez-de-chaussée', 'état-major et k-pop', 'un s-expression, un n-uplet, un r-value', 'le f-stop, le t-shirt, le h-index',
    'sous-titre, porte-clés, week-end', 'T-1234ab', 'F-0123456789', 'H-2a3b5c6bda', 'p-1, q-2, x-ray']) {
    ok(linked(text).length === 0, `texte ordinaire sans lien : ${text}`);
  }
}
L.setVocab({ projects: [], slots: [] });
// Item 10: before the vocabulary arrives, only the built-in t- form is linked; every other id stays text.
{
  const others = [FACT, CONFLICT, staleId, REQ, NOTIFY, NOTE].filter(Boolean);
  ok(others.every(id => linked(id).length === 0), 'sans le vocabulaire du serveur, f-, k-, s-, n-, r- ne sont pas liés (aucune copie du motif côté client)');
  ok(linked(`${FACT} t-abc123`).join() === 't-abc123|todo', 'sans le vocabulaire du serveur, seul t- est lié (aucune copie du motif côté client)');
  L.setVocab(idVocabulary(ctx));
  ok(others.every(id => linked(id).length === 1), 'le vocabulaire rechargé rend ces ids liables de nouveau');
  L.setVocab({ projects: [], slots: [] });
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
