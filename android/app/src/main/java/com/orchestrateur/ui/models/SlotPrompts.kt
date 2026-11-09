package com.orchestrateur.ui.models

import com.orchestrateur.data.entries
import com.orchestrateur.data.s
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Prompt of each model placement of a case (server 0.168.0, mirror of the
// « Prompt de chaque model » block of public/models.js and of
// scripts/slot-prompts.mjs). Keyed by case + position, never by model id: two
// placements running the same model have two independent prompts. Pure: JVM-tested.

data class SlotPrompt(val text: String, val at: String?, val by: String?, val model: String?)

val POSITIONS = listOf("principal", "second", "relecture")
val POS_LABEL = mapOf("principal" to "Principal", "second" to "Second", "relecture" to "Relecture (par le principal)")
val POS_HINT = mapOf(
    "principal" to "le model principal de l’étape",
    "second" to "le second model, qui fait le même travail de son côté",
    "relecture" to "le principal, quand il relit les deux résultats et garde le meilleur",
)
const val PROMPT_MAX = 8000

fun parseSlotPrompts(j: JsonElement?): Map<String, Map<String, SlotPrompt>> =
    j.entries.associate { (slot, byPos) ->
        slot to byPos.entries.mapNotNull { (pos, p) ->
            val text = p.s("text")?.takeIf { it.isNotBlank() } ?: return@mapNotNull null
            pos to SlotPrompt(text, p.s("at"), p.s("by"), p.s("model"))
        }.toMap()
    }.filterValues { it.isNotEmpty() }

/** Placements a case has now: principal always; second and relecture with a second model. */
fun positionsOf(r: Routing, slot: String): List<String> =
    if (r.assignments[slot]?.second != null) POSITIONS else POSITIONS.take(1)

fun promptOf(r: Routing, slot: String, pos: String): SlotPrompt? = r.slotPrompts[slot]?.get(pos)

/** Model running a placement (relecture = the principal again); null = project default. */
fun modelAt(r: Routing, slot: String, pos: String): Choice? {
    val a = r.assignments[slot]
    return if (pos == "second") a?.second else a
}

internal fun fmtChoice(c: Choice?): String? = c?.let { "${it.provider}:${it.model}" }

fun modelText(r: Routing, slot: String, pos: String): String = modelAt(r, slot, pos)?.let { shortModel(it) } ?: "défaut du projet"

/** A variant without its own model runs with the step's model AND the step's prompts. */
fun inheritsStep(r: Routing, slot: String): Boolean {
    val parts = slot.split(".")
    return parts.size == 3 && r.assignments[slot] == null && r.assignments[parts.take(2).joinToString(".")] != null
}

/** Model the prompt was written for, when the placement's model changed since; else null. */
fun modelChanged(r: Routing, slot: String, pos: String): String? {
    val p = promptOf(r, slot, pos) ?: return null
    if (p.model == fmtChoice(modelAt(r, slot, pos))) return null
    return p.model?.substringAfter(":") ?: "défaut du projet"
}

/** One-line preview cut between two words. */
fun promptPreview(text: String, n: Int = 90): String {
    val t = text.replace(Regex("\\s+"), " ").trim()
    return if (t.length > n) t.take(n).replace(Regex("\\s+\\S*$"), "") + "…" else t
}

/** What the button of one placement shows. */
data class PromptButton(
    val pos: String, val label: String, val model: String, val state: String, val has: Boolean, val changed: String?,
    /** Pending suggested prompt (badge « suggestion ») and the model it was written for when different. */
    val sugg: Boolean = false, val suggFor: String? = null,
) {
    val description: String get() = "${if (has) "Modifier" else "Écrire"} le prompt — $label, $model${if (sugg) " — suggestion en attente" else ""}"
}

fun promptButtons(r: Routing, slot: String): List<PromptButton> = positionsOf(r, slot).map { pos ->
    val p = promptOf(r, slot, pos)
    val sugg = suggPending(r, slot, pos)
    PromptButton(
        pos, POS_LABEL[pos] ?: pos, modelText(r, slot, pos),
        if (p != null) "📝 prompt défini « ${promptPreview(p.text)} »" else "＋ ajouter un prompt",
        p != null, modelChanged(r, slot, pos)?.let { "⚠ écrit pour $it : le model de cet emplacement a changé depuis" },
        sugg, if (sugg) suggWrittenFor(r, slot, pos)?.let { "écrit pour $it" } else null,
    )
}

/** Prompts a menu choice would take away (removing the principal removes the second too). */
fun promptsLost(r: Routing, slot: String, value: String): List<Pair<String, String>> {
    if (value.isNotEmpty() || r.assignments[slot]?.second == null) return emptyList()
    return listOf("second", "relecture").mapNotNull { p -> promptOf(r, slot, p)?.let { (POS_LABEL[p] ?: p) to it.text } }
}

fun removalText(lost: List<Pair<String, String>>, second: Boolean): String {
    val who = if (second) "le second model" else "le model principal (et donc le second)"
    val what = if (lost.size > 1) "les prompts" else "le prompt"
    return "Retirer $who supprimera aussi $what : ${lost.joinToString(", ") { it.first }}.\n\n" +
        lost.joinToString("\n") { "• ${it.first} : « ${promptPreview(it.second, 120)} »" } + "\n\nContinuer ?"
}

/** Editor of one placement: immutable, every change returns a copy. */
data class PromptEdit(
    val slot: String, val pos: String, val initial: String, val text: String,
    val error: String? = null, val busy: Boolean = false, val askDiscard: Boolean = false,
    /** Pending suggestion of this placement (0.170.0), its editable text, and the decision history. */
    val sugg: SuggDetail? = null, val suggText: String = "", val askReplace: Boolean = false,
    val suggHistory: List<HistEntry> = emptyList(),
) {
    val dirty: Boolean get() = text != initial || (sugg != null && suggText != sugg.text)
    val countText: String get() = "${text.length} / $PROMPT_MAX caractères${if (dirty) " · non enregistré" else ""}"
}

fun openEdit(r: Routing, slot: String, pos: String): PromptEdit {
    val t = promptOf(r, slot, pos)?.text ?: ""
    return PromptEdit(slot, pos, t, t)
}

/** Closing (Annuler, ✕, Android back): never loses typed text without asking. Null = closed. */
fun requestClose(e: PromptEdit): PromptEdit? = if (e.dirty) e.copy(askDiscard = true) else null

/** An unchanged prompt still needs saving when the model changed (confirms it for the new model). */
fun needsSave(r: Routing, e: PromptEdit): Boolean = e.dirty || modelChanged(r, e.slot, e.pos) != null

/** PUT /api/model-routing/:slot/prompt body. */
fun promptBody(pos: String, text: String): JsonObject = buildJsonObject {
    put("position", pos)
    put("text", text)
    put("by", "android")
}

fun promptSavedStatus(pos: String, text: String, time: String): String =
    "✓ prompt ${(POS_LABEL[pos] ?: pos).lowercase()} ${if (text.isNotBlank()) "enregistré" else "retiré"} · $time"

/** Header lines of the editor: pipeline, step, variant, placement, model. */
fun editorWhere(r: Routing, slot: String, pos: String): List<Pair<String, String>> {
    val s = r.slot(slot)
    val p = r.pipeline(s?.pipeline)
    val step = p?.let { stepsOf(it).firstOrNull { x -> x.id == s?.step } }
    val variant = s?.variant?.let { v -> step?.variants?.firstOrNull { it.id == v } }
    val m = modelAt(r, slot, pos)
    return listOfNotNull(
        "Pipeline" to (p?.label ?: s?.pipeline ?: slot.substringBefore(".")),
        "Étape" to (step?.let { "${it.n} ${it.title}" } ?: s?.step ?: slot),
        variant?.let { "Variante" to it.label },
        "Emplacement" to (POS_LABEL[pos] ?: pos),
        "Model" to (m?.let { "${PLABEL[it.provider] ?: it.provider} ${it.model}" } ?: "défaut du projet"),
    )
}

fun editorExplain(pos: String): String =
    "Ce texte guide ${POS_HINT[pos] ?: pos}. Il s’ajoute aux consignes de l’étape, à la fin, pour ce model seulement : les consignes " +
        "de l’étape et les règles de l’orchestrateur restent prioritaires. Il sert dès la prochaine étape lancée."

fun editorWarnings(r: Routing, slot: String, pos: String): List<String> = listOfNotNull(
    modelChanged(r, slot, pos)?.let { "⚠ Ce prompt a été écrit pour $it. Le model de cet emplacement a changé : relisez-le, puis enregistrez pour le confirmer." },
    if (inheritsStep(r, slot)) "⚠ Cette variante n’a pas de model à elle : tant qu’aucun model n’y est choisi, ce sont le model et les prompts de l’étape qui s’appliquent." else null,
)
