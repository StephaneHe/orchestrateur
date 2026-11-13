package com.orchestrateur.data

/**
 * Mirror of isPhantomResult (scripts/fleet-status-core.mjs, public/turn-core.js).
 *
 * At `--resume`, the claude CLI replays the notification of a background task
 * killed with the previous turn as an empty mini-turn, IN THE MIDDLE of the new
 * turn: a `result` with `num_turns: 0` and `duration_api_ms: 0`, carrying the
 * same cumulated cost as the previous result. It is NOT an end of turn: taking
 * it for one showed a working musician as "ready", counted the cost twice and
 * released the results the chef thread was holding before the chef's real reply.
 *
 * Both fields must be present and exactly 0, so a result without them stays a
 * real one; a synthetic result (written by the orchestrator) is never a phantom.
 */
object ResultRule {
    fun isPhantom(type: String?, synthetic: Boolean?, numTurns: Long?, durationApiMs: Double?): Boolean =
        type == "result" && synthetic != true && numTurns == 0L && durationApiMs == 0.0

    fun isPhantom(ev: RawEvent): Boolean = isPhantom(ev.type, ev.synthetic, ev.numTurns, ev.durationApiMs)

    /** A result that really ends a turn. */
    fun isRealResult(ev: RawEvent): Boolean = ev.type == "result" && !isPhantom(ev)

    /** History without the replayed mini-turns (same as the live stream, which drops them). */
    fun withoutPhantoms(events: List<RawEvent>): List<RawEvent> = events.filterNot(::isPhantom)
}
