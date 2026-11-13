package com.orchestrateur.ui.fleet

import com.orchestrateur.data.PipelineChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * App 1.10.0 — review of 2026-11-12 (#22), user decision « fais au plus pressant
 * et au plus logique d'abord » (2026-11-13): a send that fails loses nothing and
 * shows no bubble for a message that never left.
 */
class SendFailureTest {

    private val quoted = "message cité"
    private val ctx = AnswerContext("projetA", "Quelle option ?")
    private val sent = SentDraft(
        bubbleId = "b-2", text = "ma réponse", attachments = listOf("photo.png", "clip.mkv"),
        reply = quoted, context = ctx, pipeline = PipelineChoice.DEV_LEGER,
    )

    @Test fun `empty composer gets everything back`() {
        val back = SendFailure.restore(ComposerDraft<String, String>(), sent)
        assertEquals("ma réponse", back.text)
        assertEquals(listOf("photo.png", "clip.mkv"), back.attachments)
        assertEquals(quoted, back.reply)
        assertEquals(ctx, back.context)
        assertEquals(PipelineChoice.DEV_LEGER, back.pipeline)
    }

    @Test fun `what was typed or chosen meanwhile is never overwritten`() {
        val other = AnswerContext("projetB", about = true)
        val now = ComposerDraft(
            text = "suite", attachments = listOf("autre.png", "photo.png"),
            reply = "autre citation", context = other, pipeline = PipelineChoice.DISCUSSION,
        )
        val back = SendFailure.restore(now, sent)
        assertEquals("ma réponse\nsuite", back.text)
        // The failed attachments first, each one once.
        assertEquals(listOf("photo.png", "clip.mkv", "autre.png"), back.attachments)
        assertEquals("autre citation", back.reply)
        assertEquals(other, back.context)
        assertEquals(PipelineChoice.DISCUSSION, back.pipeline)
    }

    @Test fun `restoring does not modify what it receives`() {
        val now = ComposerDraft<String, String>(text = "x", attachments = listOf("a"))
        val copy = now.copy()
        SendFailure.restore(now, sent)
        assertEquals(copy, now)
        assertEquals(listOf("photo.png", "clip.mkv"), sent.attachments)
    }

    @Test fun `text is restored once`() {
        assertEquals("abc", SendFailure.restoredText("abc", ""))
        assertEquals("abc", SendFailure.restoredText("abc", "   "))
        assertEquals("abc", SendFailure.restoredText("abc", "abc"))
        assertEquals("déjà", SendFailure.restoredText("", "déjà"))
    }

    @Test fun `the bubble of a message that never left is found, the last one`() {
        assertEquals(1, SendFailure.bubbleIndex(listOf("b-1", "b-2", "b-3"), "b-2"))
        assertEquals(2, SendFailure.bubbleIndex(listOf("b-2", "x", "b-2"), "b-2"))
        // A direct send to a musician shows no bubble: nothing to remove.
        assertEquals(-1, SendFailure.bubbleIndex(listOf("b-1"), null))
        assertEquals(-1, SendFailure.bubbleIndex(listOf("b-1"), "b-9"))
    }

    @Test fun `the message says why and that nothing is lost`() {
        val m = SendFailure.message(RuntimeException("HTTP 503"))
        assertTrue(m.contains("HTTP 503") && m.contains("rétablis"))
        assertTrue(SendFailure.message(RuntimeException("")).contains("erreur"))
        assertTrue(SendFailure.message(null).contains("erreur"))
    }

    @Test fun `a draft without quote or context stays without`() {
        val plain = SentDraft<String, String>(bubbleId = null, text = "t")
        val back = SendFailure.restore(ComposerDraft(), plain)
        assertNull(back.reply); assertNull(back.context)
        assertEquals(PipelineChoice.AUTO, back.pipeline)
    }
}
