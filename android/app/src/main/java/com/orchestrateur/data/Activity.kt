package com.orchestrateur.data

import kotlinx.serialization.json.JsonElement

/**
 * Everything that works, per musician (2026-11-26, user request « Je veux pouvoir être
 * sûr de savoir s'il y a une activité du premier coup d'oeil »). Read from
 * GET /api/activity (server scripts/live-activity.mjs); the indicator rule mirrors
 * public/activity-core.js of the dashboard, so the phone and the dashboard never disagree.
 */
data class ActivityItem(
    val kind: String,
    val project: String,
    val label: String,
    val sinceMs: Long?,
    val progress: String?,
    val etaAt: String?,
    val registered: Boolean,
)

data class MusicianActivity(
    val state: String,
    val headline: String,
    val items: List<ActivityItem>,
    val waiting: List<ActivityItem>,
    val queue: Int,
)

data class FleetActivity(
    val total: Int,
    val items: List<ActivityItem>,
    val waiting: List<ActivityItem>,
    val byProject: Map<String, MusicianActivity>,
) {
    fun of(name: String): MusicianActivity? = byProject[name]

    companion object {
        val EMPTY = FleetActivity(0, emptyList(), emptyList(), emptyMap())
    }
}

private fun item(e: JsonElement) = ActivityItem(
    kind = e.s("kind") ?: "",
    project = e.s("project") ?: "",
    label = e.s("label") ?: "",
    sinceMs = e.l("sinceMs"),
    progress = e.s("progress"),
    etaAt = e.s("etaAt"),
    // Absent = recorded: only the safety net's findings say `registered: false`.
    registered = (e.o("registered")?.str ?: "true") != "false",
)

/** The JSON of /api/activity (tolerant: an unknown field never breaks the app). */
fun parseActivity(j: JsonElement?): FleetActivity {
    if (j == null) return FleetActivity.EMPTY
    val by = j.o("byProject").entries.associate { (name, v) ->
        name to MusicianActivity(
            state = v.s("state") ?: "rest",
            headline = v.s("headline") ?: "",
            items = v.a("items").map(::item),
            waiting = v.a("waiting").map(::item),
            queue = v.i("queue") ?: 0,
        )
    }
    return FleetActivity(j.i("total") ?: 0, j.a("items").map(::item), j.a("waiting").map(::item), by)
}

suspend fun Api.fetchActivity(): FleetActivity? {
    val r = getJson("/api/activity")
    return if (r.ok) parseActivity(r.json) else null
}

data class Indicator(val state: String, val label: String, val animated: Boolean, val headline: String)

/** Same rule as public/activity-core.js (pure). */
object ActivityRule {
    private val LABELS = mapOf(
        "turn" to "● ACTIF",
        "background" to "◐ ACTIF EN FOND",
        "waiting" to "❓ TA DÉCISION",
        "rest" to "○ au repos",
    )

    fun indicator(activity: MusicianActivity?, liveState: State): Indicator {
        val a = activity
        val st = when {
            a?.state == "turn" || liveState == State.live || liveState == State.think -> "turn"
            a?.state == "background" || (a?.items?.isNotEmpty() == true) -> "background"
            a?.state == "waiting" || liveState == State.input -> "waiting"
            else -> "rest"
        }
        val head = a?.headline?.takeIf { it.isNotBlank() && it != "au repos" } ?: ""
        return Indicator(st, LABELS.getValue(st), st != "rest", head)
    }

    fun counterText(n: Int): String = when {
        n <= 0 -> "tout est calme"
        n == 1 -> "1 activité en cours"
        else -> "$n activités en cours"
    }

    fun duration(ms: Long?): String {
        val mn = (ms ?: 0L).coerceAtLeast(0L) / 60_000L
        return when {
            mn < 1 -> "< 1 min"
            mn < 60 -> "$mn min"
            else -> "${mn / 60} h ${(mn % 60).toString().padStart(2, '0')}"
        }
    }

    /** What · since when · progress (pure). */
    fun itemText(it: ActivityItem): String =
        listOfNotNull(it.label, it.sinceMs?.let { ms -> "depuis ${duration(ms)}" }, it.progress?.takeIf { p -> p.isNotBlank() })
            .joinToString(" · ")
}
