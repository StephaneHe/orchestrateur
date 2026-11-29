package com.orchestrateur.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** 2026-11-26 « être sûr de savoir s'il y a une activité du premier coup d'oeil »: same rule as public/activity-core.js. */
class ActivityTest {
    private val json = """
      {"total":2,"items":[{"kind":"verify-job","project":"dev","label":"vérification « ciblée »","sinceMs":1080000},
                          {"kind":"unregistered","project":"genia","label":"processus non inscrit : python train.py","sinceMs":900000,"registered":false}],
       "waiting":[],
       "byProject":{"dev":{"state":"background","headline":"file retenue par la vérification « ciblée », 12 tâches","items":[{"kind":"verify-job","project":"dev","label":"v","sinceMs":1080000}],"waiting":[],"queue":12},
                    "calme":{"state":"rest","headline":"au repos","items":[],"waiting":[],"queue":0},
                    "pause":{"state":"waiting","headline":"pipeline dev en pause","items":[],"waiting":[{"kind":"pipeline-paused","project":"pause","label":"p"}],"queue":0}}}
    """.trimIndent()
    private val a = parseActivity(Json.parseToJsonElement(json))

    @Test fun parsesTheFleet() {
        assertEquals(2, a.total)
        assertEquals(12, a.of("dev")?.queue)
        assertFalse(a.items[1].registered)
        assertTrue(a.items[0].registered)
    }

    @Test fun backgroundWorkIsNeverRest() {
        val ind = ActivityRule.indicator(a.of("dev"), State.unread)
        assertEquals("background", ind.state)
        assertTrue(ind.animated)
        assertTrue(ind.headline.contains("12 tâches"))
        assertFalse(ind.label.contains("repos"))
    }

    @Test fun fourDistinctStates() {
        assertEquals("turn", ActivityRule.indicator(a.of("calme"), State.live).state)
        assertEquals("waiting", ActivityRule.indicator(a.of("pause"), State.idle).state)
        assertEquals("waiting", ActivityRule.indicator(null, State.input).state)
        val rest = ActivityRule.indicator(a.of("calme"), State.unread)
        assertEquals("rest", rest.state)
        assertFalse(rest.animated)
        assertEquals("", rest.headline)
    }

    @Test fun counter() {
        assertEquals("tout est calme", ActivityRule.counterText(0))
        assertEquals("1 activité en cours", ActivityRule.counterText(1))
        assertEquals("3 activités en cours", ActivityRule.counterText(3))
        assertEquals("processus non inscrit : python train.py · depuis 15 min", ActivityRule.itemText(a.items[1]))
    }
}
