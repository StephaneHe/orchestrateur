package com.orchestrateur.data

/**
 * Supervision messages of the chef thread (server 0.188.0, app 1.13.0).
 * Mirror of TurnCore.machinePrompt / chefReplyShown / stripForUserMark
 * (public/turn-core.js).
 *
 * User, 2026-11-19: « Je ne pense pas que je devrais voir ce genre de message
 * ([ALERTE n=1] ...) ». What the server sends the chef (alerts, musician
 * questions, wake-ups, pause notices) is never the user's message, and the
 * chef's reply to an alert stays folded with it unless it asks the user, is
 * marked for the user, or launched tasks. Recognised by the `supervision` /
 * `wake` source or the fixed protocol prefixes the server writes — never a
 * guess on free text.
 */
object SupervisionRule {
    const val SOURCE = "supervision"
    const val FOR_USER_MARK = "[POUR_UTILISATEUR]"

    private val MARKERS = listOf(
        Regex("""^\[ALERTE n=\d+\]""") to "alerte",
        Regex("""^\[NEEDS_CHEF_INPUT_FROM:\s*[^\]]+\]""") to "question",
        Regex("""^\[CALLBACK_WAKE[^\]]*\]""") to "reveil",
        Regex("""^\[p-[^\]\s]+ · pause \d+\]""") to "pause",
    )
    // Server 0.222.0: the musician questions and wake-ups are folded too (user,
    // 2026-11-26: « Je ne veux pas voir les messages de service »).
    private val FOLDED_REPLY_KINDS = setOf("alerte", "pause", "supervision", "question", "reveil")
    private val QUESTION_RE = Regex("""^NEEDS_USER_INPUT:""", RegexOption.MULTILINE)

    /** Mirror of TurnCore.NO_USER_DECISION_RE: the engine's own process-pause notices. */
    private val NO_USER_DECISION_RE = Regex("""pause de processus,? (?:transmise au chef|tranchée par le programme)[\s\S]{0,200}?aucune décision""")
    private const val CODE_DECISION_SOURCE = "pipeline-code-decision"

    /**
     * Mirror of TurnCore.isServiceMessage for a musician card or a sourced
     * message: true when it says no decision of the user is expected. Such a
     * message is not shown in the app (still in the journals and, folded, on the
     * dashboard).
     */
    fun isServiceCard(text: String?, summary: String?, source: String?): Boolean {
        if (source.isNullOrBlank()) return false
        if (source == CODE_DECISION_SOURCE) return true
        return NO_USER_DECISION_RE.containsMatchIn("${text.orEmpty()}\n${summary.orEmpty()}")
    }

    /** Supervision kind of a chef `user_prompt`, or null when the user typed it. */
    fun kindOf(text: String?, source: String?): String? {
        val src = source?.takeIf { it.isNotBlank() }
        if (src != null && src != SOURCE && src != "wake") return null
        val t = text.orEmpty().trim().removePrefix("[REPRISE]").trimStart()
        MARKERS.firstOrNull { it.first.containsMatchIn(t) }?.let { return it.second }
        return when (src) {
            "wake" -> "reveil"
            SOURCE -> "supervision"
            else -> null
        }
    }

    /** Does the chef's reply to a supervision message of [kind] belong in the thread? */
    fun replyShown(text: String, kind: String?, launched: Boolean = false): Boolean {
        if (kind == null || kind !in FOLDED_REPLY_KINDS) return true
        if (QUESTION_RE.containsMatchIn(text)) return true
        if (text.trimStart().startsWith(FOR_USER_MARK)) return true
        return launched
    }

    /** The reply as shown: without the « for the user » marker. */
    fun stripMark(text: String): String {
        val t = text.trimStart()
        return if (t.startsWith(FOR_USER_MARK)) t.removePrefix(FOR_USER_MARK).trimStart() else text
    }
}
