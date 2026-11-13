package com.orchestrateur.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Review 2026-11-12 (#19): a "phantom" result replayed by the CLI at --resume is
// not an end of turn (same rule as isPhantomResult, scripts/fleet-status-core.mjs).
class ResultRuleTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private fun ev(line: String) = json.decodeFromString(RawEvent.serializer(), line)

    private val phantom = """{"type":"result","subtype":"success","is_error":false,"num_turns":0,"duration_api_ms":0,"duration_ms":12,"stop_reason":null,"total_cost_usd":1.5,"usage":{"input_tokens":10,"output_tokens":20}}"""
    private val real = """{"type":"result","subtype":"success","is_error":false,"num_turns":3,"duration_api_ms":4200.5,"total_cost_usd":1.5,"usage":{"input_tokens":10,"output_tokens":20}}"""

    @Test
    fun phantomNeedsBothFieldsAtZeroAndIsNeverSynthetic() {
        assertTrue(ResultRule.isPhantom(ev(phantom)))
        assertFalse(ResultRule.isPhantom(ev(real)))
        // A result without these fields stays a real one.
        assertFalse(ResultRule.isPhantom(ev("""{"type":"result","subtype":"success"}""")))
        assertFalse(ResultRule.isPhantom(ev("""{"type":"result","num_turns":0}""")))
        assertFalse(ResultRule.isPhantom(ev("""{"type":"result","num_turns":0,"duration_api_ms":1}""")))
        // Written by the orchestrator: never a phantom.
        assertFalse(ResultRule.isPhantom(ev("""{"type":"result","synthetic":true,"num_turns":0,"duration_api_ms":0}""")))
        assertFalse(ResultRule.isPhantom(ev("""{"type":"assistant","num_turns":0,"duration_api_ms":0}""")))
        assertTrue(ResultRule.isRealResult(ev(real)))
        assertFalse(ResultRule.isRealResult(ev(phantom)))
    }

    @Test
    fun phantomResultDoesNotEndARunningTurnNorCountItsCost() {
        val m = Musician("alpha")
        m.ingest(ev("""{"type":"system","subtype":"init"}"""))
        m.ingest(ev("""{"type":"assistant","message":{"content":[{"type":"text","text":"je travaille"}]}}"""))
        assertEquals(State.live, m.state)
        val ringBefore = m.ring.size

        m.ingest(ev(phantom))
        assertEquals(State.live, m.state)          // still running, never "ready"
        assertEquals(0.0, m.totalCostUsd, 0.0)     // the replayed cost is not counted
        assertEquals(0, m.unreadCount)
        assertEquals(null, m.lastTurnUsage)
        assertEquals(ringBefore, m.ring.size)      // not even a "tour terminé" line

        m.ingest(ev(real))
        assertEquals(State.unread, m.state)
        assertEquals(1.5, m.totalCostUsd, 0.0)     // counted once
        assertEquals(30L, m.totalInputTokens + m.totalOutputTokens)
    }

    @Test
    fun historyIsLoadedWithoutPhantoms() {
        val events = listOf(ev(real), ev("""{"type":"system","subtype":"init"}"""), ev(phantom))
        // Musician.loadHistory goes through this filter (it logs, so it is not called on the JVM).
        val kept = ResultRule.withoutPhantoms(events)
        assertEquals(2, kept.size)
        assertTrue(kept.none { ResultRule.isPhantom(it) })
        assertEquals(3, events.size)               // the input list is not modified
    }
}
