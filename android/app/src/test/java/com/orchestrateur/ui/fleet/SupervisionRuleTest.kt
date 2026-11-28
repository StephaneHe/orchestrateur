package com.orchestrateur.ui.fleet

import com.orchestrateur.data.ConductorChatEntry
import com.orchestrateur.data.SupervisionRule
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// User request 2026-11-19, verbatim: « Je ne pense pas que je devrais voir ce
// genre de message ([ALERTE n=1] ...) ». Server → chef messages are folded
// « supervision » lines, never the user's; the chef's « nothing to do » reply
// to an alert stays folded inside. Same rule as TurnCore (web), tested in
// scripts/_test_supervision_thread.mjs; route: HTTP chef-thread-supervision.
class SupervisionRuleTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    @Test
    fun machineMessagesAreRecognisedNeverTheUsersOwn() {
        assertEquals("alerte", SupervisionRule.kindOf("[ALERTE n=1]\n1. x", "supervision"))
        assertEquals("alerte", SupervisionRule.kindOf("[ALERTE n=2]\n1. x", null))
        assertEquals("question", SupervisionRule.kindOf("[NEEDS_CHEF_INPUT_FROM:beta] Quelle base ?", "supervision"))
        assertEquals("pause", SupervisionRule.kindOf("[p-20261119T100000-abc123 · pause 2] ⏳ Ta réponse…", "supervision"))
        assertEquals("reveil", SupervisionRule.kindOf("[CALLBACK_WAKE lot=1]", "wake"))
        assertEquals("supervision", SupervisionRule.kindOf("texte du serveur", "supervision"))
        assertNull(SupervisionRule.kindOf("Peux-tu relancer alpha ?", null))
        assertNull(SupervisionRule.kindOf("Je ne pense pas que je devrais voir ce genre de message ([ALERTE n=1] ...)", null))
        assertNull(SupervisionRule.kindOf("[ALERTE n=1] copié", "shortcut→alpha"))
        assertNull(SupervisionRule.kindOf("[alpha] Tour terminé.", "alpha"))
    }

    @Test
    fun nothingToDoReplyToAnAlertIsFolded() {
        assertFalse(SupervisionRule.replyShown("Noté, rien à faire.", "alerte"))
        assertTrue(SupervisionRule.replyShown("[POUR_UTILISATEUR] J'ai relancé beta.", "alerte"))
        assertEquals("J'ai relancé beta.", SupervisionRule.stripMark("[POUR_UTILISATEUR] J'ai relancé beta."))
        assertTrue(SupervisionRule.replyShown("Contexte\nNEEDS_USER_INPUT: arrêter beta ?", "alerte"))
        assertTrue(SupervisionRule.replyShown("Relancé.", "alerte", launched = true))
        // Server 0.222.0 (« Je ne veux pas voir les messages de service »): a decision for a
        // musician and a wake-up report are folded too, unless marked for the user.
        assertFalse(SupervisionRule.replyShown("[ANSWER] base A", "question"))
        assertFalse(SupervisionRule.replyShown("Point : rien de neuf.", "reveil"))
        assertTrue(SupervisionRule.replyShown("[POUR_UTILISATEUR] v1.2 livrée.", "reveil"))
        assertTrue(SupervisionRule.replyShown("ok", null))
    }

    // User request 2026-11-26, verbatim: « Je ne veux pas voir les messages de service. Il faut
    // ne pas afficher les messages qui ne m'apportent aucune information, ou qui n'ont pas besoin
    // de moi ». Same rule as TurnCore.isServiceMessage, tested in scripts/_test_service_messages.mjs.
    @Test
    fun serviceMessagesAreNotShown() {
        assertTrue(SupervisionRule.isServiceCard("[alpha] Tour terminé. ⇄ **alpha — pause de processus, transmise au chef** : aucune décision de votre part n’est attendue.", null, "alpha"))
        assertTrue(SupervisionRule.isServiceCard("[PIPELINE — alpha — p-1] ⚙ **alpha — pause de processus tranchée par le programme**, aucune décision attendue.", null, "pipeline-code-decision"))
        assertFalse(SupervisionRule.isServiceCard("[alpha] Tour terminé. v1.2.0 livrée.", null, "alpha"))
        assertFalse(SupervisionRule.isServiceCard("pause de processus, transmise au chef : aucune décision", null, null))
        val served = """
        [
          {"role":"user","text":"[CALLBACK_WAKE lot=1]","ts":1000,"machine":{"kind":"reveil","label":"réveil","summary":"x","reply":"rien de neuf"},"service":true},
          {"role":"callback","text":"[alpha] pause de processus, transmise au chef : aucune décision","ts":1001,"source":"alpha","outcome":"done","service":true},
          {"role":"callback","text":"[alpha] Tour terminé. v1.2.0 livrée.","ts":1002,"source":"alpha","outcome":"done"},
          {"role":"conductor","text":"v1.2.0 est livrée.","ts":1003,"wake":true}
        ]
        """.trimIndent()
        val chat = ChatHistoryRule.build(json.decodeFromString(ListSerializer(ConductorChatEntry.serializer()), served))
        assertFalse(chat.any { it.text.contains("CALLBACK_WAKE") || it.text.contains("rien de neuf") })
        assertFalse(chat.any { it.results.any { r -> r.text.contains("aucune décision") } })
        assertTrue(chat.any { it.results.any { r -> r.text.contains("v1.2.0 livrée") } })
        assertTrue(chat.any { it.role == ChatMsg.Role.conductor && it.text.contains("v1.2.0 est livrée") })
    }

    @Test
    fun historyShowsTheAlertAsAFoldedLineWithTheReplyInside() {
        val served = """
        [
          {"role":"user","text":"[ALERTE n=1]\n1. ✕ Non-régression KO — alpha","ts":1000,"projects":["alpha"],
           "machine":{"kind":"alerte","label":"alerte","summary":"✕ Non-régression KO — alpha","reply":"Noté, rien à faire."}},
          {"role":"user","text":"Message tapé","ts":1001,"projects":[]},
          {"role":"conductor","text":"Réponse.","ts":1002,"projects":[]}
        ]
        """.trimIndent()
        val chat = ChatHistoryRule.build(json.decodeFromString(ListSerializer(ConductorChatEntry.serializer()), served))
        val alert = chat.first()
        assertTrue(alert.fold != null && alert.fold!!.type.startsWith("supervision"))
        assertTrue(alert.fold!!.summary.endsWith("réponse rangée"))
        assertTrue(alert.text.contains("Noté, rien à faire."))
        assertFalse(chat.any { it.role == ChatMsg.Role.conductor && it.text.contains("rien à faire") })
        assertNull(chat[1].fold)
        assertEquals(ChatMsg.Role.conductor, chat[2].role)
    }
}
