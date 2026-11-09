package com.orchestrateur.ui.models

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Suggested placement prompts (server 0.170.0) on the app: same rules as public/models.js. */
class SlotSuggestionsTest {
    // Shaped like GET /api/model-routing: dev.vert has one model (its second's and
    // relecture's suggestions must stay hidden), dev.rouge has a second, a prompt of
    // its own and a suggestion written for another model; dev.comprendre's variant
    // has the only pending suggestion of that step.
    private val json = """
    {"pipelines":[{"id":"dev","label":"Développement","icon":"⚙","purpose":"p","when":"w","flow":[
        {"id":"comprendre","n":"1","title":"Comprendre","what":"w","example":"e","variants":[{"id":"codebase","label":"Étude de codebase","what":"w"}]},
        {"id":"boucle","kind":"loop","n":"4","title":"Boucle","what":"w","steps":[{"id":"rouge","n":"4a","title":"Rouge","what":"w","example":"e"}],"back":{"from":"rouge","to":"rouge","label":"l"}},
        {"id":"vert","n":"4b","title":"Vert","what":"w","example":"e"}]},
      {"id":"discussion","label":"Discussion","icon":"💬","purpose":"p","when":"w","flow":[{"id":"repondre","n":"1","title":"Répondre","what":"w","example":"e"}]}],
     "slots":[
      {"id":"dev.comprendre","pipeline":"dev","step":"comprendre","label":"l","need":{"llm":"text","local":[]}},
      {"id":"dev.comprendre.codebase","pipeline":"dev","step":"comprendre","variant":"codebase","label":"l","need":{"llm":"text","local":[]}},
      {"id":"dev.rouge","pipeline":"dev","step":"rouge","label":"Dév › Rouge","need":{"llm":"text","local":[]}},
      {"id":"dev.vert","pipeline":"dev","step":"vert","label":"l","need":{"llm":"text","local":[]}},
      {"id":"discussion.repondre","pipeline":"discussion","step":"repondre","label":"l","need":{"llm":"text","local":[]}}],
     "assignments":{
      "dev.comprendre":{"provider":"anthropic","model":"claude-opus-5-5"},
      "dev.rouge":{"provider":"anthropic","model":"claude-sonnet-5-5","second":{"provider":"openai","model":"gpt-5.5"}},
      "dev.vert":{"provider":"anthropic","model":"claude-opus-5-5"}},
     "slotPrompts":{"dev.rouge":{"principal":{"text":"Un seul test.","model":"anthropic:claude-sonnet-5-5"}}},
     "suggestions":{
      "dev.comprendre":{"principal":{"status":"validated","writtenFor":"anthropic:claude-opus-5-5"}},
      "dev.comprendre.codebase":{"principal":{"status":"pending","writtenFor":"anthropic:claude-opus-5-5"}},
      "dev.rouge":{"principal":{"status":"pending","writtenFor":"anthropic:claude-opus-5-5"},
                   "second":{"status":"pending","writtenFor":"openai:gpt-5.5"},
                   "relecture":{"status":"refused","writtenFor":"anthropic:claude-sonnet-5-5"}},
      "dev.vert":{"second":{"status":"pending","writtenFor":"openai:gpt-5.5"},"relecture":{"status":"pending","writtenFor":null}},
      "discussion.repondre":{"principal":{"status":"applied","writtenFor":null}}}}
    """.trimIndent()
    private val r = parseRouting(Json.parseToJsonElement(json))!!

    // Shaped like GET /api/model-routing/dev.rouge/suggestions.
    private val detail = Json.parseToJsonElement("""
    {"ok":true,"slot":"dev.rouge","positions":{
      "principal":{"text":"Écris d’abord le test qui échoue.","why":"Le Rouge doit prouver l’échec.","writtenFor":"anthropic:claude-opus-5-5","status":"pending",
        "sources":[{"id":"S1","title":"Guide TDD","url":"https://example.org/tdd"},{"id":"S2","title":"Note interne","url":null}]}},
     "history":[{"at":"2026-11-09T09:00:00.000Z","task":"dev.rouge","role":"suggestion:principal","to":"suggestion refusée (Principal)","by":"android"},
                {"at":"2026-11-09T08:00:00.000Z","task":"dev.rouge","role":"suggestion:second","to":"suggestion validée (Second)","by":"dashboard"}]}
    """.trimIndent())

    @Test fun badgeOnlyForPendingSuggestionOfAnExistingPlacement() {
        assertTrue(suggPending(r, "dev.rouge", "principal"))
        assertTrue(suggPending(r, "dev.rouge", "second"))
        assertFalse(suggPending(r, "dev.rouge", "relecture"))       // refused
        assertFalse(suggPending(r, "dev.comprendre", "principal"))  // validated
        assertFalse(suggPending(r, "discussion.repondre", "principal")) // already the prompt
        val b = promptButtons(r, "dev.rouge")
        assertEquals(listOf(true, true, false), b.map { it.sugg })
        assertEquals("Modifier le prompt — Principal, claude-sonnet-5-5 — suggestion en attente", b[0].description)
    }

    @Test fun secondAndRelectureSuggestionsNeedASecondModel() {
        // dev.vert has suggestions for second and relecture but only one model.
        assertFalse(slotHasPending(r, "dev.vert"))
        assertEquals(listOf(false), promptButtons(r, "dev.vert").map { it.sugg })
        val withSecond = r.copy(assignments = r.assignments + ("dev.vert" to r.assignments["dev.rouge"]!!))
        assertTrue(suggPending(withSecond, "dev.vert", "second"))
        assertTrue(suggPending(withSecond, "dev.vert", "relecture"))
    }

    @Test fun writtenForOnlyWhenTheModelDiffers() {
        assertEquals("écrit pour claude-opus-5-5", promptButtons(r, "dev.rouge")[0].suggFor)
        assertNull(promptButtons(r, "dev.rouge")[1].suggFor)
        assertEquals("⚠ écrit pour claude-opus-5-5 — le model de cet emplacement est claude-sonnet-5-5.", suggForText(r, "dev.rouge", "principal"))
        val withSecond = r.copy(assignments = r.assignments + ("dev.vert" to r.assignments["dev.rouge"]!!))
        assertEquals("le model par défaut du projet", suggWrittenFor(withSecond, "dev.vert", "relecture"))
    }

    @Test fun detailHasTextWhySourcesAndOnlyThisPlacementsHistory() {
        val v = parseSuggView(detail, "principal")
        assertEquals("Écris d’abord le test qui échoue.", v.detail!!.text)
        assertEquals("Le Rouge doit prouver l’échec.", v.detail!!.why)
        assertEquals(listOf("S1" to "https://example.org/tdd", "S2" to null), v.detail!!.sources.map { it.id to it.url })
        assertEquals(1, v.history.size)
        assertTrue(historyLine(v.history[0]).endsWith(" suggestion refusée (Principal) · android"))
        assertNull(parseSuggView(detail, "second").detail)
        assertEquals(1, parseSuggView(detail, "second").history.size)
        assertFalse(historyLine(parseSuggView(detail, "second").history[0]).contains("dashboard"))
    }

    @Test fun editedSuggestionIsUnsavedTextAndExistingPromptAsksToReplace() {
        val e = withSuggestion(openEdit(r, "dev.rouge", "principal"), r, parseSuggView(detail, "principal"))
        assertEquals("Écris d’abord le test qui échoue.", e.suggText)
        assertFalse(e.dirty)
        // dev.rouge already has « Un seul test. »: validating asks « Remplacer mon prompt » first.
        assertTrue(validateNeedsReplace(r, e))
        val edited = e.copy(suggText = "Un seul test.")
        assertFalse(validateNeedsReplace(r, edited))                // same text: nothing to replace
        assertTrue(edited.dirty)
        assertTrue(requestClose(edited)!!.askDiscard)               // never lost without asking
        // A suggestion no longer pending is not loaded into the editor.
        val vert = withSuggestion(openEdit(r, "dev.vert", "principal"), r, parseSuggView(detail, "principal"))
        assertNull(vert.sugg)
        assertFalse(validateNeedsReplace(r, withSuggestion(openEdit(r, "dev.comprendre.codebase", "principal"), r, parseSuggView(detail, "principal"))))
    }

    @Test fun requestBodiesForValidateRefuseAndUndo() {
        val v = suggestionBody("principal", "validate", "Texte modifié", replace = true)
        assertEquals("validate", v["action"]!!.jsonPrimitive.content)
        assertEquals("Texte modifié", v["text"]!!.jsonPrimitive.content)
        assertEquals("true", v["replace"]!!.jsonPrimitive.content)
        assertEquals("android", v["by"]!!.jsonPrimitive.content)
        val no = suggestionBody("second", "refuse", "ignoré")
        assertEquals(setOf("position", "action", "by"), no.keys)
        assertEquals(setOf("position", "action", "by"), suggestionBody("principal", "undo").keys)
        assertTrue(needsReplaceFromServer(409, Json.parseToJsonElement("""{"ok":false,"existing":true}""")))
        assertFalse(needsReplaceFromServer(409, Json.parseToJsonElement("""{"ok":false,"error":"suggestion déjà refusée"}""")))
    }

    @Test fun decisionTextsAndUndoDelayLikeTheWeb() {
        assertEquals("Suggestion validée : c’est le prompt second", decisionWhat("validate", "second"))
        assertEquals("✓ suggestion refusée : prompt actuel inchangé · 10:00", decisionStatus("refuse", "principal", "10:00"))
        assertEquals("↶ décision annulée : la suggestion est de nouveau en attente · 10:00", undoneStatus("10:00"))
        assertEquals(10_000L, UNDO_MS)
    }

    @Test fun filterKeepsOnlyCasesWithAPendingSuggestionWithoutACount() {
        val dev = r.pipeline("dev")!!
        val visible = dev.flow.filter { nodeVisible(r, dev, it, only = true) }.map {
            when (it) { is FlowNode.StepNode -> it.step.id; is FlowNode.Loop -> it.id }
        }
        // comprendre through its variant, the loop through rouge; vert has none for its placement.
        assertEquals(listOf("comprendre", "boucle"), visible)
        assertEquals(3, dev.flow.count { nodeVisible(r, dev, it, only = false) })
        assertEquals(" ●", tabMark(r, "dev", only = true))
        assertEquals("", tabMark(r, "discussion", only = true))
        assertEquals("", tabMark(r, "dev", only = false))
        assertFalse(SUGG_FILTER.any { it.isDigit() })
        assertTrue(variantsPending(r, "dev", (dev.flow[0] as FlowNode.StepNode).step))
    }
}
