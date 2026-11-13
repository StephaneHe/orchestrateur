package com.orchestrateur.ui.fleet

/**
 * Filter of the chef thread by musician (server 0.179.0) — user request
 * 2026-11-13: « application et web orchestrator : pouvoir filtrer les messages
 * par musicien ». Mirror of public/chat-filter.js: keep both in sync.
 *
 * An entry belongs to musician X only on data, never on a guess on free text:
 * results basket → its cards from X; missions → its lines for X;
 * question / callback → source X; user → source X (or "shortcut→X"), or the
 * fixed prefixes "[NEEDS_CHEF_INPUT_FROM:X]" / "@X "; conductor → the reply
 * takes X's result into account. Anything else is hidden while filtering.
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

    /** The entry as shown when filtered on [name] (copy when narrowed), or null = hidden. Blank name = no filter. */
    fun entryFor(msg: ChatMsg, name: String?): ChatMsg? {
        if (name.isNullOrBlank()) return msg
        return when (msg.role) {
            ChatMsg.Role.results -> msg.results.filter { sourceIs(it.source, name) }
                .takeIf { it.isNotEmpty() }?.let { msg.copy(results = it) }
            ChatMsg.Role.missions -> if (msg.observed) null else msg.missions.filter { sourceIs(it.name, name) }
                .takeIf { it.isNotEmpty() }?.let { msg.copy(missions = it) }
            ChatMsg.Role.question, ChatMsg.Role.callback -> msg.takeIf { sourceIs(it.source, name) }
            ChatMsg.Role.user -> msg.takeIf { sourceIs(it.source, name) || textNamesMusician(it.text, name) }
            ChatMsg.Role.conductor -> msg.takeIf { m -> m.taking.any { sourceIs(it.source, name) } }
            ChatMsg.Role.activity -> null
        }
    }

    fun apply(chat: List<ChatMsg>, name: String?): List<ChatMsg> =
        if (name.isNullOrBlank()) chat else chat.mapNotNull { entryFor(it, name) }

    /** Musicians offered by the selector: every project but the chef, unique, sorted. */
    fun choices(names: List<String>, conductor: String): List<String> =
        names.filter { it.isNotBlank() && norm(it) != norm(conductor) }
            .distinct()
            .sortedWith(String.CASE_INSENSITIVE_ORDER)
}
