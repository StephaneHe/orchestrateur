package com.orchestrateur.ui.fleet

import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.orchestrateur.data.Indicator
import com.orchestrateur.ui.theme.Palette

/** Colour of an activity indicator (same meaning as the dashboard's .act-ind). */
fun activityColor(state: String): Color = when (state) {
    "turn" -> Color(0xFF39D353)
    "background" -> Color(0xFF3FB6FF)
    "waiting" -> Color(0xFFFFB000)
    else -> Palette.Fg3
}

/** The one indicator of a musician, readable from afar: colour + animation + short label. */
@Composable
fun ActivityBadge(ind: Indicator, modifier: Modifier = Modifier) {
    val color = activityColor(ind.state)
    val pulse = rememberInfiniteTransition(label = "activity")
    val a by pulse.animateFloat(
        initialValue = 1f, targetValue = if (ind.animated) 0.45f else 1f,
        animationSpec = infiniteRepeatable(tween(if (ind.state == "turn") 600 else 1200), RepeatMode.Reverse), label = "alpha",
    )
    val rest = ind.state == "rest"
    Text(
        ind.label,
        color = if (rest) Palette.Fg3 else Color(0xFF0B0B0B),
        fontSize = 9.sp, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, maxLines = 1,
        modifier = modifier
            .alpha(if (ind.animated) a else 0.8f)
            .background(if (rest) Color.Transparent else color, RoundedCornerShape(3.dp))
            .padding(horizontal = 5.dp, vertical = 1.dp),
    )
}
