// ============================================================================
// scripts/kg-ids.mjs — shapes of the identifiers the knowledge graph produces
// ============================================================================
//
// One source of truth for the ids built in scripts/kg.mjs (f- fact, k- conflict
// between rules, s- stale index line). The dashboard's identifier resolver
// (scripts/id-resolve.mjs) imports THIS file, never kg.mjs: the server never
// loads kg.mjs (it runs it as a child process, see server.js). A change of an id
// built in kg.mjs changes the pattern here; _test_id_kinds.mjs checks both agree.
// ============================================================================

export const FACT_ID_RE = /^f-[0-9a-f]{10}$/;
export const CONFLICT_ID_RE = /^k-[0-9a-f]{10}$/;
export const STALE_INDEX_ID_RE = /^s-[0-9a-f]{10}$/;
