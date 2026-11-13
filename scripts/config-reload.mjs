// ============================================================================
// scripts/config-reload.mjs — what a hot reload of config.json must refresh
// ============================================================================
//
// The server keeps config.json in memory and rewrites the whole file from that
// copy (provider change, tools, new project…). The hot reload refreshed only
// `projects`, `conductor` and `ui`: every other top-level key (`defaults`
// first) stayed as it was at boot, and the next write of the server put those
// stale values back on disk. A rollback documented as « no restart needed »
// (`"defaults": {"maxParallel": 1}`) could be undone by one click.
//
// Pure: nothing is modified here; the caller applies the result.
// ============================================================================

/** Keys the server reconciles itself (streams, allowlist, UI flags). */
export const RECONCILED_KEYS = Object.freeze(['projects', 'conductor', 'ui']);

/**
 * @param {object} current  the in-memory config
 * @param {object} parsed   config.json as just read from disk
 * @returns {{set: Record<string, unknown>, remove: string[]}} every other
 *   top-level key to copy from disk, and those that left the file.
 */
export function topLevelSync(current, parsed) {
  const own = new Set(RECONCILED_KEYS);
  const safe = (k) => !own.has(k) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
  const set = Object.fromEntries(Object.entries(parsed || {})
    .filter(([k, v]) => safe(k) && JSON.stringify(v) !== JSON.stringify(current?.[k])));
  const remove = Object.keys(current || {}).filter(k => safe(k) && !Object.hasOwn(parsed || {}, k));
  return { set, remove };
}
