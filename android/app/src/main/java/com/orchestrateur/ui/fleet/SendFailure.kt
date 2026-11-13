package com.orchestrateur.ui.fleet

import com.orchestrateur.data.PipelineChoice

/**
 * Review 2026-11-12 (#22), same rule as App.sendMessage of the web client
 * (0.177.2): a send that fails must lose nothing. The optimistic bubble is
 * removed (the message never left) and everything the send took out of the
 * composer comes back: text, attachments, quoted message, answer context and
 * pipeline choice. Pure: the attachment and message types are parameters, so
 * the rule is tested on the JVM.
 */
data class SentDraft<A, R>(
    val bubbleId: String?,
    val text: String,
    val attachments: List<A> = emptyList(),
    val reply: R? = null,
    val context: AnswerContext? = null,
    val pipeline: PipelineChoice = PipelineChoice.AUTO,
)

/** What the composer holds right now (possibly typed while the send was pending). */
data class ComposerDraft<A, R>(
    val text: String = "",
    val attachments: List<A> = emptyList(),
    val reply: R? = null,
    val context: AnswerContext? = null,
    val pipeline: PipelineChoice = PipelineChoice.AUTO,
)

object SendFailure {
    /** The failed text first; what the user typed meanwhile is kept after it. */
    fun restoredText(sent: String, current: String): String = when {
        current.isBlank() -> sent
        sent.isBlank() || current == sent -> current
        else -> sent + "\n" + current
    }

    /** The composer after a failed send: nothing sent is lost, nothing typed or
     *  chosen since is overwritten. */
    fun <A, R> restore(current: ComposerDraft<A, R>, sent: SentDraft<A, R>): ComposerDraft<A, R> = ComposerDraft(
        text = restoredText(sent.text, current.text),
        attachments = sent.attachments + current.attachments.filterNot { it in sent.attachments },
        reply = current.reply ?: sent.reply,
        context = current.context ?: sent.context,
        pipeline = if (current.pipeline == PipelineChoice.AUTO) sent.pipeline else current.pipeline,
    )

    /** Where the bubble of a message that never left sits in the thread (-1:
     *  none, e.g. a direct send to a musician shows no bubble). The LAST match:
     *  the optimistic bubble is the most recent one with this id. */
    fun bubbleIndex(ids: List<String>, bubbleId: String?): Int =
        if (bubbleId == null) -1 else ids.lastIndexOf(bubbleId)

    fun message(e: Throwable?): String =
        "envoi impossible : ${e?.message?.takeIf { it.isNotBlank() } ?: "erreur"} — message, pièces jointes et citation rétablis"
}
