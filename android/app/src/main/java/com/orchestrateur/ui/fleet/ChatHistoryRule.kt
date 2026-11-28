package com.orchestrateur.ui.fleet

import com.orchestrateur.data.ConductorChatEntry
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * Rebuilds the chef thread from GET /api/conductor-chat, with the SAME ordering
 * rule as the live stream: a result that landed between a user prompt and the
 * chef's reply was held during that turn, so it replays AFTER the reply; runs of
 * results collapse into one basket. Every entry keeps the server's `projects`
 * tags (scripts/chat-tags.mjs), which the « Messages de » filter reads.
 * Pure: extracted from FleetViewModel so the JVM tests run the real code.
 */
object ChatHistoryRule {

    private val CHEF_QUESTION_RE = Regex("^NEEDS_USER_INPUT:", RegexOption.MULTILINE)

    private fun chatKey(s: String): String = s.replace(Regex("\\s+"), " ").trim().take(160)

    private fun originalText(lang: kotlinx.serialization.json.JsonElement?): String? =
        ((lang as? JsonObject)?.get("original") as? JsonObject)?.get("text")
            ?.let { (it as? JsonPrimitive)?.contentOrNull }

    fun build(entries: List<ConductorChatEntry>): List<ChatMsg> {
        val built = mutableListOf<ChatMsg>()
        val seen = mutableSetOf<String>()
        var pending = listOf<ResultItem>()
        var sinceChefTurn = listOf<TakingRef>()
        var taking: List<TakingRef> = emptyList()
        var inTurn = false

        fun flush() {
            if (pending.isEmpty()) return
            val tail = built.lastOrNull()
            if (tail != null && tail.role == ChatMsg.Role.results) {
                built[built.size - 1] = tail.copy(results = tail.results + pending)
            } else {
                // Dated by its first card (like the web), not by the reload time.
                built.add(ChatMsg(ChatMsg.Role.results, text = "", ts = pending.first().ts, results = pending))
            }
            pending = emptyList()
        }

        for (e in entries) {
            // Server 0.222.0 — « Je ne veux pas voir les messages de service »: a service
            // message (internal chef turn, card needing no decision) is not shown.
            if (e.service == true) continue
            val txt = e.text.orEmpty()
            when {
                // Server → chef message (0.188.0): one folded line, never the user's.
                e.machine != null && e.role == "user" -> {
                    flush()
                    val reply = e.machine.reply
                    if (reply.isNullOrBlank()) { inTurn = true; taking = sinceChefTurn; sinceChefTurn = emptyList() }
                    built.add(ChatMsg(
                        ChatMsg.Role.user, ChatFoldRule.supervisionText(txt, reply), ts = e.ts,
                        fold = ChatFoldRule.forSupervision(e.machine.label, e.machine.summary, txt, reply),
                        projects = e.projects,
                    ))
                }
                e.source != null -> {
                    val k = chatKey(txt)
                    if (k.isEmpty() || !seen.add(k)) continue
                    val outcome = e.outcome
                        ?: if (e.source.startsWith("shortcut")) "user" else "done"
                    if (outcome == "user") { built.add(ChatMsg(ChatMsg.Role.user, txt, ts = e.ts, projects = e.projects)); continue }
                    val item = ResultItem(
                        source = e.source,
                        outcome = outcome,
                        summary = e.summary.orEmpty(),
                        text = txt,
                        durationMs = e.durationMs,
                        costUsd = e.costUsd,
                        awaitingChef = e.awaitingChef == true,
                        ts = e.ts,
                        // No `outcome` in the history ⇒ a manual notify.
                        isInfo = e.outcome == null,
                        projects = e.projects,
                    )
                    if (outcome == "question") {
                        built.add(ChatMsg(
                            ChatMsg.Role.question,
                            text = item.summary.ifEmpty { txt },
                            ts = e.ts, source = e.source, projects = e.projects,
                        ))
                    } else {
                        sinceChefTurn = sinceChefTurn + TakingRef(item.source, item.outcome)
                        pending = pending + item
                        if (!inTurn) flush()   // outside a turn → shown in place
                    }
                }
                e.role == "conductor" -> {
                    // A reply to a wake answers the results woken since the last turn.
                    val answered = if (e.wake == true) sinceChefTurn.also { sinceChefTurn = emptyList() } else taking
                    built.add(ChatMsg(
                        ChatMsg.Role.conductor, txt, ts = e.ts,
                        taking = answered,
                        question = e.question == true || CHEF_QUESTION_RE.containsMatchIn(txt),
                        langOriginal = originalText(e.lang),
                        fold = ChatFoldRule.forConductor(txt),
                        projects = e.projects,
                    ))
                    if (e.wake != true) taking = emptyList()
                    inTurn = false
                    flush()                    // held results land after the reply
                }
                else -> {
                    flush()
                    inTurn = true              // a turn opens
                    taking = sinceChefTurn
                    sinceChefTurn = emptyList()
                    built.add(ChatMsg(ChatMsg.Role.user, txt, ts = e.ts, fold = ChatFoldRule.forUser(txt), projects = e.projects))
                }
            }
        }
        flush()
        return built.toList()
    }
}
