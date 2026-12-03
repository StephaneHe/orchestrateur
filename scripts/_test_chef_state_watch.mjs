#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_state_watch.mjs — nothing the chef owes vanishes silently
// ============================================================================
//
// Protects the user request of 2026-12-03: « Ce qui m'intéresse c'est de ne rien perdre
// quand on compresse » — a question or a promise that disappears from its sources without
// proof of resolution stays in the state and is reported to the chef by ONE alert per item,
// at the next turn, until it is acknowledged or resolved by id: a deleted file, a queue
// emptied without a launch, a process gone without a result, a bullet removed from the
// Questions / Promesses sections of the manual file. An unreadable source, an unavailable
// classifier or an unreadable state file makes no item vanish: the unanalysed text is kept
// and an alert says « collecte incomplète » / « analyse à compléter ».
//
// On the shipped chef-state.mjs, in a throwaway root (no real log or configuration).
//
//   node scripts/_test_chef_state_watch.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../public/turn-core.js';
import { checkDisappearances, ackAlert, renderAlerts, resolvePromise, openQuestionsAfterAnswers, openPromises } from './chef-state.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 600)}` : ''}`); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-watch-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
const CHEF_DIR = path.join(T, 'chef-dir');
const config = { conductor: 'chef', projects: [{ name: 'chef', path: CHEF_DIR }, { name: 'M', path: path.join(T, 'm-dir') }, { name: 'N', path: path.join(T, 'n-dir') }] };
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify(config));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' } }, history: [],
}));

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const jl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const put = (rel, obj) => { const f = path.join(T, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const drop = (rel) => fs.rmSync(path.join(T, rel), { recursive: true, force: true });
const MANUAL = '# État courant\n\n## Questions ouvertes\n- Quel hébergeur choisir ?\n- Garder l’ancienne API ?\n  Précision : jusqu’à fin janvier.\n\n## Promesses\n- Prévenir quand la migration est finie\n\n## Décisions\n- Palette ambre confirmée\n';
const QUESTION = 'Quel nom pour le module ?\nOption A : alpha\nOption B : bêta';

function seed() {
  fs.rmSync(LOGS, { recursive: true, force: true });
  fs.rmSync(CHEF_DIR, { recursive: true, force: true });
  fs.mkdirSync(LOGS, { recursive: true });
  fs.mkdirSync(CHEF_DIR, { recursive: true });
  fs.writeFileSync(path.join(CHEF_DIR, 'ETAT_COURANT.md'), MANUAL);
  put('logs/chef.jsonl', jl([
    { type: 'user_prompt', text: 'bonjour', timestamp: iso(20000) },
    { type: 'result', subtype: 'success', is_error: false, result: `Voilà.\nNEEDS_USER_INPUT: ${QUESTION}`, timestamp: iso(19000) }]));
  put('logs/M.jsonl', jl([
    { type: 'user_prompt', text: 'migre la base de données', callback: 'chef', source: 'chef', timestamp: iso(9000) },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'je commence' }] }, timestamp: iso(8000) }]));
  put('logs/verify-jobs/v-aaa.json', { id: 'v-aaa', project: 'M', label: 'tests du module alpha', command: 'node x', wake: 'chef', callback: null, state: 'running', createdAt: iso(5000), startedAt: iso(4000), runnerPid: process.pid });
  put('logs/runs/p-20261203T010101-abcd/run.json', { run: 'p-20261203T010101-abcd', project: 'N', status: 'running', pipeline: 'Développement complet', callback: 'chef', startedAt: iso(7000), updatedAt: iso(100) });
  put('logs/queue/N.json', [{ id: 'q-1', enqueuedAt: iso(3000), prompt: 'corrige le bug du cache', callback: 'chef' }]);
  put('logs/queue/M.json', [{ id: 'q-3', enqueuedAt: iso(2500), prompt: 'prépare la release', callback: 'chef' }]);
  put('logs/bg-processes/b-1.json', { id: 'b-1', kind: 'musician-task', project: 'M', label: 'entraînement du modèle', callback: 'chef', command: 'python train.py', pid: 4242, state: 'running', createdAt: iso(6000) });
  put('logs/bg-processes/b-2.json', { id: 'b-2', kind: 'musician-task', project: 'M', label: 'export des données', callback: 'chef', command: 'python export.py', pid: 4243, state: 'running', createdAt: iso(6000) });
}
const check = (extra = {}) => checkDisappearances({ root: T, logsDir: LOGS, conductor: 'chef', config, ...extra });
const mention = (res, needle) => res.alerts.filter(a => JSON.stringify(a).includes(needle));
const baseline = () => { seed(); const r = check(); return r; };

console.log('\n1. nothing vanished: no alert, whatever the number of checks');
let r = baseline();
ok(Array.isArray(r.alerts) && r.alerts.length === 0, 'first collect: no alert', JSON.stringify(r));
r = check();
ok(r.alerts.length === 0, 'second collect, nothing changed: no alert');

console.log('\n2. a deleted file: the promise stays and one alert reports it');
baseline();
drop('logs/runs/p-20261203T010101-abcd');
r = check();
let a = mention(r, 'Développement complet');
ok(a.length === 1 && a[0].kind === 'promise' && a[0].project === 'N' && a[0].id === 'run:p-20261203T010101-abcd', 'run record deleted: one alert with id, project and old label', JSON.stringify(r.alerts));
ok(r.alerts.length === 1, 'and nothing else');
r = check();
ok(mention(r, 'Développement complet').length === 1 && r.alerts.length === 1, 'next collect: still ONE alert for this item (no duplicate)');
drop('logs/verify-jobs/v-aaa.json');
r = check();
ok(mention(r, 'tests du module alpha').length === 1 && r.alerts.length === 2, 'verification file deleted: its own alert, the first one kept', JSON.stringify(r.alerts));

console.log('\n3. a process gone without a result');
baseline();
drop('logs/bg-processes/b-1.json');
put('logs/bg-processes/b-2.json', { id: 'b-2', kind: 'musician-task', project: 'M', label: 'export des données', callback: 'chef', command: 'python export.py', pid: 4243, state: 'done', endedAt: iso(100), closure: { at: iso(100), result: 'ok' }, createdAt: iso(6000) });
r = check();
ok(mention(r, 'entraînement du modèle').length === 1, 'record of the running process gone: alert', JSON.stringify(r.alerts));
ok(mention(r, 'export des données').length === 0, 'a process that ended with its result: no alert (the result stays to transmit)', JSON.stringify(r.alerts));

console.log('\n4. a queue emptied');
baseline();
put('logs/queue/N.json', []);
r = check();
ok(mention(r, 'corrige le bug du cache').length === 1 && mention(r, 'corrige le bug du cache')[0].id === 'queue:N:q-1', 'queue emptied without any launch: alert', JSON.stringify(r.alerts));
baseline();
put('logs/queue/M.json', []);
fs.appendFileSync(path.join(LOGS, 'M.jsonl'), jl([{ type: 'user_prompt', text: 'prépare la release', callback: 'chef', source: 'chef', timestamp: iso(10) }]));
r = check();
ok(mention(r, 'prépare la release').length === 0 && r.alerts.length === 0, 'queue emptied by a launch (a turn with a callback to the chef opened): no alert', JSON.stringify(r.alerts));

console.log('\n5. a bullet removed from the manual file');
baseline();
fs.writeFileSync(path.join(CHEF_DIR, 'ETAT_COURANT.md'), '# État courant\n\n## Questions ouvertes\n- Quel hébergeur choisir ?\n\n## Promesses\n\n## Décisions\n');
r = check();
const multi = mention(r, 'jusqu’à fin janvier');
ok(multi.length === 1 && multi[0].kind === 'manual' && /Garder l’ancienne API/.test(multi[0].text), 'a multi-line question bullet removed: alert with its whole text', JSON.stringify(r.alerts));
ok(mention(r, 'Prévenir quand la migration').length === 1, 'a promise bullet removed: alert');
ok(mention(r, 'Palette ambre').length === 0 && mention(r, 'Quel hébergeur').length === 0, 'a decision removed, a bullet kept: no alert', JSON.stringify(r.alerts));
r = check();
ok(r.alerts.length === 2, 'next collect: the same two alerts, no more');

console.log('\n6. a question of the chef whose log is gone');
baseline();
drop('logs/chef.jsonl');
r = check();
a = mention(r, 'Option B : bêta');
ok(a.length === 1 && a[0].kind === 'question' && a[0].text.includes('Quel nom pour le module ?\nOption A : alpha'), 'the question stays, whole text, one alert', JSON.stringify(r.alerts));

console.log('\n7. acknowledged or resolved by id: the alert ends and does not come back');
baseline();
drop('logs/runs/p-20261203T010101-abcd');
fs.writeFileSync(path.join(CHEF_DIR, 'ETAT_COURANT.md'), MANUAL.replace('- Quel hébergeur choisir ?\n', ''));
r = check();
ok(r.alerts.length === 2, 'two alerts', JSON.stringify(r.alerts));
const runAlert = r.alerts.find(x => x.kind === 'promise');
const manAlert = r.alerts.find(x => x.kind === 'manual');
ok(ackAlert({ logsDir: LOGS, conductor: 'chef', id: runAlert.id, by: 'chef' })?.ok === true, 'acknowledge by id');
ok(ackAlert({ logsDir: LOGS, conductor: 'chef', id: 'inconnu', by: 'chef' })?.ok === false, 'an unknown id acknowledges nothing');
r = check();
ok(r.alerts.length === 1 && r.alerts[0].id === manAlert.id, 'acknowledged: gone, the other stays');
r = check();
ok(r.alerts.length === 1 && !mention(r, 'Développement complet').length, 'and does not come back at the next collect');
const rr = resolvePromise({ root: T, logsDir: LOGS, conductor: 'chef', config, id: manAlert.id, by: 'chef' });
ok(rr?.ok === true && check().alerts.length === 0, 'resolution by id of a vanished item', JSON.stringify(rr));
baseline();
drop('logs/verify-jobs/v-aaa.json');
resolvePromise({ root: T, logsDir: LOGS, conductor: 'chef', config, id: 'verify:v-aaa', by: 'chef' });
ok(check().alerts.length === 0, 'a promise resolved explicitly BEFORE its source vanished: no alert');

console.log('\n8. an unreadable source makes nothing vanish: « collecte incomplète »');
baseline();
put('logs/queue/N.json', '{ pas du json');
r = check();
ok(!mention(r, 'corrige le bug du cache').some(x => x.kind === 'promise'), 'unreadable queue file: the queued promise is not reported as vanished', JSON.stringify(r.alerts));
let inc = r.alerts.filter(x => x.kind === 'incomplete');
ok(inc.length === 1 && /collecte incomplète/.test(inc[0].reason) && /queue/.test(JSON.stringify(inc[0])), 'one alert « collecte incomplète » naming the source', JSON.stringify(r.alerts));
r = check();
ok(r.alerts.filter(x => x.kind === 'incomplete').length === 1, 'still one alert at the next collect');
put('logs/queue/N.json', [{ id: 'q-1', enqueuedAt: iso(3000), prompt: 'corrige le bug du cache', callback: 'chef' }]);
r = check();
ok(!r.alerts.some(x => x.kind === 'promise'), 'readable again: nothing vanished');
put('logs/queue/N.json', []);
r = check();
ok(r.alerts.some(x => x.kind === 'promise' && x.id === 'queue:N:q-1'), 'the item was still tracked: emptied for real, now reported');
baseline();
drop('logs/runs/p-20261203T010101-abcd/run.json');
put('logs/runs/p-20261203T010101-abcd/run.json', '{ cassé');
r = check();
ok(!r.alerts.some(x => x.kind === 'promise') && r.alerts.some(x => x.kind === 'incomplete'), 'unreadable run record: no vanished promise, an incomplete-collect alert', JSON.stringify(r.alerts));

console.log('\n9. an unreadable state file loses nothing');
baseline();
const stateFile = fs.readdirSync(LOGS).filter(f => /^chef\..*watch.*\.json$/.test(f)).map(f => path.join(LOGS, f))[0];
ok(!!stateFile, `state file in the logs (${stateFile ? path.basename(stateFile) : 'none'})`);
const GARBAGE = '{"seen": [ pas du json ««';
fs.writeFileSync(stateFile, GARBAGE);
r = check();
ok(r.alerts.some(x => x.kind === 'incomplete' && /collecte incomplète/.test(x.reason) && /état/.test(JSON.stringify(x))), 'an alert « collecte incomplète » about the state', JSON.stringify(r.alerts));
ok(fs.readdirSync(LOGS).some(f => { try { return fs.readFileSync(path.join(LOGS, f), 'utf8').includes(GARBAGE); } catch { return false; } }), 'the unreadable text is kept in a file');
put('logs/queue/N.json', []);
r = check();
ok(r.alerts.some(x => x.kind === 'promise' && x.id === 'queue:N:q-1'), 'the items known before are still tracked after the damage', JSON.stringify(r.alerts));

console.log('\n10. classifier unavailable: the unanalysed text is kept, « analyse à compléter »');
baseline();
put('logs/chef.jsonl', jl([
  { type: 'result', subtype: 'success', is_error: false, result: `Voilà.\nNEEDS_USER_INPUT: ${QUESTION}`, timestamp: iso(19000) },
  { type: 'user_prompt', text: 'Alpha, et pour le reste on verra plus tard', timestamp: iso(10000) }]));
const down = async () => ({ ok: false, why: 'indisponible' });
const lost = [];
const open = await openQuestionsAfterAnswers({ root: T, logsDir: LOGS, conductor: 'chef', oneShot: down, onIncomplete: (x) => lost.push(x) });
ok(open.length === 1 && open[0].includes('Option B : bêta'), 'the question stays open');
ok(lost.length === 1 && JSON.stringify(lost[0]).includes('Alpha, et pour le reste'), 'the unanalysed message is handed over', JSON.stringify(lost));
put('logs/M.jsonl', jl([{ type: 'user_prompt', text: 'migre la base de données', callback: 'chef', source: 'chef', timestamp: iso(9000) }, { type: 'result', subtype: 'success', is_error: false, result: 'fait', timestamp: iso(500) }]));
put('logs/chef.jsonl', jl([{ type: 'result', subtype: 'success', is_error: false, result: 'Un autre sujet', timestamp: iso(100) }]));
const lostP = [];
await openPromises({ root: T, logsDir: LOGS, conductor: 'chef', config, oneShot: down, onIncomplete: (x) => lostP.push(x) });
ok(lostP.length === 1 && JSON.stringify(lostP[0]).includes('Un autre sujet'), 'promises: the unanalysed reply is handed over', JSON.stringify(lostP));
r = check({ analyses: [...lost, ...lostP] });
const an = r.alerts.filter(x => x.kind === 'analysis');
ok(an.length === 2 && an.every(x => /analyse à compléter/.test(x.reason)), 'one « analyse à compléter » alert per text', JSON.stringify(r.alerts));
ok(JSON.stringify(an).includes('Alpha, et pour le reste on verra plus tard'), 'the whole unanalysed text is in the alert');
r = check({ analyses: [...lost, ...lostP] });
ok(r.alerts.filter(x => x.kind === 'analysis').length === 2, 'handed over again: still one alert each');

console.log('\n11. the alerts reach the chef');
baseline();
drop('logs/runs/p-20261203T010101-abcd');
r = check();
const text = renderAlerts(r.alerts);
ok(typeof text === 'string' && text.includes('run:p-20261203T010101-abcd') && text.includes('Développement complet'), 'rendered with the id and the old label', text);
ok(renderAlerts([]) === '', 'no alert: nothing to inject');

// Review of 2026-12-03 (run p-20261202T222758-bf1efa): normal purges and log growth are not
// disappearances, and the watch state does not grow forever.
const FILLER = 'x'.repeat(10 * 1024);
const grow = (rel, from) => fs.appendFileSync(path.join(T, rel), jl(Array.from({ length: 30 }, (_, k) =>
  ({ type: 'assistant', message: { content: [{ type: 'text', text: FILLER }] }, timestamp: iso(from - k) }))));
const watchState = () => JSON.parse(fs.readFileSync(path.join(LOGS, 'chef.chef-watch.json'), 'utf8'));

console.log('\n12. a promise seen FINISHED with its result, then purged by its owner: no alert');
baseline();
put('logs/verify-jobs/v-aaa.json', { id: 'v-aaa', project: 'M', label: 'tests du module alpha', command: 'node x', wake: 'chef', callback: null, state: 'done', outcome: 'ok', createdAt: iso(5000), startedAt: iso(4000), endedAt: iso(300) });
put('logs/bg-processes/b-2.json', { id: 'b-2', kind: 'musician-task', project: 'M', label: 'export des données', callback: 'chef', command: 'python export.py', pid: 4243, state: 'done', endedAt: iso(100), closure: { at: iso(100), result: 'ok' }, createdAt: iso(6000) });
r = check();
ok(r.alerts.length === 0, 'seen finished: no alert', JSON.stringify(r.alerts));
drop('logs/verify-jobs/v-aaa.json');
drop('logs/bg-processes/b-2.json');
r = check();
ok(mention(r, 'tests du module alpha').length === 0 && mention(r, 'export des données').length === 0, 'records purged (KEEP_DONE / KEEP_CLOSED): no « sans résultat » alert', JSON.stringify(r.alerts));
ok(!watchState().seen['verify:v-aaa'] && !watchState().seen['bg:b-2'], 'and they are no longer followed');
drop('logs/bg-processes/b-1.json');
r = check();
ok(mention(r, 'entraînement du modèle').length === 1, 'a RUNNING one whose record vanishes is still reported', JSON.stringify(r.alerts));

console.log('\n13. a callback turn that leaves the 256 KB window of the musician\'s log: no alert');
seed();
put('logs/M.jsonl', jl([
  { type: 'user_prompt', text: 'migre la base de données', callback: 'chef', source: 'chef', timestamp: iso(90000) },
  { type: 'result', subtype: 'success', is_error: false, result: 'migration faite', timestamp: iso(80000) }]));
r = check();
ok(r.alerts.length === 0, 'turn finished, seen: no alert', JSON.stringify(r.alerts));
grow('logs/M.jsonl', 70000);
r = check();
ok(mention(r, 'migre la base de données').length === 0, 'finished turn out of the window: no alert', JSON.stringify(r.alerts));
baseline(); // seen while still running (seed: no result yet); its own output then exceeds the window
grow('logs/M.jsonl', 8500);
fs.appendFileSync(path.join(LOGS, 'M.jsonl'), jl([{ type: 'result', subtype: 'success', is_error: false, result: 'migration faite', timestamp: iso(7500) }]));
r = check();
ok(mention(r, 'migre la base de données').length === 0, 'seen running, then a result and more than 256 KB: no alert', JSON.stringify(r.alerts));
ok(!Object.keys(watchState().seen).some(k => k.startsWith('turn:M:')), 'and the ended turn is no longer followed');
baseline();
grow('logs/M.jsonl', 7000);
r = check();
ok(mention(r, 'migre la base de données').length === 0, 'a turn still running whose own output exceeds the window: no alert', JSON.stringify(r.alerts));
ok(Object.keys(watchState().seen).some(k => k.startsWith('turn:M:')), 'it is still followed');

console.log('\n14. the watch state does not grow forever');
baseline();
ok(Object.keys(watchState().seen).some(k => k.startsWith('question:')), 'the chef\'s question is followed');
grow('logs/chef.jsonl', 5000);
r = check();
ok(mention(r, 'Option B : bêta').length === 0, 'out of the chef\'s log window: no alert', JSON.stringify(r.alerts));
ok(!Object.keys(watchState().seen).some(k => k.startsWith('question:')), 'and no longer in `seen` of the written state', JSON.stringify(Object.keys(watchState().seen)));

console.log('\n15. questions that left the window: kept for a fresh session, but bounded and never once answered');
baseline();
check({ openNow: [] }); // the classified reading says the chef's question is answered
grow('logs/chef.jsonl', 5000);
check();
ok(!Object.keys(watchState().aged || {}).length, 'an answered question that leaves the window is not kept', JSON.stringify(watchState().aged));
baseline();
check({ openNow: [QUESTION] });
grow('logs/chef.jsonl', 5000);
check();
ok(Object.values(watchState().aged || {}).some(x => x.text === QUESTION), 'an open one is kept in `aged`', JSON.stringify(watchState().aged));
const st = watchState();
const many = Object.fromEntries(Array.from({ length: 50 }, (_, k) => [`question:old${k}`, { id: `question:old${k}`, kind: 'question', text: `q${k}`, agedAt: iso(100000 - k) }]));
fs.writeFileSync(path.join(LOGS, 'chef.chef-watch.json'), JSON.stringify({ ...st, aged: { ...st.aged, ...many } }));
check();
const kept = Object.keys(watchState().aged || {});
ok(kept.length === 30 && kept.includes('question:old49') && !kept.includes('question:old0'), `bounded to the 30 most recently aged (${kept.length})`);

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
