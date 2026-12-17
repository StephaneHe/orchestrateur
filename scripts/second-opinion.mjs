// ============================================================================
// scripts/second-opinion.mjs — a second opinion is never the first one again
// ============================================================================
//
// User rule (2026-12-17): « Je ne veux pas que le deuxième avis qui était donné
// à Codex soit donné à Claude en cas de panne. Ça n'a pas de sens de demandé
// deux fois la même chose au même modèle. »
//
// A step declaring `secondOpinionOf: '<first pass step id>'` is skipped, never
// replaced, when its model would not be an independent one. Pure functions; the
// engine says the skip, tells the chef and goes on.
//
// A model of the same family chosen on purpose on the Models page stays
// accepted (it is not a substitution); the identical model does not.
// ============================================================================

import { familyOf } from './design.mjs';

const bare = (m) => String(m || '').toLowerCase().replace(/\[.*?\]$/, '').replace(/-\d{8}$/, '').trim();

/** Model and family a turn without --model would run on. */
export function defaultOf(project, config) {
  const provider = project?.provider || config?.defaults?.provider || 'claude';
  const model = (provider === 'codex' ? project?.codexModel || config?.defaults?.codexModel : project?.model || config?.defaults?.model) || null;
  const family = provider === 'codex' ? 'openai' : provider === 'claude' ? 'anthropic' : familyOf(model);
  return { model, family, provider };
}

/** The default model named as an explicit choice (explicit model = no fallback of any kind). */
export function pinnedDefault({ model, provider }) {
  return model ? { model, provider } : {};
}

/**
 * Why the second opinion must not be asked, or null.
 * info: resolved case of the step; first: step record of the first pass.
 */
export function skipReason({ info, first, fallback }) {
  if (!first) return null;
  const firstModel = first.served || first.model || fallback.model;
  const firstFamily = firstModel ? familyOf(firstModel) : fallback.family;
  if (!info.model) {
    return fallback.family === firstFamily
      ? `aucun model choisi dans la case « ${info.slot} » : le model par défaut du projet (${fallback.model || 'Claude'}) est de la même famille que celui de la première revue (${firstModel || 'défaut du projet'})`
      : null;
  }
  return bare(info.model) === bare(firstModel)
    ? `la case « ${info.slot} » désigne le même model que la première revue (${info.model})`
    : null;
}

/** Why a second-opinion turn counts as an outage (model unavailable), or null. */
export function outageReason(r) {
  const turnFailed = !r.launchRefused && !r.launchFailed && r.rec.status !== 'ok' && r.rec.exit !== 0;
  if (!r.unavailable && !r.infra && !turnFailed) return null;
  return `le model prévu (${r.rec.model || 'défaut du projet'}) est indisponible : ${String(r.infra?.detail || r.rec.why || 'tour en échec').split('\n')[0].slice(0, 300)}`;
}
