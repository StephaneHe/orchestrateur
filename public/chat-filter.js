/* Chat filter by musician (0.179.0) — user request 2026-11-13: « application et
 * web orchestrator : pouvoir filtrer les messages par musicien ».
 * Tags rebuilt in 0.182.4 — user report 2026-11-16: « Les tags sur les messages
 * ne sont pas exactes du tout. Je vois par exemple très peu de message dédiés à
 * Jarvis-career, et aucun ne lui correspond ».
 *
 * Pure rules, no DOM: loaded by the browser (globalThis.ChatFilter) and by the
 * Node suite (_test_chat_filter.mjs). The Android app mirrors them in
 * ui/fleet/ChatFilterRule.kt — keep both in sync.
 *
 * Since 0.182.4 the server tags every message of the thread with `projects`
 * (scripts/chat-tags.mjs: source, request registry, wake, relay, @mention, run
 * ids, [[projet:X]] links). An entry carrying `projects` belongs to X when X is
 * in it — the only rule. Entries without it (server < 0.182.4, live entries not
 * yet re-tagged) fall back to the 0.179.0 rules, all on data:
 *   - results basket   → its cards whose source is X (other cards dropped);
 *   - missions block   → its lines whose name is X;
 *   - question/callback→ source X;
 *   - user             → source X (or "shortcut→X"), or the fixed protocol
 *                        prefixes "[NEEDS_CHEF_INPUT_FROM:X]" / "@X ";
 *   - conductor        → the reply takes X's result into account (taking).
 * Anything else (chef activity, untagged messages) is hidden while filtering.
 */
(function () {
  "use strict";

  const norm = (s) => String(s == null ? "" : s).trim().toLowerCase();

  function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

  /** True when the user-role text is addressed by protocol to/from `name`. */
  function textNamesMusician(text, name) {
    const t = String(text || "").trimStart();
    const n = escapeRe(String(name));
    if (new RegExp(`^\\[NEEDS_CHEF_INPUT_FROM:\\s*${n}\\s*\\]`, "i").test(t)) return true;
    return new RegExp(`^@${n}(?=\\s|$)`, "i").test(t);
  }

  function sourceIs(source, name) {
    const s = norm(source);
    const n = norm(name);
    if (!s || !n) return false;
    return s === n || s === `shortcut→${n}` || s === `shortcut->${n}`;
  }

  /** true / false when the entry is tagged by the server, null otherwise. */
  function tagged(e, name) {
    if (!e || !Array.isArray(e.projects)) return null;
    const n = norm(name);
    return e.projects.some(p => norm(p) === n);
  }

  /**
   * The entry as shown when the thread is filtered on `name`, or null when it
   * is hidden. No filter (empty name) returns the entry itself. Never mutates
   * the entry: a basket or a missions block is returned as a shallow copy.
   */
  function entryFor(entry, name) {
    if (!entry) return null;
    if (!norm(name)) return entry;
    switch (entry.role) {
      case "results": {
        const items = (entry.items || []).filter(it => tagged(it, name) ?? sourceIs(it.source, name));
        return items.length ? { ...entry, items } : null;
      }
      case "missions": {
        const items = (entry.items || []).filter(it => sourceIs(it.name, name));
        return items.length ? { ...entry, items } : null;
      }
      case "question":
      case "callback":
        return (tagged(entry, name) ?? sourceIs(entry.source, name)) ? entry : null;
      case "user":
        return (tagged(entry, name) ?? (sourceIs(entry.source, name) || textNamesMusician(entry.text, name))) ? entry : null;
      case "conductor":
        return (tagged(entry, name) ?? (entry.taking || []).some(t => sourceIs(t && t.source, name))) ? entry : null;
      case "supervision":
        return tagged(entry, name) ? entry : null;
      default:
        return null;
    }
  }

  /** [{entry, idx}] kept for `name`; idx is the index in the full thread. */
  function apply(chat, name) {
    const out = [];
    (chat || []).forEach((e, idx) => {
      const kept = entryFor(e, name);
      if (kept) out.push({ entry: kept, idx });
    });
    return out;
  }

  /** Musicians offered by the selector: every project but the chef, sorted. */
  function choices(names, conductor) {
    const c = norm(conductor);
    return [...new Set((names || []).map(String).filter(n => n && norm(n) !== c))]
      .sort((a, b) => a.localeCompare(b, "fr", { sensitivity: "base" }));
  }

  /** Key matching a thread entry to its server copy: role family + text. */
  function tagKey(role, text) {
    const fam = role === "conductor" ? "c" : role === "user" ? "u" : "r";
    return fam + "|" + String(text || "").replace(/\s+/g, " ").trim().slice(0, 300);
  }

  /**
   * Copy of `chat` with the server's tags (GET /api/conductor-chat) set on the
   * entries they match — so a live entry, untagged when it arrived, gets the
   * same tags as after a reload. Returns null when nothing changed. Pure.
   */
  function withServerTags(chat, serverMsgs) {
    const byKey = new Map();
    for (const m of serverMsgs || []) {
      if (!m || !Array.isArray(m.projects)) continue;
      const role = m.source ? "callback" : m.role;
      byKey.set(tagKey(role, m.text), m.projects);
    }
    if (!byKey.size) return null;
    const same = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);
    let changed = false;
    const tag = (e, role, text) => {
      const p = byKey.get(tagKey(role, text));
      if (!p || same(e.projects, p)) return e;
      changed = true;
      return { ...e, projects: p };
    };
    const out = (chat || []).map(e => {
      if (!e) return e;
      if (e.role === "results") {
        const items = (e.items || []).map(it => tag(it, "callback", it.text));
        return items.some((it, i) => it !== e.items[i]) ? { ...e, items } : e;
      }
      if (e.role === "user" || e.role === "conductor") return tag(e, e.role, e.text);
      if (e.role === "question") return tag(e, "callback", e.text);
      // A supervision line is a server `user` entry carrying `machine` (0.188.0).
      if (e.role === "supervision") return tag(e, "user", e.text);
      return e;
    });
    return changed ? out : null;
  }

  /** Earliest timestamp of the loaded thread (Infinity when none). */
  function firstTs(chat) {
    let min = Infinity;
    for (const e of chat || []) if (e && Number.isFinite(e.ts) && e.ts > 0 && e.ts < min) min = e.ts;
    return min;
  }

  /**
   * Rows for `name` over the musician's older history (GET
   * /api/conductor-chat?project=X, 0.186.2) followed by the loaded thread.
   * Only the older entries strictly before the loaded thread are added (no
   * duplicates); their idx is negative: -(k + 1) for older[k]. Pure.
   */
  function applyWithOlder(chat, older, name) {
    const rows = apply(chat, name);
    if (!norm(name) || !older || !older.length) return rows;
    const before = firstTs(chat);
    const head = [];
    older.forEach((e, k) => {
      if (!e || !(Number.isFinite(e.ts) && e.ts < before)) return;
      const kept = entryFor(e, name);
      if (kept) head.push({ entry: kept, idx: -(k + 1) });
    });
    return head.concat(rows);
  }

  globalThis.ChatFilter = { entryFor, apply, applyWithOlder, choices, withServerTags, tagKey, STORAGE_KEY: "chat.filter" };
})();
