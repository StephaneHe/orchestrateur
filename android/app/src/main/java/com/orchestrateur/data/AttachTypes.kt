package com.orchestrateur.data

/**
 * Attachment types accepted by the server (mirror of public/attach-policy.js,
 * 0.184.0): images, videos and documents (PDF, DOCX, TXT, MD, XLSX, CSV).
 * Pure: decides the canonical MIME sent as Content-Type, and the kind.
 * Documents travel like videos — by path, read by the musician with Read.
 */
object AttachTypes {
    enum class Kind { IMAGE, VIDEO, DOCUMENT }

    private const val DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    private const val XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    val ACCEPTED: Set<String> = setOf(
        "image/png", "image/jpeg", "image/webp", "image/gif",
        "video/mp4", "video/webm", "video/quicktime", "video/x-matroska",
        "application/pdf", DOCX, "text/plain", "text/markdown", XLSX, "text/csv",
    )

    private val ALIASES = mapOf(
        "image/jpg" to "image/jpeg",
        "video/matroska" to "video/x-matroska",
        "video/mkv" to "video/x-matroska",
        "application/x-matroska" to "video/x-matroska",
        "text/x-markdown" to "text/markdown",
        "application/csv" to "text/csv",
        "text/comma-separated-values" to "text/csv",
        "application/x-pdf" to "application/pdf",
    )

    private val BY_EXT = mapOf(
        "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg",
        "webp" to "image/webp", "gif" to "image/gif",
        "mp4" to "video/mp4", "webm" to "video/webm", "mov" to "video/quicktime",
        "mkv" to "video/x-matroska",
        "pdf" to "application/pdf", "docx" to DOCX,
        "txt" to "text/plain", "md" to "text/markdown", "markdown" to "text/markdown",
        "xlsx" to XLSX, "csv" to "text/csv",
    )

    private val GENERIC = setOf("", "application/octet-stream", "text/plain")

    /** MIME types offered by the system file picker. */
    val PICKER_TYPES: Array<String> = arrayOf(
        "image/*", "video/*", "application/pdf", DOCX, "text/plain", "text/markdown",
        "text/x-markdown", XLSX, "text/csv", "text/comma-separated-values",
        "application/csv", "application/vnd.ms-excel", "application/octet-stream",
    )

    fun normalize(mime: String?): String {
        val m = (mime ?: "").substringBefore(';').trim().lowercase()
        return ALIASES[m] ?: m
    }

    fun extOf(name: String?): String =
        Regex("""\.([A-Za-z0-9]+)$""").find(name ?: "")?.groupValues?.get(1)?.lowercase() ?: ""

    /** Canonical MIME of a picked file, or null when the server would refuse it. */
    fun canonical(mime: String?, name: String?): String? {
        val t = normalize(mime)
        val byExt = BY_EXT[extOf(name)]
        if (byExt != null && t in GENERIC) return byExt
        if (t in ACCEPTED) return t
        return byExt
    }

    fun kindOf(canonicalMime: String): Kind = when {
        canonicalMime.startsWith("image/") -> Kind.IMAGE
        canonicalMime.startsWith("video/") -> Kind.VIDEO
        else -> Kind.DOCUMENT
    }
}
