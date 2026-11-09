package com.orchestrateur.ui.models

import com.orchestrateur.data.a
import com.orchestrateur.data.b
import com.orchestrateur.data.entries
import com.orchestrateur.data.o
import com.orchestrateur.data.s
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Suggested placement prompts (server 0.170.0, mirror of the « Suggested prompts »
// part of public/models.js and of scripts/prompt-suggestions.mjs). A suggestion is
// shown only for a placement that exists now (a second's or a relecture's needs a
// second model) and is never sent to a model until validated. Pure: JVM-tested.

/** Light view of /api/model-routing → suggestions[case][position]. */
data class SuggMeta(val status: String, val writtenFor: String?)

data class SuggSource(val id: String, val title: String, val url: String?)

/** One position of GET /api/model-routing/:case/suggestions. */
data class SuggDetail(val text: String, val why: String, val sources: List<SuggSource>, val writtenFor: String?, val status: String)

/** Detail of a case for one position: the suggestion (if any) and its decision history. */
data class SuggView(val detail: SuggDetail?, val history: List<HistEntry>)

fun parseSuggestionsMeta(j: JsonElement?): Map<String, Map<String, SuggMeta>> =
    j.entries.associate { (slot, byPos) ->
        slot to byPos.entries.mapNotNull { (pos, m) -> m.s("status")?.let { pos to SuggMeta(it, m.s("writtenFor")) } }.toMap()
    }.filterValues { it.isNotEmpty() }

fun parseSuggView(j: JsonElement?, pos: String): SuggView {
    val p = j.o("positions").o(pos)
    val detail = p.s("text")?.let { text ->
        SuggDetail(
            text, p.s("why") ?: "",
            p.a("sources").mapNotNull { x -> x.s("id")?.let { SuggSource(it, x.s("title") ?: it, x.s("url")) } },
            p.s("writtenFor"), p.s("status") ?: "pending",
        )
    }
    val history = j.a("history").map { HistEntry(it.s("at"), it.s("task") ?: "", it.s("role"), it.s("from"), it.s("to"), it.s("by")) }
        .filter { it.role == "suggestion:$pos" }
    return SuggView(detail, history)
}

fun suggOf(r: Routing, slot: String, pos: String): SuggMeta? = r.suggestions[slot]?.get(pos)

fun suggPending(r: Routing, slot: String, pos: String): Boolean =
    suggOf(r, slot, pos)?.status == "pending" && pos in positionsOf(r, slot)

fun slotHasPending(r: Routing, slot: String): Boolean = positionsOf(r, slot).any { suggPending(r, slot, it) }

/** Model the suggestion was written for, when it is not the placement's model now; else null. */
fun suggWrittenFor(r: Routing, slot: String, pos: String): String? {
    val s = suggOf(r, slot, pos) ?: return null
    if (s.writtenFor == fmtChoice(modelAt(r, slot, pos))) return null
    return s.writtenFor?.substringAfter(":") ?: "le model par défaut du projet"
}

// ---- « Seulement les cases avec une suggestion en attente » (no count, like the web) ----

/** A step card stays visible when its case or one of its variants has a pending suggestion. */
fun stepHasPending(r: Routing, pipelineId: String, s: Step): Boolean {
    val id = "$pipelineId.${s.id}"
    return slotHasPending(r, id) || variantsPending(r, pipelineId, s)
}

fun variantsPending(r: Routing, pipelineId: String, s: Step): Boolean =
    s.variants.any { slotHasPending(r, "$pipelineId.${s.id}.${it.id}") }

fun nodeVisible(r: Routing, p: Pipeline, n: FlowNode, only: Boolean): Boolean = !only || when (n) {
    is FlowNode.StepNode -> stepHasPending(r, p.id, n.step)
    is FlowNode.Loop -> n.steps.any { stepHasPending(r, p.id, it) }
}

fun pipelineHasPending(r: Routing, pipelineId: String): Boolean =
    r.slots.any { it.pipeline == pipelineId && slotHasPending(r, it.id) }

/** Mark of a pipeline tab with the filter on: a dot, never a number. */
fun tabMark(r: Routing, pipelineId: String, only: Boolean): String = if (only && pipelineHasPending(r, pipelineId)) " ●" else ""

const val SUGG_EMPTY = "Aucune suggestion de prompt en attente dans ce pipeline."
const val SUGG_FILTER = "Afficher seulement les cases qui ont une suggestion de prompt en attente"
const val SUGG_NOTE = "Une suggestion n’est jamais envoyée à un model : seul un prompt validé sert aux étapes."
const val REPLACE_ASK = "Cet emplacement a déjà un prompt. Le remplacer par la suggestion ?"
const val UNDO_MS = 10_000L

// ---- Editor ----

/** Open editor with the suggestion of its placement loaded (only when pending). */
fun withSuggestion(e: PromptEdit, r: Routing, v: SuggView): PromptEdit {
    val d = v.detail?.takeIf { suggPending(r, e.slot, e.pos) }
    return e.copy(sugg = d, suggText = d?.text ?: "", askReplace = false, suggHistory = v.history)
}

fun suggForText(r: Routing, slot: String, pos: String): String? =
    suggWrittenFor(r, slot, pos)?.let { "⚠ écrit pour $it — le model de cet emplacement est ${modelText(r, slot, pos)}." }

/** « Valider » asks « Remplacer mon prompt » first when the placement already has a different prompt. */
fun validateNeedsReplace(r: Routing, e: PromptEdit): Boolean {
    val cur = promptOf(r, e.slot, e.pos)?.text ?: ""
    return cur.isNotEmpty() && cur != e.suggText.trim()
}

/** POST /api/model-routing/:case/suggestion body. */
fun suggestionBody(pos: String, action: String, text: String? = null, replace: Boolean = false): JsonObject = buildJsonObject {
    put("position", pos)
    put("action", action)
    if (action == "validate") {
        put("text", text ?: "")
        put("replace", replace)
    }
    put("by", "android")
}

/** The server refused because a prompt already exists (validate without replace). */
fun needsReplaceFromServer(code: Int, j: JsonElement?): Boolean = code == 409 && j.b("existing")

fun decisionWhat(action: String, pos: String): String =
    if (action == "validate") "Suggestion validée : c’est le prompt ${(POS_LABEL[pos] ?: pos).lowercase()}"
    else "Suggestion refusée : prompt actuel inchangé"

fun decisionStatus(action: String, pos: String, time: String): String = "✓ ${decisionWhat(action, pos).lowercase()} · $time"

fun undoneStatus(time: String): String = "↶ décision annulée : la suggestion est de nouveau en attente · $time"

fun historyLine(h: HistEntry): String =
    "${h.at?.let { fmtTime(it) } ?: "?"} ${h.to ?: ""}${if (h.by != null && h.by != "dashboard") " · ${h.by}" else ""}"

/** Last decision, undoable for [UNDO_MS] (the server accepts it a bit longer). */
data class SuggUndo(val slot: String, val pos: String, val action: String, val text: String, val done: Boolean = false, val seq: Long = 0)
