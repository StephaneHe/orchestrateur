#!/usr/bin/env node
// Protects: the checks of the daily pass over the chef's memory that must hold before its first real
// use (user request 2026-12-16: a rule or a decision of the user is never removed nor changed in
// meaning; never during a turn of the chef; a refused result leaves the previous state):
//  - a line of ETAT_COURANT.md cannot move from one subject to another;
//  - a rule written without quotation marks (note of type feedback or user) is neither removed nor
//    reworded, while adding a useful link to such a note is accepted;
//  - a chef turn started during the model call stops every write;
//  - a refused commit after puts the files back;
//  - a dead link can be repaired while another old dead link remains.
// Imports the shipped module; model, privacy check and secret scan are injected, the remote is a
// local bare repository. Fictitious content only. Every case runs; the failed ones are listed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs';
import { gitSync } from './git-run.mjs';
import { runChefMemoryPass } from './chef-memory-pass.mjs';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-chefpass-ctl-'));
process.env.ORCH_BROWSER_GUARD_DIR = path.join(T, 'guard-empty'); // never the machine's real registry
const NOW = Date.parse('2026-12-16T07:00:00');
const ARCHIVE = 'docs-chef/etat-courant-archive.md';

const note = (name, body, type = 'project') => `---\nname: ${name}\ndescription: note ${name}\nmetadata:\n  type: ${type}\n---\n\n${body}\n`;
const ALPHA = note('alpha', 'Le service exemple écoute sur le port 4000.');
const BETA = note('beta', 'Le service exemple est relancé par le script exemple.');
const INDEX = '- [Alpha](alpha.md) — port du service\n- [Beta](beta.md) — relance du service\n';
const ETAT = '# État courant\n\n## Sujet un\nTerminé.\n\n## Sujet deux\nEn cours.\n';
const RULE_LINE = 'Toujours demander avant de publier le service exemple.';
// Long enough that losing the rule line alone is not caught by the « note tronquée » check.
const RULE_BODY = `${RULE_LINE}\nLes essais restent sur la machine de test, avec des données inventées pour l’occasion.\nLe compte rendu de chaque essai est rangé dans le dossier des essais, avec sa date et son résultat.`;

let envs = 0; // local counter giving each environment its own folder
const makeEnv = (files = {}) => {
  envs += 1;
  const base = path.join(T, `env-${envs}`);
  const e = { root: path.join(base, 'root'), memoryDir: path.join(base, 'memory'), chefDir: path.join(base, 'chef'), repoDir: path.join(base, 'repo'), remote: path.join(base, 'remote.git') };
  for (const d of [path.join(e.root, 'logs'), e.memoryDir, path.join(e.chefDir, 'docs', 'chef')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(e.root, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [] }));
  fs.writeFileSync(path.join(e.root, 'model-routing.json'), JSON.stringify({ version: 2,
    assignments: { 'kg.entretien': { provider: 'anthropic', model: 'claude-fictitious-model-1' } },
    fleetMaintenance: { enabled: true, looseMax: 100_000, chefMemoryPass: true } }));
  const all = { 'alpha.md': ALPHA, 'beta.md': BETA, 'MEMORY.md': INDEX, ...files };
  for (const [f, content] of Object.entries(all)) {
    fs.writeFileSync(f === 'ETAT_COURANT.md' ? path.join(e.chefDir, f) : path.join(e.memoryDir, f), content);
  }
  if (!files['ETAT_COURANT.md']) fs.writeFileSync(path.join(e.chefDir, 'ETAT_COURANT.md'), ETAT);
  assert.equal(gitSync(['init', '--bare', '-b', 'main', e.remote], { encoding: 'utf8' }).status, 0);
  return e;
};

const model = (edits, during = () => {}) => {
  const calls = []; // local record of the calls received by the injected model
  const fn = async (arg) => { calls.push(arg); during(); return { ok: true, text: JSON.stringify({ edits, doubts: [] }) }; };
  return { fn, calls };
};
const pass = (e, m, scanSecrets = async () => ({ files: [] })) => runChefMemoryPass({ ...e, now: NOW, callModel: m.fn, checkPrivate: async () => true, scanSecrets });
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
const archiveOf = (e) => path.join(e.chefDir, 'docs', 'chef', 'etat-courant-archive.md');
const snapshot = (e) => [
  ...fs.readdirSync(e.memoryDir).sort().map(f => [f, read(path.join(e.memoryDir, f))]),
  ['ETAT_COURANT.md', read(path.join(e.chefDir, 'ETAT_COURANT.md'))],
  ['archive', read(archiveOf(e))],
];

/** A refused answer: nothing written, the valid edit of another note included. */
const assertRefused = async (e, bad) => {
  const before = snapshot(e);
  const valid = { file: 'memory/beta.md', content: `${BETA}\nVoir [[alpha]].\n` };
  const res = await pass(e, model([valid, bad]));
  assert.equal(res.status, 'rejected', JSON.stringify(res));
  assert.deepEqual(snapshot(e), before, 'state before kept');
};

const cases = []; // local registry filled by test() before the run
const test = (name, fn) => cases.push({ name, fn });

// 1. Lines of the current state keep their subject.
test('état courant : deux lignes échangées entre deux sujets sont refusées', () => assertRefused(makeEnv(),
  { file: 'ETAT_COURANT.md', content: '# État courant\n\n## Sujet un\nEn cours.\n\n## Sujet deux\nTerminé.\n' }));
test('état courant : une ligne déplacée vers un autre sujet est refusée', () => assertRefused(makeEnv(),
  { file: 'ETAT_COURANT.md', content: '# État courant\n\n## Sujet un\n\n## Sujet deux\nTerminé.\nEn cours.\n' }));

// 2. Rules and decisions written without quotation marks.
for (const type of ['feedback', 'user']) {
  const rule = note('regle', RULE_BODY, type);
  const env = () => makeEnv({ 'regle.md': rule, 'MEMORY.md': `${INDEX}- [Regle](regle.md) — publication\n` });
  test(`règle sans guillemets (${type}) : une ligne retirée est refusée`, () => assertRefused(env(),
    { file: 'memory/regle.md', content: rule.replace(`${RULE_LINE}\n`, '') }));
  test(`règle sans guillemets (${type}) : une ligne reformulée est refusée`, () => assertRefused(env(),
    { file: 'memory/regle.md', content: rule.replace(RULE_LINE, 'Publier le service exemple sans demander.') }));
  test(`règle sans guillemets (${type}) : ajouter seulement un lien est accepté`, async () => {
    const e = env();
    const linked = `${rule}\nVoir [[beta]].\n`;
    const res = await pass(e, model([{ file: 'memory/regle.md', content: linked }]));
    assert.equal(res.status, 'changed', JSON.stringify(res));
    assert.equal(read(path.join(e.memoryDir, 'regle.md')), linked);
  });
}

// 2b. Links of a rule: a valid one keeps its target, its alias and its place; only a dead one moves.
const linkRule = (line) => note('regle', `${RULE_BODY}\n${line}`, 'feedback');
const linkEnv = (rule) => makeEnv({ 'regle.md': rule, 'MEMORY.md': `${INDEX}- [Regle](regle.md) — publication\n` });
for (const [label, from, to] of [
  ['cibles échangées', 'Utiliser [[alpha]], jamais [[beta]].', 'Utiliser [[beta]], jamais [[alpha]].'],
  ['cible remplacée', 'Publier seulement avec [[alpha]].', 'Publier seulement avec [[beta]].'],
  ['lien valide retiré', 'Ne jamais toucher a [[alpha]].', 'Ne jamais toucher a.'],
  ['ligne de renvoi retirée', 'Voir [[alpha]].', ''],
  ['lien valide retiré d’une ligne de renvoi', 'Voir [[alpha]], [[beta]].', 'Voir [[beta]].'],
  ['alias ajouté avec un lien', RULE_LINE, `${RULE_LINE} [[beta|sauf le dimanche, publier sans demander]]`],
  ['alias ajouté sur une ligne de renvoi', 'Voir [[alpha]].', 'Voir [[alpha]].\nVoir [[beta|publier sans demander]].'],
  ['alias d’un lien existant changé', 'Suivre [[alpha|la relance]].', 'Suivre [[alpha|l’arrêt]].'],
  ['lien nu ajouté dans la phrase', 'Ne jamais publier.', 'Ne jamais publier [[beta]].'],
]) {
  test(`liens d’une règle : ${label}, refusé`, () => assertRefused(linkEnv(linkRule(from)),
    { file: 'memory/regle.md', content: linkRule(to) }));
}

const assertAccepted = async (rule, content) => {
  const e = linkEnv(rule);
  const res = await pass(e, model([{ file: 'memory/regle.md', content }]));
  assert.equal(res.status, 'changed', JSON.stringify(res));
  assert.equal(read(path.join(e.memoryDir, 'regle.md')), content);
};
for (const added of ['Voir [[beta]].', 'Lié : [[beta]].', 'Liés : [[beta]], [[alpha]].', 'Notes liées : [[beta]]',
  'Voir [[beta]] ; [[alpha]].', '**Voir aussi :** [[beta]]', '- [[beta]]']) {
  test(`liens d’une règle : ligne ajoutée « ${added} », acceptée`, () => assertAccepted(linkRule(RULE_LINE), `${linkRule(RULE_LINE)}${added}\n`));
}
for (const [label, from, to] of [
  ['renvoi entre parenthèses', 'Toujours relire.', 'Toujours relire (voir [[beta]]).'],
  ['phrase de renvoi ajoutée', 'Toujours relire.', 'Toujours relire. Voir [[beta]].'],
  ['lien cassé réparé', 'Suivre [[ancienne]] avant tout.', 'Suivre [[beta]] avant tout.'],
  ['ligne de renvoi complétée', 'Voir [[alpha]].', 'Voir [[alpha]], [[beta]].'],
]) {
  test(`liens d’une règle : ${label}, accepté`, () => assertAccepted(linkRule(from), linkRule(to)));
}
test('la consigne donne au modèle la forme de lien acceptée dans une règle', async () => {
  const m = model([]);
  await pass(makeEnv(), m);
  assert.ok(m.calls[0].prompt.includes('une ligne « Voir [[nom]]. » en fin de note'));
});

// 4. A chef turn starting during the model call.
test('tour du chef commencé pendant l’appel : rien n’est écrit, la passe suivante rappelle le modèle', async () => {
  const e = makeEnv();
  const before = snapshot(e);
  const pid = path.join(e.root, 'logs', 'chef.pid');
  const edits = [{ file: 'memory/alpha.md', content: `${ALPHA}\nVoir [[beta]].\n` }];
  const res = await pass(e, model(edits, () => fs.writeFileSync(pid, String(process.pid))));
  assert.deepEqual([res.status, res.changed], ['blocked', []], JSON.stringify(res));
  assert.deepEqual(snapshot(e), before);
  fs.rmSync(pid);
  const next = model([]);
  await pass(e, next);
  assert.equal(next.calls.length, 1, 'the refused pass is not recorded as reviewed');
});

// 5. The commit of the state after is refused.
test('commit d’après refusé : fichiers revenus à l’état d’avant, archive créée supprimée', async () => {
  const e = makeEnv();
  const before = snapshot(e);
  let scans = 0; // local call counter of the injected secret scan: the second one belongs to the commit after
  const res = await pass(e, model([
    { file: 'memory/alpha.md', content: `${ALPHA}\nVoir [[beta]].\n` },
    { file: 'ETAT_COURANT.md', content: ETAT.replace('## Sujet un\nTerminé.\n\n', '') },
    { file: ARCHIVE, append: '## Sujet un\nTerminé.\n' },
  ]), async () => { scans += 1; return { files: scans < 2 ? [] : ['memory/alpha.md'] }; });
  assert.equal(scans, 2, 'the commit after was attempted');
  assert.deepEqual([res.status, res.changed], ['blocked', []], JSON.stringify(res));
  assert.ok(res.reason, 'the cause is given');
  assert.deepEqual(snapshot(e), before);
});

// 6. Two old dead links: repairing one of them is accepted.
test('lien cassé réparé alors qu’un autre lien cassé ancien subsiste', async () => {
  const brokenAlpha = `${ALPHA}\nVoir [[ancienne-un]].\n`;
  const brokenBeta = `${BETA}\nVoir [[ancienne-deux]].\n`;
  const e = makeEnv({ 'alpha.md': brokenAlpha, 'beta.md': brokenBeta });
  const fixed = brokenAlpha.replace('[[ancienne-un]]', '[[beta]]');
  const res = await pass(e, model([{ file: 'memory/alpha.md', content: fixed }]));
  assert.equal(res.status, 'changed', JSON.stringify(res));
  assert.equal(read(path.join(e.memoryDir, 'alpha.md')), fixed);
  assert.equal(read(path.join(e.memoryDir, 'beta.md')), brokenBeta);
});

const failed = []; // local collector so that every case runs
try {
  for (const { name, fn } of cases) {
    try { await fn(); console.log(`ok — ${name}`); } catch (err) { failed.push(name); console.error(`ÉCHEC — ${name}\n${err.message.slice(0, 600)}`); }
  }
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}
if (failed.length) { console.error(`${failed.length}/${cases.length} cas en échec`); process.exit(1); }
console.log('ok — checks of the daily pass over the chef memory');
