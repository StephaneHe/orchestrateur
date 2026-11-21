package com.orchestrateur.data

import kotlinx.serialization.json.JsonElement
import java.net.URI

/**
 * The « Artefacts » tab of a musician (server 0.186.0 / 0.189.0, app 1.14.0): what the
 * musician produced for the user — links and deliverable files (APK, images, videos,
 * sounds, documents) — plus the project's own sites at the head.
 *
 * The server is the only judge of what is an artifact (scripts/artifacts.mjs: whitelist
 * of deliverable types, never source code, secrets or sensitive data) and serves a file
 * only by the id of a listed item (GET /api/project/:name/artifacts/file?id=…): the app
 * never builds a path. Everything here is pure, for the JVM tests.
 */
data class ArtifactItem(
    val id: String,
    val kind: String,          // link | apk | image | video | audio | document
    val name: String,
    val path: String? = null,
    val url: String? = null,
    val size: Long? = null,
    val date: String? = null,
    val open: String? = null,  // image | video | audio | pdf | text | download (files only)
    val how: String? = null,   // créé | cité | publié
    val originPrompt: String? = null,
    val originAt: String? = null,
)

data class SitePath(val url: String, val path: String)

data class ProjectSite(
    val id: String,
    val port: Int?,
    val name: String,
    val url: String,
    val paths: List<SitePath> = emptyList(),
    val phoneUrl: String? = null,
    val phoneHow: String? = null,
    val phoneNote: String? = null,
    val state: String = "unknown",   // up | down | unknown
)

data class ArtifactsView(
    val items: List<ArtifactItem>,
    val counts: Map<String, Int>,
    val total: Int,
    val sites: List<ProjectSite>,
    val sitesScan: String? = null,
    val sitesError: String? = null,
    /** Server 0.192.0: this musician's folder on the fleet's documents site (rendered pages). */
    val docSite: String? = null,
)

/** Where a link takes the phone: the URL to open, or why it cannot be opened from here. */
data class PhoneLink(val url: String?, val how: String?, val note: String?)

sealed class ArtifactAction {
    abstract val url: String
    data class Pdf(override val url: String) : ArtifactAction()
    data class Image(override val url: String) : ArtifactAction()
    data class Video(override val url: String) : ArtifactAction()
    data class Audio(override val url: String) : ArtifactAction()
    data class Text(override val url: String, val markdown: Boolean) : ArtifactAction()
    /** Handed to another app of the phone (APK installer, office reader…), after a download into the cache. */
    data class External(override val url: String, val mime: String) : ArtifactAction()
    data class Link(override val url: String) : ArtifactAction()
}

object Artifacts {
    /** Filter chips, in the web order (public/salle.js). */
    val KINDS: List<String> = listOf("link", "apk", "image", "video", "audio", "document")

    fun kindLabel(kind: String): String = when (kind) {
        "link" -> "Liens"
        "apk" -> "APK"
        "image" -> "Images"
        "video" -> "Vidéos"
        "audio" -> "Sons"
        "document" -> "Documents"
        else -> kind
    }

    fun kindIcon(kind: String, name: String = ""): String = when (kind) {
        "link" -> "🔗"
        "apk" -> "📦"
        "image" -> "🖼"
        "video" -> "🎬"
        "audio" -> "🔊"
        else -> if (name.endsWith(".pdf", true)) "📕" else "📄"
    }

    fun parse(j: JsonElement?): ArtifactsView {
        val items = j.a("items").mapNotNull { e ->
            val id = e.s("id") ?: return@mapNotNull null
            val kind = e.s("kind") ?: return@mapNotNull null
            ArtifactItem(
                id = id, kind = kind, name = e.s("name") ?: id,
                path = e.s("path"), url = e.s("url"), size = e.l("size"), date = e.s("date"),
                open = e.s("open"), how = e.s("how"),
                originPrompt = e.o("origin").s("prompt")?.takeIf { it.isNotBlank() },
                originAt = e.o("origin").s("at"),
            )
        }
        val counts = j.o("counts").entries.mapNotNull { (k, v) -> v.str?.toIntOrNull()?.let { k to it } }.toMap()
        val sites = j.a("sites").mapNotNull { e ->
            val url = e.s("url") ?: return@mapNotNull null
            ProjectSite(
                id = e.s("id") ?: url, port = e.i("port"), name = e.s("name") ?: url, url = url,
                paths = e.a("paths").mapNotNull { p -> p.s("url")?.let { SitePath(it, p.s("path") ?: it) } },
                phoneUrl = e.s("phoneUrl"), phoneHow = e.s("phoneHow"), phoneNote = e.s("phoneNote"),
                state = e.s("state") ?: "unknown",
            )
        }
        return ArtifactsView(items, counts, j.i("total") ?: items.size, sites, j.s("sitesScan"), j.s("sitesError"),
            j.s("docSite")?.takeIf { it.startsWith("http://") || it.startsWith("https://") })
    }

    /** Items of one kind (null = all); never reorders (the server sorts by date). */
    fun filter(items: List<ArtifactItem>, kind: String?): List<ArtifactItem> =
        if (kind == null) items else items.filter { it.kind == kind }

    /** Count per kind, from the server's counts when present, else from the list. */
    fun countOf(view: ArtifactsView, kind: String): Int =
        view.counts[kind] ?: view.items.count { it.kind == kind }

    /** GET …/artifacts/file?id= — the only way the app reads an artifact file. */
    fun fileUrl(base: String, project: String, id: String, token: String?, download: Boolean = false): String {
        val t = token?.takeIf { it.isNotBlank() }?.let { "&token=${enc(it)}" } ?: ""
        return "${base.trimEnd('/')}/api/project/${enc(project)}/artifacts/file?id=${enc(id)}${if (download) "&download=1" else ""}$t"
    }

    private val LOCAL_HOSTS = setOf("127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0")

    fun isLocalUrl(url: String): Boolean {
        val host = runCatching { URI(url).host }.getOrNull()?.lowercase() ?: return false
        return host in LOCAL_HOSTS || host.startsWith("127.")
    }

    private fun portOf(u: URI): Int = if (u.port > 0) u.port else if (u.scheme.equals("https", true)) 443 else 80

    /**
     * A URL as the phone must open it. 127.0.0.1 / localhost is the PC itself: from the
     * phone it is the phone. It becomes the site's phone address (tailscale serve https,
     * or the machine's tailnet name when the service listens on the network), same path
     * and query; with none, it is said « accessible seulement depuis le PC ».
     */
    fun phoneLink(url: String, sites: List<ProjectSite>): PhoneLink {
        if (!isLocalUrl(url)) return PhoneLink(url, null, null)
        val u = runCatching { URI(url) }.getOrNull() ?: return PhoneLink(null, null, ONLY_PC)
        val port = portOf(u)
        val site = sites.firstOrNull { it.port == port || runCatching { portOf(URI(it.url)) }.getOrNull() == port }
        val phone = site?.phoneUrl ?: return PhoneLink(null, null, site?.phoneNote?.let { "$ONLY_PC — $it" } ?: ONLY_PC)
        val tail = (u.rawPath?.takeIf { it.isNotEmpty() } ?: "/") +
            (u.rawQuery?.let { "?$it" } ?: "") + (u.rawFragment?.let { "#$it" } ?: "")
        return PhoneLink(phone.trimEnd('/') + tail, site.phoneHow, null)
    }

    /** The phone address of a site, or why there is none. */
    fun sitePhone(site: ProjectSite): PhoneLink =
        if (site.phoneUrl != null) PhoneLink(site.phoneUrl, site.phoneHow, null)
        else PhoneLink(null, null, site.phoneNote?.let { "$ONLY_PC — $it" } ?: ONLY_PC)

    const val ONLY_PC = "accessible seulement depuis le PC"

    /** What tapping an item does. Links go through [phoneLink]. */
    fun action(item: ArtifactItem, base: String, project: String, token: String?, sites: List<ProjectSite>): ArtifactAction? {
        if (item.kind == "link") return item.url?.let { phoneLink(it, sites).url }?.let { ArtifactAction.Link(it) }
        if (item.path == null) return null
        val inline = fileUrl(base, project, item.id, token)
        val download = fileUrl(base, project, item.id, token, download = true)
        return when {
            item.open == "pdf" || item.name.endsWith(".pdf", true) -> ArtifactAction.Pdf(download)
            item.open == "image" -> ArtifactAction.Image(inline)
            item.open == "video" -> ArtifactAction.Video(inline)
            item.open == "audio" -> ArtifactAction.Audio(inline)
            item.open == "text" -> ArtifactAction.Text(inline, Regex("\\.(md|markdown)$", RegexOption.IGNORE_CASE).containsMatchIn(item.name))
            else -> ArtifactAction.External(download, mimeOf(item.name))
        }
    }

    fun openLabel(a: ArtifactAction): String = when (a) {
        is ArtifactAction.Pdf -> "Lire le PDF"
        is ArtifactAction.Image -> "Voir l’image"
        is ArtifactAction.Video -> "Lire la vidéo"
        is ArtifactAction.Audio -> "Écouter"
        is ArtifactAction.Text -> "Ouvrir"
        is ArtifactAction.External -> if (a.mime == APK_MIME) "Installer" else "Ouvrir avec une app"
        is ArtifactAction.Link -> "Ouvrir le lien"
    }

    const val APK_MIME = "application/vnd.android.package-archive"

    fun mimeOf(name: String): String = when (name.substringAfterLast('.', "").lowercase()) {
        "pdf" -> "application/pdf"
        "apk" -> APK_MIME
        "aab" -> "application/octet-stream"
        "png" -> "image/png"
        "jpg", "jpeg" -> "image/jpeg"
        "gif" -> "image/gif"
        "webp" -> "image/webp"
        "mp4" -> "video/mp4"
        "webm" -> "video/webm"
        "mov" -> "video/quicktime"
        "mkv" -> "video/x-matroska"
        "mp3" -> "audio/mpeg"
        "wav" -> "audio/wav"
        "ogg", "opus" -> "audio/ogg"
        "m4a" -> "audio/mp4"
        "flac" -> "audio/flac"
        "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        "doc" -> "application/msword"
        "odt" -> "application/vnd.oasis.opendocument.text"
        "rtf" -> "application/rtf"
        "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        "xls" -> "application/vnd.ms-excel"
        "ods" -> "application/vnd.oasis.opendocument.spreadsheet"
        "csv" -> "text/csv"
        "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        "ppt" -> "application/vnd.ms-powerpoint"
        "odp" -> "application/vnd.oasis.opendocument.presentation"
        "epub" -> "application/epub+zip"
        "eml" -> "message/rfc822"
        "md", "txt", "srt", "vtt" -> "text/plain"
        else -> "application/octet-stream"
    }

    /**
     * The name shown: the file name, prefixed with its parent folder when another listed
     * file has the same name (three `interior.pdf` of three books).
     */
    fun displayName(item: ArtifactItem, all: List<ArtifactItem>): String {
        val p = item.path ?: return item.name
        if (all.none { it.id != item.id && it.path != null && it.name.equals(item.name, ignoreCase = true) }) return item.name
        val parent = p.replace('\\', '/').trimEnd('/').substringBeforeLast('/', "").substringAfterLast('/')
        return if (parent.isEmpty()) item.name else "$parent/${item.name}"
    }

    /**
     * Cache path of a downloaded artifact, relative to cache/artifacts: "<id>/<file name>".
     * The id keeps it unique, the name is what another app shows (« interior.pdf », never
     * an id); nothing of the server path, no separator, no « .. ».
     */
    fun cacheName(item: ArtifactItem): String {
        val id = item.id.filter { it.isLetterOrDigit() || it == '-' || it == '_' }.take(64).ifEmpty { "artefact" }
        val base = item.name.substringAfterLast('/').substringAfterLast('\\')
            .map { if (it.isLetterOrDigit() || it in "._- ") it else '_' }.joinToString("")
            .trim().trimStart('.').take(96)
        return "$id/${base.ifEmpty { "fichier" }}"
    }

    fun sizeText(bytes: Long?): String = when {
        bytes == null || bytes < 0 -> ""
        bytes < 1024 -> "$bytes o"
        bytes < 1024 * 1024 -> String.format(java.util.Locale.FRANCE, "%.0f Ko", bytes / 1024.0)
        bytes < 1024L * 1024 * 1024 -> String.format(java.util.Locale.FRANCE, "%.1f Mo", bytes / (1024.0 * 1024))
        else -> String.format(java.util.Locale.FRANCE, "%.2f Go", bytes / (1024.0 * 1024 * 1024))
    }

    /** "2026-11-19T21:04:12.000Z" → "19/11 22:04" (local time); "" when unreadable. */
    fun dateText(iso: String?, zone: java.time.ZoneId = java.time.ZoneId.systemDefault()): String {
        val t = runCatching { java.time.Instant.parse(iso ?: return "").atZone(zone) }.getOrNull() ?: return ""
        return String.format(java.util.Locale.FRANCE, "%02d/%02d %02d:%02d", t.dayOfMonth, t.monthValue, t.hour, t.minute)
    }

    fun stateText(site: ProjectSite): String = when (site.state) {
        "up" -> "● répond"
        "down" -> "○ ne répond pas"
        else -> "état inconnu"
    }
}
