package com.orchestrateur.ui.fleet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Test

// User requirement 2026-11-13: « application et web orchestrator : pouvoir
// filtrer les messages par musicien ». Same cases as scripts/_test_chat_filter.mjs.
class ChatFilterRuleTest {
    private fun msg(role: ChatMsg.Role, text: String = "", source: String? = null, id: String,
                    results: List<ResultItem> = emptyList(), missions: List<MissionItem> = emptyList(),
                    taking: List<TakingRef> = emptyList()) =
        ChatMsg(role = role, text = text, source = source, id = id, results = results, missions = missions, taking = taking)

    private val chat = listOf(
        msg(ChatMsg.Role.user, "Bonjour chef", id = "0"),
        msg(ChatMsg.Role.activity, "◌", id = "1"),
        msg(ChatMsg.Role.missions, id = "2", missions = listOf(MissionItem("alpha"), MissionItem("beta"))),
        msg(ChatMsg.Role.conductor, "Je lance alpha et beta", id = "3"),
        msg(ChatMsg.Role.results, id = "4", results = listOf(
            ResultItem("alpha", "done", "s", "t"), ResultItem("beta", "failed", "s", "t"))),
        msg(ChatMsg.Role.conductor, "Point", id = "5", taking = listOf(TakingRef("beta", "failed"))),
        msg(ChatMsg.Role.question, "Laquelle ?", source = "alpha", id = "6"),
        msg(ChatMsg.Role.callback, "info", source = "beta", id = "7"),
        msg(ChatMsg.Role.user, "[NEEDS_CHEF_INPUT_FROM:alpha] faut-il ?", id = "8"),
        msg(ChatMsg.Role.user, "@beta relance les tests", id = "9"),
        msg(ChatMsg.Role.user, "@betamax autre", id = "10"),
        msg(ChatMsg.Role.user, "msg", source = "shortcut→alpha", id = "11"),
    )

    @Test
    fun noFilterKeepsTheWholeThread() {
        assertSame(chat, ChatFilterRule.apply(chat, null))
        assertSame(chat, ChatFilterRule.apply(chat, " "))
    }

    @Test
    fun alphaKeepsOnlyWhatIsAttributedToIt() {
        val a = ChatFilterRule.apply(chat, "alpha")
        assertEquals(listOf("2", "4", "6", "8", "11"), a.map { it.id })
        assertEquals(listOf("alpha"), a[0].missions.map { it.name })
        assertEquals(listOf("alpha"), a[1].results.map { it.source })
        assertEquals(2, chat[4].results.size)   // never mutated
    }

    @Test
    fun betaAnyCaseIncludesChefReplyTakingItButNotAPrefixName() {
        assertEquals(listOf("2", "4", "5", "7", "9"), ChatFilterRule.apply(chat, "BETA").map { it.id })
    }

    @Test
    fun noGuessOnFreeTextAndActivityHidden() {
        assertEquals(emptyList<ChatMsg>(), ChatFilterRule.apply(chat, "gamma"))
        assertNull(ChatFilterRule.entryFor(msg(ChatMsg.Role.user, "je parle de alpha", id = "x"), "alpha"))
        assertNull(ChatFilterRule.entryFor(msg(ChatMsg.Role.activity, "alpha", source = "alpha", id = "y"), "alpha"))
        assertNull(ChatFilterRule.entryFor(msg(ChatMsg.Role.user, "[NEEDS_CHEF_INPUT_FROM:axb] x", id = "z"), "a.b"))
    }

    @Test
    fun choicesExcludeTheChefSorted() {
        assertEquals(listOf("Alpha", "beta", "zeta"), ChatFilterRule.choices(listOf("chef", "zeta", "Alpha", "beta", "zeta"), "chef"))
    }
}
