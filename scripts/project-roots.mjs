// ============================================================================
// scripts/project-roots.mjs — folders under which the dashboard may add a project
// ============================================================================
//
// User decision 2026-11-13 (« 2.B avec I:\Dev par défaut, liste paramétrable
// dans l'interface »): POST /api/projects accepted any existing directory. A
// new project must now live strictly inside one of the allowed roots, kept in
// config.json → `projectRoots` (absent = the default). Projects already in
// config.json are never re-judged.
//
// Pure, except `pathInsideRoots`, which resolves real paths so that a junction
// or a link placed inside a root cannot lead outside of it.
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_PROJECT_ROOTS = Object.freeze(['I:\\Dev']);
export const MAX_PROJECT_ROOTS = 16;

const win = path.win32;

/** Canonical text of a root: resolved, no trailing separator. */
export function normalizeRoot(text) {
  return win.resolve(String(text).trim()).replace(/[\\/]+$/, '');
}

/** Why `text` cannot be an allowed root, or null. Judged on the text alone. */
export function rootProblem(text) {
  if (typeof text !== 'string' || !text.trim()) return 'chemin vide';
  const t = text.trim();
  if (t.length > 260) return 'chemin trop long';
  if (/[\0-\x1f<>"|?*]/.test(t)) return 'caractère interdit dans le chemin';
  if (/^[\\/]{2}/.test(t)) return 'chemin réseau refusé';
  if (!/^[A-Za-z]:[\\/]/.test(t)) return 'chemin absolu avec lettre de lecteur exigé (ex. I:\\Dev)';
  const n = normalizeRoot(t);
  if (/^[A-Za-z]:$/.test(n)) return 'la racine d’un lecteur entier est refusée : indiquer un dossier';
  return null;
}

/** The roots in force for a config: its valid `projectRoots`, else the default. */
export function projectRootsOf(config) {
  const raw = Array.isArray(config?.projectRoots) ? config.projectRoots : [];
  const valid = raw.filter(r => rootProblem(r) === null).map(normalizeRoot);
  return valid.length ? dedupe(valid) : [...DEFAULT_PROJECT_ROOTS];
}

function dedupe(roots) {
  const seen = new Set();
  return roots.filter(r => { const k = r.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}

/**
 * Validates a whole list sent by the interface.
 * @returns {{ok: true, roots: string[]} | {ok: false, error: string}}
 */
export function validateRoots(list) {
  if (!Array.isArray(list)) return { ok: false, error: 'liste de dossiers attendue' };
  if (!list.length) return { ok: false, error: 'au moins un dossier autorisé est exigé' };
  if (list.length > MAX_PROJECT_ROOTS) return { ok: false, error: `${MAX_PROJECT_ROOTS} dossiers au plus` };
  const bad = list.map(r => ({ r, why: rootProblem(r) })).find(x => x.why);
  if (bad) return { ok: false, error: `${typeof bad.r === 'string' ? bad.r : 'entrée'} : ${bad.why}` };
  return { ok: true, roots: dedupe(list.map(normalizeRoot)) };
}

/** A copy of `config` carrying `roots` (the argument is never modified). */
export function withProjectRoots(config, roots) {
  return { ...config, projectRoots: [...roots] };
}

/** True when `child` is strictly inside `root` (text comparison, case-insensitive). */
export function isInside(root, child) {
  const rel = win.relative(root.toLowerCase(), child.toLowerCase());
  return rel !== '' && !rel.startsWith('..') && !win.isAbsolute(rel);
}

function real(p) {
  try { return fs.realpathSync.native(p); } catch { return null; }
}

/**
 * The allowed root that contains `projPath`, or null. Both the text and the
 * real path must be inside the same root: a junction cannot lead outside.
 */
export function pathInsideRoots(projPath, roots) {
  const wanted = win.resolve(String(projPath));
  const actual = real(wanted);
  return roots.find(root => {
    if (!isInside(root, wanted)) return false;
    const realRoot = real(root);
    return actual !== null && realRoot !== null && isInside(realRoot, actual);
  }) ?? null;
}

/** The refusal shown to the user when a path is outside every root. */
export function outsideRootsMessage(roots) {
  return `chemin hors des dossiers autorisés (${roots.join(', ')}) — la liste se règle dans « Nouveau musicien »`;
}
