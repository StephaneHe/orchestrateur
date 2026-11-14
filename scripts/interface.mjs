// ============================================================================
// scripts/interface.mjs — the « Interface » pipeline (0.180.0)
// ============================================================================
//
// User request (2026-11-14), agreement verbatim: « ok go ». A professional
// interface asked through the Development ran three times without delivering:
// cut into small tests reviewed one by one, each piece of a screen was refused
// for not standing without the others; no step designed the screen before the
// code, and the review never saw the rendering.
//
//   Capturer (program, the screens as they are) → Maquetter (every screen and
//   state, as static pages) → Capturer la maquette (program, phone and desktop)
//   → Valider la maquette (the USER; after the delay of the automatic answer
//   rule, the model of the case interface.decider decides by a visual review,
//   traced « décidé à votre place après N min ») → Réaliser, ONE turn per
//   screen flow (« parcours »), never per detail → Capturer → Revue visuelle
//   on the real captures (loop: Corriger → Capturer → Revue) → Vérifier
//   (program: the project's tests) → Livrer.
//
// Written ONCE (pipeline-catalog.mjs → `interface`), used two ways:
//   - alone (/interface, --pipeline interface): a pure overhaul; the existing
//     behaviour tests stay unchanged and green;
//   - by the Development when a feature touches the interface (`interface`
//     flag of the classification, --interface): wrapDevPlan() puts the SAME
//     steps around the Development's own (mockup first, screens realised per
//     flow after the tested behaviour, visual review before Livrer). Same
//     cases of the Models page, same placement prompts, for both uses.
//
// Captures, critique and correction reuse design.mjs (no second copy). Pure
// helpers here; the engine glue lives in pipeline-engine.mjs (CODE_STEPS
// interface-*). Switch `interface` of pipeline-tuning.mjs, off by default.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';
import { newExternalRefs, CRITIQUE_JSON, CORRECT_ROLE, CORRECT_SECTIONS } from './design.mjs';

export const INTERFACE_PIPELINE = 'interface';
export const GATE_LIMIT = 'interface_maquette';
export const GATE_STEP = 'valider-maquette';
export const MAQUETTE_DIR = 'maquette';
export const MAQUETTE_CAPTURES = 'maquette-captures.json';
export const MAX_SCREENS = 30;
export const MAX_FLOWS = 8;
/** The mark of an answer given by the delay rule (auto-answer.mjs), read by the gate. */
export const AUTO_MARK = '🤖 auto';
export const DECIDE_KEY = 'décider à ma place';

// The three blocks of the plan, reused as they are by the Development.
export const FRONT = Object.freeze(['capturer', 'maquetter', 'capturer-maquette', GATE_STEP]);
export const BUILD = Object.freeze(['planifier']);          // inserts « realiser » once per flow
export const BACK = Object.freeze(['capturer', 'revue-visuelle', 'verifier-ecrans']);
export const PLAN = Object.freeze([...FRONT, ...BUILD, ...BACK, 'livrer']);
/** Steps of the catalogue the Development borrows (its own « livrer » delivers). */
export const SHARED_STEPS = Object.freeze(['capturer', 'maquetter', 'capturer-maquette', GATE_STEP, 'decider-maquette', 'planifier', 'realiser', 'revue-visuelle', 'corriger', 'verifier-ecrans', 'integrer-ecrans']);

/**
 * The Development's plan with the interface steps around it (pure):
 * mockup and its validation first; the screens realised per flow once the
 * behaviour is written (after the TDD loop, or after 4b in light mode, before
 * its code review); the visual review, then the program's commit of the
 * screens (per-item delivery), right before Livrer.
 */
export function wrapDevPlan(plan) {
  const ids = [...plan];
  const deliver = ids.lastIndexOf('livrer');
  const head = deliver < 0 ? ids : ids.slice(0, deliver);
  const tail = deliver < 0 ? [] : ids.slice(deliver);
  const review = head.lastIndexOf('revue');
  const body = review < 0 ? [...head, ...BUILD] : [...head.slice(0, review), ...BUILD, ...head.slice(review)];
  return [...FRONT, ...body, ...BACK, 'integrer-ecrans', ...tail];
}

// ---------------------------------------------------------------------------
// The mockup (judged by the code)
// ---------------------------------------------------------------------------

const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const posix = (p) => String(p || '').replace(/\\/g, '/');
const text = (v, max = 300) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/**
 * maquette.json: every screen (one static page per screen AND state, under
 * the run's `maquette/` folder), grouped into flows that partition them.
 * A mockup renders alone: no external resource.
 * → { ok, screens[{id, titre, etat, file}], flows[{id, titre, ecrans[]}] } | { ok: false, why }
 */
export function checkMaquette(json, { dir }) {
  if (!json || typeof json !== 'object') return { ok: false, why: 'JSON invalide' };
  const list = Array.isArray(json.ecrans) ? json.ecrans : null;
  if (!list?.length) return { ok: false, why: 'champ « ecrans » (liste) vide ou absent : une entrée par écran ET par état' };
  if (list.length > MAX_SCREENS) return { ok: false, why: `${list.length} écrans : au plus ${MAX_SCREENS} (regroupe les états proches, ou découpe la demande)` };
  const screens = [];
  const seen = new Set(), files = new Set();
  for (const [i, e] of list.entries()) {
    const id = String(e?.id || '').trim();
    if (!ID_RE.test(id)) return { ok: false, why: `ecrans[${i}] : « id » attendu (minuscules, chiffres, tirets ; reçu « ${text(e?.id, 40) || '—'} »)` };
    if (seen.has(id)) return { ok: false, why: `écran « ${id} » en double` };
    seen.add(id);
    if (text(e.titre).length < 3) return { ok: false, why: `« ${id} » : « titre » absent` };
    if (text(e.etat).length < 3) return { ok: false, why: `« ${id} » : « etat » absent (ex. « liste remplie », « liste vide », « erreur d’envoi »)` };
    const rel = posix(e.fichier).replace(/^\.\//, '');
    if (!/^maquette\/[\w.-]+\.html?$/i.test(rel)) return { ok: false, why: `« ${id} » : « fichier » doit être une page HTML du dossier de la maquette (« ${MAQUETTE_DIR}/${id}.html »), reçu « ${text(e?.fichier, 80) || '—'} »` };
    if (files.has(rel.toLowerCase())) return { ok: false, why: `« ${id} » : la page ${rel} sert déjà à un autre écran (une page par écran et par état)` };
    files.add(rel.toLowerCase());
    const abs = path.join(dir, rel);
    let html = null;
    try { html = fs.readFileSync(abs, 'utf8'); } catch { /* reported below */ }
    if (html == null) return { ok: false, why: `« ${id} » : page ${rel} absente du dossier d’artefacts` };
    if (html.trim().length < 200 || !/<(html|body|main|div|section)\b/i.test(html)) return { ok: false, why: `« ${id} » : ${rel} n’est pas une page HTML complète (moins de 200 caractères, ou sans balise de structure)` };
    const ext = newExternalRefs([rel], { before: () => '', after: () => html });
    if (ext.length) return { ok: false, why: `« ${id} » : la maquette doit s’afficher seule, sans ressource externe (${ext.slice(0, 3).map(r => r.url).join(', ')}) — styles et images dans la page` };
    screens.push({ id, titre: text(e.titre, 120), etat: text(e.etat, 160), file: rel });
  }
  const flowList = Array.isArray(json.parcours) ? json.parcours : null;
  if (!flowList?.length) return { ok: false, why: 'champ « parcours » (liste) vide ou absent : regroupe les écrans par parcours de l’utilisateur' };
  if (flowList.length > MAX_FLOWS) return { ok: false, why: `${flowList.length} parcours : au plus ${MAX_FLOWS} (un parcours = un enchaînement d’écrans réalisé d’un seul tenant)` };
  const flows = [];
  const used = new Map(), flowIds = new Set();
  for (const [i, p] of flowList.entries()) {
    const id = String(p?.id || '').trim();
    if (!ID_RE.test(id)) return { ok: false, why: `parcours[${i}] : « id » attendu (minuscules, chiffres, tirets)` };
    if (flowIds.has(id)) return { ok: false, why: `parcours « ${id} » en double` };
    flowIds.add(id);
    if (text(p.titre).length < 3) return { ok: false, why: `parcours « ${id} » : « titre » absent` };
    const ecrans = Array.isArray(p.ecrans) ? p.ecrans.map(x => String(x).trim()) : [];
    if (!ecrans.length) return { ok: false, why: `parcours « ${id} » : aucun écran` };
    for (const s of ecrans) {
      if (!seen.has(s)) return { ok: false, why: `parcours « ${id} » : écran « ${s} » inconnu (absent de « ecrans »)` };
      if (used.has(s)) return { ok: false, why: `écran « ${s} » dans deux parcours (« ${used.get(s)} » et « ${id} ») : chaque écran est réalisé une seule fois` };
      used.set(s, id);
    }
    flows.push({ id, titre: text(p.titre, 120), ecrans });
  }
  const orphan = screens.filter(s => !used.has(s.id));
  if (orphan.length) return { ok: false, why: `écran(s) dans aucun parcours : ${orphan.map(s => s.id).join(', ')}` };
  return { ok: true, screens, flows };
}

/** The mockup in a few lines (shown in the pause of the stopping point and in the report). */
export function maquetteSummary(m) {
  if (!m?.ok) return '';
  return `Maquette : ${m.screens.length} écran(s) et état(s), ${m.flows.length} parcours — ${m.flows.map(f => `« ${f.titre} » (${f.ecrans.length})`).join(', ')}.`;
}

/** Screens of the validated mockup that no real capture shows (ids compared on the capture's last segment). */
export function uncapturedScreens(screens, shots) {
  const norm = (s) => String(s || '').toLowerCase().replace(/\\/g, '/').replace(/\.png$/, '');
  const seen = new Set((shots || []).map(s => norm(s.id).split('/').pop().replace(/-(light|dark)$/, '')));
  return (screens || []).filter(s => !seen.has(norm(s.id)));
}

// ---------------------------------------------------------------------------
// The decision taken in the user's place (case interface.decider)
// ---------------------------------------------------------------------------

/** decision-maquette.json → { ok, decision: 'valider'|'corriger', raisons, remarques[] } | { ok: false, why } */
export function checkDecision(json) {
  if (!json || typeof json !== 'object') return { ok: false, why: 'JSON invalide' };
  const decision = String(json.decision || '').trim().toLowerCase();
  if (!['valider', 'corriger'].includes(decision)) return { ok: false, why: `« decision » doit valoir « valider » ou « corriger » (reçu « ${text(json.decision, 40) || '—'} »)` };
  const raisons = text(json.raisons, 1200);
  if (raisons.length < 20) return { ok: false, why: '« raisons » absent ou trop court : dis ce que tu as VU sur les captures et pourquoi tu décides ainsi' };
  const remarques = (Array.isArray(json.remarques) ? json.remarques : []).map(r => text(r, 400)).filter(Boolean);
  if (decision === 'corriger' && !remarques.length) return { ok: false, why: '« corriger » sans « remarques » : liste précisément ce que la maquette doit changer (écran, élément)' };
  return { ok: true, decision, raisons, remarques };
}

// ---------------------------------------------------------------------------
// The stopping point (the user's decision, or the model's after the delay)
// ---------------------------------------------------------------------------

export const DEFAULT_MAX_ROUNDS = 3;
/** Corrections of the mockup allowed (`.orchestrateur/pipeline.json` → interface.maxMaquettes, 1 to 5). */
export function maxRounds(cfg) {
  const n = Number(cfg?.interface?.maxMaquettes);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : DEFAULT_MAX_ROUNDS;
}

/**
 * What the gate does (pure).
 *   gate     { rounds, max, delegated?, pending? } — its state in run.json
 *   answer   null | { key: 'valider'|'corriger'|'prolonger'|'decider', text }
 *   decision null | the checked decision of the model (when `pending`)
 * → { action: 'ask'|'pass'|'redo'|'need-remarks'|'limit'|'decide', by?, rounds, max, remarks? }
 */
export function gateDecision({ gate = {}, answer = null, decision = null } = {}) {
  const rounds = gate.rounds || 0;
  const max = gate.max || DEFAULT_MAX_ROUNDS;
  // The model's decision, asked at the previous visit.
  if (gate.pending && decision?.ok) {
    if (decision.decision === 'valider') return { action: 'pass', by: 'model', rounds, max };
    if (rounds >= max) return { action: 'limit', by: 'model', rounds, max, remarks: decision.remarques };
    return { action: 'redo', by: 'model', rounds: rounds + 1, max, remarks: decision.remarques };
  }
  const key = answer?.key || null;
  const said = String(answer?.text || '').trim();
  if (key === 'valider') return { action: 'pass', by: 'utilisateur', rounds, max };
  if (key === 'decider') return { action: 'decide', rounds, max };
  if (key === 'prolonger') {
    if (rounds < max) return { action: 'ask', rounds, max };
    const extended = max + DEFAULT_MAX_ROUNDS;
    return said ? { action: 'redo', by: 'utilisateur', rounds: rounds + 1, max: extended, remarks: [said] } : { action: 'need-remarks', rounds, max: extended, word: 'prolonger' };
  }
  if (key === 'corriger') {
    if (rounds >= max) return { action: 'limit', rounds, max };
    return said ? { action: 'redo', by: 'utilisateur', rounds: rounds + 1, max, remarks: [said] } : { action: 'need-remarks', rounds, max };
  }
  // No answer: the model keeps deciding once the user (or the delay) handed it the decision.
  if (gate.delegated && rounds < max) return { action: 'decide', rounds, max };
  return { action: rounds >= max ? 'limit' : 'ask', rounds, max };
}

/** Was the answer given by the delay rule (auto-answer.mjs) rather than typed by the user? */
export const isAutoAnswer = (answerText) => String(answerText || '').includes(AUTO_MARK);

/** Whole minutes between the question and the decision taken in the user's place. */
export function minutesSince(askedAt, now = Date.now()) {
  const t = Date.parse(askedAt || '');
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60_000)) : null;
}

/** « décidé à votre place après N min » — the trace of a delegated decision, the same words everywhere. */
export function delegatedText({ by = 'délai', afterMin = null, model = null } = {}) {
  const who = model ? `le model ${model}` : 'le model de la case « interface.decider »';
  return by === 'délai'
    ? `décidé à votre place après ${afterMin ?? '?'} min sans réponse, par ${who} (revue visuelle des captures)`
    : `décidé à votre place, à votre demande, par ${who} (revue visuelle des captures)`;
}

/** The pause of the stopping point: what is shown, the choices' context. */
export function gatePause({ action, rounds, max, files = [], summary = '', word = null, remarks = [] }) {
  const shown = files.length ? ` Captures à regarder (téléphone et ordinateur) : ${files.map(f => `\`${f}\``).join(', ')}.` : '';
  const left = Math.max(0, max - rounds);
  const what = action === 'limit'
    ? `la maquette a déjà été corrigée ${rounds} fois (limite : ${max}).${summary ? ` ${summary}` : ''}${remarks.length ? ` Remarques restantes du model : ${remarks.slice(0, 5).join(' ; ')}.` : ''}${shown} Une nouvelle correction n’est possible qu’en prolongeant.`
    : action === 'need-remarks'
      ? `vous avez demandé de corriger la maquette, mais sans dire quoi : écrivez vos remarques après « ${word || 'corriger la maquette'} » (ex. « corriger la maquette : la liste à gauche, plus d’air entre les cartes »).${shown}`
      : `la maquette de l’interface est prête et attend votre décision avant toute réalisation : rien n’a encore été modifié dans le projet.${summary ? ` ${summary}` : ''}${shown} ${left} correction(s) possible(s) avant la limite. Sans réponse de votre part dans le délai de la règle de réponse automatique (inactif depuis plus de 15 min, puis 5 min sans réponse), le model décide à votre place par une revue visuelle, et le dit.`;
  return { limit: GATE_LIMIT, what, extra: { point: 'maquette', rounds, max, atLimit: action === 'limit', files } };
}

/** The menu of the stopping point (keys of pause-diagnosis.mjs OPTION_KEYS). */
export function gateOptions({ rounds = 0, max = DEFAULT_MAX_ROUNDS, atLimit = false } = {}) {
  const O = [{ key: 'valider la maquette', does: 'je réalise les écrans en suivant cette maquette, parcours par parcours.', effect: { interface: 'valider' } }];
  if (atLimit) O.push({ key: 'prolonger', does: `j’accorde ${DEFAULT_MAX_ROUNDS} corrections de plus et je refais la maquette avec vos remarques (écrivez-les après « prolonger »).`, effect: { interface: 'prolonger' } });
  else O.push({ key: 'corriger la maquette', does: `je refais la maquette avec vos remarques, écrites après « corriger la maquette » (correction ${rounds + 1} sur ${max}).`, effect: { interface: 'corriger' } });
  if (!atLimit) O.push({ key: DECIDE_KEY, does: 'le model de la case « interface.decider » juge la maquette sur ses captures et décide lui-même (valider, ou la faire corriger) ; sa décision est tracée et visible.', effect: { interface: 'decider' } });
  return O;
}

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

export const MAQUETTE_JSON = '{"ecrans": [{"id": "intervenants-liste", "titre": "Liste des intervenants", "etat": "liste remplie", "fichier": "maquette/intervenants-liste.html"}, {"id": "intervenants-vide", "titre": "Liste des intervenants", "etat": "aucun intervenant", "fichier": "maquette/intervenants-vide.html"}], "parcours": [{"id": "gerer-intervenants", "titre": "Gérer les intervenants", "ecrans": ["intervenants-liste", "intervenants-vide"]}], "principes": "grille, typographie, couleurs, composants retenus, en quelques phrases"}';
export const DECISION_JSON = '{"decision": "valider|corriger", "raisons": "ce que tu as vu sur les captures et pourquoi tu décides ainsi", "remarques": ["si corriger : ce qui doit changer, écran par écran"]}';

export const MAQUETTE_ROLE = 'MAQUETTER L’INTERFACE avant tout code : conçois l’ENSEMBLE des écrans que demande la demande (demande.md), comme un designer produit exigeant — pas un détail après l’autre. '
  + 'Les captures jointes montrent l’interface telle qu’elle est aujourd’hui (s’il y en a) : pars d’elles et du code d’affichage existant (lis-le), garde ce qui marche. '
  + 'Écris UNE page HTML statique par écran ET par état utile (rempli, vide, chargement, erreur, sélection en cours, fenêtre ouverte…) dans le dossier « maquette/ » du dossier d’artefacts : chaque page s’affiche SEULE (styles dans la page, aucune ressource externe, aucun script nécessaire), avec un contenu réaliste, et se lit aussi bien sur téléphone (390 px) que sur ordinateur (1280 px) — l’orchestrateur capture chaque page dans les deux largeurs. '
  + 'Regroupe les écrans en PARCOURS de l’utilisateur (un parcours = un enchaînement d’écrans qui sera réalisé d’un seul tenant) : chaque écran dans un parcours et un seul. '
  + 'Si une charte graphique du projet est indiquée, elle est le cadre. Si des remarques sont jointes (remarques-maquette.md, messages joints à la reprise), applique-les toutes. '
  + 'Cette maquette sera MONTRÉE À L’UTILISATEUR, qui la valide ou la corrige avant toute réalisation. Ne modifie AUCUN fichier du projet.';

export const DECIDE_ROLE = 'DÉCIDER À LA PLACE DE L’UTILISATEUR, absent : la maquette de l’interface attend sa validation et il n’a pas répondu (ou il t’a confié la décision). '
  + 'Les captures jointes sont les pages de la maquette, rendues par un navigateur en téléphone et en ordinateur. Regarde CHAQUE capture et juge la maquette comme il le ferait : répond-elle à TOUTE la demande (demande.md : chaque écran, chaque état, chaque parcours demandé) ? tient-elle un niveau professionnel (mise en page, hiérarchie, lisibilité, cohérence des composants, téléphone ET ordinateur) ? '
  + '« valider » si oui ; sinon « corriger », avec des remarques précises (écran, élément, ce qui doit changer) : la maquette sera refaite puis te sera soumise de nouveau. '
  + 'Tu ne poses aucune question et tu ne modifies aucun fichier. Ta décision est tracée et montrée à l’utilisateur (« décidé à votre place »).';

export const BUILD_ROLE = 'RÉALISER LES ÉCRANS D’UN PARCOURS, d’un seul tenant : tous les écrans et états du parcours indiqué plus bas, fidèles à la maquette VALIDÉE (ses pages HTML et leurs captures, jointes à ce message), dans le vrai code du projet — jamais un détail isolé. '
  + 'Reprends la structure, la mise en page et les composants de la maquette ; branche chaque écran sur le comportement existant du projet. '
  + 'N’ajoute AUCUNE ressource externe (police, feuille de style, script ou image d’un autre site) sans la déclarer dans la section « ## Ressources externes » de l’artefact avec sa raison (sinon « aucune ») : l’orchestrateur compare. '
  + 'Pour que la revue visuelle voie tes écrans, mets à jour la déclaration de capture du projet (.orchestrateur/pipeline.json → « design » : « screens » ou la commande « capture ») : chaque écran et état de ce parcours doit y avoir sa capture, sous l’IDENTIFIANT de la maquette. '
  + 'Écris dans l’artefact une section « ## Écrans réalisés » : chaque écran du parcours, le ou les fichiers du projet qui le portent. Ne commite pas.';
export const BUILD_SECTIONS = ['Écrans réalisés', 'Ressources externes'];
/** What changes with the use: a pure overhaul keeps the behaviour; a feature wires the screens to the tested behaviour. */
export const BUILD_SCOPE = Object.freeze({
  interface: 'REFONTE PURE : aucun changement de comportement, d’API ni de données ; les tests existants restent INCHANGÉS et verts (l’orchestrateur compare leur empreinte et lance la suite).',
  dev: 'FONCTIONNALITÉ : le comportement nouveau a été écrit et testé par les étapes de tests qui précèdent ; branche les écrans dessus sans le modifier. Les tests existants restent INCHANGÉS et verts ; un comportement qui manque encore se signale dans l’artefact (« ## Reste à faire »), il ne s’écrit pas ici sans test.',
});

export const REVIEW_ROLE = 'REVUE VISUELLE des écrans RÉALISÉS, avant toute livraison : les captures jointes à ce message sont les écrans réellement rendus par un navigateur (téléphone 390×844 et ordinateur 1280×800) après la réalisation. '
  + 'Regarde CHAQUE capture et juge-la comme un designer exigeant juge un produit professionnel, ET contre la maquette validée (ses captures sont listées plus bas : ouvre-les avec Read pour comparer) : écran manquant ou incomplet, écart à la maquette, mise en page, hiérarchie, typographie, espacements, contrastes, cohérence des composants, lisibilité sur téléphone, états vides et d’erreur. Seul compte ce qui SE VOIT. '
  + 'Classe chaque problème : P1 = écran de la maquette absent, cassé ou non professionnel ; P2 = écart net à la maquette ou gêne nette ; P3 = finition. Écris ton critère d’arrêt (« critere_arret ») et « arret » : true seulement s’il ne reste AUCUN P1 ni P2 (l’orchestrateur relance une correction tant qu’il en reste, au plus quelques tours). Une entrée par capture, « problemes » vide si l’écran est irréprochable. Ne modifie aucun fichier.';

export { CRITIQUE_JSON as REVIEW_JSON, CORRECT_ROLE as FIX_ROLE, CORRECT_SECTIONS as FIX_SECTIONS };

/** The lines describing the mockup's pages and captures for a step prompt. */
export function maquetteLines(m, shots, { attached = [], artRel = (f) => f } = {}) {
  const L = [];
  if (!m?.ok) return L;
  const joined = new Set(attached);
  L.push(`Maquette validée — ${m.screens.length} écran(s) et état(s), pages dans \`${artRel(MAQUETTE_DIR)}\` :`);
  for (const s of m.screens) L.push(`- ${s.id} — ${s.titre} (${s.etat}) — \`${artRel(s.file)}\``);
  if (shots?.length) {
    L.push('Captures de la maquette (rendues par l’orchestrateur) :');
    for (const s of shots) L.push(`- ${s.id} (${s.viewport || 'vue'} ${s.width}×${s.height}) — \`${posix(s.relPath)}\`${joined.has(s.id) ? ' — jointe en image à ce message' : ' — à ouvrir avec l’outil Read'}`);
  }
  return L;
}

/** verification.md of an Interface run (the run's result, read by the user). */
export function interfaceReport({ maquette = null, gate = null, flows = [], critiques = [], rounds = [], maxRounds: max, test = null, kept = {}, relKept = (p) => p, notes = [], missing = [] }) {
  const fmt = (c) => (c ? `P1 ${c.P1}, P2 ${c.P2}, P3 ${c.P3}` : '—');
  const last = critiques.at(-1) || null;
  const L = ['## Résultat', ''];
  if (maquette?.ok) L.push(`- ${maquetteSummary(maquette)}`);
  if (gate?.validated) {
    const v = gate.validated;
    L.push(`- Validation de la maquette : ${v.by === 'utilisateur' ? `par vous${gate.rounds ? ` après ${gate.rounds} correction(s)` : ' du premier coup'}` : `🤖 ${delegatedText({ by: v.delegatedBy, afterMin: v.afterMin, model: v.model })}${gate.rounds ? ` après ${gate.rounds} correction(s)` : ''}${v.raisons ? ` — raisons : ${v.raisons}` : ''}`}.`);
  }
  L.push(`- Réalisation : ${flows.length ? flows.map(f => `« ${f.titre} » (${f.ecrans.length} écran(s))`).join(', ') : '—'} — un tour par parcours, jamais par détail.`);
  L.push(`- Revue visuelle sur les captures réelles : ${Math.max(0, critiques.length - 1)} tour(s) de correction (au plus ${max}) ; problèmes à la première revue : ${fmt(critiques[0]?.counts)} ; à la dernière : ${fmt(last?.counts)}${last?.critere ? ` — critère d’arrêt : « ${last.critere} »` : ''}.`);
  if (missing.length) L.push(`- ⚠ Écran(s) de la maquette sans capture réelle à la dernière revue : ${missing.join(', ')}.`);
  if (test) L.push(`- Tests du projet : ${test.skipped ? test.skipped : `\`${test.command}\` → ${test.ok ? 'vert' : 'ROUGE'} (code ${test.code}${test.ms ? `, ${Math.round(test.ms / 1000)} s` : ''})`}.`);
  for (const n of notes) L.push(`- ${n}`);
  L.push('', '## Captures (hors dépôt)', '');
  if (kept.avant) L.push(`- Avant : \`${relKept(kept.avant.dir)}\` (${kept.avant.shots} image(s))`);
  if (kept.maquette) L.push(`- Maquette validée : \`${relKept(kept.maquette.dir)}\` (${kept.maquette.shots} image(s))`);
  if (kept.apres) L.push(`- Après : \`${relKept(kept.apres.dir)}\` (${kept.apres.shots} image(s))`);
  if (!kept.avant && !kept.maquette && !kept.apres) L.push('- aucune capture gardée');
  const p3 = (last?.problems || []).filter(p => p.gravite === 'P3');
  L.push('', '## Points de finition restants (P3)', '');
  L.push(...(p3.length ? p3.slice(0, 30).map(p => `- ${p.ecran} — ${p.probleme}`) : ['- aucun']));
  return `${L.join('\n')}\n`;
}
