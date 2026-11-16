package com.orchestrateur.ui.common

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.orchestrateur.BuildConfig
import com.orchestrateur.OrchestreApp
import com.orchestrateur.data.AppUpdater
import com.orchestrateur.data.UpdateStatus
import com.orchestrateur.data.displayVersion
import com.orchestrateur.data.updateLine
import com.orchestrateur.ui.theme.Palette
import kotlinx.coroutines.launch

@Composable
private fun updater(): AppUpdater = (LocalContext.current.applicationContext as OrchestreApp).updater

/** Journal banner (1.11.0): only when a newer APK is published. One tap = download + installer. */
@Composable
fun UpdateBanner() {
    val u = updater()
    val s = u.status as? UpdateStatus.Available ?: return
    val scope = rememberCoroutineScope()
    val line = "⬆ ${updateLine(s)}"
    Column(
        Modifier.fillMaxWidth().heightIn(min = 44.dp).background(Palette.Accent)
            .clickable(enabled = !u.busy) { scope.launch { u.install() } }
            .padding(horizontal = 14.dp, vertical = 8.dp)
            .semantics { contentDescription = "$line. Toucher pour installer." },
    ) {
        Text(line + if (u.busy) "" else " — Installer", color = Palette.Bg0, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
        u.work?.let { Text(it, color = Palette.Bg0, fontSize = 11.sp) }
    }
}

/** Réglages card: installed version, result of the last check, « Vérifier » and « Installer ». */
@Composable
fun UpdateCard() {
    val u = updater()
    val scope = rememberCoroutineScope()
    val s = u.status
    SectionTitle("Mise à jour de l’application")
    Card {
        Mono("Installée : ${displayVersion(BuildConfig.VERSION_NAME)} (${BuildConfig.VERSION_CODE})", Palette.Fg1, 13)
        Text(
            if (u.checking) "Vérification…" else updateLine(s),
            color = when (s) { is UpdateStatus.Available -> Palette.Accent; is UpdateStatus.Unknown -> Palette.Fg2; else -> Palette.Fg1 },
            fontSize = 13.sp, fontWeight = if (s is UpdateStatus.Available) FontWeight.SemiBold else FontWeight.Normal,
        )
        u.work?.let { Text(it, color = Palette.Fg2, fontSize = 12.sp) }
        if (s is UpdateStatus.Available) {
            PillButton(if (u.busy) "Téléchargement…" else "Installer ${s.version}", enabled = !u.busy) { scope.launch { u.install() } }
        }
        PillButton("Vérifier maintenant", color = Palette.Fg2, enabled = !u.checking && !u.busy) { scope.launch { u.check() } }
    }
}
