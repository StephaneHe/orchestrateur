// ============================================================================
// scripts/translation.mjs — the « Traduction » pipeline (0.193.0)
// ============================================================================
//
// User request (2026-11-22): « Il faut absoluement et urgement faire un
// pipeline adapté à une traduction de texte. Ce n'est pas possible de perdre
// autant de temps. Fais le au plus vite ». A 2 500-word tale (source text in
// modernised spelling, aligned translation, lexicon, review, EPUB and PDF
// rebuilt) went through the complete Development in TDD: 9 items, each
// Red → Green → Refactor → Review with 3 to 7 min of book rebuilds, 2 h+.
//
// CONTENT work, never code: one model turn does the work (« traduire »), the
// CODE checks it (only content files changed, text integrity — encoding,
// replacement characters, mojibake, valid JSON —, every aligned pair complete,
// the glossary the turn declares applied, the project's own fast checks), an
// INDEPENDENT review lists what remains, a bounded number of correction rounds,
// then the program rebuilds the deliverables, runs the project's checks and
// delivery tests ONCE and commits (patch version + CHANGELOG). No TDD cycle.
//
// Project declaration (optional), .orchestrateur/pipeline.json → `traduction`:
//   target       { pattern?, exists? }   what « ## Cible » must be (e.g. a book id)
//                                          and the path that must exist ({cible})
//   checks       [command | {command, failures}]  fast checks after each content
//                                          step; `failures` = a JSON field of the
//                                          command's output that must be empty
//   build        [command | {command, failures}]  regenerate the deliverables (Livrer)
//   deliveryTests command                  tests run once at Livrer (default: testCommand)
//   contentGlobs [glob]                    files the pipeline may change (default:
//                                          any non-code, non-test file)
//   env          {NAME: value}             environment of these commands
// `{cible}` in a command is replaced by the validated target.
//
// Pure helpers here; the engine glue is in pipeline-engine.mjs (checkTraduction,
// CODE_STEPS['traduction-livrer']). Switch `traduction` of pipeline-tuning.mjs.
// ============================================================================

import path from 'node:path';
import { behaviourFiles, sectionsOf } from './exploitation.mjs';

export const TRAD_PIPELINE = 'traduction';
export const TRAD_ARTEFACT = 'traduction.md';
export const CORRECT_ARTEFACT = 'corrections.md';
export const REVIEW_ARTEFACT = 'relecture.json';
export const TODO_FILE = 'a-corriger.json';
export const TRAD_SECTIONS = ['Cible', 'Travail', 'Compte rendu'];
export const CORRECT_SECTIONS = ['Corrections'];
// Protocol marker written by the model at the start of a line, never a keyword of a request.
export const OUT_OF_SCOPE_MARK = 'HORS_TRADUCTION';
const DEFAULT_TARGET = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,119}$/;

const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function section(text, name) {
  const k = fold(name);
  for (const [t, body] of sectionsOf(text)) if (t.includes(k)) return body;
  return null;
}

const asCommand = (c) => (typeof c === 'string' ? { command: c, failures: null }
  : c && typeof c.command === 'string' ? { command: c.command, failures: typeof c.failures === 'string' ? c.failures : null } : null);

/** The project's declaration, normalised (never trusted as-is). → {target, checks, build, deliveryTests, contentGlobs, env} */
export function translationConfig(cfg = {}) {
  const t = cfg && typeof cfg.traduction === 'object' && cfg.traduction ? cfg.traduction : {};
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(asCommand).filter(Boolean);
  let pattern = DEFAULT_TARGET;
  try { if (typeof t.target?.pattern === 'string') pattern = new RegExp(t.target.pattern); } catch { /* keep the default */ }
  const env = {};
  if (t.env && typeof t.env === 'object') for (const [k, v] of Object.entries(t.env)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof v === 'string') env[k] = v;
  return Object.freeze({
    target: Object.freeze({ pattern, exists: typeof t.target?.exists === 'string' ? t.target.exists : null }),
    checks: Object.freeze(list(t.checks)),
    build: Object.freeze(list(t.build)),
    deliveryTests: typeof t.deliveryTests === 'string' && t.deliveryTests.trim() ? t.deliveryTests : null,
    contentGlobs: Object.freeze(Array.isArray(t.contentGlobs) ? t.contentGlobs.filter(g => typeof g === 'string' && g) : []),
    env: Object.freeze(env),
  });
}

/** The target named by « ## Cible » (first meaningful line), validated. → {ok, value} | {ok:false, why} */
export function parseTarget(text, tcfg = translationConfig()) {
  const body = section(text, 'Cible');
  if (body == null) return { ok: false, why: 'section « ## Cible » absente : écris ce qui est traité (ex. l’identifiant du livre)' };
  const line = body.split('\n').map(l => l.replace(/^[-*\s]+/, '').replace(/[`"«»]/g, '').trim()).find(Boolean) || '';
  const value = line.split(/\s+/)[0] || '';
  if (!value || value.includes('..') || path.isAbsolute(value) || !tcfg.target.pattern.test(value)) {
    return { ok: false, why: `section « ## Cible » : « ${line.slice(0, 80)} » n’est pas une cible valide (attendu : ${tcfg.target.pattern})` };
  }
  return { ok: true, value };
}

/** A declared command with `{cible}` replaced (the target was validated by parseTarget). */
export function fillCommand(command, target) {
  return String(command).replace(/\{cible\}/g, target || '');
}

/** Failures listed by a check's JSON output in its field (`failures`), or [] when there are none. */
export function outputFailures(out, field) {
  if (!field) return [];
  const s = String(out || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return [`sortie illisible (JSON attendu avec le champ « ${field} »)`];
  try {
    const v = JSON.parse(s.slice(a, b + 1))?.[field];
    if (v == null) return [];
    if (!Array.isArray(v)) return [`champ « ${field} » : liste attendue`];
    return v.map(x => (typeof x === 'string' ? x : JSON.stringify(x)).slice(0, 300));
  } catch { return [`sortie illisible (JSON attendu avec le champ « ${field} »)`]; }
}

function globRe(glob) {
  let re = '';
  const g = String(glob).replace(/\\/g, '/');
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; } else if (c === '*') re += '[^/]*'; else if (c === '?') re += '[^/]'; else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/**
 * Changed files this pipeline must never touch: code, tests, scripts (any file
 * whose change is a behaviour, the rule of the Exploitation lane), and with
 * `contentGlobs` declared, anything outside them. Delivery files (versions,
 * CHANGELOG) are the program's.
 */
export function forbiddenFiles(changed, cfg = {}, tcfg = translationConfig(cfg)) {
  const files = (changed || []).map(f => String(f).replace(/\\/g, '/'));
  const tests = (cfg.testGlobs || []).map(globRe);
  const res = tcfg.contentGlobs.map(globRe);
  // Declared content globs define what content is (an EPUB chapter may be .xhtml);
  // without them, any file whose change is a behaviour is code.
  if (!res.length) return behaviourFiles(files, cfg).map(f => String(f).replace(/\\/g, '/'));
  const delivery = new Set([...(cfg.versionFiles || []), cfg.changelog || 'CHANGELOG.md'].map(f => String(f).replace(/\\/g, '/')));
  return files.filter(f => tests.some(r => r.test(f)) || (!delivery.has(f) && !res.some(r => r.test(f))));
}

// Text files whose integrity the code checks (binary files are never read).
const TEXT_EXT = new Set(['.md', '.txt', '.json', '.jsonl', '.csv', '.tsv', '.html', '.xhtml', '.htm', '.xml', '.yml', '.yaml', '.po', '.srt', '.vtt', '.rst', '.adoc', '.tex']);
export const isTextFile = (f) => TEXT_EXT.has(path.extname(String(f)).toLowerCase());
// Mojibake: UTF-8 bytes read as Latin-1/CP1252 and saved again (« Ã© », « â€™ », « Â »).
const MOJIBAKE = /Ã[\u0080-¿ŒœŠšŸŽžƒˆ˜–—‘-„†-•…‰‹›€™]|â€[\u0080-¿Œœ˜–—‘-„†-•…™]|Â[ -¿]/;

/** Integrity problems of one text file's bytes: encoding, U+FFFD, mojibake, control characters, JSON. */
export function textProblems(file, buf) {
  const out = [];
  let s;
  try { s = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return ['encodage : pas de l’UTF-8 valide']; }
  if (s.includes('�')) out.push('caractère de remplacement « � » (texte abîmé)');
  const mj = MOJIBAKE.exec(s);
  if (mj) out.push(`accents abîmés (double encodage) : « ${s.slice(Math.max(0, mj.index - 12), mj.index + 14).replace(/\s+/g, ' ')} »`);
  // eslint-disable-next-line no-control-regex
  const ctl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.exec(s);
  if (ctl) out.push(`caractère de contrôle U+${ctl[0].charCodeAt(0).toString(16).padStart(4, '0').toUpperCase()}`);
  const ext = path.extname(String(file)).toLowerCase();
  if (ext === '.json') {
    try { JSON.parse(s.replace(/^﻿/, '')); } catch (e) { out.push(`JSON invalide : ${String(e.message).slice(0, 120)}`); }
  } else if (ext === '.jsonl') {
    const bad = s.split('\n').findIndex(l => { if (!l.trim()) return false; try { JSON.parse(l); return false; } catch { return true; } });
    if (bad >= 0) out.push(`JSONL invalide à la ligne ${bad + 1}`);
  }
  return out;
}

const SRC_KEYS = ['source', 'src', 'original', 'source_text', 'texte_source'];
const TGT_KEYS = ['target', 'tgt', 'translation', 'target_text', 'traduction', 'texte_cible'];
const blank = (v) => typeof v === 'string' && !v.trim();
const filled = (v) => typeof v === 'string' && !!v.trim();

/**
 * Aligned pairs of a parsed JSON value: arrays of exactly two strings, and
 * objects with a source key and a target key. → [{path, source, target}]
 */
export function pairsOf(value, at = '$', out = []) {
  if (Array.isArray(value)) {
    if (value.length === 2 && value.every(v => typeof v === 'string')) out.push({ path: at, source: value[0], target: value[1] });
    else value.forEach((v, i) => pairsOf(v, `${at}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    const sk = SRC_KEYS.find(k => typeof value[k] === 'string');
    const tk = TGT_KEYS.find(k => typeof value[k] === 'string');
    if (sk && tk) out.push({ path: at, source: value[sk], target: value[tk] });
    for (const [k, v] of Object.entries(value)) if (v && typeof v === 'object') pairsOf(v, `${at}.${k}`, out);
  }
  return out;
}

/** Pairs with one side filled and the other empty: an incomplete alignment. */
export function incompletePairs(pairs) {
  return pairs.filter(p => (filled(p.source) && blank(p.target)) || (blank(p.source) && filled(p.target)));
}

/**
 * The glossary the turn declares (« ## Glossaire », one « terme source → terme
 * cible » per line, alternatives of the target separated by « | »). → [{source, targets[]}]
 */
export function parseGlossary(text) {
  const body = section(text, 'Glossaire') || '';
  const out = [];
  for (const line of body.split('\n')) {
    const m = /^\s*[-*]?\s*(.+?)\s*(?:→|->|=>)\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    const clean = (s) => s.replace(/[`*_«»"]/g, '').trim();
    const source = clean(m[1]);
    const targets = clean(m[2]).split('|').map(s => s.trim()).filter(Boolean);
    if (source.length >= 2 && targets.length) out.push({ source, targets });
  }
  return out;
}

const loose = (s) => fold(s).replace(/[’']/g, "'").replace(/\s+/g, ' ');
/** Pairs whose source has a glossary term but whose target has none of its translations. */
export function glossaryViolations(pairs, glossary) {
  const out = [];
  for (const g of glossary) {
    const src = loose(g.source);
    const tgts = g.targets.map(loose);
    for (const p of pairs) {
      if (!filled(p.source) || !filled(p.target)) continue;
      if (loose(p.source).includes(src) && !tgts.some(t => loose(p.target).includes(t))) {
        out.push({ term: g.source, expected: g.targets.join(' | '), path: p.path, source: p.source.slice(0, 120), target: p.target.slice(0, 120) });
      }
    }
  }
  return out;
}

/**
 * Problems a turn INTRODUCED in one changed text file: integrity, incomplete
 * pairs, glossary — those already present before the turn are not its doing
 * and never refuse it. → [string]
 */
export function newFileProblems(file, beforeBuf, afterBuf, glossary = []) {
  const keyOf = (s) => s.replace(/«[^»]*»/g, '');
  const now = textProblems(file, afterBuf);
  const was = beforeBuf ? new Set(textProblems(file, beforeBuf).map(keyOf)) : new Set();
  const out = now.filter(p => !was.has(keyOf(p)));
  const ext = path.extname(String(file)).toLowerCase();
  if (ext !== '.json' || now.some(p => /JSON invalide|UTF-8/.test(p))) return out;
  const parse = (b) => { try { return JSON.parse(new TextDecoder().decode(b).replace(/^﻿/, '')); } catch { return null; } };
  const after = pairsOf(parse(afterBuf));
  const before = beforeBuf ? pairsOf(parse(beforeBuf)) : [];
  const sig = (p) => `${p.path}\u0000${p.source}\u0000${p.target}`;
  const old = new Set(before.map(sig));
  const fresh = after.filter(p => !old.has(sig(p)));
  const inc = incompletePairs(fresh);
  if (inc.length) out.push(`${inc.length} paire(s) alignée(s) incomplète(s) (un côté vide) : ${inc.slice(0, 3).map(p => p.path).join(', ')}`);
  const gv = glossaryViolations(fresh, glossary);
  if (gv.length) out.push(`glossaire non appliqué (${gv.length}) : ${gv.slice(0, 3).map(v => `« ${v.term} » → « ${v.expected} » absent de la traduction en ${v.path}`).join(' ; ')}`);
  return out;
}

/** The CHANGELOG text of the turn (Keep a Changelog sections, without the version line). */
export function changelogOf(text) {
  return (section(text, 'CHANGELOG') || '').trim();
}
/** The turn's report for the user. */
export function reportOf(text) {
  return (section(text, 'Compte rendu') || '').trim();
}
/** The model's « HORS_TRADUCTION: why » (code needed), or null. */
export function outOfScope(text) {
  const m = new RegExp(`^\\s*${OUT_OF_SCOPE_MARK}\\s*:\\s*(.+)$`, 'm').exec(String(text || ''));
  return m ? m[1].trim().slice(0, 600) : null;
}

/** The result when the request needs code: nothing kept, how to split it. */
export function outOfScopeResult(project, why, undone) {
  return `↪ ${project} — cette demande sort du pipeline Traduction : ${why}\n\n`
    + `- ${undone ? `${undone} fichier(s) modifié(s) remis à l’état d’avant` : 'rien n’avait été modifié'} ;\n`
    + '- le pipeline Traduction ne modifie jamais le code du projet. À découper : la partie code par le Développement (préfixe /dev), puis le contenu par /traduction.';
}

const CMD_HINT = 'L’orchestrateur lance lui-même les contrôles du projet après ton tour ; ne lance pas les longues reconstructions (EPUB, PDF) : la livraison les fait une seule fois.';

/** The work turn (case traduction.traduire). */
export const TRAD_ROLE = 'TRADUCTION — travail de CONTENU, en un seul tour, sans TDD et sans toucher au code : établir ou corriger le texte source (orthographe, accents, ponctuation), traduire, aligner phrase à phrase, tenir le glossaire ou le lexique, mettre à jour les notes, dans les fichiers de contenu du projet. '
  + 'Fais TOUT le travail demandé dans ce tour (pas d’items, pas de tests à écrire), puis écris l’artefact avec ces sections :\n'
  + '## Cible — sur la première ligne, l’identifiant de ce qui est traité (ex. l’identifiant du livre), seul.\n'
  + '## Travail — ce que tu as fait, fichier par fichier.\n'
  + '## Glossaire — facultatif : une ligne « terme source → terme cible » par terme que la traduction doit rendre toujours de la même façon (alternatives séparées par « | », ex. « pantoufle de verre → glass slipper|glass slippers »). L’orchestrateur vérifie que chaque paire alignée modifiée qui contient le terme source contient aussi une de ses traductions.\n'
  + '## CHANGELOG — les sections Keep a Changelog (### Changed…), sans la ligne « ## [X.Y.Z] - date » : le programme écrit la version (patch) et fait le commit. Ne commite pas toi-même.\n'
  + '## Compte rendu — une à trois lignes pour l’utilisateur.\n'
  + 'CONTRÔLES PAR LE CODE (un essai refusé est annulé puis refait) : seuls des fichiers de contenu changent (jamais un fichier de code, de test ou de script) ; texte en UTF-8 sans caractère de remplacement, sans accent abîmé (« Ã© »), JSON valide ; aucune paire alignée avec un côté vide ; le glossaire déclaré est appliqué ; les contrôles déclarés par le projet passent. '
  + `${CMD_HINT} Si la demande exige de modifier du code (un script, le générateur, un test), ne fais rien et écris en tête une ligne « ${OUT_OF_SCOPE_MARK}: <pourquoi> » : le travail sera découpé.`;

/** The independent review (case traduction.relire), read-only. */
export const REVIEW_ROLE = 'RELIRE, indépendamment de l’auteur, le travail de traduction (traduction.md, et les fichiers modifiés : `git diff`) contre la demande (demande.md) : texte source conforme à ce qui est demandé (orthographe, accents), traduction juste et naturelle pour le public visé, alignement complet et fidèle, cohérence du glossaire et du lexique, notes justes. Ne modifie AUCUN fichier. '
  + 'Liste dans « corrections » UNIQUEMENT ce qui doit encore changer, chaque point précis (fichier, segment, avant → après) ; une liste vide si le travail est bon. Pas de point de style sans erreur.';

/** A correction round (case traduction.corriger). */
export const CORRECT_ROLE = `CORRIGER le travail de traduction : applique CHAQUE point de ${TODO_FILE} (relecture indépendante ou échec des contrôles de la livraison), dans les fichiers de contenu seulement. `
  + 'Écris l’artefact avec une section « ## Corrections » : une ligne par point, ce que tu as changé (ou pourquoi le point est faux). '
  + `Mêmes contrôles par le code que le travail (contenu seulement, intégrité du texte, alignement complet, contrôles du projet). ${CMD_HINT} Si un point exige du code, écris « ${OUT_OF_SCOPE_MARK}: <pourquoi> ».`;
