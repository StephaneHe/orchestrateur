// User requirement 2026-11-16: « Les tags sur les messages ne sont pas exactes
// du tout. Je vois par exemple très peu de message dédiés à [projet], et aucun
// ne lui correspond ». Protects the musicians attached to each message of the
// chef thread (scripts/chat-tags.mjs, served by /api/conductor-chat) and the
// « Messages de » filter that reads them (public/chat-filter.js; Android mirror
// ui/fleet/ChatFilterRule.kt, JVM test ChatFilterRuleTest). Replays, with
// fictional names, the shape of the real thread of 2026-11-15: the chef launches
// tasks through its own scripts (no `dispatch.mjs` in the command), wakes are
// hidden, system notifications name their project only by run id or header.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tagEvents, fleetIndex, linkedProjects, systemProjects, requestTurnTasks, runProjectReader, resolveProject, taggedWith, countTagged } from './chat-tags.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await import(pathToFileURL(path.join(ROOT, 'public', 'chat-filter.js')).href);
const CF = globalThis.ChatFilter;

let pass = 0, fail = 0;
const ok = (cond, label) => { if (cond) { pass++; console.log('  ok  ' + label); } else { fail++; console.log('  KO  ' + label); } };
const J = (x) => JSON.stringify(x);

const idx = fleetIndex(['chef', 'Alpha-Job', 'beta', 'gamma'], 'chef');

console.log('1. message → musicians (the real shapes)');
const runs = { 'p-20261115T085905-523e68': 'Alpha-Job' };
const tasks = { 'T-ask': ['Alpha-Job'], 'T-relay': [] };
const ev = Object.freeze([
  /*0*/ { orch_turn: 'T-ask', type: 'user_prompt', text: 'Où en est le travail ?', timestamp: 't' },
  /*1*/ { orch_turn: 'T-ask', type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'cd /i/Dev/Chef && node launch-seq.mjs' } }] } },
  /*2*/ { orch_turn: 'T-ask', type: 'assistant', message: { content: [{ type: 'text', text: 'Je relance le rédacteur.' }] } },
  /*3*/ { orch_turn: 'T-ask', type: 'result', subtype: 'success' },
  /*4*/ { type: 'notification', subtype: 'musician_done', source: 'Alpha-Job', text: '[Alpha-Job] Tour terminé.' },
  /*5*/ { type: 'user_prompt', source: 'Alpha-Job', text: '## Alpha-Job : livré' },
  /*6*/ { orch_turn: 'T-wake', type: 'user_prompt', source: 'wake', text: '[CALLBACK_WAKE lot=2 gen=1]\nFais le point.\n\n— Alpha-Job ✓ 10m57 · $2.98\n  fait\n— gamma ✕ 1m00\n  échec' },
  /*7*/ { orch_turn: 'T-wake', type: 'assistant', message: { content: [{ type: 'text', text: 'Point : le rédacteur est livré.' }] } },
  /*8*/ { orch_turn: 'T-wake', type: 'result', subtype: 'success' },
  /*9*/ { orch_turn: 'T-other', type: 'user_prompt', text: 'La page de la psy est lente' },
  /*10*/ { orch_turn: 'T-other', type: 'assistant', message: { content: [{ type: 'text', text: 'Le service [[projet:BETA]] ne répond plus.' }] } },
  /*11*/ { orch_turn: 'T-other', type: 'result', subtype: 'success' },
  /*12*/ { orch_turn: 'T-relay', type: 'user_prompt', text: '[NEEDS_CHEF_INPUT_FROM:Alpha-Job] Quel modèle ?' },
  /*13*/ { orch_turn: 'T-relay', type: 'assistant', message: { content: [{ type: 'text', text: '[ANSWER] Opus.' }] } },
  /*14*/ { orch_turn: 'T-relay', type: 'result', subtype: 'success' },
  /*15*/ { type: 'user_prompt', source: 'pipeline-defect', text: '[DÉFAUT — Alpha-Job — p-20261115T085905-523e68] ⚑ 4 défaut(s)' },
  /*16*/ { type: 'user_prompt', source: 'permission', text: '[AUTORISATION EN ATTENTE] Alpha-Job attend la décision' },
  /*17*/ { type: 'user_prompt', source: 'service-rollout', text: 'beta : service beta-server redémarré' },
  /*18*/ { type: 'user_prompt', source: 'service-rollout', about: 'gamma', text: 'gamma : service redémarré' },
  /*19*/ { type: 'user_prompt', source: 'prod-jump', text: 'prod-jump v0.182.3 — TERMINÉ' },
  /*20*/ { type: 'user_prompt', text: '@beta relance les tests' },
  /*21*/ { type: 'user_prompt', source: 'shortcut→gamma', text: 'msg' },
  /*22*/ { type: 'notification', subtype: 'musician_question', source: 'beta', text: 'Laquelle ?' },
]);
const { tags, wakeTurns } = tagEvents(ev, { idx, turnTasks: (t) => tasks[t] || [], runProject: (r) => runs[r] || null });
ok(J(tags[0]) === '["Alpha-Job"]', 'user message → musician its chef turn launched a task for (request registry), even without `dispatch.mjs` in the command');
ok(J(tags[3]) === '["Alpha-Job"]', 'chef reply → musicians launched in that turn');
ok(J(tags[4]) === '["Alpha-Job"]' && J(tags[5]) === '["Alpha-Job"]', 'musician report (notification and sourced prompt) → that musician');
ok(J(tags[6]) === '["Alpha-Job","gamma"]' && J(tags[8]) === '["Alpha-Job","gamma"]', 'wake prompt and its reply → the woken musicians');
ok(wakeTurns.has('T-wake') && !wakeTurns.has('T-ask'), 'wake turns are known (the client gives them their « prend en compte »)');
ok(J(tags[9]) === '[]', 'next user message: NOT the musicians of the previous turn (the old bug)');
ok(J(tags[11]) === '["beta"]', 'reply citing [[projet:BETA]] → beta (identifier, any case), not Alpha-Job');
ok(J(tags[12]) === '["Alpha-Job"]' && J(tags[14]) === '["Alpha-Job"]', 'relayed question and its answer → the asking musician');
ok(J(tags[15]) === '["Alpha-Job"]', 'pipeline defect → project of its run (run.json)');
ok(J(tags[16]) === '["Alpha-Job"]' && J(tags[17]) === '["beta"]', 'legacy system headers (permission, service restart) → their project');
ok(J(tags[18]) === '["gamma"]', 'notification with `about` → that project');
ok(J(tags[19]) === '[]', 'notification about no musician → none');
ok(J(tags[20]) === '["beta"]' && J(tags[21]) === '["gamma"]' && J(tags[22]) === '["beta"]', '@mention, shortcut and musician question');
ok(J(tags[1]) === undefined && J(tags[2]) === undefined, 'chef activity is not a message (no tags)');
ok(J(linkedProjects('voir [[projet:chef]] et [[projet:inconnu]] et [[gamma]]', idx)) === '[]', 'links: never the chef, never an unknown name, only the projet: prefix');
ok(J(systemProjects({ source: 'pipeline', text: 'je parle de beta' }, idx)) === '[]', 'free text never attributes (no word search)');

// User requirement 2026-11-19 (« oui »): « Et pourquoi ce message (ta question)
// n'est pas taggé [projet] ? » — a chef reply naming no musician inherits the
// musicians of the user message it answers, and a quoted user reply inherits
// those of the message it quotes; named musicians win; nothing → nothing.
console.log('1b. inheritance: reply → the message it answers');
const idx2 = fleetIndex(['chef', 'Icon-Desk', 'beta', 'gamma'], 'chef');
const Q = 'C\'est pour le mode enfant seulement, ou aussi pour le mode normal ?';
const ev2 = Object.freeze([
  /*0*/ { orch_turn: 'U1', type: 'user_prompt', text: 'icon-desk : pas de dossiers d\'icones, seulement les icones, et plus grosses' },
  /*1*/ { orch_turn: 'U1', type: 'assistant', message: { content: [{ type: 'text', text: `NEEDS_USER_INPUT: ${Q}` }] } },
  /*2*/ { orch_turn: 'U1', type: 'result', subtype: 'success', result: `NEEDS_USER_INPUT: ${Q}` },
  /*3*/ { orch_turn: 'U2', type: 'user_prompt', text: `Je réponds à ton message précédent :\n> NEEDS_USER_INPUT: ${Q}\n\nLes deux` },
  /*4*/ { orch_turn: 'U2', type: 'assistant', message: { content: [{ type: 'text', text: 'Compris, je transmets.' }] } },
  /*5*/ { orch_turn: 'U2', type: 'result', subtype: 'success' },
  /*6*/ { orch_turn: 'U3', type: 'user_prompt', text: `> [chef] NEEDS_USER_INPUT: ${Q.slice(0, 40)}…\n\nmode normal aussi` },
  /*7*/ { orch_turn: 'U3', type: 'result', subtype: 'success', result: 'Noté.' },
  /*8*/ { orch_turn: 'U4', type: 'user_prompt', text: 'Bonjour, quoi de neuf ?' },
  /*9*/ { orch_turn: 'U4', type: 'result', subtype: 'success', result: 'Rien de particulier.' },
  /*10*/ { orch_turn: 'U5', type: 'user_prompt', text: `Je réponds à ton message précédent :\n> ${Q}\n\n@beta fais pareil chez toi` },
  /*11*/ { orch_turn: 'U5', type: 'result', subtype: 'success', result: 'Je relaie à beta.' },
  /*12*/ { orch_turn: 'U6', type: 'user_prompt', text: 'icon-desk : et la couleur ?' },
  /*13*/ { orch_turn: 'U6', type: 'result', subtype: 'success', result: 'Le service [[projet:gamma]] gère les thèmes.' },
  /*14*/ { orch_turn: 'U7', type: 'user_prompt', text: 'Je réponds à ton message précédent :\n> Un message qui n\'existe plus dans le fil\n\nok' },
  /*15*/ { orch_turn: 'U7', type: 'result', subtype: 'success', result: 'Très bien.' },
  /*16*/ { orch_turn: 'U8', type: 'user_prompt', text: 'Note : rien à voir' },
  /*17*/ { orch_turn: 'U8', type: 'result', subtype: 'success', result: 'Noté.' },
  /*18*/ { orch_turn: 'U9', type: 'user_prompt', text: 'Réponse pour beta à sa question « Laquelle ? » : la première' },
  /*19*/ { orch_turn: 'U9', type: 'result', subtype: 'success', result: 'Transmis.' },
]);
const t2 = tagEvents(ev2, { idx: idx2 }).tags;
ok(J(t2[0]) === '["Icon-Desk"]', 'the exact case: « icon-desk : … » → Icon-Desk (leading fleet name, any case)');
ok(J(t2[2]) === '["Icon-Desk"]', 'the exact case: the chef question citing no project → Icon-Desk (inherited from the message it answers)');
ok(J(t2[3]) === '["Icon-Desk"]' && J(t2[5]) === '["Icon-Desk"]', 'web quoted reply to that question → Icon-Desk, and the chef reply to it too');
ok(J(t2[6]) === '["Icon-Desk"]' && J(t2[7]) === '["Icon-Desk"]', 'Android quoted reply (one line, cut with …) → Icon-Desk');
ok(J(t2[8]) === '[]' && J(t2[9]) === '[]', 'no project deducible → nothing (no false tag, not the previous turn\'s)');
ok(J(t2[10]) === '["beta"]' && J(t2[11]) === '["beta"]', 'explicit @beta wins over the quoted Icon-Desk question');
ok(J(t2[12]) === '["Icon-Desk"]' && J(t2[13]) === '["gamma"]', 'a chef reply citing another project keeps only that project');
ok(J(t2[14]) === '[]' && J(t2[15]) === '[]', 'quote of a message not in the thread → nothing');
ok(J(t2[16]) === '[]', '« Note : » is not a fleet name → nothing');
ok(J(t2[18]) === '["beta"]' && J(t2[19]) === '["beta"]', 'composer selector (« Réponse pour X à sa question ») → X, and the reply');

console.log('2. filter on the tags');
const chat = Object.freeze([
  { role: 'user', text: 'Où en est le travail ?', projects: ['Alpha-Job'] },
  { role: 'conductor', text: 'La page', projects: ['beta'], taking: [{ source: 'Alpha-Job' }] },
  { role: 'results', items: [{ source: 'pipeline-defect', projects: ['Alpha-Job'], text: 'd' }, { source: 'beta', text: 'b' }] },
  { role: 'question', source: 'beta', projects: ['beta'], text: 'q' },
  { role: 'user', text: '@beta relance' },   // untagged (older server): 0.179.0 rule
]);
const a = CF.apply(chat, 'alpha-job');
ok(J(a.map(r => r.idx)) === '[0,2]', 'Alpha-Job: user message and defect card; the reply about beta is no longer kept by its stale « taking »');
ok(a[1].entry.items.length === 1 && a[1].entry.items[0].source === 'pipeline-defect', 'basket keeps only the card tagged Alpha-Job');
ok(J(CF.apply(chat, 'beta').map(r => r.idx)) === '[1,2,3,4]', 'beta: reply, card from beta, question, untagged @beta (fallback)');
ok(chat[2].items.length === 2, 'entries never mutated');

console.log('3. live entries re-tagged from the server');
const live = Object.freeze([
  { role: 'user', text: 'Où en est le travail ?' },
  { role: 'conductor', text: 'Je relance  le rédacteur.' },
  { role: 'results', items: [{ source: 'pipeline', text: '[PIPELINE — x — p-1] fini' }] },
  { role: 'missions', items: [{ name: 'Alpha-Job' }] },
]);
const server = [
  { role: 'user', text: 'Où en est le travail ?', projects: ['Alpha-Job'] },
  { role: 'conductor', text: 'Je relance le rédacteur.', projects: ['Alpha-Job'] },
  { role: 'user', source: 'pipeline', text: '[PIPELINE — x — p-1] fini', projects: ['Alpha-Job'] },
];
const re = CF.withServerTags(live, server);
ok(re && J(re[0].projects) === '["Alpha-Job"]' && J(re[1].projects) === '["Alpha-Job"]' && J(re[2].items[0].projects) === '["Alpha-Job"]', 'user, reply (spaces ignored) and card get the server tags');
ok(re[3] === live[3] && live[0].projects === undefined, 'other entries kept as is; the thread is not mutated');
ok(CF.withServerTags(re, server) === null, 'nothing new → null (no re-render)');

console.log('4. I/O helpers: request registry and runs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-tags-'));
try {
  fs.mkdirSync(path.join(tmp, 'requests'));
  fs.mkdirSync(path.join(tmp, 'runs', 'p-20261115T085905-523e68'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'requests', 'r-20261115T090000-aaaaaa.json'), J({ project: 'chef', turns: [{ turn: 'T1' }, { turn: 'T2' }], tasks: [{ projet: 'beta' }, { projet: 'beta' }, { projet: 'gamma' }] }));
  fs.writeFileSync(path.join(tmp, 'requests', 'r-20261101T090000-bbbbbb.json'), J({ project: 'chef', turns: [{ turn: 'OLD' }], tasks: [{ projet: 'beta' }] }));
  fs.writeFileSync(path.join(tmp, 'requests', 'r-20261115T090100-cccccc.json'), J({ project: 'beta', turns: [{ turn: 'TB' }], tasks: [{ projet: 'gamma' }] }));
  fs.writeFileSync(path.join(tmp, 'runs', 'p-20261115T085905-523e68', 'run.json'), J({ project: 'Alpha-Job' }));
  const cache = new Map();
  const m = requestTurnTasks(tmp, { sinceMs: Date.parse('2026-11-15T12:00:00Z'), cache });
  ok(J(m.get('T1')) === '["beta","gamma"]' && J(m.get('T2')) === '["beta","gamma"]', 'every turn of a chef request → its task projects');
  ok(!m.has('OLD') && !m.has('TB'), 'requests before the window and other projects ignored');
  ok(requestTurnTasks(tmp, { sinceMs: Date.parse('2026-11-15T12:00:00Z'), cache }).get('T1').length === 2, 'cached read gives the same answer');
  const rp = runProjectReader(tmp);
  ok(rp('p-20261115T085905-523e68') === 'Alpha-Job' && rp('p-20261115T085905-ffffff') === null && rp('../x') === null, 'run → project; unknown run or bad id → null');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }

// User report 2026-11-19: « sur l'App le filtre de message sur vubox ne donne
// aucun message. » then « aucun musicien ne filtre en fait ». The real case: the
// user typed « VuBox : … » (capital V), the chef answered citing [[projet:vuBox]];
// the loaded thread (120 messages ≈ 6 h) no longer held them.
console.log('4b. filter value of any case, history filtered on one musician');
{
  const vIdx = fleetIndex(['chef', 'vuBox', 'DeskZen', 'Ayor'], 'chef');
  ok(resolveProject(vIdx, 'VuBox') === 'vuBox' && resolveProject(vIdx, ' VUBOX ') === 'vuBox' && resolveProject(vIdx, 'deskzen') === 'DeskZen', 'filter value resolved to the fleet name, any case');
  ok(resolveProject(vIdx, 'chef') === null && resolveProject(vIdx, 'inconnu') === null, 'chef or unknown name → null (route answers 404)');
  ok(taggedWith(['vuBox'], 'VuBox') && taggedWith(['DeskZen', 'vuBox'], 'vubox') && !taggedWith(['DeskZen'], 'vuBox') && !taggedWith(undefined, 'vuBox'), 'taggedWith ignores case');
  const vEv = Object.freeze([
    { orch_turn: 'V1', type: 'user_prompt', text: 'VuBox : /remote doit pouvoir caster son ecran complet vers /tv', timestamp: 't' },
    { orch_turn: 'V1', type: 'assistant', message: { content: [{ type: 'text', text: 'Je le demande à [[projet:vuBox]].' }] } },
    { orch_turn: 'V1', type: 'result', subtype: 'success' },
    { orch_turn: 'V2', type: 'user_prompt', text: 'VuBox : si c\'est à partir d\'une app, est-ce que le partage d\'écran est plus facile ?', timestamp: 't' },
    { orch_turn: 'V2', type: 'assistant', message: { content: [{ type: 'text', text: 'Oui, nettement.' }] } },
    { orch_turn: 'V2', type: 'result', subtype: 'success' },
    { type: 'notification', subtype: 'musician_done', source: 'vuBox', text: '[vuBox] Tour terminé.' },
    { orch_turn: 'W', type: 'user_prompt', source: 'wake', text: '[CALLBACK_WAKE lot=1 gen=1]\n\n— vuBox ✓ 1m00\n  fait' },
    { orch_turn: 'D1', type: 'user_prompt', text: 'DeskZen : la v1.4.0 ?', timestamp: 't' },
    { orch_turn: 'D1', type: 'assistant', message: { content: [{ type: 'text', text: 'Installée.' }] } },
    { orch_turn: 'D1', type: 'result', subtype: 'success' },
  ]);
  const { tags: vt } = tagEvents(vEv, { idx: vIdx });
  ok(J(vt[0]) === '["vuBox"]' && J(vt[2]) === '["vuBox"]', '« VuBox : … » and the chef reply citing [[projet:vuBox]] → vuBox');
  ok(J(vt[3]) === '["vuBox"]' && J(vt[5]) === '["vuBox"]', 'second « VuBox : … » question and its reply (inherited) → vuBox');
  ok(countTagged(vEv, vt, 'VuBox') === 5, `countTagged(VuBox) = 5 messages, the hidden wake prompt not counted (${countTagged(vEv, vt, 'VuBox')})`);
  ok(countTagged(vEv, vt, 'DeskZen') === 2 && countTagged(vEv, vt, 'Ayor') === 0, 'countTagged for other musicians');
  // Both clients, from the same server messages: visible under « VuBox » and « vuBox ».
  const served = vEv.map((e, i) => vt[i] === undefined || (e.type === 'user_prompt' && e.source === 'wake') ? null
    : { role: e.type === 'result' ? 'conductor' : e.source ? 'callback' : 'user', source: e.source, text: e.text || 'r', ts: i + 1, projects: vt[i] }).filter(Boolean);
  for (const name of ['VuBox', 'vuBox', 'DeskZen']) {
    const want = served.filter(m => taggedWith(m.projects, name)).length;
    ok(CF.apply(served, name).length === want && want > 0, `web filter « ${name} » shows its ${want} messages`);
  }
  // Older history (?project=) shown before the loaded thread, without duplicates.
  const loaded = served.slice(4);
  const rows = CF.applyWithOlder(loaded, served, 'VuBox');
  ok(rows.length === CF.apply(served, 'VuBox').length && rows[0].idx < 0 && rows[0].entry.text.startsWith('VuBox : /remote'), 'web: older vuBox messages come first (negative idx), nothing twice');
  ok(CF.applyWithOlder(loaded, served, '').length === loaded.length, 'web: no filter → only the loaded thread');
}

console.log('5. wiring');
const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/tagEvents\(chatEvents/.test(srv) && /projects \}/.test(srv) && /entry\.wake = true/.test(srv), 'server: /api/conductor-chat tags every message and marks wake replies');
ok(/ev\.about = aboutName/.test(srv), 'server: /api/notify keeps `about` when it names a fleet project');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
ok(/if \(m\.wake\)/.test(app) && /scheduleChatTagRefresh\(\)/.test(app), 'web: wake reply takes its results; live entries re-tagged after each turn');
const kt = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'orchestrateur', 'ui', 'fleet', 'ChatFilterRule.kt'), 'utf8');
ok(/projects/.test(kt), 'Android: the filter reads the server tags');
ok(srv.includes('readConductorChatEvents(logPath, n, project') && srv.includes('taggedWith(m.projects, project)'), 'server: ?project= widens the window and keeps only that musician');
ok(app.includes('&project=${encodeURIComponent(name)}') && app.includes('applyWithOlder'), 'web: filtered history fetched and shown before the thread');
ok(/applyWithOlder/.test(kt), 'Android: older filtered history shown before the thread');

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
