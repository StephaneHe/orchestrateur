package com.orchestrateur.ui.fleet

import com.orchestrateur.data.ConductorChatEntry
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

// User report 2026-11-19: « sur l'App le filtre de message sur vubox ne donne
// aucun message. » then « aucun musicien ne filtre en fait ». Runs the app's real
// path: JSON of GET /api/conductor-chat (same shape as the server's, same Json
// settings as Api) → ChatHistoryRule.build → ChatFilterRule, on several musicians,
// the filter value typed with any case (« VuBox »). Same case on the web side:
// scripts/_test_chat_tags.mjs §4b; route: HTTP chat-project-filter.
class ChatHistoryFilterTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    private val served = """
    [
      {"role":"user","text":"VuBox : /remote doit pouvoir caster son ecran complet vers /tv","ts":1000,"projects":["vuBox"]},
      {"role":"conductor","text":"Je le demande à [[projet:vuBox]].","ts":1001,"projects":["vuBox"],"answersTicket":"q-1"},
      {"role":"callback","text":"[vuBox] Tour terminé.","ts":1002,"source":"vuBox","outcome":"done","duration_ms":60000,"cost_usd":0.5,"projects":["vuBox"]},
      {"role":"conductor","text":"Point : vuBox a fini.","ts":1003,"projects":["vuBox"],"wake":true},
      {"role":"user","text":"DeskZen : la v1.4.0 est-elle installée ?","ts":1004,"projects":["DeskZen"],"slot":1},
      {"role":"conductor","text":"Oui.","ts":1005,"projects":["DeskZen"]},
      {"role":"user","text":"## Ayor — livré","ts":1006,"source":"Ayor","projects":["Ayor"]},
      {"role":"user","text":"VuBox : si c'est à partir d'une app, est-ce que le partage d'écran est plus facile ?","ts":1007,"projects":["vuBox"]},
      {"role":"conductor","text":"Oui, nettement.","ts":1008,"projects":["vuBox"]},
      {"role":"user","text":"bonjour","ts":1009,"projects":[]}
    ]
    """.trimIndent()

    private fun built(text: String = served) =
        ChatHistoryRule.build(json.decodeFromString(ListSerializer(ConductorChatEntry.serializer()), text))

    @Test
    fun historyKeepsTheServerTagsOnEveryEntry() {
        val chat = built()
        assertTrue(chat.isNotEmpty())
        assertTrue(chat.filter { it.role != ChatMsg.Role.results }.all { it.projects != null })
        assertTrue(chat.filter { it.role == ChatMsg.Role.results }.flatMap { it.results }.all { it.projects != null })
    }

    @Test
    fun everyMusicianFiltersAnyCase() {
        val chat = built()
        val vu = ChatFilterRule.apply(chat, "VuBox")
        assertEquals(ChatFilterRule.apply(chat, "vuBox"), vu)
        assertTrue(vu.any { it.text.startsWith("VuBox : /remote") })
        assertTrue(vu.any { it.role == ChatMsg.Role.conductor && it.text.contains("[[projet:vuBox]]") })
        assertTrue(vu.any { it.text.startsWith("VuBox : si c'est") })
        assertTrue(vu.any { it.role == ChatMsg.Role.results && it.results.all { r -> r.source == "vuBox" } })
        assertEquals(6, vu.size)
        assertEquals(2, ChatFilterRule.apply(chat, "DESKZEN").size)
        assertEquals(1, ChatFilterRule.apply(chat, "ayor").size)
        assertTrue(ChatFilterRule.apply(chat, "photoLab").isEmpty())
    }

    @Test
    fun olderFilteredHistoryComesFirstWithoutDuplicates() {
        val all = built()
        // Loaded thread = the last messages only (vuBox's first exchange is older).
        val loaded = built("[" + served.lines().drop(5).dropLast(1).joinToString("\n") + "]")
        val older = built()
        val rows = ChatFilterRule.applyWithOlder(loaded, older, "VuBox")
        assertEquals(ChatFilterRule.apply(all, "vuBox").map { it.text }, rows.map { it.text })
        assertTrue(rows.first().text.startsWith("VuBox : /remote"))
        assertEquals(loaded, ChatFilterRule.applyWithOlder(loaded, older, ""))
        assertEquals(ChatFilterRule.apply(loaded, "DeskZen"), ChatFilterRule.applyWithOlder(loaded, emptyList(), "DeskZen"))
    }
}
