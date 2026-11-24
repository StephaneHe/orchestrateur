// ============================================================================
// scripts/loop-guard.mjs — fewer loops in a pipeline run (lot 4, 0.207.0)
// ============================================================================
//
// User decision (2026-11-24), on the chef's study of slow runs: « je retiens
// tout sauf le changement de modèle » (psyAI: 25 % of the steps taken again;
// the same refusal replayed until the limit; items already covered by the code
// rewritten through a red test that could not fail). Three levers of
// pipeline-tuning.mjs, off by default, frozen per run:
//
//  - methodChange: at the SECOND identical refusal of a step, the next try is
//    told to change its method (the « changer d'approche » instruction of the
//    pause menu, given at once instead of after a pause; one extra try when
//    the step had none left). A step that structurally cannot succeed (it must
//    touch files outside of what it may touch: a test in a mechanical edit, the
//    same out-of-scope file twice) pauses at once, with a direct task offered.
//  - routeHints: the classifier is told where such requests belong (content →
//    traduction, a small operation → exploitation / operations, a change of
//    tests → never the « mecanique » nature).
//  - coveredScan: the test list marks the behaviours already ensured by the
//    code, « (déjà couvert: <fichier:ligne|commit>) »; the program checks the
//    proof and the Red step of that item is told so from its first try.
//
// Pure functions only (no file, no process): the engine and the classifier
// call them. Never a keyword routing: the classification stays the model's.
// ============================================================================

import { isRepeated } from './pause-diagnosis.mjs';

// ---------------------------------------------------------------------------
// methodChange
// ---------------------------------------------------------------------------

/** Steps whose refusal for touching tests is structural in a mechanical edit (4b and its variants). */
const GREEN_STEPS = Object.freeze(['vert', 'refactor']);

/** True when the last two refusals of the step are the same (numbers and hashes aside). */
export function secondIdentical(whys) {
  return isRepeated((whys || []).filter(Boolean));
}

/**
 * The instruction given to the next try after two identical refusals: the
 * « changer d'approche » message of the pause menu for this cause when there
 * is one, else a generic change of method. Never the same try again.
 */
export function methodChangeText(d, menu) {
  const o = (menu?.options || []).find(x => x.key === 'changer d’approche' && x.effect?.message);
  const cause = String(d?.cause || '').replace(/\s+/g, ' ').trim().slice(0, 600);
  if (o) return o.effect.message.replace(/\(décision prise à la pause, cause : /, '(décidé par l’orchestrateur après deux refus identiques, cause : ').replace(/^CHANGER D’APPROCHE : /, 'CHANGER D’APPROCHE (deux refus identiques) : ');
  return `CHANGER D’APPROCHE (deux refus identiques, cause : ${cause || 'le même motif deux fois'}) — ne refais pas la même tentative : elle échouerait encore. Écris d’abord dans l’artefact ce qui a empêché les deux essais précédents et la méthode différente que tu vas suivre, puis applique-la.`;
}

/** Files named by a scope refusal (« … : a, b, c »). */
export function refusedFiles(why) {
  const m = /:\s*([^:\n]+)$/.exec(String(why || '').split('\n')[0]);
  return m ? m[1].split(/\s*,\s*/).map(s => s.trim()).filter(Boolean) : [];
}

/**
 * A step that cannot succeed by construction, or null. d: the diagnosis of the
 * refusal (pause-diagnosis.mjs). kind: the nature of the dev request.
 *  - a mechanical edit (no behaviour change) whose code step was refused for
 *    touching tests: the change needs its tests changed, which this nature
 *    forbids — at the first refusal;
 *  - the same out-of-scope refusal twice: the step needs a file it may not touch.
 */
export function structuralBlock({ stepId, kind = null, d, whys = [] }) {
  if (d?.kind !== 'scope_violation') return null;
  const last = (whys || []).filter(Boolean).at(-1) || '';
  const files = refusedFiles(last);
  if (kind === 'mecanique' && GREEN_STEPS.includes(stepId) && /fichiers de test modifiés/i.test(last)) {
    return { reason: 'mecanique-tests', files,
      why: `la modification est classée « mécanique » (aucun changement de comportement, aucun test touché), mais elle exige de modifier des tests (${files.slice(0, 6).join(', ') || 'fichiers de test'}) : aucune tentative de cette étape ne peut réussir` };
  }
  if (secondIdentical(whys)) {
    return { reason: 'out-of-scope', files,
      why: `l’étape a dû toucher deux fois les mêmes fichiers hors de son périmètre (${files.slice(0, 6).join(', ') || 'voir le motif'}) : le travail demandé sort de ce que cette étape a le droit de modifier` };
  }
  return null;
}

/** argv of the direct task (one ordinary turn, outside any pipeline, queued behind this turn). */
export function directTaskArgs({ dispatchScript, project, reason, callback = null, source = null, testLabel = null }) {
  return [dispatchScript, project, '--prompt-stdin', '--hors-pipeline', String(reason || 'tâche directe choisie à la pause').replace(/\s+/g, ' ').slice(0, 300), '--queue-if-busy',
    ...(callback ? ['--callback', callback] : []), ...(source ? ['--source', source] : []), ...(testLabel ? ['--test', testLabel] : [])];
}

/** The request handed to the direct task: the original request, and why the pipeline could not do it. */
export function directTaskPrompt(request, why, run) {
  return `${String(request || '').trim()}\n\n[Note de l'orchestrateur : demande d'abord confiée à un pipeline (exécution ${run}), qui ne pouvait pas la mener à bien — ${String(why || '').replace(/\s+/g, ' ').slice(0, 400)}. Elle est relancée en tâche directe, choix fait à la pause. Le travail des étapes déjà faites de cette exécution est resté dans le projet, non commité : pars de là.]`;
}

// ---------------------------------------------------------------------------
// routeHints (rules of MEANING for the classifier model, never keywords)
// ---------------------------------------------------------------------------

/**
 * Extra rules for the classifier. `offered`: ids of the pipelines it may pick.
 * Content goes to translation when offered; a small one-off operation to the
 * light lanes; a change that must touch tests is never « mecanique ».
 */
export function routeHintRules(offered = []) {
  const has = (id) => offered.includes(id);
  const L = ['AVOID LOOPS (orchestrator rule): pick the lane that is ALLOWED to do the work, or it will be refused try after try. '];
  if (has('traduction')) L.push('Work on the CONTENT of texts (establish, correct, translate, align, proofread texts or their glossary in content files) → traduction, never dev: dev runs a test-first loop that content does not need. ');
  else if (has('redaction')) L.push('Work on the CONTENT of an existing text, with no code to write → redaction, never dev. ');
  if (has('exploitation') || has('operations')) L.push(`A small one-off operation with no code to write (configure, restart, publish, install, push, tag, declare a service) → ${[has('exploitation') && 'exploitation', has('operations') && 'operations'].filter(Boolean).join(' or ')}, never dev. `);
  L.push('For dev, the nature "mecanique" forbids touching any test: when the change requires updating, fixing or rewriting existing tests (a rename used by the tests, a test that is wrong, an intended behaviour change that breaks a test), the nature is "bugfix" or "comportement", never "mecanique". ');
  return L.join('');
}

// ---------------------------------------------------------------------------
// coveredScan
// ---------------------------------------------------------------------------

/** « (déjà couvert: src/x.mjs:12) » on an item of tests.md. */
export const COVERED_MARK_RE = /\(\s*d[ée]j[àa][\s_-]+couvert\s*:\s*([^)]+)\)/i;

/** The proof an item claims, or null. */
export function coveredClaimOf(itemText) {
  const m = COVERED_MARK_RE.exec(String(itemText || ''));
  return m ? m[1].trim().slice(0, 400) : null;
}

/** The line of the test-list instruction. */
export function coveredListLine() {
  return 'AVANT d’écrire la liste, cherche dans le code existant (Grep, Read) si chaque comportement y est DÉJÀ assuré. Si oui, garde sa case et ajoute après « (tests: N) » la marque « (déjà couvert: <fichier:ligne du code de production ou commit>) », par exemple « - [ ] (tests: 1) (déjà couvert: src/search.mjs:42) « lentille » trouve les produits « Lentilles » ». L’orchestrateur vérifie la preuve ; l’étape Rouge de cette case n’écrira alors que le test fidèle qui documente ce comportement, sans code nouveau. Ne marque une case que sur preuve lue dans le code.';
}

/** Lines of the Red step for an item whose claim was checked (proofs: coveredProof of the engine). */
export function coveredHintLines(claim, proofs = []) {
  if (!claim) return [];
  const refs = proofs.map(p => (p.kind === 'commit' ? `commit ${p.ref}` : `${p.ref}${p.line ? `:${p.line}` : ''}`));
  if (!refs.length) return [`La liste de tests marque cet item « déjà couvert » (${claim}), mais l’orchestrateur n’a pas retrouvé cette preuve dans le projet : ne t’y fie pas, traite l’item normalement.`];
  return [`DÉJÀ COUVERT ANNONCÉ (preuve vérifiée par l’orchestrateur : ${refs.join(', ')}) : la liste de tests a trouvé ce comportement déjà assuré par le code. Vérifie-le en lisant ce code ; s’il l’assure bien, écris le test fidèle (il passe), DEJA_COUVERT en tête de l’artefact avec cette preuve, sans aucun code de production. S’il ne l’assure pas, ignore cette annonce et traite l’item normalement.`];
}
