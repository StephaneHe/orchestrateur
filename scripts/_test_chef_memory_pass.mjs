#!/usr/bin/env node
// Protects: the daily pass that keeps the chef's memory accurate and linked
// (user request 2026-12-16, « programmer une passe quotidienne, qui devra aussi créer des liens
// entre fichier si besoin »):
//  - a model (case `kg.entretien` of the Models page) reviews the notes, MEMORY.md and
//    ETAT_COURANT.md; the archive is not sent to it, it can only append text to it; its edits are
//    applied between two commits of the private repository (state before, state after);
//  - the program checks the result and keeps the previous state when a file is out of scope, a note
//    disappears, a link points to no note, the index disagrees with the files, a quotation of the
//    user changes, or a closed subject is lost instead of archived;
//  - never during a turn of the chef, never over a note modified in the meantime, no model call
//    when nothing changed, nothing at all when switched off;
//  - in the daily maintenance, the chef gets one line when something changed or is in doubt.
// Imports the shipped modules; the model, the privacy check and the secret scan are injected, the
// remote is a local bare repository. Fictitious content only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import './no-window.cjs';
import { gitSync } from './git-run.mjs';
import * as FM from './fleet-maintenance.mjs';
import { KG_DIR } from './kg.mjs';
import { SLOTS } from './model-routing.mjs';
import { DEFAULT_REPO_DIR } from './chef-memory-backup.mjs';
import { runChefMemoryPass, runRealChefMemoryPass } from './chef-memory-pass.mjs';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-chefpass-'));
process.env.ORCH_BROWSER_GUARD_DIR = path.join(T, 'guard-empty'); // never the machine's real registry
const MODEL = 'claude-fictitious-model-1';
const NOW = Date.parse('2026-12-16T07:00:00');

const note = (name, body) => `---\nname: ${name}\ndescription: note ${name}\n---\n\n${body}\n`;
const NOTE_A = note('alpha', 'Le service exemple écoute sur le port 4000.\nDemande : « garder le bleu ».');
const NOTE_B = note('beta', 'Le service exemple est relancé par le script exemple.');
const INDEX = '- [Alpha](alpha.md) — port du service\n- [Beta](beta.md) — relance du service\n';
const ETAT = '# État courant\n\n## Sujet clos (2026-12-01)\nTerminé, livré.\n\n## Sujet ouvert\nEn cours.\n';
const CLOSED = '## Sujet clos (2026-12-01)\nTerminé, livré.\n';

const makeEnv = (name, { enabled = true } = {}) => {
  const base = path.join(T, name);
  const e = { root: path.join(base, 'root'), memoryDir: path.join(base, 'memory'), chefDir: path.join(base, 'chef'), repoDir: path.join(base, 'repo'), remote: path.join(base, 'remote.git') };
  for (const d of [path.join(e.root, 'logs'), e.memoryDir, path.join(e.chefDir, 'docs', 'chef')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(e.root, 'config.json'), JSON.stringify({ conductor: 'chef', projects: [] }));
  fs.writeFileSync(path.join(e.root, 'model-routing.json'), JSON.stringify({ version: 2,
    assignments: { 'kg.entretien': { provider: 'anthropic', model: MODEL } },
    fleetMaintenance: { enabled: true, looseMax: 100_000, ...(enabled ? { chefMemoryPass: true } : {}) } }));
  fs.writeFileSync(path.join(e.memoryDir, 'alpha.md'), NOTE_A);
  fs.writeFileSync(path.join(e.memoryDir, 'beta.md'), NOTE_B);
  fs.writeFileSync(path.join(e.memoryDir, 'MEMORY.md'), INDEX);
  fs.writeFileSync(path.join(e.chefDir, 'ETAT_COURANT.md'), ETAT);
  fs.writeFileSync(path.join(e.chefDir, 'CLAUDE.md'), 'SENTINEL-RULES-FILE\n');
  assert.equal(gitSync(['init', '--bare', '-b', 'main', e.remote], { encoding: 'utf8' }).status, 0);
  return e;
};

/** A model answering with the given edits; `during` runs while the call is in flight. */
const model = (answer, during = () => {}) => {
  const calls = []; // local record of the calls received by the injected model
  const fn = async (arg) => { calls.push(arg); during(); return { ok: true, text: JSON.stringify(answer) }; };
  return { fn, calls };
};
const pass = (e, m) => runChefMemoryPass({ ...e, now: NOW, callModel: m.fn, checkPrivate: async () => true, scanSecrets: async () => ({ files: [] }) });
const read = (dir, f) => fs.readFileSync(path.join(dir, f), 'utf8');
const snapshot = (e) => [read(e.memoryDir, 'alpha.md'), read(e.memoryDir, 'beta.md'), read(e.memoryDir, 'MEMORY.md'), read(e.chefDir, 'ETAT_COURANT.md'), read(e.chefDir, 'CLAUDE.md'), fs.readdirSync(e.memoryDir).sort().join()];
const show = (e, spec) => { const r = gitSync(['-C', e.repoDir, 'show', spec], { encoding: 'utf8' }); assert.equal(r.status, 0, `${spec}: ${r.stderr}`); return r.stdout; };

const LINKED_A = NOTE_A.replace('port 4000.', 'port 4100. Voir [[beta]].');
const ARCHIVE = 'docs-chef/etat-courant-archive.md';
const GOOD = { edits: [
  { file: 'memory/alpha.md', content: LINKED_A },
  { file: 'ETAT_COURANT.md', content: ETAT.replace(`${CLOSED}\n`, '') },
  { file: ARCHIVE, content: `# Archive\n\n${CLOSED}` },
], doubts: [] };

try {
  assert.ok(SLOTS.some(s => s.id === 'kg.entretien'), 'the Models page offers the case of the daily pass');

  // 1. A real pass: edits applied, one commit before and one after; then nothing new, no call.
  const ok = makeEnv('ok');
  const m = model(GOOD);
  const r = await pass(ok, m);
  assert.equal(r.status, 'changed', JSON.stringify(r));
  assert.deepEqual([...r.changed].sort(), ['ETAT_COURANT.md', ARCHIVE, 'memory/alpha.md'].sort());
  assert.equal(m.calls.length, 1);
  assert.equal(m.calls[0].model, MODEL, 'the model of the case is used');
  assert.ok(m.calls[0].prompt.includes('port 4000') && m.calls[0].prompt.includes('Sujet clos'), 'the notes and the current state are given');
  assert.ok(!m.calls[0].prompt.includes('SENTINEL-RULES-FILE'), 'CLAUDE.md is out of scope');
  assert.equal(read(ok.memoryDir, 'alpha.md'), LINKED_A);
  assert.ok(!read(ok.chefDir, 'ETAT_COURANT.md').includes('Sujet clos'));
  assert.ok(read(ok.chefDir, 'docs/chef/etat-courant-archive.md').includes(CLOSED), 'the closed subject is archived word for word');
  assert.equal(show(ok, 'HEAD~1:memory/alpha.md'), NOTE_A, 'commit of the state before');
  assert.equal(show(ok, 'HEAD:memory/alpha.md'), LINKED_A, 'commit of the state after');
  const again = model(GOOD);
  assert.equal((await pass(ok, again)).status, 'unchanged');
  assert.equal(again.calls.length, 0, 'nothing new since the last pass: no model call');

  // 1b. The archive is not shown to the model: it adds to it with {file, append}, after what is there.
  const appended = makeEnv('appended');
  const OLD = '# Archive\n\nSENTINEL-OLD-SUBJECT\n';
  const archiveFile = path.join(appended.chefDir, 'docs', 'chef', 'etat-courant-archive.md');
  fs.writeFileSync(archiveFile, OLD);
  const adding = model({ edits: [GOOD.edits[1], { file: ARCHIVE, append: CLOSED }], doubts: [] });
  const added = await pass(appended, adding);
  assert.equal(added.status, 'changed', JSON.stringify(added));
  assert.ok(!adding.calls[0].prompt.includes('SENTINEL-OLD-SUBJECT'), 'the archive is not sent to the model');
  assert.equal(fs.readFileSync(archiveFile, 'utf8'), `${OLD}\n${CLOSED}`, 'earlier archive kept, closed subject added at the end');

  // 1c. The real pass waits for the initialised private repository. GIT_DIR points git at an empty
  // repository, and the guard below stops here if that ever stops working: the real notes stay untouched.
  const unborn = makeEnv('unborn');
  process.env.GIT_DIR = unborn.remote;
  try {
    assert.notEqual(gitSync(['-C', DEFAULT_REPO_DIR, 'rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' }).status, 0, 'guard: no commit visible');
    const waiting = await runRealChefMemoryPass({ root: unborn.root });
    assert.deepEqual([waiting.status, waiting.reason], ['blocked', 'repo-not-initialised']);
  } finally {
    delete process.env.GIT_DIR;
  }

  // 2. A refused result leaves everything as it was, valid edits included.
  const refused = {
    'out of scope': { file: 'CLAUDE.md', content: 'rewritten\n' },
    'escaping path': { file: 'memory/../../chef/TODO_LIST.md', content: 'x\n' },
    'note removed': { file: 'memory/beta.md', content: null },
    'dangling link': { file: 'memory/beta.md', content: `${NOTE_B}\nVoir [[gamma]].\n` },
    'index without a note': { file: 'memory/MEMORY.md', content: '- [Alpha](alpha.md) — port du service\n' },
    'quotation changed': { file: 'memory/alpha.md', content: NOTE_A.replace('garder le bleu', 'garder le vert') },
    'closed subject lost': { file: 'ETAT_COURANT.md', content: ETAT.replace(`${CLOSED}\n`, '') },
    // A truncated note is a lost note, whatever its type.
    'note replaced by a placeholder': { file: 'memory/beta.md', content: '(inchangé)' },
    'note header lost': { file: 'memory/beta.md', content: 'Le service exemple est relancé par le script exemple.\n' },
    'note body lost': { file: 'memory/beta.md', content: note('beta', '(inchangé)') },
  };
  for (const [label, bad] of Object.entries(refused)) {
    const e = makeEnv(label.replace(/ /g, '-'));
    const before = snapshot(e);
    const valid = { file: 'memory/beta.md', content: `${NOTE_B}\nVoir [[alpha]].\n` };
    const res = await pass(e, model({ edits: bad.file === valid.file ? [bad] : [valid, bad], doubts: [] }));
    assert.equal(res.status, 'rejected', `${label}: ${JSON.stringify(res)}`);
    assert.deepEqual(snapshot(e), before, `${label}: state before kept`);
    assert.ok(!fs.existsSync(path.join(e.chefDir, 'TODO_LIST.md')), `${label}: nothing written out of scope`);
  }

  // 2b. Two edits of one note: only the last one would be checked, so the whole answer is refused.
  const twice = makeEnv('twice');
  const untouched = snapshot(twice);
  const dup = await pass(twice, model({ edits: [
    { file: 'memory/alpha.md', content: `${NOTE_A}\nVoir [[gamma]].\n` },
    { file: 'memory/alpha.md', content: NOTE_A },
  ], doubts: [] }));
  assert.equal(dup.status, 'rejected', `same note edited twice: ${JSON.stringify(dup)}`);
  assert.deepEqual(snapshot(twice), untouched, 'same note edited twice: state before kept');

  // 2c. Two appends to the archive (two closed subjects) are both kept, in order.
  const two = makeEnv('two-appends');
  const CLOSED_2 = '## Autre sujet clos (2026-12-02)\nAbandonné.\n';
  fs.writeFileSync(path.join(two.chefDir, 'ETAT_COURANT.md'), `${ETAT}\n${CLOSED_2}`);
  const both = await pass(two, model({ edits: [
    { file: 'ETAT_COURANT.md', content: ETAT.replace(`${CLOSED}\n`, '') },
    { file: ARCHIVE, append: CLOSED },
    { file: ARCHIVE, append: CLOSED_2 },
  ], doubts: [] }));
  assert.equal(both.status, 'changed', `two appends: ${JSON.stringify(both)}`);
  assert.equal(read(two.chefDir, 'docs/chef/etat-courant-archive.md'), `${CLOSED}\n${CLOSED_2}`, 'both appends kept, in order');

  // 2d. A closed subject already holding a dead link moves to the archive word for word: that link is
  // not new. A dead link written into the archive by the model stays refused.
  const CLOSED_DEAD = '## Sujet abandonné (2026-12-03)\nVoir [[disparue]].\n';
  const ETAT_DEAD = `${ETAT}\n${CLOSED_DEAD}`;
  const moving = { file: 'ETAT_COURANT.md', content: ETAT };
  const deadMove = async (name, append) => {
    const e = makeEnv(name);
    fs.writeFileSync(path.join(e.chefDir, 'ETAT_COURANT.md'), ETAT_DEAD);
    return { e, res: await pass(e, model({ edits: [moving, { file: ARCHIVE, append }], doubts: [] })) };
  };
  const moved = await deadMove('dead-link-moved', CLOSED_DEAD);
  assert.equal(moved.res.status, 'changed', `dead link moved as is: ${JSON.stringify(moved.res)}`);
  assert.equal(read(moved.e.chefDir, 'docs/chef/etat-courant-archive.md'), CLOSED_DEAD);
  for (const [name, extra] of [['dead-link-added', 'Voir [[inventee]].\n'], ['dead-link-reused', 'Ligne inventée, voir [[disparue]].\n']]) {
    const bad = await deadMove(name, `${CLOSED_DEAD}${extra}`);
    assert.equal(bad.res.status, 'rejected', `${name}: ${JSON.stringify(bad.res)}`);
    assert.equal(read(bad.e.chefDir, 'ETAT_COURANT.md'), ETAT_DEAD, `${name}: state before kept`);
  }

  // 3. A note modified while the model was thinking is not overwritten.
  const raced = makeEnv('raced');
  const HAND = `${NOTE_A}\nAjout du chef pendant la passe.\n`;
  await pass(raced, model(GOOD, () => fs.writeFileSync(path.join(raced.memoryDir, 'alpha.md'), HAND)));
  assert.equal(read(raced.memoryDir, 'alpha.md'), HAND);

  // 3b. The commit of the state after takes time: a note modified by hand meanwhile is not
  // overwritten when that commit is then refused; the files nobody touched are put back.
  const late = makeEnv('late-edit');
  let scans = 0; // local call counter of the injected secret scan: the second one belongs to the commit after
  const refusedLate = await runChefMemoryPass({ ...late, now: NOW, callModel: model(GOOD).fn, checkPrivate: async () => true,
    scanSecrets: async () => {
      scans += 1;
      if (scans < 2) return { files: [] };
      fs.writeFileSync(path.join(late.memoryDir, 'alpha.md'), HAND);
      return { files: ['memory/alpha.md'] };
    } });
  assert.equal(refusedLate.status, 'blocked', `commit after refused: ${JSON.stringify(refusedLate)}`);
  assert.equal(read(late.memoryDir, 'alpha.md'), HAND, 'the manual change made during the commit is kept');
  assert.equal(read(late.chefDir, 'ETAT_COURANT.md'), ETAT, 'an untouched file is put back');
  assert.ok(!fs.existsSync(path.join(late.chefDir, 'docs', 'chef', 'etat-courant-archive.md')), 'the archive created by the pass is removed');

  // 3c. Same delay, commit accepted this time: the pass never saw the manual change, so the next
  // one must not take it for already reviewed.
  const unread = makeEnv('unread-edit');
  let accepted = 0; // local call counter of the injected secret scan, as above
  const succeeded = await runChefMemoryPass({ ...unread, now: NOW, callModel: model(GOOD).fn, checkPrivate: async () => true,
    scanSecrets: async () => {
      accepted += 1;
      if (accepted === 2) fs.writeFileSync(path.join(unread.memoryDir, 'beta.md'), `${NOTE_B}\nAjout à la main pendant le commit.\n`);
      return { files: [] };
    } });
  assert.equal(succeeded.status, 'changed', JSON.stringify(succeeded));
  const rereading = model({ edits: [], doubts: [] });
  await pass(unread, rereading);
  assert.equal(rereading.calls.length, 1, 'a note edited by hand during the commit after is reviewed by the next pass');
  assert.ok(rereading.calls[0].prompt.includes('Ajout à la main pendant le commit.'));

  // 4. Never during a turn of the chef; switched off (default), nothing runs.
  const busy = makeEnv('busy');
  fs.writeFileSync(path.join(busy.root, 'logs', 'chef.pid'), String(process.pid));
  const off = makeEnv('off', { enabled: false });
  for (const e of [busy, off]) {
    const before = snapshot(e);
    const idle = model(GOOD);
    assert.equal((await pass(e, idle)).status, 'skipped');
    assert.equal(idle.calls.length, 0);
    assert.deepEqual(snapshot(e), before);
  }

  // 5. Daily maintenance: one line to the chef on a change or a doubt, nothing otherwise.
  const daily = async (name, result, enabled = true) => {
    const e = makeEnv(`daily-${name}`, { enabled });
    const tmp = path.join(T, `daily-${name}-tmp`);
    fs.mkdirSync(tmp);
    let calls = 0; // local call counter of the injected pass
    const rep = await FM.runMaintenance({ root: e.root, tmp, notify: false, now: NOW, chefMemoryPass: async () => { calls += 1; return result; } });
    return { rep, calls, line: rep.text.split('\n').filter(l => /passe mémoire/i.test(l)) };
  };
  const quiet = await daily('quiet', { status: 'unchanged', changed: [], doubts: [] });
  assert.equal(quiet.calls, 1, 'the daily maintenance runs the pass');
  assert.equal(quiet.line.length, 0);
  assert.equal(FM.worthReporting(quiet.rep), false);
  for (const [name, result] of [['changed', { status: 'changed', changed: ['memory/alpha.md'], doubts: [] }], ['doubt', { status: 'unchanged', changed: [], doubts: ['deux notes se contredisent'] }]]) {
    const d = await daily(name, result);
    assert.equal(d.line.length, 1, `one line (${name}): ${d.rep.text}`);
    assert.equal(FM.worthReporting(d.rep), true);
  }
  assert.equal((await daily('off', { status: 'changed', changed: ['x'], doubts: [] }, false)).calls, 0, 'switched off: not run');

  // 6. The « à revoir » contradictions reach the model with both sides: values, dates, quotations,
  // sources. A derived conflict and a suspect pair of rules, both fictitious.
  const opposed = makeEnv('opposed');
  const kg = path.join(opposed.root, ...KG_DIR.split('/'));
  fs.mkdirSync(kg, { recursive: true });
  const fact = (id, s, p, o, ref, quote, extra = {}) => ({ id, s, p, o, status: 'observed', source: { key: ref.split(':')[0], ref, line: 1, quote }, ...extra });
  fs.writeFileSync(path.join(kg, 'derived.json'), JSON.stringify({
    nodes: { 'projet:exemple': { type: 'projet', label: 'exemple' }, 'env:wsl': { type: 'environnement', label: 'SENTINEL-VALUE-WSL' }, 'env:windows': { type: 'environnement', label: 'SENTINEL-VALUE-WINDOWS' } },
    facts: [
      fact('f-1', 'projet:exemple', 'runs_in', 'env:wsl', 'doc-old.md:1', 'SENTINEL-QUOTE-OLD', { valid_from: '2026-01-02' }),
      fact('f-2', 'projet:exemple', 'runs_in', 'env:windows', 'doc-new.md:1', 'SENTINEL-QUOTE-NEW', { valid_from: '2026-03-04' }),
      fact('f-3', 'mem:rule-a', 'applies_to', 'projet:exemple', 'rule-a.md:1', 'SENTINEL-QUOTE-RULE-A'),
      fact('f-4', 'mem:rule-b', 'applies_to', 'projet:exemple', 'rule-b.md:1', 'SENTINEL-QUOTE-RULE-B'),
    ],
    conflicts: [{ s: 'projet:exemple', p: 'runs_in', facts: ['f-1', 'f-2'] }],
    stale: [],
  }));
  fs.writeFileSync(path.join(kg, 'facts.jsonl'), `${JSON.stringify({ ev: 'pair', id: 'p-1', a: 'mem:rule-a', b: 'mem:rule-b', target: 'projet:exemple', verdict: 'contradiction', why: 'fictitious', by: 'model', at: '2026-12-01T00:00:00Z' })}\n`);
  const seeing = model({ edits: [], doubts: [] });
  await pass(opposed, seeing);
  assert.equal(seeing.calls.length, 1);
  for (const expected of ['SENTINEL-VALUE-WSL', 'SENTINEL-VALUE-WINDOWS', '2026-01-02', '2026-03-04', 'SENTINEL-QUOTE-OLD', 'SENTINEL-QUOTE-NEW', 'doc-old.md:1', 'doc-new.md:1',
    'SENTINEL-QUOTE-RULE-A', 'SENTINEL-QUOTE-RULE-B', 'rule-a.md:1', 'rule-b.md:1']) {
    assert.ok(seeing.calls[0].prompt.includes(expected), `the contradiction is given with both sides: ${expected} is missing`);
  }

  console.log('ok — daily pass over the chef memory');
} finally {
  fs.rmSync(T, { recursive: true, force: true });
}
