package com.orchestrateur.data

/**
 * Mirror of TurnCore.questionOf / questionExcerpt / answerPrefix
 * (public/turn-core.js, server 0.165.0). User remark (2026-11-05): « Ta question
 * n'est pas claire et incomplete ». A question to the user is the WHOLE text
 * after its sentinel, every line of it: the data is never cut, the display
 * decides the length and always says when it shows an excerpt.
 */
object QuestionText {
    private val NEEDS_RE = Regex("^NEEDS_USER_INPUT:\\s*([\\s\\S]*)$", RegexOption.MULTILINE)
    private val SPACES = Regex("\\s+")
    private val LAST_WORD = Regex("\\s+\\S*$")

    /** Null when the text asks nothing; "" when the sentinel carries no text. */
    fun questionOf(text: String?): String? =
        NEEDS_RE.find(text.orEmpty())?.groupValues?.get(1)?.trim()

    /** A short form for narrow places: flattened, cut between two words, and it
     *  says it is cut so no surface can pass it off as the whole question. */
    data class Excerpt(val text: String, val cut: Boolean, val total: Int) {
        /** The excerpt as shown on one line ("…" when cut). */
        fun shown(): String = if (cut) "$text…" else text
    }

    fun excerpt(text: String?, max: Int = 160): Excerpt {
        val flat = text.orEmpty().replace(SPACES, " ").trim()
        if (flat.length <= max) return Excerpt(flat, false, flat.length)
        val head = flat.substring(0, max)
        val atWord = if (flat[max] == ' ') head else head.replace(LAST_WORD, "")
        return Excerpt(atWord.ifEmpty { head }.trimEnd(), true, flat.length)
    }

    /** The quote opening an answer sent through the chef: a reminder for the
     *  user; when partial it says so (the chef reads the whole question in the
     *  musician's log). */
    fun answerPrefix(name: String, question: String?, max: Int = 160): String {
        val x = excerpt(question, max)
        return if (x.cut)
            "Réponse pour $name à sa question (extrait, ${x.text.length} caractères sur ${x.total} ; question complète dans le journal de $name) « ${x.text}… » : "
        else "Réponse pour $name à sa question « ${x.text} » : "
    }
}
