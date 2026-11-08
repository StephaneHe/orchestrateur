package com.orchestrateur.ui.models

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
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
import androidx.compose.runtime.rememberCoroutineScope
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
import com.orchestrateur.ui.theme.Palette
import kotlinx.coroutines.launch

/** « Prompt de chaque model »: one button per placement of [slotId], under its menus. */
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
                    .border(1.dp, if (b.has) Palette.Accent.copy(alpha = 0.6f) else Palette.CardBorder, shape)
                    .background(Palette.Bg1, shape)
                    .clickable { st.edit = openEdit(r, slotId, b.pos) }
                    .semantics { contentDescription = b.description }
                    .padding(horizontal = 10.dp, vertical = 8.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(b.label, color = Palette.Fg0, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    Text("  ${b.model}", color = Palette.Fg2, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
