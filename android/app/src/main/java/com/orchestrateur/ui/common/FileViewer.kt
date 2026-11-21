package com.orchestrateur.ui.common

import android.net.Uri
import android.widget.VideoView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import coil.compose.AsyncImage
import com.orchestrateur.data.FileAction
import com.orchestrateur.data.FileOpen
import com.orchestrateur.data.IdFile
import com.orchestrateur.data.SinglePlayer
import com.orchestrateur.data.parseJsonOrNull
import com.orchestrateur.data.s
import com.orchestrateur.ui.fleet.AudioPlayer
import com.orchestrateur.ui.fleet.Markdown
import com.orchestrateur.ui.theme.Palette
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request

/**
 * The file part of the identifier overlay (web fileBlockHtml): the path, then « Ouvrir »
 * (viewer inside the app) or the reason there is nothing to open.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FileBlock(file: IdFile, onOpen: (FileAction) -> Unit) {
    val env = LocalEnv.current
    val uri = LocalUriHandler.current
    FileOpen.note(file)?.let { Text(it, color = if (file.status == "refused") Palette.StError else Palette.Fg1, fontSize = 13.sp) }
    Text(file.path, color = Palette.Fg1, fontSize = 12.sp, fontFamily = FontFamily.Monospace,
        modifier = Modifier.background(Color.White.copy(alpha = 0.06f), RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
    val clipboard = LocalClipboardManager.current
    val action = runCatching { FileOpen.action(file, env.api.baseUrl(), env.api.token()) }.getOrNull()
    val page = runCatching { FileOpen.pageUrl(file, env.api.baseUrl()) }.getOrNull()
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        // An HTML page: rendered by the browser, links included (server 0.192.0).
        if (page != null) PillButton("Ouvrir la page") {
            runCatching { uri.openUri(page) }.onFailure { env.toast("Aucun navigateur pour ouvrir cette page") }
        }
        if (action != null) PillButton(FileOpen.openLabel(file)) {
            // Other types: Android chooses the app (the browser downloads it, a viewer opens it).
            if (action is FileAction.Download) runCatching { uri.openUri(action.url) }.onFailure { env.toast("Aucune app pour ouvrir ce fichier") }
            else onOpen(action)
        }
        PillButton("Copier", color = Palette.Fg1) { clipboard.setText(AnnotatedString(file.path)); env.toast("Chemin copié") }
    }
}

/** The viewer: text from /api/file, image, video or sound from /api/media, with « ← Retour » and « Télécharger ». */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FileViewer(file: IdFile, action: FileAction, onBack: () -> Unit) {
    val env = LocalEnv.current
    val uri = LocalUriHandler.current
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        PillButton("← Retour") { onBack() }
        PillButton("Télécharger") {
            runCatching { uri.openUri(FileOpen.fileUrl(env.api.baseUrl(), file.path, env.api.token(), download = true)) }
                .onFailure { env.toast("Aucune app pour télécharger ce fichier") }
        }
    }
    when (action) {
        is FileAction.Text -> TextView(file, action)
        is FileAction.Image -> AsyncImage(model = action.url, contentDescription = file.name, modifier = Modifier.fillMaxWidth())
        is FileAction.Video -> VideoPlayer(action.url)
        is FileAction.Audio -> AudioPlayer(action.url)
        is FileAction.Download -> Unit
    }
}

private sealed class TextLoad {
    object Loading : TextLoad()
    data class Done(val text: String) : TextLoad()
    data class Failed(val why: String) : TextLoad()
}

@Composable
private fun TextView(file: IdFile, action: FileAction.Text) = TextFromUrl(file.name, action.url, action.markdown)

/** A text file read from [url] (/api/file or an artifact route): Markdown or monospace, never HTML. */
@Composable
fun TextFromUrl(name: String, url: String, markdown: Boolean) {
    val env = LocalEnv.current
    val load by produceState<TextLoad>(TextLoad.Loading, url) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                env.api.http().newCall(Request.Builder().url(url).header("Cache-Control", "no-cache").build()).execute().use { r ->
                    val body = r.body?.string().orEmpty()
                    when {
                        !r.isSuccessful -> TextLoad.Failed(parseJsonOrNull(body).s("error") ?: "HTTP ${r.code}")
                        // Grown past the viewer's limit since the overlay opened: the server sends an attachment.
                        (r.header("Content-Disposition") ?: "").contains("attachment", true) ->
                            TextLoad.Failed("fichier devenu trop gros pour la visionneuse : téléchargez-le")
                        else -> TextLoad.Done(body)
                    }
                }
            }.getOrElse { TextLoad.Failed(it.message ?: it.javaClass.simpleName) }
        }
    }
    when (val l = load) {
        TextLoad.Loading -> Text("Lecture de « $name »…", color = Palette.Fg2, fontSize = 13.sp)
        is TextLoad.Failed -> Text("Impossible d’ouvrir ce fichier : ${l.why}.", color = Palette.StError, fontSize = 13.sp)
        // html = false, idrefs = false: a document's raw HTML stays text, like the web viewer.
        is TextLoad.Done -> if (markdown) Markdown(l.text, idrefs = false, html = false)
            else Text(l.text, color = Palette.Fg0, fontSize = 12.sp, fontFamily = FontFamily.Monospace,
                modifier = Modifier.horizontalScroll(rememberScrollState()))
    }
}

/**
 * In-app video: VideoView over GET /api/media (MediaPlayer asks for byte ranges, so a seek
 * on the slider jumps without downloading the whole file). One player at a time with the
 * audio players; leaving the overlay releases it.
 */
@Composable
fun VideoPlayer(url: String) {
    val key = remember { java.util.UUID.randomUUID().toString() }
    var view by remember(url) { mutableStateOf<VideoView?>(null) }
    var ready by remember(url) { mutableStateOf(false) }
    var failed by remember(url) { mutableStateOf(false) }
    var playing by remember(url) { mutableStateOf(false) }
    var duration by remember(url) { mutableStateOf(0) }
    var position by remember(url) { mutableStateOf(0) }
    var dragging by remember(url) { mutableStateOf(false) }
    var ratio by remember(url) { mutableStateOf(16f / 9f) }

    fun pause() {
        runCatching { view?.pause() }
        playing = false
        SinglePlayer.shared.stop(key)
    }

    DisposableEffect(url) {
        onDispose {
            SinglePlayer.shared.stop(key)
            runCatching { view?.stopPlayback() }
            view = null
        }
    }
    LaunchedEffect(playing, dragging) {
        while (playing && !dragging) {
            position = runCatching { view?.currentPosition ?: 0 }.getOrDefault(0)
            kotlinx.coroutines.delay(250)
        }
    }
    if (failed) {
        Text("Lecture impossible dans l’app : utilisez « Télécharger ».", color = Palette.StError, fontSize = 13.sp)
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        AndroidView(
            factory = { ctx ->
                VideoView(ctx).apply {
                    setOnPreparedListener { mp ->
                        duration = mp.duration
                        if (mp.videoWidth > 0 && mp.videoHeight > 0) ratio = mp.videoWidth.toFloat() / mp.videoHeight
                        ready = true
                        // First frame instead of a black box.
                        seekTo(1)
                    }
                    setOnCompletionListener { playing = false; position = 0; SinglePlayer.shared.stop(key) }
                    setOnErrorListener { _, _, _ -> failed = true; playing = false; SinglePlayer.shared.stop(key); true }
                    setVideoURI(Uri.parse(url))
                    view = this
                }
            },
            modifier = Modifier.fillMaxWidth().aspectRatio(ratio),
        )
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)) {
            Text(
                if (playing) "⏸" else "▶",
                color = if (ready) Palette.Accent else Palette.Accent.copy(alpha = 0.4f),
                fontSize = 22.sp,
                modifier = Modifier.clickable(enabled = ready) {
                    val v = view ?: return@clickable
                    if (playing) pause() else {
                        SinglePlayer.shared.play(key) { runCatching { v.pause() }; playing = false }
                        v.start()
                        playing = true
                    }
                }.padding(horizontal = 10.dp, vertical = 6.dp),
            )
            Slider(
                value = if (duration > 0) position.toFloat().coerceIn(0f, duration.toFloat()) else 0f,
                onValueChange = { dragging = true; position = it.toInt() },
                onValueChangeFinished = { runCatching { view?.seekTo(position) }; dragging = false },
                valueRange = 0f..(if (duration > 0) duration.toFloat() else 1f),
                enabled = ready,
                modifier = Modifier.weight(1f),
            )
            Text("${SinglePlayer.format(position)} / ${SinglePlayer.format(duration)}", color = Palette.Accent, fontSize = 12.sp,
                modifier = Modifier.padding(start = 6.dp))
        }
        if (!ready) Text("Chargement de la vidéo…", color = Palette.Fg2, fontSize = 12.sp)
    }
}
