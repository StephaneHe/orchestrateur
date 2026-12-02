// ============================================================================
// scripts/failed-first.mjs — replay only the red tests before a whole targeted run
// ============================================================================
// User request (2026-12-01): « si un test échoue, relancer d'abord ce seul test, et ne refaire
// la vérification complète que s'il passe ». Pure decisions only: regression.mjs owns the
// runs and the reports, this module owns "what do we replay first, and is it green".
//
// Memory: one small file per regress dir, written atomically at the end of every targeted run.
// It holds the red ids (`suite:<file>`, `http:<id>`, `navigateur:<id>`) of the LAST COMPLETE
// run of the same key. A newer green, another key, an incomplete run or an unreadable file
// means "no red to replay": the normal run goes ahead, with the reason printed.
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from './atomic-file.mjs';

export const MEMORY_FILE = 'failed-first.json';
const ID_RE = /^(suite|http|navigateur):[\w.-]+$/;

export const memoryPath = (regressDir) => path.join(regressDir, MEMORY_FILE);

/** Comparable runs share project folder, command and semantic options (never --out / --label). */
export function memoryKey({ root, argv }) {
  const keep = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' || argv[i] === '--label') { i++; continue; }
    keep.push(argv[i]);
  }
  return JSON.stringify({ root: path.resolve(root).toLowerCase(), argv: keep });
}

export function readMemory(file) {
  try { const m = JSON.parse(fs.readFileSync(file, 'utf8')); return m && typeof m === 'object' ? m : null; } catch { return null; }
}

/** What the next run of `key` writes once it ended. `complete` false = interrupted, stale, timed out. */
export function memoryAfter({ key, results, complete, at }) {
  if (!complete) return { key, at, complete: false, red: [] };
  const red = [...new Set(results.filter(r => r.status === 'KO').map(r => r.id))];
  return { key, at, complete: true, red };
}

export function writeMemory(file, mem) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeFileAtomic(file, JSON.stringify(mem, null, 2));
}

/** `{ red: [ids] }` to replay first, or `{ red: null, reason }` for the normal run. */
export function plan({ memory, key, disabled = false }) {
  if (disabled) return { red: null, reason: 'désactivé (--no-failed-first ou étape de pipeline)' };
  if (!memory) return { red: null, reason: 'aucun résultat précédent lisible' };
  if (memory.key !== key) return { red: null, reason: 'dernier résultat d’un autre dossier ou d’autres options' };
  if (memory.complete !== true) return { red: null, reason: 'dernier passage interrompu ou incomplet' };
  if (!Array.isArray(memory.red) || !memory.red.length) return { red: null, reason: 'dernier passage vert' };
  const valid = memory.red.filter(id => ID_RE.test(String(id)));
  if (valid.length !== memory.red.length) return { red: null, reason: 'identifiant de test illisible dans la mémoire' };
  // Browser walks share one page prepared by the walks before them: played alone they fail on
  // a page never loaded (navigateur:queue-held, 2026-12-02). They wait for the whole run.
  const deferred = valid.filter(id => !replayableAlone(id));
  const red = valid.filter(replayableAlone);
  if (!red.length) return { red: null, deferred, reason: `seuls des parcours navigateur rouges (${deferred.join(', ')}) : ils dépendent des parcours précédents de la même page, rejoués dans la vérification ciblée entière` };
  return deferred.length ? { red, deferred } : { red };
}

/** Suites and HTTP walks can be replayed alone; browser walks cannot. */
export const replayableAlone = (id) => !String(id).startsWith('navigateur:');

/** Split red ids by what the runner selects: suite files, and HTTP / browser walk ids. */
export function selectionOf(red) {
  return {
    suites: red.filter(id => id.startsWith('suite:')).map(id => id.slice('suite:'.length)),
    checks: red.filter(id => !id.startsWith('suite:')),
  };
}

/** A red id is green only if it was really played and passed; absent, NA or KO stays red. */
export function stillRed(red, results) {
  return red.filter(id => !results.some(r => r.id === id && r.status === 'OK')).map(id => {
    const r = results.find(x => x.id === id);
    return { id, why: !r ? 'non joué ou introuvable' : r.status === 'NA' ? 'non applicable (non compté vert)' : 'toujours rouge' };
  });
}

/**
 * Orchestrates the two phases. `playRed(red)` plays ONLY those ids and returns the results;
 * `playFull()` is the normal targeted run. Resolves `{ phase, failed }`: `phase` is 'red' when
 * it stopped after the red tests (full never called), 'full' otherwise.
 */
export async function runFailedFirst({ red, playRed, playFull }) {
  if (red?.length) {
    const results = await playRed(red);
    const failed = stillRed(red, results);
    if (failed.length) return { phase: 'red', failed };
  }
  await playFull();
  return { phase: 'full', failed: [] };
}
