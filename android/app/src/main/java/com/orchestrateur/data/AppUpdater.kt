package com.orchestrateur.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.FileProvider
import com.orchestrateur.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Request
import java.io.File

/**
 * Checks the server for a newer published APK and installs it (1.11.0).
 * Same address and token as everything else ([Api]: local or Tailscale URL,
 * `X-Orchestrator-Token` when set). Android always asks the user to confirm the
 * installation; nothing is installed silently.
 *
 * Held by [com.orchestrateur.OrchestreApp]: one state for the whole app (banner
 * of the journal and Réglages card show the same check).
 */
class AppUpdater(private val ctx: Context, private val api: Api) {
    var status by mutableStateOf<UpdateStatus>(UpdateStatus.Unchecked)
        private set
    var checking by mutableStateOf(false)
        private set
    /** Download progress or install hint; null when idle. */
    var work by mutableStateOf<String?>(null)
        private set
    var busy by mutableStateOf(false)
        private set

    private var lastCheck = 0L

    /** Start / back to the foreground: throttled. */
    suspend fun autoCheck() {
        if (shouldAutoCheck(System.currentTimeMillis(), lastCheck)) check()
    }

    suspend fun check() {
        if (checking) return
        checking = true
        lastCheck = System.currentTimeMillis()
        try {
            val r = api.getJson("/api/app-update?app=orchestrateur")
            status = if (r.ok) {
                updateStatus(BuildConfig.VERSION_NAME, BuildConfig.VERSION_CODE, BuildConfig.APPLICATION_ID, parsePublishedApk(r.json))
            } else unknownFromHttp(r.code)
        } catch (e: Exception) {
            status = UpdateStatus.Unknown("serveur non configuré")
        } finally {
            checking = false
        }
    }

    /** Downloads the published APK into the app cache, then hands it to the Android installer. */
    suspend fun install() {
        val s = status as? UpdateStatus.Available ?: return
        if (busy) return
        busy = true
        try {
            if (!ctx.packageManager.canRequestPackageInstalls()) {
                work = "Autorisez « Installer des applis inconnues » pour Orchestre, puis touchez de nouveau Installer."
                ctx.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${ctx.packageName}"))
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                )
                return
            }
            val file = download(s)
            work = "Confirmez l’installation dans la fenêtre d’Android."
            val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.updates", file)
            ctx.startActivity(
                Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            )
        } catch (e: Exception) {
            work = "Échec du téléchargement : ${e.message ?: e.javaClass.simpleName}"
        } finally {
            busy = false
        }
    }

    private suspend fun download(s: UpdateStatus.Available): File = withContext(Dispatchers.IO) {
        val dir = File(ctx.cacheDir, "updates").apply { mkdirs() }
        // Only the APK being installed is kept (each is ~60 MB).
        dir.listFiles()?.forEach { it.delete() }
        val target = File(dir, "orchestrateur-${s.versionCode ?: s.version}.apk")
        val part = File(dir, target.name + ".part")
        val req = Request.Builder().url(api.baseUrl() + s.download).header("Cache-Control", "no-cache").build()
        api.http().newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) error("HTTP ${resp.code}")
            val body = resp.body ?: error("réponse vide")
            val total = body.contentLength().takeIf { it > 0 } ?: s.size ?: -1L
            var read = 0L
            var shown = -1L
            body.byteStream().use { ins ->
                part.outputStream().use { out ->
                    val buf = ByteArray(64 * 1024)
                    while (true) {
                        val n = ins.read(buf)
                        if (n < 0) break
                        out.write(buf, 0, n)
                        read += n
                        // Progress state updated per MB only (not per buffer).
                        if (read / (1024 * 1024) != shown) { shown = read / (1024 * 1024); work = progressText(read, total) }
                    }
                }
            }
            if (total > 0 && read != total) error("téléchargement incomplet ($read / $total octets)")
        }
        if (!part.renameTo(target)) error("fichier temporaire non renommé")
        target
    }
}
