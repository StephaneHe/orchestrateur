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

    // User report 2026-11-16: « Les tags sur les messages ne sont pas exactes du
    // tout. Je vois par exemple très peu de message dédiés à [projet], et aucun ne
    // lui correspond ». Same cases as scripts/_test_chat_tags.mjs §2-3.
    private val tagged = listOf(
        ChatMsg(ChatMsg.Role.user, "Où en est le travail ?", id = "0", projects = listOf("Alpha-Job")),
        ChatMsg(ChatMsg.Role.conductor, "La page", id = "1", projects = listOf("beta"), taking = listOf(TakingRef("Alpha-Job", "done"))),
        ChatMsg(ChatMsg.Role.results, "", id = "2", results = listOf(
            ResultItem("pipeline-defect", "done", "", "d", projects = listOf("Alpha-Job")), ResultItem("beta", "done", "", "b"))),
        ChatMsg(ChatMsg.Role.question, "q", source = "beta", id = "3", projects = listOf("beta")),
        ChatMsg(ChatMsg.Role.user, "@beta relance", id = "4"),
    )

    @Test
    fun serverTagsDecideAndStaleTakingNoLongerAttributes() {
        val a = ChatFilterRule.apply(tagged, "alpha-job")
        assertEquals(listOf("0", "2"), a.map { it.id })
        assertEquals(listOf("pipeline-defect"), a[1].results.map { it.source })
        assertEquals(listOf("1", "2", "3", "4"), ChatFilterRule.apply(tagged, "beta").map { it.id })
        assertEquals(2, tagged[2].results.size)
    }

    @Test
    fun liveEntriesGetTheServerTags() {
        val live = listOf(
            ChatMsg(ChatMsg.Role.user, "Où en est le travail ?", id = "0"),
            ChatMsg(ChatMsg.Role.conductor, "Je relance  le rédacteur.", id = "1"),
            ChatMsg(ChatMsg.Role.results, "", id = "2", results = listOf(ResultItem("pipeline", "done", "", "[PIPELINE — x — p-1] fini"))),
            ChatMsg(ChatMsg.Role.missions, "", id = "3", missions = listOf(MissionItem("Alpha-Job"))),
        )
        val server = listOf(
            com.orchestrateur.data.ConductorChatEntry(role = "user", text = "Où en est le travail ?", projects = listOf("Alpha-Job")),
            com.orchestrateur.data.ConductorChatEntry(role = "conductor", text = "Je relance le rédacteur.", projects = listOf("Alpha-Job")),
            com.orchestrateur.data.ConductorChatEntry(role = "user", source = "pipeline", text = "[PIPELINE — x — p-1] fini", projects = listOf("Alpha-Job")),
        )
        val re = ChatFilterRule.withServerTags(live, server)!!
        assertEquals(listOf("Alpha-Job"), re[0].projects)
        assertEquals(listOf("Alpha-Job"), re[1].projects)
        assertEquals(listOf("Alpha-Job"), re[2].results[0].projects)
        assertSame(live[3], re[3])
        assertNull(live[0].projects)
        assertNull(ChatFilterRule.withServerTags(re, server))
    }
}
