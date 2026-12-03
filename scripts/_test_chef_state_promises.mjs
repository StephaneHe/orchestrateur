#!/usr/bin/env node
// ============================================================================
// scripts/_test_chef_state_promises.mjs — the chef's promises in the automatic state
// ============================================================================
//
// Protects the user request of 2026-12-03: « Ce qui m'intéresse c'est de ne rien perdre
// quand on compresse » — the chef's automatic « current state » lists the promises « je te
// préviens quand… »: every execution that must wake the chef (a turn with `--callback chef`,
// a verification with `--wake chef` / `--callback chef`, a pipeline run with callback chef, a
// queued task, a detached task) is listed with its project and its label; two tasks of the
// same project stay distinct. When it ends, the promise stays listed as « résultat à
// transmettre » until the chef's reply communicated it (decided by the routage.classifier
// model, here a stand-in; never a keyword rule) or until it is resolved explicitly by id.
// A permanent service is never a promise.
//
// On the shipped chef-state.mjs, in a throwaway root (no real log or configuration).
//
//   node scripts/_test_chef_state_promises.mjs
// ============================================================================

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../public/turn-core.js';
import { openPromises, resolvePromise, buildRestoration } from './chef-state.mjs';

let pass = 0, fail = 0;
const ok = (c, l, d) => { c ? pass++ : fail++; console.log(`  ${c ? '✓' : '✗'} ${l}${!c && d ? `\n      ${String(d).slice(0, 500)}` : ''}`); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'chef-promises-'));
process.on('exit', () => { try { fs.rmSync(T, { recursive: true, force: true }); } catch {} });
const LOGS = path.join(T, 'logs');
const M_DIR = path.join(T, 'm-dir');
const CHEF_DIR = path.join(T, 'chef-dir');
for (const d of [LOGS, M_DIR, CHEF_DIR, path.join(M_DIR, '.orchestrateur')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(M_DIR, '.orchestrateur', 'pipeline.json'), JSON.stringify({ operations: { services: { api: { process: 'scripts/api-service.mjs', port: 4100 } } } }));
const config = { conductor: 'chef', projects: [{ name: 'chef', path: CHEF_DIR }, { name: 'M', path: M_DIR }, { name: 'N', path: path.join(T, 'n-dir') }] };
fs.writeFileSync(path.join(T, 'config.json'), JSON.stringify(config));
fs.writeFileSync(path.join(T, 'model-routing.json'), JSON.stringify({
  version: 2, assignments: { 'routage.classifier': { provider: 'anthropic', model: 'claude-haiku-5-5' } }, history: [],
}));

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
const jl = (evs) => evs.map(e => JSON.stringify(e)).join('\n') + '\n';
const put = (rel, obj) => { const f = path.join(T, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof obj === 'string' ? obj : JSON.stringify(obj)); };
const reset = () => { for (const d of ['logs']) fs.rmSync(path.join(T, d), { recursive: true, force: true }); fs.mkdirSync(LOGS, { recursive: true }); };

// Classifier stand-in: names as communicated the items whose label appears in the chef's replies.
function stand(mode = 'by-label') {
  const calls = [];
  const fn = async (prompt) => {
    calls.push(prompt);
    if (mode === 'fail') return { ok: false, why: 'indisponible' };
    const items = [...prompt.matchAll(/^- (\S+): (.*)$/gm)].map(m => ({ id: m[1], text: m[2] }));
    const replies = prompt.slice(prompt.lastIndexOf('<<<'));
    return { ok: true, text: JSON.stringify({ communicated: items.filter(i => replies.includes('COMMUNIQUÉ ' + i.text.split(' — ')[0].slice(0, 12))).map(i => i.id) }) };
  };
  return { fn, calls };
}

const verifyJob = (id, over) => ({ id, project: 'M', label: 'suite complète', command: 'node x', wake: 'chef', callback: null, state: 'running', createdAt: iso(5000), startedAt: iso(4000), runnerPid: process.pid, ...over });
const list = (c) => openPromises({ root: T, logsDir: LOGS, conductor: 'chef', config, oneShot: c.fn });
const where = (ps, project, needle) => ps.filter(p => p.project === project && p.label.includes(needle));

console.log('\n1. what must wake the chef is listed, with project and label');
reset();
put('logs/M.jsonl', jl([
  { type: 'user_prompt', text: 'migre la base de données', callback: 'chef', source: 'chef', timestamp: iso(9000) },
  { type: 'assistant', message: { content: [{ type: 'text', text: 'je commence' }] }, timestamp: iso(8000) }]));
put('logs/verify-jobs/v-aaa.json', verifyJob('v-aaa', { label: 'tests du module alpha' }));
put('logs/verify-jobs/v-bbb.json', verifyJob('v-bbb', { label: 'tests du module bêta', wake: 'musician', callback: 'chef' }));
put('logs/verify-jobs/v-ccc.json', verifyJob('v-ccc', { label: 'vérification pour le musicien seul', wake: 'musician' }));
put('logs/runs/p-20261203T010101-abcd/run.json', { run: 'p-20261203T010101-abcd', project: 'N', status: 'running', pipeline: 'Développement complet', callback: 'chef', startedAt: iso(7000), updatedAt: iso(100) });
put('logs/runs/p-20261203T010202-efgh/run.json', { run: 'p-20261203T010202-efgh', project: 'N', status: 'running', pipeline: 'Recherche', callback: null, startedAt: iso(7000), updatedAt: iso(100) });
put('logs/queue/N.json', [{ id: 'q-1', enqueuedAt: iso(3000), prompt: 'corrige le bug du cache', callback: 'chef' }, { id: 'q-2', enqueuedAt: iso(2000), prompt: 'sans suivi', callback: null }]);
put('logs/bg-processes/b-1.json', { id: 'b-1', kind: 'musician-task', project: 'M', label: 'entraînement du modèle', callback: 'chef', command: 'python train.py', pid: 4242, state: 'running', createdAt: iso(6000) });
put('logs/bg-processes/b-2.json', { id: 'b-2', kind: 'musician-task', project: 'M', label: 'serveur de l’API', callback: 'chef', command: 'node scripts/api-service.mjs', pid: 4343, state: 'running', createdAt: iso(6000) });
let c = stand();
let ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 1, 'turn with --callback chef', JSON.stringify(ps));
ok(where(ps, 'M', 'tests du module alpha').length === 1, 'verification with --wake chef');
ok(where(ps, 'M', 'tests du module bêta').length === 1, 'verification with --callback chef');
ok(where(ps, 'M', 'pour le musicien seul').length === 0, 'a verification that wakes only the musician is not a promise');
ok(where(ps, 'N', 'Développement complet').length === 1 && where(ps, 'N', 'Recherche').length === 0, 'pipeline run with a callback to the chef, not the one without');
ok(where(ps, 'N', 'corrige le bug du cache').length === 1 && where(ps, 'N', 'sans suivi').length === 0, 'queued task with a callback to the chef');
ok(where(ps, 'M', 'entraînement du modèle').length === 1, 'detached task with a callback to the chef');
ok(where(ps, 'M', 'serveur de l’API').length === 0 && !ps.some(p => /api-service/.test(JSON.stringify(p))), 'a permanent service is never a promise');
ok(ps.filter(p => p.project === 'M').length === 4 && new Set(ps.map(p => p.id)).size === ps.length, 'two tasks of the same project stay distinct (distinct ids)');
ok(ps.every(p => p.state === 'en cours'), 'all are in progress', JSON.stringify(ps.map(p => p.state)));
ok(c.calls.length === 0, 'nothing finished: no classifier call');

console.log('\n2. a finished execution stays listed as « résultat à transmettre »');
put('logs/M.jsonl', jl([
  { type: 'user_prompt', text: 'migre la base de données', callback: 'chef', source: 'chef', timestamp: iso(9000) },
  { type: 'result', subtype: 'success', is_error: false, result: 'migration faite', timestamp: iso(500) }]));
put('logs/verify-jobs/v-aaa.json', verifyJob('v-aaa', { label: 'tests du module alpha', state: 'done', outcome: 'ok', endedAt: iso(400) }));
put('logs/runs/p-20261203T010101-abcd/run.json', { run: 'p-20261203T010101-abcd', project: 'N', status: 'done', pipeline: 'Développement complet', callback: 'chef', startedAt: iso(7000), endedAt: iso(300), updatedAt: iso(300) });
c = stand();
ps = await list(c);
const mig = where(ps, 'M', 'migre la base de données')[0];
ok(mig?.state === 'résultat à transmettre', 'finished turn', JSON.stringify(mig));
ok(where(ps, 'M', 'tests du module alpha')[0]?.state === 'résultat à transmettre', 'finished verification');
ok(where(ps, 'N', 'Développement complet')[0]?.state === 'résultat à transmettre', 'finished pipeline run');
ok(where(ps, 'M', 'tests du module bêta')[0]?.state === 'en cours', 'the others are still in progress');
ok(c.calls.length === 0, 'no chef reply after the ends: no classifier call');

console.log('\n3. only the chef\'s reply that communicated it (or an explicit resolution) ends it');
put('logs/chef.jsonl', jl([{ type: 'result', subtype: 'success', is_error: false, result: 'Autre sujet sans rapport.', timestamp: iso(100) }]));
c = stand();
ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 1 && c.calls.length === 1, 'a reply that communicates nothing leaves it listed (one call)', JSON.stringify(ps));
put('logs/chef.jsonl', jl([
  { type: 'result', subtype: 'success', is_error: false, result: 'COMMUNIQUÉ migre la base : migration faite.', timestamp: iso(200) },
  { type: 'result', subtype: 'success', is_error: false, result: 'Autre sujet.', timestamp: iso(100) }]));
c = stand();
ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 0, 'the reply that communicated it closes that one', JSON.stringify(ps));
ok(where(ps, 'M', 'tests du module alpha').length === 1, 'and only that one');
put('logs/chef.jsonl', jl([{ type: 'result', subtype: 'success', is_error: false, result: 'COMMUNIQUÉ migre la base : ancien.', timestamp: iso(9500) }]));
c = stand();
ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 1, 'a reply older than the end communicates nothing', JSON.stringify(ps));
put('logs/chef.jsonl', jl([{ type: 'result', subtype: 'success', is_error: false, result: 'COMMUNIQUÉ migre la base : migration faite.', timestamp: iso(200) }]));
c = stand('fail');
ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 1, 'classifier unavailable: stays listed');
const alpha = where(ps, 'M', 'tests du module alpha')[0];
const r = resolvePromise({ root: T, logsDir: LOGS, conductor: 'chef', config, id: alpha.id, by: 'chef' });
ok(r?.ok === true, 'explicit resolution by id', JSON.stringify(r));
ps = await list(stand('fail'));
ok(where(ps, 'M', 'tests du module alpha').length === 0 && where(ps, 'M', 'migre la base de données').length === 1, 'resolved one gone, the other stays');
ok(resolvePromise({ root: T, logsDir: LOGS, conductor: 'chef', config, id: 'inconnu', by: 'chef' })?.ok === false, 'an unknown id resolves nothing');

console.log('\n3b. a long older reply never hides the newer one that communicated the result');
// Review of 2026-12-03: the replies were cut to their first 8 000 characters, oldest kept.
put('logs/chef.jsonl', jl([
  { type: 'result', subtype: 'success', is_error: false, result: 'Long compte rendu. '.repeat(600), timestamp: iso(300) },
  { type: 'result', subtype: 'success', is_error: false, result: 'COMMUNIQUÉ migre la base : migration faite.', timestamp: iso(100) }]));
c = stand();
ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 0, 'first reply over 8 000 characters, then the communicating one: closed', JSON.stringify(ps));
ok(c.calls.length >= 1 && c.calls.length <= 3, `bounded number of calls (${c.calls.length})`);
put('logs/chef.jsonl', jl([
  { type: 'result', subtype: 'success', is_error: false, result: 'COMMUNIQUÉ migre la base : migration faite.', timestamp: iso(300) },
  { type: 'result', subtype: 'success', is_error: false, result: 'Long compte rendu. '.repeat(600), timestamp: iso(100) }]));
c = stand();
ps = await list(c);
ok(where(ps, 'M', 'migre la base de données').length === 0, 'the communicating reply followed by a long one: still found', JSON.stringify(ps));
ps = await list(stand('fail')); // back to the list of section 3 for the block below

console.log('\n4. the restoration block shows them');
const block = buildRestoration({ root: T, config, conductor: 'chef', reason: 'test', questions: [], promises: ps });
const section = block.slice(block.indexOf('## Promesses'), block.indexOf('## Exécutions'));
ok(/migre la base de données/.test(section) && /résultat à transmettre/.test(section) && /\bM\b/.test(section), 'project, label and state in the promises section', section);
ok(/en cours/.test(section) && /corrige le bug du cache/.test(section), 'in-progress ones too', section);

console.log(`\n${pass} ok, ${fail} échec(s)`);
process.exit(fail ? 1 : 0);
