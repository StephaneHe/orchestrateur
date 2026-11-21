package com.orchestrateur.data

import kotlinx.serialization.json.JsonElement

/**
 * Opening a file cited in the thread (server 0.163.0, app 1.8.0). The `file` block of
 * GET /api/identify says whether the path can be opened and how; this maps it to the
 * route the app reads, the same ones as the web overlay (public/id-links.js):
 * text → GET /api/file (text/plain), image / video / audio → GET /api/media (Range for
 * seeking), anything else → GET /api/file?download=1 handed to Android.
 * The server decides everything (allowlist, refusals, category): nothing is guessed here.
 */
data class IdFile(
    val status: String,
    val path: String,
    val open: String? = null,
    val reason: String? = null,
    val size: Long? = null,
    /** Server 0.192.0: address of an HTML page of a project on the documents site (own port). */
    val view: String? = null,
) {
    val name: String get() = path.substringAfterLast('\\').substringAfterLast('/')
}

/** `file` of /api/identify, or null when the answer has none (not a path, older server). */
fun parseIdFile(j: JsonElement?): IdFile? {
    val f = j.o("file") ?: return null
    val status = f.s("status") ?: return null
    return IdFile(status = status, path = f.s("path").orEmpty(), open = f.s("open"), reason = f.s("reason"), size = f.l("size"),
        view = f.s("view")?.takeIf { it.startsWith("http://") || it.startsWith("https://") })
}

sealed class FileAction {
    abstract val url: String
    data class Text(override val url: String, val markdown: Boolean) : FileAction()
    data class Image(override val url: String) : FileAction()
    data class Video(override val url: String) : FileAction()
    data class Audio(override val url: String) : FileAction()
    data class Download(override val url: String) : FileAction()
}

object FileOpen {
    private fun tokenQuery(token: String?) = token?.takeIf { it.isNotBlank() }?.let { "&token=${enc(it)}" } ?: ""

    /** GET /api/file URL of [path]: inline text, or an attachment with [download]. */
    fun fileUrl(base: String, path: String, token: String?, download: Boolean = false): String =
        "${base.trimEnd('/')}/api/file?path=${enc(path)}${if (download) "&download=1" else ""}${tokenQuery(token)}"

    /** What tapping « Ouvrir » does; null when the file cannot be opened (refused, missing, folder). */
    fun action(file: IdFile, base: String, token: String?): FileAction? {
        if (file.status != "ok" || file.path.isBlank()) return null
        return when (file.open) {
            "text" -> FileAction.Text(fileUrl(base, file.path, token), Regex("\\.(md|markdown)$", RegexOption.IGNORE_CASE).containsMatchIn(file.path))
            "image" -> FileAction.Image(MediaLinks.url(base, file.path, token))
            "video" -> FileAction.Video(MediaLinks.url(base, file.path, token))
            "audio" -> FileAction.Audio(MediaLinks.url(base, file.path, token))
            else -> FileAction.Download(fileUrl(base, file.path, token, download = true))
        }
    }

    /**
     * The rendered page of an HTML file (server 0.192.0), opened in the phone's browser on
     * the fleet's documents site: its links and relative resources work there. Only an
     * address on the same host as the orchestrator (the one the app reached, Tailscale
     * included); no token is ever appended (the page must never see it).
     */
    fun pageUrl(file: IdFile, base: String): String? {
        val v = file.view?.takeIf { file.status == "ok" } ?: return null
        val host = { u: String -> runCatching { java.net.URI(u).host?.lowercase() }.getOrNull() }
        val h = host(v)
        return v.takeIf { (it.startsWith("http://") || it.startsWith("https://")) && h != null && h == host(base) }
    }

    /** The sentence shown above the path when there is nothing to open (web fileBlockHtml). */
    fun note(file: IdFile): String? = when (file.status) {
        "refused" -> "🔒 Fichier non autorisé : ${file.reason ?: "accès refusé"}."
        "missing" -> "⚠ Fichier introuvable : il n’existe pas à cet emplacement."
        "directory" -> "C’est un dossier : il n’y a rien à ouvrir."
        else -> null
    }

    /** Label of the open button, by what the app will do. */
    fun openLabel(file: IdFile): String = when (file.open) {
        "text" -> if (file.view != null) "Texte brut" else "Ouvrir"
        "image" -> "Voir l’image"
        "video" -> "Lire la vidéo"
        "audio" -> "Écouter"
        else -> "Ouvrir avec une app (télécharger)"
    }
}
