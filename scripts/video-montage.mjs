// ============================================================================
// scripts/video-montage.mjs — Vidéo, variante « montage d'après une référence »
// ============================================================================
//
// User agreement (2026-11-09), verbatim: « 7. oui », to « Variante du pipeline
// Vidéo : votre accord pour la créer, avec un plan de montage puis une
// relecture validés par vous ». Proposal of a musician, kept as is: acquire →
// analyse the style → sort the rushes → editing plan validated → edit →
// check → review by the user (back to the edit if needed) → deliver, as a
// MODE of the video pipeline rather than a new pipeline.
//
// Every step has its contract and a criterion checked here by code. The two
// stopping points (« plan », « relecture ») are the user's: the run pauses
// with a clear question; « valider … » goes on, « corriger … » with remarks
// goes back (re-plan, or re-edit), each loop counted and bounded.
//
// Pure functions: nothing here reads the disk except through checkMediaFiles
// (given its roots), and nothing mutates what it receives.
// ============================================================================

import path from 'node:path';
import { checkMediaFiles } from './media-check.mjs';

export const MONTAGE_MODE = 'montage';
export const MONTAGE_LABEL = 'montage d’après une référence';
export const MONTAGE_PLAN = Object.freeze(['reference', 'style', 'rushes', 'plan', 'valider-plan', 'monter-plan', 'controler', 'relecture', 'livrer']);

/** The two stopping points where the USER decides. */
export const POINTS = Object.freeze({
  plan: Object.freeze({ limit: 'montage_plan', step: 'valider-plan', validate: 'valider le plan', fix: 'corriger le plan', redo: Object.freeze(['plan', 'valider-plan']),
    what: 'le plan de montage', back: 'au plan de montage' }),
  relecture: Object.freeze({ limit: 'montage_relecture', step: 'relecture', validate: 'valider le montage', fix: 'corriger le montage', redo: Object.freeze(['monter-plan', 'controler', 'relecture']),
    what: 'le montage', back: 'au montage' }),
});
export const GATE_LIMITS = Object.freeze(Object.values(POINTS).map(p => p.limit));
export const pointOfLimit = (limit) => Object.keys(POINTS).find(k => POINTS[k].limit === limit) || null;

/** Corrections allowed per stopping point (`.orchestrateur/pipeline.json` → montage.maxRelectures, 1 to 5). */
export const DEFAULT_MAX_ROUNDS = 3;
export function maxRounds(cfg) {
  const n = Number(cfg?.montage?.maxRelectures);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : DEFAULT_MAX_ROUNDS;
}

// ---------------------------------------------------------------------------
// Roles (the contract of each model step)
// ---------------------------------------------------------------------------

export const ROLES = Object.freeze({
  reference: 'ACQUÉRIR la vidéo de RÉFÉRENCE (celle dont il faut reprendre le style) et les RUSHES (les prises brutes à monter), d’après la demande : fichiers fournis, téléchargement autorisé, capture. Range-les dans le projet (ou dans le dossier d’artefacts s’ils ne sont pas des livrables). Dans l’artefact, une section « ## Référence » (le chemin de la vidéo de référence entre accents graves, et sa provenance) et une section « ## Rushes » (un chemin par rush entre accents graves, et sa provenance). L’orchestrateur ouvre chaque fichier : vidéo valide, rushes distincts de la référence.',
  style: 'ANALYSER LE STYLE de la vidéo de référence (acquisition-montage.md) : rythme (durée moyenne des plans, accélérations), types de plans et cadrages, transitions, son (musique, voix, ambiance, niveaux), titres et textes à l’écran, durée totale. Mesure ce qui peut l’être avec les outils (détection de scènes ffmpeg, ffprobe) plutôt que de l’estimer ; écris les mesures et ce qu’elles donnent. Les fichiers temporaires vont dans le dossier d’artefacts. Ne modifie AUCUN fichier du projet.',
  rushes: 'TRIER LES RUSHES (acquisition-montage.md) d’après le style analysé (style.md) et la demande : pour CHAQUE rush, « garder » (true/false), la raison, et les moments utilisables (début et fin en secondes ou en « mm:ss », avec une note). Chaque rush acquis figure une fois et une seule ; au moins un est gardé. Ne modifie AUCUN fichier du projet.',
  plan: 'ÉCRIRE LE PLAN DE MONTAGE d’après le style (style.md), le tri (rushes.json) et la demande : la durée cible et, dans l’ordre, chaque séquence — le rush (un rush gardé), son début et sa fin (secondes ou « mm:ss »), son rôle dans le récit, la transition vers la suivante ; la musique et les titres s’il y en a. Ce plan sera MONTRÉ À L’UTILISATEUR, qui le valide ou le corrige avant tout montage : il doit se lire seul. Si des remarques de l’utilisateur sont jointes (messages joints à la reprise), applique-les toutes. Ne modifie AUCUN fichier du projet.',
  'monter-plan': 'MONTER la vidéo en suivant EXACTEMENT le plan validé par l’utilisateur (plan-montage.json) et le style de la référence (style.md) : coupes aux horodatages du plan, ordre des séquences, transitions, son. Écris les commandes exactes (ffmpeg…) dans l’artefact, pour qu’on puisse les rejouer. Liste la vidéo produite dans « ## Fichiers » (un fichier NOUVEAU : ni un rush ni la référence). Si des remarques de relecture de l’utilisateur sont jointes, applique-les toutes. L’orchestrateur ouvre le fichier et, si ffprobe est installé, compare sa durée à celle du plan.',
});

export const JSON_EXAMPLES = Object.freeze({
  rushes: '{"rushes": [{"fichier": "rushes/prise-01.mp4", "garder": true, "raison": "lumière et cadrage proches de la référence", "moments": [{"debut": "00:04", "fin": "00:11", "note": "plan large d’ouverture"}]}]}',
  plan: '{"duree_cible": "00:45", "sequences": [{"rush": "rushes/prise-01.mp4", "debut": "00:04", "fin": "00:11", "role": "ouverture", "transition": "cut"}], "musique": "facultatif", "titres": "facultatif"}',
});

// ---------------------------------------------------------------------------
// Criteria
// ---------------------------------------------------------------------------

const norm = (p) => String(p || '').trim().replace(/\\/g, '/').replace(/^\.\//, '');

/** Seconds from a number or a « hh:mm:ss(.s) » / « mm:ss » / « ss » text, or null. */
export function parseTime(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  const t = String(v ?? '').trim().replace(',', '.');
  if (!/^\d+(?:\.\d+)?$|^\d{1,2}:\d{1,2}(?::\d{1,2})?(?:\.\d+)?$/.test(t)) return null;
  return t.split(':').reduce((acc, x) => acc * 60 + Number(x), 0);
}

/** Backquoted paths of one « ## <title> » section of a Markdown artefact. */
export function sectionFiles(art, title) {
  const lines = String(art || '').split(/\r?\n/);
  const key = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const start = lines.findIndex(l => /^##\s/.test(l) && key(l).includes(key(title)));
  if (start < 0) return [];
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  const body = lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
  return [...new Set([...body.matchAll(/`([^`\n]+\.[A-Za-z0-9]{2,5})`/g)].map(m => m[1].trim()))];
}

/** Acquisition: one reference video, at least one rush, every file a real video, rushes ≠ reference. */
export function checkAcquisition(art, { roots, env } = {}) {
  const reference = sectionFiles(art, 'Référence');
  const rushes = sectionFiles(art, 'Rushes');
  if (!reference.length) return { ok: false, why: 'section « ## Référence » sans vidéo de référence (un chemin entre accents graves)' };
  if (reference.length > 1) return { ok: false, why: `une seule vidéo de référence attendue dans « ## Référence » (${reference.length} listées)` };
  if (!rushes.length) return { ok: false, why: 'section « ## Rushes » sans aucun rush (un chemin entre accents graves par rush)' };
  const ref = norm(reference[0]);
  if (rushes.some(r => norm(r) === ref)) return { ok: false, why: `la vidéo de référence est aussi listée comme rush : ${reference[0]}` };
  const r = checkMediaFiles(reference, { kind: 'video', min: 1, roots, env });
  if (!r.ok) return { ok: false, why: `référence : ${r.why}` };
  const k = checkMediaFiles(rushes, { kind: 'video', min: rushes.length, roots, env });
  if (!k.ok) return { ok: false, why: `rushes : ${k.why}` };
  return { ok: true, reference: reference[0], rushes, files: [...r.files, ...k.files] };
}

/** Sorting: every acquired rush exactly once, a decision and a reason each, at least one kept, valid moments. */
export function checkSorting(json, { rushes = [] } = {}) {
  const list = Array.isArray(json?.rushes) ? json.rushes : null;
  if (!list) return { ok: false, why: 'champ « rushes » (liste) absent' };
  const acquired = new Map(rushes.map(r => [norm(r), r]));
  const seen = new Set();
  for (const [i, x] of list.entries()) {
    const f = norm(x?.fichier);
    if (!f) return { ok: false, why: `rush n° ${i + 1} : « fichier » absent` };
    if (!acquired.has(f)) return { ok: false, why: `« ${x.fichier} » n’est pas un rush acquis (acquisition-montage.md)` };
    if (seen.has(f)) return { ok: false, why: `« ${x.fichier} » est trié deux fois` };
    seen.add(f);
    if (typeof x.garder !== 'boolean') return { ok: false, why: `« ${x.fichier} » : « garder » doit valoir true ou false` };
    if (!String(x.raison || '').trim()) return { ok: false, why: `« ${x.fichier} » : raison absente` };
    for (const m of Array.isArray(x.moments) ? x.moments : []) {
      const a = parseTime(m?.debut), b = parseTime(m?.fin);
      if (a == null || b == null || !(b > a)) return { ok: false, why: `« ${x.fichier} » : moment invalide (début « ${m?.debut} », fin « ${m?.fin} » : il faut début < fin)` };
    }
  }
  const missing = [...acquired.keys()].filter(f => !seen.has(f));
  if (missing.length) return { ok: false, why: `rush(s) non trié(s) : ${missing.map(f => acquired.get(f)).join(', ')}` };
  const kept = list.filter(x => x.garder).map(x => acquired.get(norm(x.fichier)));
  if (!kept.length) return { ok: false, why: 'aucun rush gardé : rien à monter' };
  return { ok: true, kept };
}

/** Plan: a target duration, sequences on kept rushes with start < end. → total duration of the sequences. */
export function checkPlan(json, { kept = [] } = {}) {
  const target = parseTime(json?.duree_cible);
  if (!(target > 0)) return { ok: false, why: `« duree_cible » invalide (« ${json?.duree_cible} ») : des secondes ou « mm:ss »` };
  const seqs = Array.isArray(json?.sequences) ? json.sequences : null;
  if (!seqs?.length) return { ok: false, why: 'aucune séquence dans « sequences »' };
  if (seqs.length > 300) return { ok: false, why: `${seqs.length} séquences : au plus 300` };
  const keptSet = new Set(kept.map(norm));
  let total = 0;
  for (const [i, s] of seqs.entries()) {
    if (!keptSet.has(norm(s?.rush))) return { ok: false, why: `séquence ${i + 1} : « ${s?.rush} » n’est pas un rush gardé (rushes.json)` };
    const a = parseTime(s.debut), b = parseTime(s.fin);
    if (a == null || b == null || !(b > a)) return { ok: false, why: `séquence ${i + 1} : début « ${s.debut} », fin « ${s.fin} » (il faut début < fin)` };
    if (!String(s.role || '').trim()) return { ok: false, why: `séquence ${i + 1} : « role » absent (sa place dans le récit)` };
    total += b - a;
  }
  return { ok: true, target, total, sequences: seqs.length };
}

/** Allowed gap between the edited duration and the plan's: 15 %, at least 2 s. */
export const DURATION_TOLERANCE = Object.freeze({ ratio: 0.15, min: 2 });
export function durationGap(measured, planned) {
  const allowed = Math.max(DURATION_TOLERANCE.min, planned * DURATION_TOLERANCE.ratio);
  return { gap: Math.abs(measured - planned), allowed, ok: Math.abs(measured - planned) <= allowed };
}

/** The edited video: a NEW file (neither a rush nor the reference), its duration close to the plan when measured. */
export function checkEdited(files, { reference, rushes = [], planTotal = null } = {}) {
  const sources = new Set([reference, ...rushes].map(norm));
  const out = (files || []).filter(f => !sources.has(norm(f.path)));
  if (!out.length) return { ok: false, why: 'la vidéo listée est un rush ou la référence : le montage doit produire un fichier nouveau' };
  const v = out[0];
  if (planTotal > 0 && typeof v.duration === 'number') {
    const g = durationGap(v.duration, planTotal);
    if (!g.ok) return { ok: false, why: `${v.path} dure ${fmt(v.duration)}, le plan validé ${fmt(planTotal)} (écart ${fmt(g.gap)}, au plus ${fmt(g.allowed)}) : suis les horodatages du plan` };
  }
  return { ok: true, output: v };
}

export function fmt(sec) {
  const s = Math.round(Number(sec) || 0);
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
}

// ---------------------------------------------------------------------------
// The stopping points (user decisions)
// ---------------------------------------------------------------------------

/**
 * What the gate does with the answer to its pause (pure).
 * answer: null (first visit, or « continuer » without a menu word) | {key, text}
 * → {action: 'ask'|'pass'|'redo'|'need-remarks'|'limit', rounds, max}
 */
export function gateDecision(point, { answer = null, rounds = 0, max = DEFAULT_MAX_ROUNDS } = {}) {
  const P = POINTS[point];
  if (!P) throw new Error(`point d’arrêt inconnu : ${point}`);
  const key = answer?.key || null;
  if (key === 'valider') return { action: 'pass', rounds, max };
  if (key === 'prolonger') {
    if (rounds < max) return { action: 'ask', rounds, max };
    const extended = max + DEFAULT_MAX_ROUNDS;
    return String(answer.text || '').trim() ? { action: 'redo', rounds: rounds + 1, max: extended } : { action: 'need-remarks', rounds, max: extended, word: 'prolonger' };
  }
  if (key === 'corriger') {
    if (rounds >= max) return { action: 'limit', rounds, max };
    return String(answer.text || '').trim() ? { action: 'redo', rounds: rounds + 1, max } : { action: 'need-remarks', rounds, max };
  }
  return { action: rounds >= max ? 'limit' : 'ask', rounds, max };
}

/** The pause of a stopping point: what happened, what is shown, the choices. */
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

export function gatePause(point, { action, rounds, max, files = [], summary = '', word = null }) {
  const P = POINTS[point];
  const shown = files.length ? ` Fichiers à regarder : ${files.map(f => `\`${f}\``).join(', ')}.` : '';
  const left = Math.max(0, max - rounds);
  const what = action === 'limit'
    ? `${P.what} a déjà été corrigé ${rounds} fois (limite : ${plural(max, 'correction', 'corrections')}).${summary ? ` ${summary}` : ''}${shown} Une nouvelle correction n’est possible qu’en prolongeant.`
    : action === 'need-remarks'
      ? `vous avez demandé de corriger ${P.what}, mais sans dire quoi : écrivez vos remarques après « ${word || P.fix} » (ex. « ${P.fix} : la séquence 3 avant la 2, couper l’ouverture à 5 s »).${shown}`
      : `${P.what} est prêt et attend votre décision avant d’aller plus loin.${summary ? ` ${summary}` : ''}${shown} ${left} correction(s) possible(s) avant la limite.`;
  return { limit: P.limit, what, extra: { point, rounds, max, atLimit: action === 'limit', files } };
}

/** The menu of a stopping point (keys of pause-diagnosis.mjs OPTION_KEYS). */
export function gateOptions(point, { rounds = 0, max = DEFAULT_MAX_ROUNDS, atLimit = false } = {}) {
  const P = POINTS[point];
  const O = [{ key: P.validate, does: point === 'plan' ? 'je monte la vidéo en suivant ce plan.' : 'je livre ce montage tel quel.', effect: { montage: 'valider' } }];
  if (atLimit) O.push({ key: 'prolonger', does: `j’accorde ${DEFAULT_MAX_ROUNDS} corrections de plus et je reviens ${P.back} avec vos remarques (écrivez-les après « prolonger »).`, effect: { montage: 'prolonger' } });
  else O.push({ key: P.fix, does: `je reviens ${P.back} avec vos remarques, écrites après « ${P.fix} » (correction ${rounds + 1} sur ${max}).`, effect: { montage: 'corriger' } });
  return O;
}

/** Path of a file relative to the project when it is inside, else absolute. */
export function shownPath(abs, cwd) {
  const rel = path.relative(cwd, abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.replace(/\\/g, '/') : String(abs).replace(/\\/g, '/');
}

// ---------------------------------------------------------------------------
// What the user reads at the stopping points and in the result
// ---------------------------------------------------------------------------

/** The plan in a few readable lines (shown in the pause of the first stopping point). */
export function planSummary(planJson, checked) {
  const seqs = Array.isArray(planJson?.sequences) ? planJson.sequences : [];
  if (!seqs.length) return '';
  const head = checked?.ok ? `Plan : ${seqs.length} séquence(s), ${fmt(checked.total)} au total (durée cible ${fmt(checked.target)}).` : `Plan : ${seqs.length} séquence(s).`;
  const lines = seqs.slice(0, 12).map((x, i) => `${i + 1}. ${path.basename(String(x?.rush || '?'))} ${x?.debut ?? '?'} → ${x?.fin ?? '?'} — ${String(x?.role || '').slice(0, 80)}${x?.transition ? ` (${String(x.transition).slice(0, 30)})` : ''}`);
  return [head, ...lines, ...(seqs.length > 12 ? [`… et ${seqs.length - 12} autre(s) séquence(s) dans le plan complet.`] : [])].join(' ');
}

/** The tool's report in one sentence (shown in the pause of the review). */
export function outputSummary(report) {
  if (!report?.fichier) return '';
  return `Vidéo montée : ${report.fichier}${report.duree != null ? `, ${fmt(report.duree)}` : ''}${report.duree_plan != null ? ` (plan : ${fmt(report.duree_plan)})` : ''} — vérifiée par ${report.outil || 'sa signature seulement'}.`;
}

/** The result of a validated montage (relecture.md, the run's final answer). */
export function reviewReport({ output, rounds = 0, plan = null, controle = null }) {
  return [
    '# Montage validé',
    '',
    `- Vidéo : \`${output || controle?.fichier || '?'}\``,
    controle?.duree != null ? `- Durée mesurée : ${fmt(controle.duree)}${controle.duree_plan != null ? ` (plan validé : ${fmt(controle.duree_plan)})` : ''}` : '- Durée : non mesurée (ffprobe absent)',
    plan?.ok ? `- Plan : ${plan.sequences} séquence(s)` : null,
    `- Relecture : validée par vous${rounds ? ` après ${rounds} correction(s)` : ' du premier coup'}`,
    '',
  ].filter(x => x != null).join('\n');
}
