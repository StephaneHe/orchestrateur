package com.orchestrateur.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// User remark 2026-11-05: « Ta question n'est pas claire et incomplete, corrige la,
// et fais attention pour les suivantes » — review 2026-11-12 (#18): the app cut a
// question to its first line and 140 characters, then to 160 in the quote.
class QuestionTextTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private fun ev(line: String) = json.decodeFromString(RawEvent.serializer(), line)

    private val long = "Faut-il garder l'ancien format ?\n\n1. Oui, avec une migration à la lecture.\n2. Non, on convertit tout " +
        "maintenant et on supprime l'ancien lecteur, ce qui demande de relancer la suite complète sur chaque projet.\n\nRecommandation : 1."

    @Test
    fun questionIsAllTheTextAfterTheSentinel() {
        assertEquals(long, QuestionText.questionOf("J'ai fini l'analyse.\n\nNEEDS_USER_INPUT: $long\n"))
        assertNull(QuestionText.questionOf("Rien à demander."))
        assertNull(QuestionText.questionOf("texte NEEDS_USER_INPUT: pas en début de ligne"))
        assertEquals("", QuestionText.questionOf("NEEDS_USER_INPUT:"))
    }

    @Test
    fun excerptIsCutBetweenTwoWordsAndSaysSo() {
        val short = QuestionText.excerpt("Oui  ou\nnon ?")
        assertEquals("Oui ou non ?", short.text)
        assertFalse(short.cut)

        val x = QuestionText.excerpt(long, 60)
        assertTrue(x.cut)
        assertTrue(x.text.length <= 60)
        assertEquals(long.replace(Regex("\\s+"), " ").trim().length, x.total)
        // Cut between two words: what follows the excerpt in the flat text is a space.
        val flat = long.replace(Regex("\\s+"), " ").trim()
        assertTrue(flat.startsWith(x.text))
        assertEquals(' ', flat[x.text.length])
        assertTrue(x.shown().endsWith("…"))
    }

    @Test
    fun answerPrefixQuotesWholeShortQuestionAndAnnouncesAnExcerpt() {
        assertEquals("Réponse pour psy à sa question « Oui ou non ? » : ", QuestionText.answerPrefix("psy", "Oui ou non ?"))
        val p = QuestionText.answerPrefix("psy", long)
        val x = QuestionText.excerpt(long)
        assertTrue(p.startsWith("Réponse pour psy à sa question (extrait, ${x.text.length} caractères sur ${x.total} ; question complète dans le journal de psy) « "))
        assertTrue(p.endsWith("… » : "))
    }

    @Test
    fun musicianKeepsTheWholeQuestionAndShowsAnExcerptOnItsCard() {
        val m = Musician("psy")
        m.ingest(ev("""{"type":"system","subtype":"init"}"""))
        val text = Json.encodeToString(kotlinx.serialization.serializer<String>(), "Analyse faite.\n\nNEEDS_USER_INPUT: $long")
        m.ingest(ev("""{"type":"assistant","message":{"content":[{"type":"text","text":$text}]}}"""))
        m.ingest(ev("""{"type":"result","subtype":"success","num_turns":2,"duration_api_ms":900}"""))
        assertEquals(State.input, m.state)
        assertEquals(long, m.question)                       // every line, never cut
        assertTrue(m.lastLine.length <= 141 && m.lastLine.endsWith("…"))
        assertFalse(m.lastLine.contains('\n'))

        // A new turn: nothing is asked any more.
        m.ingest(ev("""{"type":"user_prompt","text":"1"}"""))
        assertNull(m.question)
    }

    @Test
    fun serverStateAndSnapshotCarryTheWholeQuestion() {
        val m = Musician("psy")
        m.applyServerState(State.input, 0, long, null)
        assertEquals(long, m.question)
        m.applyPupitre(json.decodeFromString(PupitreRow.serializer(), """{"name":"psy","state":"input","needsInput":"Autre question, entière"}"""))
        assertEquals("Autre question, entière", m.question)
        m.applyServerState(State.idle, 0, "fini", null)
        assertNull(m.question)
    }
}
