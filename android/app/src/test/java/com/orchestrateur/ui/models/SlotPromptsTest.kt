package com.orchestrateur.ui.models

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Prompt of each model placement (server 0.168.0) on the app: same rules as public/models.js. */
class SlotPromptsTest {
    // Shaped like GET /api/model-routing with slotPrompts: dev.vert runs claude twice
    // (principal + relecture) and gpt once (second); dev.rouge's model changed since.
    private val json = """
    {"pipelines":[{"id":"dev","label":"Développement","icon":"⚙","purpose":"p","when":"w","flow":[
        {"id":"comprendre","n":"1","title":"Comprendre","what":"w","example":"e","variants":[{"id":"codebase","label":"Étude de codebase","what":"w"}]},
        {"id":"rouge","n":"4a","title":"Rouge","what":"w","example":"e"},
        {"id":"vert","n":"4b","title":"Vert","what":"w","example":"e"}]}],
     "slots":[
      {"id":"dev.comprendre","pipeline":"dev","step":"comprendre","label":"l","need":{"llm":"text","local":[]}},
      {"id":"dev.comprendre.codebase","pipeline":"dev","step":"comprendre","variant":"codebase","label":"l","need":{"llm":"text","local":[]}},
      {"id":"dev.rouge","pipeline":"dev","step":"rouge","label":"l","need":{"llm":"text","local":[]}},
      {"id":"dev.vert","pipeline":"dev","step":"vert","label":"l","need":{"llm":"text","local":[]}}],
     "assignments":{
      "dev.comprendre":{"provider":"anthropic","model":"claude-opus-5-5"},
      "dev.rouge":{"provider":"anthropic","model":"claude-sonnet-5-5"},
      "dev.vert":{"provider":"anthropic","model":"claude-opus-5-5","second":{"provider":"openai","model":"gpt-5.5"}}},
     "slotPrompts":{
      "dev.vert":{"principal":{"text":"Code minimal, rien d’autre.","model":"anthropic:claude-opus-5-5"},
                  "second":{"text":"Écris le code le plus simple.","model":"openai:gpt-5.5"},
                  "relecture":{"text":"Garde la version la plus courte.","model":"anthropic:claude-opus-5-5"}},
      "dev.rouge":{"principal":{"text":"Un seul test.","model":"anthropic:claude-haiku-5-5"}},
      "dev.vide":{"principal":{"text":"   "}}}}
    """.trimIndent()
    private val r = parseRouting(Json.parseToJsonElement(json))!!

    @Test fun threePlacementsHaveThreeDistinctPromptsEvenWithTheSameModelTwice() {
        assertEquals(listOf("principal", "second", "relecture"), positionsOf(r, "dev.vert"))
        val texts = POSITIONS.map { promptOf(r, "dev.vert", it)?.text }
        assertEquals(3, texts.toSet().size)
        assertEquals(modelText(r, "dev.vert", "principal"), modelText(r, "dev.vert", "relecture"))
        assertEquals("gpt-5.5", modelText(r, "dev.vert", "second"))
        // A blank prompt counts as none.
        assertNull(r.slotPrompts["dev.vide"])
    }

    @Test fun singleModelHasOnlyThePrincipalPlacement() {
        assertEquals(listOf("principal"), positionsOf(r, "dev.rouge"))
        assertEquals(listOf("principal"), positionsOf(r, "dev.inconnu"))
        assertEquals("défaut du projet", modelText(r, "dev.inconnu", "principal"))
    }

    @Test fun buttonsShowModelPreviewOrAddAndChangedModel() {
        val b = promptButtons(r, "dev.vert")
        assertEquals(listOf("Principal", "Second", "Relecture (par le principal)"), b.map { it.label })
        assertEquals("📝 prompt défini « Code minimal, rien d’autre. »", b[0].state)
        assertTrue(b.all { it.changed == null })
        val none = promptButtons(r, "dev.comprendre").single()
        assertEquals("＋ ajouter un prompt", none.state)
        assertFalse(none.has)
        assertEquals("Écrire le prompt — Principal, claude-opus-5-5", none.description)
        val changed = promptButtons(r, "dev.rouge").single()
        assertEquals("⚠ écrit pour claude-haiku-5-5 : le model de cet emplacement a changé depuis", changed.changed)
        assertEquals("claude-haiku-5-5", modelChanged(r, "dev.rouge", "principal"))
    }

    @Test fun previewCutsBetweenTwoWords() {
        assertEquals("un deux…", promptPreview("un   deux trois", 10))
        assertEquals("court", promptPreview(" court\n", 90))
    }

    @Test fun variantWithoutItsOwnModelInheritsTheStep() {
        assertTrue(inheritsStep(r, "dev.comprendre.codebase"))
        assertFalse(inheritsStep(r, "dev.comprendre"))
    }

    @Test fun removingTheSecondOrThePrincipalNamesThePromptsItTakes() {
        val lost = promptsLost(r, "dev.vert", "")
        assertEquals(listOf("Second", "Relecture (par le principal)"), lost.map { it.first })
        assertTrue(promptsLost(r, "dev.vert", "anthropic|claude-sonnet-5-5").isEmpty())
        assertTrue(promptsLost(r, "dev.rouge", "").isEmpty())
        val t = removalText(lost, second = true)
        assertTrue(t.startsWith("Retirer le second model supprimera aussi les prompts : Second, Relecture (par le principal)."))
        assertTrue(t.contains("« Écris le code le plus simple. »"))
        assertTrue(removalText(lost.take(1), second = false).startsWith("Retirer le model principal (et donc le second) supprimera aussi le prompt : Second."))
    }

    @Test fun editorNeverLosesTextWithoutAsking() {
        val e = openEdit(r, "dev.vert", "second")
        assertEquals("Écris le code le plus simple.", e.initial)
        assertNull(requestClose(e))
        val typed = e.copy(text = e.text + " Sans dépendance.")
        assertTrue(typed.dirty)
        assertTrue(requestClose(typed)!!.askDiscard)
        assertEquals("Écris le code le plus simple. Sans dépendance.", requestClose(typed)!!.text)
        assertTrue(typed.countText.endsWith("· non enregistré"))
    }

    @Test fun unchangedPromptIsSavedOnlyToConfirmANewModel() {
        assertFalse(needsSave(r, openEdit(r, "dev.vert", "principal")))
        assertTrue(needsSave(r, openEdit(r, "dev.rouge", "principal")))
    }

    @Test fun editorHeaderAndBodyLikeTheWeb() {
        assertEquals(
            listOf("Pipeline" to "Développement", "Étape" to "4b Vert", "Emplacement" to "Relecture (par le principal)", "Model" to "Anthropic claude-opus-5-5"),
            editorWhere(r, "dev.vert", "relecture"),
        )
        assertEquals("Variante" to "Étude de codebase", editorWhere(r, "dev.comprendre.codebase", "principal")[2])
        assertTrue(editorWarnings(r, "dev.rouge", "principal").single().startsWith("⚠ Ce prompt a été écrit pour claude-haiku-5-5."))
        val body = promptBody("relecture", "Garde le meilleur.")
        assertEquals("relecture", body["position"]!!.jsonPrimitive.content)
        assertEquals("Garde le meilleur.", body["text"]!!.jsonPrimitive.content)
        assertEquals("android", body["by"]!!.jsonPrimitive.content)
        assertEquals("✓ prompt second retiré · 10:00", promptSavedStatus("second", "", "10:00"))
    }
}
