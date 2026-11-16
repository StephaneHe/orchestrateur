package com.orchestrateur.data

import kotlinx.serialization.json.JsonElement

/**
 * Update check (1.11.0, server 0.183.0): is the APK published on the server's
 * /downloads page newer than the installed app? Pure logic, tested on the JVM
 * (AppUpdateTest). The server reads versionName / versionCode INSIDE the
 * published APK (GET /api/app-update), so what is compared is exactly what the
 * phone would install.
 */
data class PublishedApk(
    val published: Boolean,
    val versionName: String?,
    val versionCode: Int?,
    val packageName: String?,
    val download: String?,
    val size: Long?,
    val error: String?,
)

fun parsePublishedApk(json: JsonElement?): PublishedApk = PublishedApk(
    published = json.b("published"),
    versionName = json.s("versionName"),
    versionCode = json.i("versionCode"),
    packageName = json.s("packageName"),
    download = json.s("download"),
    size = json.l("size"),
    error = json.s("error"),
)

sealed class UpdateStatus {
    object Unchecked : UpdateStatus()
    data class UpToDate(val version: String) : UpdateStatus()
    data class Available(val version: String, val versionCode: Int?, val download: String, val size: Long?) : UpdateStatus()
    data class Unknown(val reason: String) : UpdateStatus()
}

/** « 1.10.0-debug » → « 1.10.0 »: the build-type suffix is not part of the version shown. */
fun displayVersion(name: String?): String = name?.substringBefore('-')?.trim().orEmpty().ifEmpty { name ?: "?" }

/** Numeric comparison of dotted versions, suffixes ignored ("1.10.0" > "1.9.3"). */
fun compareVersionNames(a: String, b: String): Int {
    val pa = displayVersion(a).split('.').map { it.toIntOrNull() ?: 0 }
    val pb = displayVersion(b).split('.').map { it.toIntOrNull() ?: 0 }
    for (i in 0 until maxOf(pa.size, pb.size)) {
        val c = (pa.getOrElse(i) { 0 }).compareTo(pb.getOrElse(i) { 0 })
        if (c != 0) return c
    }
    return 0
}

/**
 * The versionCode decides (Android refuses a lower one anyway); the versionName
 * only when the server could not read the code. Another package (release APK
 * for a debug install, or the reverse) would install a second app: not offered.
 */
fun updateStatus(installedName: String, installedCode: Int, installedPackage: String, p: PublishedApk): UpdateStatus {
    if (!p.published) return UpdateStatus.Unknown("aucune APK publiée sur le serveur")
    if (p.error != null && p.versionCode == null && p.versionName == null) return UpdateStatus.Unknown("version de l’APK publiée illisible")
    if (p.packageName != null && p.packageName != installedPackage) {
        return UpdateStatus.Unknown("l’APK publiée est une autre variante (${p.packageName})")
    }
    val newer = when {
        p.versionCode != null -> p.versionCode > installedCode
        p.versionName != null -> compareVersionNames(p.versionName, installedName) > 0
        else -> return UpdateStatus.Unknown("version de l’APK publiée inconnue")
    }
    return if (newer && p.download != null) {
        UpdateStatus.Available(displayVersion(p.versionName ?: "?"), p.versionCode, p.download, p.size)
    } else UpdateStatus.UpToDate(displayVersion(installedName))
}

/** Reason shown when the server cannot answer the check. */
fun unknownFromHttp(code: Int): UpdateStatus.Unknown = when (code) {
    404 -> UpdateStatus.Unknown("serveur sans vérification de mise à jour (antérieur à 0.183.0)")
    in Int.MIN_VALUE..0 -> UpdateStatus.Unknown("serveur injoignable")
    else -> UpdateStatus.Unknown("vérification impossible (HTTP $code)")
}

/** One line for the banner and the Réglages card. */
fun updateLine(s: UpdateStatus): String = when (s) {
    UpdateStatus.Unchecked -> "Mise à jour : vérification…"
    is UpdateStatus.UpToDate -> "À jour (${s.version})"
    is UpdateStatus.Available -> "Mise à jour disponible : ${s.version}"
    is UpdateStatus.Unknown -> "Mise à jour : ${s.reason}"
}

/** Automatic checks (start, back to the foreground) at most once a minute; a tap always checks. */
fun shouldAutoCheck(nowMs: Long, lastCheckMs: Long, minGapMs: Long = 60_000L): Boolean =
    lastCheckMs == 0L || nowMs - lastCheckMs >= minGapMs

fun progressText(read: Long, total: Long): String =
    if (total > 0) "Téléchargement… ${(read * 100 / total).coerceIn(0, 100)} %"
    else "Téléchargement… ${read / (1024 * 1024)} Mo"
