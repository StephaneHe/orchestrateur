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
import { tagEvents, fleetIndex, linkedProjects, systemProjects, requestTurnTasks, runProjectReader } from './chat-tags.mjs';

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

console.log('5. wiring');
const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
ok(/tagEvents\(chatEvents/.test(srv) && /projects \}/.test(srv) && /entry\.wake = true/.test(srv), 'server: /api/conductor-chat tags every message and marks wake replies');
ok(/ev\.about = aboutName/.test(srv), 'server: /api/notify keeps `about` when it names a fleet project');
const app = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
ok(/if \(m\.wake\)/.test(app) && /scheduleChatTagRefresh\(\)/.test(app), 'web: wake reply takes its results; live entries re-tagged after each turn');
const kt = fs.readFileSync(path.join(ROOT, 'android', 'app', 'src', 'main', 'java', 'com', 'orchestrateur', 'ui', 'fleet', 'ChatFilterRule.kt'), 'utf8');
ok(/projects/.test(kt), 'Android: the filter reads the server tags');

console.log(`\n${pass} ok, ${fail} KO`);
process.exit(fail ? 1 : 0);
