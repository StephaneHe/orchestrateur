package com.orchestrateur.ui.models

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.orchestrateur.ui.common.ConfirmDialog
import com.orchestrateur.ui.common.LocalEnv
import com.orchestrateur.ui.common.PillButton
import com.orchestrateur.ui.common.Tag
import com.orchestrateur.ui.theme.Palette
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** « Prompt de chaque model »: one button per placement of [slotId], under its menus. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SlotPromptButtons(st: ModelsState, slotId: String) {
    val r = st.routing ?: return
    Column(Modifier.fillMaxWidth().padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Body("Prompt de chaque model", Palette.Fg0, 12, FontWeight.SemiBold)
        Dim("Ajouté aux consignes de l’étape, pour ce model seulement.", Palette.Fg2, 11)
        if (inheritsStep(r, slotId)) Dim("Cette variante n’a pas de model à elle : ce sont le model et les prompts de l’étape qui s’appliquent.", Warn, 11)
        promptButtons(r, slotId).forEach { b ->
            val shape = RoundedCornerShape(8.dp)
            Column(
                Modifier.fillMaxWidth().heightIn(min = 44.dp)
                    .border(1.dp, if (b.sugg) Palette.StUnread else if (b.has) Palette.Accent.copy(alpha = 0.6f) else Palette.CardBorder, shape)
                    .background(Palette.Bg1, shape)
                    .clickable { st.edit = openEdit(r, slotId, b.pos) }
                    .semantics { contentDescription = b.description }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(b.label, color = Palette.Fg0, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    Text(b.model, color = Palette.Fg2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (b.sugg) Tag("suggestion", Palette.StUnread)
                    b.suggFor?.let { Text(it, color = Palette.StInput, fontSize = 11.sp, fontWeight = FontWeight.SemiBold) }
                }
                Text(b.state, color = if (b.has) Palette.Fg1 else Palette.Accent, fontSize = 12.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                b.changed?.let { Text(it, color = Warn, fontSize = 11.sp) }
            }
        }
    }
}

/** Full-screen editor of one placement, plus the removal confirmation. Never loses typed text silently. */
@Composable
fun SlotPromptDialogs(st: ModelsState) {
    val env = LocalEnv.current
    val scope = rememberCoroutineScope()
    st.removal?.let { rm ->
        ConfirmDialog(
            title = if (rm.second) "Retirer le second model ?" else "Retirer le model principal ?",
            text = removalText(rm.lost, rm.second),
            confirm = "Retirer et supprimer",
            onConfirm = { scope.launch { st.save(env.api, rm.slot, rm.value, rm.second) } },
            onDismiss = { st.removal = null },
        )
    }
    val e = st.edit ?: return
    val r = st.routing ?: return
    LaunchedEffect(e.slot, e.pos) { st.loadSuggestion(env.api) }
    // Android back, like ✕ and Annuler, asks before discarding (dismissOnBackPress routes here).
    val close = { st.edit = st.edit?.let(::requestClose) }
    Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false, dismissOnClickOutside = false)) {
        Surface(color = Palette.Bg2, modifier = Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().imePadding().padding(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Prompt — ${POS_LABEL[e.pos]} · ${modelText(r, e.slot, e.pos)}", color = Palette.Fg0, fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    TextButton(onClick = close, modifier = Modifier.semantics { contentDescription = "Fermer" }) { Text("✕") }
                }
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    editorWhere(r, e.slot, e.pos).forEach { (k, v) ->
                        Row { Text("$k : ", color = Palette.Fg2, fontSize = 12.sp); Text(v, color = Palette.Fg0, fontSize = 12.sp) }
                    }
                    Dim(editorExplain(e.pos), Palette.Fg1)
                    editorWarnings(r, e.slot, e.pos).forEach { Dim(it, Warn) }
                    OutlinedTextField(
                        e.text, { v -> st.edit = st.edit?.copy(text = v.take(PROMPT_MAX), askDiscard = false, error = null) },
                        label = { Text("Prompt de cet emplacement") },
                        placeholder = { Text("Ex. : Réponds en listes courtes. Vérifie d’abord les cas limites.") },
                        modifier = Modifier.fillMaxWidth().heightIn(min = 220.dp), enabled = !e.busy,
                    )
                    Dim(e.countText, if (e.dirty) Warn else Palette.Fg2, 11)
                    Dim("Vide = aucun prompt ajouté.", Palette.Fg3, 11)
                    e.sugg?.let { SuggestionSection(st, r, e, it) }
                    if (e.suggHistory.isNotEmpty()) Fold("Historique des décisions sur les suggestions (${e.suggHistory.size})", "sugg-hist:${e.slot}:${e.pos}") {
                        Column { e.suggHistory.forEach { Dim(historyLine(it), Palette.Fg1, 11) } }
                    }
                    e.error?.let { Dim(it, Palette.StError) }
                    if (e.askDiscard) {
                        Dim("Vos modifications ne sont pas enregistrées. Les abandonner ?", Warn)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            PillButton("Abandonner les modifications", color = Palette.StError) { st.edit = null }
                            PillButton("Continuer l’édition", color = Palette.Fg1) { st.edit = st.edit?.copy(askDiscard = false) }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    PillButton("Annuler", color = Palette.Fg1, enabled = !e.busy) { close() }
                    PillButton(if (e.busy) "Enregistrement…" else "Enregistrer", enabled = !e.busy) { scope.launch { st.savePrompt(env.api) } }
                }
            }
        }
    }
}

/** Suggested prompt of the open placement: why, sources, editable text, Valider / Refuser. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SuggestionSection(st: ModelsState, r: Routing, e: PromptEdit, s: SuggDetail) {
    val env = LocalEnv.current
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    val shape = RoundedCornerShape(8.dp)
    Column(
        Modifier.fillMaxWidth().padding(top = 8.dp).border(1.dp, Palette.StUnread.copy(alpha = 0.7f), shape).padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Tag("suggestion", Palette.StUnread)
            Body("Prompt suggéré", Palette.Fg0, 13, FontWeight.SemiBold)
        }
        suggForText(r, e.slot, e.pos)?.let { Dim(it, Palette.StInput, 12) }
        if (s.why.isNotEmpty()) Dim(s.why, Palette.Fg1)
        if (s.sources.isNotEmpty()) Fold("Sources (${s.sources.size})", "sugg-src:${e.slot}:${e.pos}") {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                s.sources.forEach { x ->
                    val url = x.url
                    Text("${x.id} — ${x.title}", color = if (url != null) Palette.Accent else Palette.Fg1, fontSize = 12.sp,
                        modifier = if (url != null) Modifier.heightIn(min = 32.dp).clickable { runCatching { uri.openUri(url) } } else Modifier)
                }
            }
        }
        OutlinedTextField(
            e.suggText, { v -> st.edit = st.edit?.copy(suggText = v.take(PROMPT_MAX), askReplace = false, askDiscard = false, error = null) },
            label = { Text("Texte suggéré (modifiable avant de valider)") },
            modifier = Modifier.fillMaxWidth().heightIn(min = 200.dp), enabled = !e.busy,
        )
        if (e.askReplace) {
            Dim(REPLACE_ASK, Warn)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PillButton("Remplacer mon prompt", enabled = !e.busy) { scope.launch { st.decideSuggestion(env.api, "validate", replace = true) } }
                PillButton("Garder mon prompt", color = Palette.Fg1) { st.edit = st.edit?.copy(askReplace = false) }
            }
        } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PillButton("Valider la suggestion", enabled = !e.busy) { scope.launch { st.decideSuggestion(env.api, "validate") } }
            PillButton("Refuser", color = Palette.Fg1, enabled = !e.busy) { scope.launch { st.decideSuggestion(env.api, "refuse") } }
        }
        Dim(SUGG_NOTE, Palette.Fg3, 11)
    }
}

/** « Annuler » of the last suggestion decision, offered [UNDO_MS] (then a short result line). */
@Composable
fun SuggUndoBar(st: ModelsState, modifier: Modifier = Modifier) {
    val env = LocalEnv.current
    val scope = rememberCoroutineScope()
    val u = st.undo ?: return
    LaunchedEffect(u.seq) {
        delay(if (u.done) 4_000 else UNDO_MS)
        if (st.undo?.seq == u.seq) st.undo = null
    }
    Surface(color = Palette.Bg2, shape = RoundedCornerShape(10.dp), shadowElevation = 6.dp,
        modifier = modifier.fillMaxWidth().padding(8.dp).border(1.dp, Palette.StUnread.copy(alpha = 0.7f), RoundedCornerShape(10.dp))) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(u.text, color = Palette.Fg0, fontSize = 13.sp, modifier = Modifier.weight(1f))
            if (!u.done) PillButton("Annuler") { scope.launch { st.undoSuggestion(env.api) } }
        }
    }
}
