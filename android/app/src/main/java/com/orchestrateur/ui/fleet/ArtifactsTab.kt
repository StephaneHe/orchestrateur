package com.orchestrateur.ui.fleet

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color as AColor
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import coil.compose.AsyncImage
import com.orchestrateur.data.Api
import com.orchestrateur.data.ArtifactAction
import com.orchestrateur.data.ArtifactItem
import com.orchestrateur.data.Artifacts
import com.orchestrateur.data.ArtifactsView
import com.orchestrateur.data.ProjectSite
import com.orchestrateur.data.enc
import com.orchestrateur.data.getJson
import com.orchestrateur.ui.common.EmptyLine
import com.orchestrateur.ui.common.ErrorLine
import com.orchestrateur.ui.common.LoadingLine
import com.orchestrateur.ui.common.LocalEnv
import com.orchestrateur.ui.common.PillButton
import com.orchestrateur.ui.common.TextFromUrl
import com.orchestrateur.ui.common.VideoPlayer
import com.orchestrateur.ui.common.orThrow
import com.orchestrateur.ui.common.rememberLoad
import com.orchestrateur.ui.theme.Palette
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import okhttp3.Request
import java.io.File

// ============================================================================
// « Artefacts » tab of a musician (app 1.14.0, web parity with public/salle.js,
// server 0.186.0 / 0.189.0): the project's sites first (PC address, phone
// address or « accessible seulement depuis le PC »), then links and deliverable
// files, filter by type, opened INSIDE the phone (PDF rendered by Android's
// PdfRenderer, images full screen with pinch zoom, video, sound, text), or
// handed to another app, or downloaded. Files are read by id only.
// ============================================================================

@Composable
fun ArtifactsTab(project: String) {
    val env = LocalEnv.current
    val load = rememberLoad(project, refreshMs = 30_000) {
        Artifacts.parse(env.api.getJson("/api/project/${enc(project)}/artifacts").orThrow().json)
    }
    var kind by rememberSaveable(project) { mutableStateOf<String?>(null) }
    var openedId by rememberSaveable(project) { mutableStateOf<String?>(null) }
    val view = load.value

    val opened = openedId?.let { id -> view?.items?.firstOrNull { it.id == id } }
    if (opened != null && view != null) {
        ArtifactViewer(project, opened, Artifacts.displayName(opened, view.items), view.sites) { openedId = null }
        return
    }
    when {
        view == null && load.error != null -> { ErrorLine(load.error, load.reload); return }
        view == null -> { LoadingLine("lecture des artefacts…"); return }
    }
    val v = view!!
    val shown = Artifacts.filter(v.items, kind)
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(vertical = 8.dp)) {
        item { SitesBlock(v) }
        item {
            Row(
                Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                FilterChip("Tout (${v.items.size})", kind == null) { kind = null }
                for (k in Artifacts.KINDS) {
                    val n = Artifacts.countOf(v, k)
                    if (n > 0) FilterChip("${Artifacts.kindLabel(k)} ($n)", kind == k) { kind = if (kind == k) null else k }
                }
            }
        }
        if (load.error != null) item { Text("⚠ ${load.error} (liste précédente affichée)", color = Palette.StInput, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 14.dp)) }
        if (shown.isEmpty()) item {
            EmptyLine(if (v.items.isEmpty()) "Aucun artefact pour ce musicien : ni lien, ni fichier livrable (APK, image, vidéo, son, document) cité ou créé dans ses tours."
                else "Aucun artefact de ce type.")
        }
        items(shown, key = { it.id }) { it -> ArtifactRow(project, it, Artifacts.displayName(it, v.items), v.sites) { openedId = it.id } }
        if (v.total > v.items.size) item {
            Text("${v.items.size} plus récents affichés sur ${v.total}", color = Palette.Fg3, fontSize = 11.sp, modifier = Modifier.padding(14.dp))
        }
    }
}

@Composable
private fun FilterChip(label: String, on: Boolean, onClick: () -> Unit) {
    Text(
        label, color = if (on) Palette.Fg0 else Palette.Fg2, fontSize = 12.sp, fontFamily = FontFamily.Monospace,
        modifier = Modifier.heightIn(min = 40.dp).clip(RoundedCornerShape(8.dp))
            .background(if (on) Palette.CardBg else Color.Transparent)
            .border(1.dp, if (on) Palette.Accent.copy(alpha = 0.6f) else Palette.CardBorder, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick).wrapContentHeight().padding(horizontal = 10.dp),
    )
}

@Composable
private fun Box10(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp)
            .background(Palette.CardBg, RoundedCornerShape(10.dp)).border(1.dp, Palette.CardBorder, RoundedCornerShape(10.dp))
            .padding(10.dp),
        verticalArrangement = Arrangement.spacedBy(3.dp), content = content,
    )
}

/** The project's sites (management page, local site, API): PC and phone addresses, state. */
@Composable
private fun SitesBlock(v: ArtifactsView) {
    val uri = LocalUriHandler.current
    val clipboard = LocalClipboardManager.current
    val env = LocalEnv.current
    // 0.192.0: the musician's documents, rendered and browsable, on the fleet's documents site.
    v.docSite?.let { url ->
        Box10 {
            PillButton("📚 Site des documents", color = Palette.Accent) {
                runCatching { uri.openUri(url) }.onFailure { env.toast("Aucun navigateur pour ouvrir ce lien") }
            }
            Text("pages rendues et navigables, docs, maquettes, PDF", color = Palette.Fg3, fontSize = 10.sp)
        }
    }
    if (v.sites.isEmpty() && v.sitesError == null) {
        if (v.sitesScan != null && v.sitesScan != "fait") Text("Recherche des adresses du projet : ${v.sitesScan}…", color = Palette.Fg3, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp))
        return
    }
    Text("ADRESSES DU PROJET", color = Palette.Fg3, fontSize = 9.sp, letterSpacing = 1.4.sp, fontFamily = FontFamily.Monospace, modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp))
    v.sitesError?.let { Text("⚠ $it", color = Palette.StInput, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 14.dp)) }
    for (s in v.sites) Box10 {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("🌐 ${s.name}", color = Palette.Fg0, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            Text(Artifacts.stateText(s), color = if (s.state == "up") Palette.StUnread else Palette.Fg3, fontSize = 11.sp)
        }
        Text("PC : ${s.url}", color = Palette.Fg2, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        val phone = Artifacts.sitePhone(s)
        if (phone.url != null) {
            Text("Téléphone : ${phone.url}", color = Palette.Accent, fontSize = 12.sp, fontFamily = FontFamily.Monospace)
            phone.how?.let { Text(it, color = Palette.Fg3, fontSize = 10.sp) }
        } else Text("📵 ${phone.note}", color = Palette.StInput, fontSize = 11.sp)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            if (phone.url != null) PillButton("Ouvrir sur le téléphone") {
                runCatching { uri.openUri(phone.url) }.onFailure { env.toast("Aucun navigateur pour ouvrir ce lien") }
            }
            PillButton("Copier l’adresse", color = Palette.Fg1) { clipboard.setText(AnnotatedString(phone.url ?: s.url)); env.toast("Adresse copiée") }
            for (p in s.paths) {
                val pl = Artifacts.phoneLink(p.url, v.sites)
                if (pl.url != null) PillButton(p.path, color = Palette.Fg1) { runCatching { uri.openUri(pl.url) } }
            }
        }
    }
}

@Composable
private fun ArtifactRow(project: String, it: ArtifactItem, label: String, sites: List<ProjectSite>, onOpen: () -> Unit) {
    val env = LocalEnv.current
    val uri = LocalUriHandler.current
    val clipboard = LocalClipboardManager.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val action = runCatching { Artifacts.action(it, env.api.baseUrl(), project, env.api.token(), sites) }.getOrNull()
    Box10 {
        Text("${Artifacts.kindIcon(it.kind, it.name)} $label", color = Palette.Fg0, fontSize = 13.sp, fontWeight = FontWeight.SemiBold,
            maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.clickable(enabled = action != null) {
                when (action) {
                    is ArtifactAction.Link -> runCatching { uri.openUri(action.url) }.onFailure { env.toast("Aucun navigateur pour ouvrir ce lien") }
                    is ArtifactAction.External -> scope.launch { openExternally(ctx, env.api, action, it, env.toast) }
                    null -> Unit
                    else -> onOpen()
                }
            })
        val meta = listOf(Artifacts.kindLabel(it.kind), Artifacts.sizeText(it.size), Artifacts.dateText(it.date), it.how.orEmpty())
            .filter { s -> s.isNotBlank() }.joinToString(" · ")
        Text(meta, color = Palette.Fg2, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
        if (it.kind == "link" && it.url != null) {
            val pl = Artifacts.phoneLink(it.url, sites)
            Text(it.url, color = Palette.Fg2, fontSize = 11.sp, fontFamily = FontFamily.Monospace, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (pl.url != null && pl.url != it.url) Text("Téléphone : ${pl.url}", color = Palette.Accent, fontSize = 11.sp, fontFamily = FontFamily.Monospace)
            pl.note?.let { n -> Text("📵 $n", color = Palette.StInput, fontSize = 11.sp) }
        }
        it.originPrompt?.let { p -> Text("tour : $p", color = Palette.Fg3, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis) }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            when (action) {
                null -> Unit
                is ArtifactAction.Link -> PillButton(Artifacts.openLabel(action)) { runCatching { uri.openUri(action.url) }.onFailure { env.toast("Aucun navigateur pour ouvrir ce lien") } }
                is ArtifactAction.External -> PillButton(Artifacts.openLabel(action)) { scope.launch { openExternally(ctx, env.api, action, it, env.toast) } }
                else -> PillButton(Artifacts.openLabel(action)) { onOpen() }
            }
            if (it.path != null) PillButton("Télécharger", color = Palette.Fg1) { downloadToPhone(uri, project, it, env) }
            if (it.kind == "link" && it.url != null) PillButton("Copier", color = Palette.Fg1) {
                clipboard.setText(AnnotatedString(Artifacts.phoneLink(it.url, sites).url ?: it.url)); env.toast("Lien copié")
            }
        }
    }
}

private fun downloadToPhone(uri: androidx.compose.ui.platform.UriHandler, project: String, it: ArtifactItem, env: com.orchestrateur.ui.common.AppEnv) {
    // The phone's browser saves it in Téléchargements (attachment served by the server).
    runCatching { uri.openUri(Artifacts.fileUrl(env.api.baseUrl(), project, it.id, env.api.token(), download = true)) }
        .onFailure { env.toast("Aucune app pour télécharger ce fichier") }
}

/** The viewer of one artifact, inside the app. */
@Composable
private fun ArtifactViewer(project: String, it: ArtifactItem, label: String, sites: List<ProjectSite>, onBack: () -> Unit) {
    val env = LocalEnv.current
    val uri = LocalUriHandler.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val action = runCatching { Artifacts.action(it, env.api.baseUrl(), project, env.api.token(), sites) }.getOrNull()
    var full by remember(it.id) { mutableStateOf(false) }
    val body: @Composable () -> Unit = {
        when (action) {
            is ArtifactAction.Pdf -> PdfView(action.url, it)
            is ArtifactAction.Image -> ZoomableImage(action.url, it.name)
            is ArtifactAction.Video -> Column(Modifier.padding(10.dp)) { VideoPlayer(action.url) }
            is ArtifactAction.Audio -> Column(Modifier.padding(10.dp)) { AudioPlayer(action.url) }
            is ArtifactAction.Text -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp)) { TextFromUrl(it.name, action.url, action.markdown) }
            else -> EmptyLine("Pas d’aperçu dans l’app : « Ouvrir avec une app » ou « Télécharger ».")
        }
    }
    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            PillButton("← Retour") { onBack() }
            if (action !is ArtifactAction.External && action !is ArtifactAction.Link && action != null) PillButton("⛶ Plein écran") { full = true }
            PillButton("Télécharger", color = Palette.Fg1) { downloadToPhone(uri, project, it, env) }
            PillButton("Ouvrir avec une app", color = Palette.Fg1) {
                val ext = ArtifactAction.External(Artifacts.fileUrl(env.api.baseUrl(), project, it.id, env.api.token(), download = true), Artifacts.mimeOf(it.name))
                scope.launch { openExternally(ctx, env.api, ext, it, env.toast) }
            }
        }
        Text(label, color = Palette.Fg0, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 14.dp, vertical = 2.dp))
        // The whole phone screen for the document (the musician's header stays behind).
        if (full) Dialog(onDismissRequest = { full = false }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            Column(Modifier.fillMaxSize().background(Palette.Bg0).statusBarsPadding().navigationBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    PillButton("✕ Fermer") { full = false }
                    Text(label, color = Palette.Fg0, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = 8.dp).weight(1f))
                }
                Box(Modifier.weight(1f).fillMaxWidth()) { body() }
            }
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (full) Unit else when (action) {
                is ArtifactAction.Pdf -> PdfView(action.url, it)
                is ArtifactAction.Image -> ZoomableImage(action.url, it.name)
                is ArtifactAction.Video -> Column(Modifier.padding(10.dp)) { VideoPlayer(action.url) }
                is ArtifactAction.Audio -> Column(Modifier.padding(10.dp)) { AudioPlayer(action.url) }
                is ArtifactAction.Text -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(12.dp)) { TextFromUrl(it.name, action.url, action.markdown) }
                else -> EmptyLine("Pas d’aperçu dans l’app : « Ouvrir avec une app » ou « Télécharger ».")
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Downloads into the app cache (shared with other apps through the FileProvider)
// ---------------------------------------------------------------------------

private const val CACHE_DIR = "artifacts"
private const val CACHE_KEEP = 12

/** Downloads [url] into cache/artifacts/<id>/<name>; keeps only the most recent ones (PDFs can be big). */
private suspend fun downloadToCache(ctx: Context, api: Api, url: String, item: ArtifactItem): File = withContext(Dispatchers.IO) {
    val dir = File(ctx.cacheDir, CACHE_DIR).apply { mkdirs() }
    val target = File(dir, Artifacts.cacheName(item))
    target.parentFile?.mkdirs()
    if (target.exists() && item.size != null && target.length() == item.size) return@withContext target
    val part = File(target.parentFile, target.name + ".part")
    api.http().newCall(Request.Builder().url(url).header("Cache-Control", "no-cache").build()).execute().use { r ->
        if (!r.isSuccessful) error(if (r.code == 404) "fichier introuvable (déplacé ou supprimé depuis)" else "HTTP ${r.code}")
        val body = r.body ?: error("réponse vide")
        body.byteStream().use { ins -> part.outputStream().use { out -> ins.copyTo(out, 64 * 1024) } }
    }
    target.delete()
    if (!part.renameTo(target)) error("fichier temporaire non renommé")
    dir.listFiles()?.sortedByDescending { it.lastModified() }?.drop(CACHE_KEEP)?.forEach { it.deleteRecursively() }
    target
}

/** Hands the artifact to another app of the phone (PDF reader, office app, APK installer). */
private suspend fun openExternally(ctx: Context, api: Api, a: ArtifactAction.External, item: ArtifactItem, toast: (String) -> Unit) {
    toast("Téléchargement de « ${item.name} »…")
    val file = runCatching { downloadToCache(ctx, api, a.url, item) }.getOrElse { toast("Échec : ${it.message}"); return }
    val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.updates", file)
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, a.mime)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { ctx.startActivity(Intent.createChooser(intent, item.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        .onFailure { toast("Aucune app du téléphone n’ouvre ce type de fichier : utilisez « Télécharger »") }
}

// ---------------------------------------------------------------------------
// PDF inside the app (android.graphics.pdf.PdfRenderer: no library, no network)
// ---------------------------------------------------------------------------

private sealed class PdfLoad {
    object Loading : PdfLoad()
    data class Ready(val file: File) : PdfLoad()
    data class Failed(val why: String) : PdfLoad()
}

/** One renderer per opened PDF; PdfRenderer allows one open page at a time, hence the lock. */
private class PdfDoc(file: File) {
    private val fd = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    private val renderer = PdfRenderer(fd)
    private val lock = Mutex()
    val pages: Int = renderer.pageCount

    suspend fun render(index: Int, widthPx: Int): Bitmap = lock.withLock {
        withContext(Dispatchers.IO) {
            renderer.openPage(index).use { p ->
                val w = widthPx.coerceIn(200, 3000)
                val h = (w.toFloat() * p.height / p.width).toInt().coerceAtLeast(1)
                // White page under transparent PDFs (the theme is dark).
                Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { b ->
                    b.eraseColor(AColor.WHITE)
                    p.render(b, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                }
            }
        }
    }

    fun close() { runCatching { renderer.close() }; runCatching { fd.close() } }
}

@Composable
private fun PdfView(url: String, item: ArtifactItem) {
    val env = LocalEnv.current
    val ctx = LocalContext.current
    val load by produceState<PdfLoad>(PdfLoad.Loading, url) {
        value = runCatching { PdfLoad.Ready(downloadToCache(ctx, env.api, url, item)) }
            .getOrElse { PdfLoad.Failed(it.message ?: it.javaClass.simpleName) }
    }
    when (val l = load) {
        PdfLoad.Loading -> LoadingLine("téléchargement du PDF${Artifacts.sizeText(item.size).takeIf { it.isNotEmpty() }?.let { " ($it)" } ?: ""}…")
        is PdfLoad.Failed -> ErrorLine("PDF illisible : ${l.why}")
        is PdfLoad.Ready -> PdfPages(l.file)
    }
}

@Composable
private fun PdfPages(file: File) {
    val doc = remember(file) { runCatching { PdfDoc(file) } }
    DisposableEffect(file) { onDispose { doc.getOrNull()?.close() } }
    val d = doc.getOrElse { ErrorLine("PDF illisible : ${it.message}"); return }
    var zoomPage by remember(file) { mutableStateOf<Int?>(null) }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val widthPx = with(androidx.compose.ui.platform.LocalDensity.current) { maxWidth.toPx() }.toInt()
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            item { Text("${d.pages} page(s) — touchez une page pour la zoomer", color = Palette.Fg3, fontSize = 11.sp) }
            items((0 until d.pages).toList(), key = { it }) { i ->
                val bmp by produceState<Bitmap?>(null, file, i, widthPx) { value = runCatching { d.render(i, widthPx) }.getOrNull() }
                Column {
                    val b = bmp
                    if (b == null) Box(Modifier.fillMaxWidth().aspectRatio(0.707f).background(Color.White.copy(alpha = 0.08f)), contentAlignment = Alignment.Center) {
                        Text("page ${i + 1}…", color = Palette.Fg3, fontSize = 11.sp)
                    } else Image(b.asImageBitmap(), contentDescription = "page ${i + 1}", contentScale = ContentScale.FillWidth,
                        modifier = Modifier.fillMaxWidth().clickable { zoomPage = i })
                    Text("${i + 1} / ${d.pages}", color = Palette.Fg3, fontSize = 10.sp, modifier = Modifier.align(Alignment.CenterHorizontally))
                }
            }
        }
        zoomPage?.let { i ->
            val big by produceState<Bitmap?>(null, file, i) { value = runCatching { d.render(i, (widthPx * 2.5f).toInt()) }.getOrNull() }
            ZoomDialog(onDismiss = { zoomPage = null }, caption = "page ${i + 1} / ${d.pages}") {
                big?.let { Image(it.asImageBitmap(), contentDescription = "page ${i + 1}", contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize()) }
                    ?: Text("rendu de la page…", color = Palette.Fg2, fontSize = 12.sp)
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Images: full screen, pinch to zoom, double tap
// ---------------------------------------------------------------------------

@Composable
private fun ZoomableImage(url: String, name: String) {
    var full by remember(url) { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().padding(8.dp)) {
        Text("Touchez l’image pour le plein écran (pincer pour zoomer)", color = Palette.Fg3, fontSize = 11.sp)
        AsyncImage(model = url, contentDescription = name, contentScale = ContentScale.Fit,
            modifier = Modifier.fillMaxWidth().weight(1f).clickable { full = true })
    }
    if (full) ZoomDialog(onDismiss = { full = false }, caption = name) {
        AsyncImage(model = url, contentDescription = name, contentScale = ContentScale.Fit, modifier = Modifier.fillMaxSize())
    }
}

/** Full-screen black dialog; its content zooms with two fingers, pans, and double tap toggles ×1 / ×2.5. */
@Composable
private fun ZoomDialog(onDismiss: () -> Unit, caption: String, content: @Composable () -> Unit) {
    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        var scale by remember { mutableFloatStateOf(1f) }
        var offset by remember { mutableStateOf(Offset.Zero) }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            Box(
                Modifier.fillMaxSize()
                    .pointerInput(Unit) {
                        detectTransformGestures { _, pan, zoom, _ ->
                            scale = (scale * zoom).coerceIn(1f, 8f)
                            offset = if (scale == 1f) Offset.Zero else offset + pan
                        }
                    }
                    .pointerInput(Unit) {
                        detectTapGestures(onDoubleTap = {
                            if (scale > 1f) { scale = 1f; offset = Offset.Zero } else scale = 2.5f
                        })
                    }
                    .graphicsLayer(scaleX = scale, scaleY = scale, translationX = offset.x, translationY = offset.y),
                contentAlignment = Alignment.Center,
            ) { content() }
            Row(Modifier.fillMaxWidth().statusBarsPadding().background(Color.Black.copy(alpha = 0.6f)).padding(6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                PillButton("✕ Fermer") { onDismiss() }
                Text(caption, color = Color.White, fontSize = 12.sp, modifier = Modifier.padding(start = 8.dp).weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}
