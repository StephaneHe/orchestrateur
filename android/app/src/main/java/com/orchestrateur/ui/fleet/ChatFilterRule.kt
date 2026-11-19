package com.orchestrateur.ui.fleet

import com.orchestrateur.data.ConductorChatEntry

/**
 * Filter of the chef thread by musician (server 0.179.0) — user request
 * 2026-11-13: « application et web orchestrator : pouvoir filtrer les messages
 * par musicien ». Tags rebuilt in server 0.182.4 — user report 2026-11-16: « Les
 * tags sur les messages ne sont pas exactes du tout ». Mirror of
 * public/chat-filter.js: keep both in sync.
 *
 * The server tags every message with `projects` (scripts/chat-tags.mjs): an
 * entry carrying them belongs to X when X is in them — the only rule. Entries
 * without them (older server, live entries not yet re-tagged) fall back to the
 * 0.179.0 rules, all on data: results basket → its cards from X; missions → its
 * lines for X; question / callback → source X; user → source X (or
 * "shortcut→X"), or the fixed prefixes "[NEEDS_CHEF_INPUT_FROM:X]" / "@X ";
 * conductor → the reply takes X's result into account. Anything else is hidden
 * while filtering.
 */
object ChatFilterRule {

    private fun norm(s: String?) = s.orEmpty().trim().lowercase()

    private fun sourceIs(source: String?, name: String): Boolean {
        val s = norm(source)
        val n = norm(name)
        if (s.isEmpty() || n.isEmpty()) return false
        return s == n || s == "shortcut→$n" || s == "shortcut->$n"
    }

    private fun textNamesMusician(text: String, name: String): Boolean {
        val t = text.trimStart()
        val n = Regex.escape(name.trim())
        if (Regex("""^\[NEEDS_CHEF_INPUT_FROM:\s*$n\s*\]""", RegexOption.IGNORE_CASE).containsMatchIn(t)) return true
        return Regex("""^@$n(?=\s|$)""", RegexOption.IGNORE_CASE).containsMatchIn(t)
    }

    /** true / false when tagged by the server, null otherwise. */
    private fun tagged(projects: List<String>?, name: String): Boolean? =
        projects?.any { norm(it) == norm(name) }

    /** The entry as shown when filtered on [name] (copy when narrowed), or null = hidden. Blank name = no filter. */
    fun entryFor(msg: ChatMsg, name: String?): ChatMsg? {
        if (name.isNullOrBlank()) return msg
        return when (msg.role) {
            ChatMsg.Role.results -> msg.results.filter { tagged(it.projects, name) ?: sourceIs(it.source, name) }
                .takeIf { it.isNotEmpty() }?.let { msg.copy(results = it) }
            ChatMsg.Role.missions -> if (msg.observed) null else msg.missions.filter { sourceIs(it.name, name) }
                .takeIf { it.isNotEmpty() }?.let { msg.copy(missions = it) }
            ChatMsg.Role.question, ChatMsg.Role.callback ->
                msg.takeIf { tagged(it.projects, name) ?: sourceIs(it.source, name) }
            ChatMsg.Role.user ->
                msg.takeIf { tagged(it.projects, name) ?: (sourceIs(it.source, name) || textNamesMusician(it.text, name)) }
            ChatMsg.Role.conductor ->
                msg.takeIf { m -> tagged(m.projects, name) ?: m.taking.any { sourceIs(it.source, name) } }
            ChatMsg.Role.activity -> null
        }
    }

    fun apply(chat: List<ChatMsg>, name: String?): List<ChatMsg> =
        if (name.isNullOrBlank()) chat else chat.mapNotNull { entryFor(it, name) }

    /**
     * [name]'s older history (GET /api/conductor-chat?project=X, server 0.186.2)
     * followed by the loaded thread, filtered. Only the older entries strictly
     * before the loaded thread are added, so nothing shows twice. Pure — user
     * report 2026-11-19: « aucun musicien ne filtre en fait » (the loaded thread
     * is the last 120 messages, ≈ 6 h: a quieter musician had nothing in it).
     */
    fun applyWithOlder(chat: List<ChatMsg>, older: List<ChatMsg>, name: String?): List<ChatMsg> {
        val rows = apply(chat, name)
        if (name.isNullOrBlank() || older.isEmpty()) return rows
        val before = chat.filter { it.ts > 0 }.minOfOrNull { it.ts } ?: Long.MAX_VALUE
        return older.filter { it.ts < before }.mapNotNull { entryFor(it, name) } + rows
    }

    /** Musicians offered by the selector: every project but the chef, unique, sorted. */
    fun choices(names: List<String>, conductor: String): List<String> =
        names.filter { it.isNotBlank() && norm(it) != norm(conductor) }
            .distinct()
            .sortedWith(String.CASE_INSENSITIVE_ORDER)

    /** Key matching a thread entry to its server copy: role family + text (spaces folded). */
    private fun tagKey(family: Char, text: String?) =
        family + "|" + text.orEmpty().replace(Regex("\\s+"), " ").trim().take(300)

    /**
     * Copy of [chat] with the server's tags (GET /api/conductor-chat) set on the
     * entries they match, so a live entry, untagged when it arrived, gets the
     * same tags as after a reload. Null when nothing changed. Pure.
     */
    fun withServerTags(chat: List<ChatMsg>, server: List<ConductorChatEntry>): List<ChatMsg>? {
        val byKey = HashMap<String, List<String>>()
        for (m in server) {
            val p = m.projects ?: continue
            val fam = if (m.source != null) 'r' else if (m.role == "conductor") 'c' else 'u'
            byKey[tagKey(fam, m.text)] = p
        }
        if (byKey.isEmpty()) return null
        var changed = false
        val out = chat.map { e ->
            when (e.role) {
                ChatMsg.Role.results -> {
                    val items = e.results.map { it ->
                        val p = byKey[tagKey('r', it.text)]
                        if (p == null || p == it.projects) it else { changed = true; it.copy(projects = p) }
                    }
                    if (items == e.results) e else e.copy(results = items)
                }
                ChatMsg.Role.user, ChatMsg.Role.conductor, ChatMsg.Role.question -> {
                    val fam = when (e.role) { ChatMsg.Role.user -> 'u'; ChatMsg.Role.conductor -> 'c'; else -> 'r' }
                    val p = byKey[tagKey(fam, e.text)]
                    if (p == null || p == e.projects) e else { changed = true; e.copy(projects = p) }
                }
                else -> e
            }
        }
        return if (changed) out else null
    }
}
