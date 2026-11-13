/* Chat filter by musician (0.179.0) — user request 2026-11-13: « application et
 * web orchestrator : pouvoir filtrer les messages par musicien ».
 *
 * Pure rules, no DOM: loaded by the browser (globalThis.ChatFilter) and by the
 * Node suite (_test_chat_filter.mjs). The Android app mirrors them in
 * ui/fleet/ChatFilterRule.kt — keep both in sync.
 *
 * An entry of the chef thread belongs to musician X only on DATA, never on a
 * guess on free text:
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
        const items = (entry.items || []).filter(it => sourceIs(it.source, name));
        return items.length ? { ...entry, items } : null;
      }
      case "missions": {
        const items = (entry.items || []).filter(it => sourceIs(it.name, name));
        return items.length ? { ...entry, items } : null;
      }
      case "question":
      case "callback":
        return sourceIs(entry.source, name) ? entry : null;
      case "user":
        return sourceIs(entry.source, name) || textNamesMusician(entry.text, name) ? entry : null;
      case "conductor":
        return (entry.taking || []).some(t => sourceIs(t && t.source, name)) ? entry : null;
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

  globalThis.ChatFilter = { entryFor, apply, choices, STORAGE_KEY: "chat.filter" };
})();
