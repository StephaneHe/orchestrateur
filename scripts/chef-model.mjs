// ============================================================================
// scripts/chef-model.mjs — the « Chef » case of the Models page (0.245.0)
// ============================================================================
//
// User request (2026-12-01): « Fait en sorte que le modèle utilisé pour le chef
// puisse être configurable séparément du reste dans la page Models ».
//
// - One case, independent of the routage.* cases and of the fleet default: the
//   model of every ordinary turn of the chef (chef, and its pool slots chef-2 /
//   chef-3, which are the same project). Stored in model-routing.json →
//   `chefModel {provider, model, at, by}`, written by the server only (like the
//   other cases), never in config.json (shared by several chefs).
// - dispatch.mjs reads it at the start of every chef turn (a fresh process per
//   turn: applied from the next turn, no restart). A chosen model is an
//   EXPLICIT model: no fallback of any kind; unavailable ⇒ the turn fails with a
//   clear message naming this case and how to go back to the default.
// - Only models able to hold the chef's role are offered: the chef is a Claude
//   Code session resumed turn after turn (--resume), with its CLAUDE.md, its
//   memory, the permission server, Bash and file tools, over long sessions.
// - Pure functions, except the two readers (model-routing.json, the chef's log).
// ============================================================================

import fs from 'node:fs';
import path from 'node:path';

export const CHEF_MODEL_KEY = 'chefModel';
/** Label of the case on the page and in messages. */
export const CHEF_CASE_LABEL = 'Chef';

/** Why a whole provider cannot hold the chef's role. */
export const PROVIDER_EXCLUSIONS = Object.freeze({
  openai: 'le chef est une session Claude Code reprise d’un tour à l’autre (--resume), avec son CLAUDE.md, sa mémoire et le serveur d’autorisations : un model servi par codex ne peut pas reprendre cette session',
  nvidia: 'servi par codex (passerelle NVIDIA) : il ne peut pas reprendre la session Claude Code du chef, ni ses outils, sa mémoire et ses autorisations',
  openrouter: 'servi par codex (OpenRouter) : il ne peut pas reprendre la session Claude Code du chef, ni ses outils, sa mémoire et ses autorisations',
  local: 'un outil local n’est pas un model de conversation : il ne peut pas piloter la flotte',
});

/** Why a Claude model cannot hold it (null = it can). */
export function modelExclusion(entry) {
  const id = String(entry?.id || '');
  if (!/^claude-/i.test(id)) return 'identifiant hors de la famille Claude';
  if (entry.unavailable) return 'annoncé, pas encore disponible';
  if (/haiku/i.test(id)) return 'model rapide pour les tâches courtes : fenêtre de contexte plus petite, il ne tient pas une longue session de pilotage de la flotte';
  return null;
}

/** Reason a (provider, model) cannot be the chef's model, or null. `entry` = catalog entry when known. */
export function chefIncompatibility(provider, model, entry = null) {
  if (provider !== 'anthropic') return PROVIDER_EXCLUSIONS[provider] || `fournisseur inconnu : ${provider}`;
  return modelExclusion(entry || { id: model });
}

/**
 * What the page offers: the eligible Claude models and, for each excluded one
 * (or whole provider), the reason. Pure; `catalog` = /api/model-catalog.
 */
export function chefChoices(catalog) {
  const providers = catalog?.providers || {};
  const ant = providers.anthropic?.models || [];
  const eligible = ant.filter(m => !modelExclusion(m)).map(m => ({ id: m.id, label: m.label || m.id, ...(m.dominated ? { dominated: m.dominated } : {}) }));
  const excluded = [
    ...ant.filter(m => modelExclusion(m)).map(m => ({ provider: 'anthropic', model: m.id, reason: modelExclusion(m) })),
    ...Object.keys(PROVIDER_EXCLUSIONS).map(p => ({ provider: p, model: null, count: (providers[p]?.models || []).length, reason: PROVIDER_EXCLUSIONS[p] })),
  ];
  return { eligible, excluded };
}

/** A stored choice, validated; null when absent or malformed (never throws). */
export function choiceOf(routing) {
  const c = routing?.[CHEF_MODEL_KEY];
  if (!c || typeof c !== 'object' || c.provider !== 'anthropic' || typeof c.model !== 'string') return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._:\/@+~-]{0,159}$/.test(c.model)) return null;
  return { provider: c.provider, model: c.model, at: c.at || null, by: c.by || null };
}

/** The chef case as read by dispatch.mjs at the start of a turn (fresh read, no cache). */
export function readChefModel(root) {
  try { return choiceOf(JSON.parse(fs.readFileSync(path.join(root, 'model-routing.json'), 'utf8'))); } catch { return null; }
}

/**
 * The model a chef turn runs on, and where it comes from. Pure.
 * flag (a --model of this turn) > the Chef case > the chef project > the fleet default.
 */
export function chefTurnModel({ flagModel = null, choice = null, project = null, defaults = null } = {}) {
  if (flagModel) return { model: flagModel, source: 'flag' };
  if (choice) return { model: choice.model, source: 'chef-case' };
  if (project?.model) return { model: project.model, source: 'project' };
  return { model: defaults?.model || null, source: 'default' };
}

/** The failure text of a chef turn whose chosen model is unavailable. */
export function chefFailureHint(model) {
  return `model de la case « ${CHEF_CASE_LABEL} » de la page Models (${model}) — pour revenir au défaut : page Models, case « ${CHEF_CASE_LABEL} », « Revenir au défaut »`;
}

const TAIL_BYTES = 512 * 1024;

/**
 * The model the chef really used on its last turn, read from the end of its log
 * (logs/<chef>.jsonl): the model that served (init or assistant message), or the
 * refusal of an explicit model. Null when nothing is found.
 */
export function lastChefModel(logFile) {
  let text = '';
  try {
    const fd = fs.openSync(logFile, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return null; }
  return lastModelOfLines(text.split('\n'));
}

/** Pure part of lastChefModel: scans JSONL lines from the end. */
export function lastModelOfLines(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || l[0] !== '{') continue;
    let ev; try { ev = JSON.parse(l); } catch { continue; }
    if (ev.type === 'result' && ev.model_unavailable) {
      return { model: null, failed: true, requested: ev.model_requested || null, reason: String(ev.result || '').slice(0, 400), at: ev.timestamp || null };
    }
    if (ev.type === 'assistant' && ev.message?.model && ev.message.model !== '<synthetic>' && !ev.parent_tool_use_id) {
      return { model: ev.message.model, failed: false, at: ev.timestamp || null };
    }
    if (ev.type === 'system' && ev.subtype === 'init' && ev.model) {
      return { model: ev.model, failed: false, at: ev.timestamp || null };
    }
  }
  return null;
}
