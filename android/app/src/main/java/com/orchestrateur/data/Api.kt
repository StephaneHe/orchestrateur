package com.orchestrateur.data

import android.content.Context
import android.net.Uri
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import okio.source
import java.util.concurrent.TimeUnit

/**
 * Tiny HTTP helper around the orchestrator's REST endpoints. Auth: when a token
 * is set in [ServerStore], every request (REST and SSE, which share this client)
 * carries `X-Orchestrator-Token`; otherwise nothing is sent.
 */
class Api(private val store: ServerStore) {

    private val http: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            // SSE read timeout: server pings every 15s, so any silence
            // > 45s = the connection is dead. Without this guard, OkHttp
            // would keep a zombie socket alive forever (Tailscale half-
            // close, NAT timeout, battery saver suspending sockets etc.)
            // and the server side would still try to push events into it,
            // which previously crashed the server (29 avr.).
            .readTimeout(45, TimeUnit.SECONDS)
            .pingInterval(20, TimeUnit.SECONDS)  // TCP-level keep-alive
            .addInterceptor { chain ->
                val token = store.token
                val request = if (token.isNullOrBlank()) chain.request()
                    else chain.request().newBuilder().header("X-Orchestrator-Token", token).build()
                chain.proceed(request)
            }
            .build()
    }

    val json = Json { ignoreUnknownKeys = true; isLenient = true }

    fun token(): String? = store.token

    fun baseUrl(): String =
        (store.serverUrl ?: error("serveur non configuré")).trimEnd('/')

    private fun req(path: String): Request.Builder =
        Request.Builder()
            .url("${baseUrl()}$path")
            .header("Cache-Control", "no-cache")

    fun http(): OkHttpClient = http

    suspend fun fetchConfig(): ConfigResponse = withContext(Dispatchers.IO) {
        http.newCall(req("/api/config").build()).execute().use { resp ->
            if (!resp.isSuccessful) error("config ${resp.code}")
            json.decodeFromString(ConfigResponse.serializer(), resp.body!!.string())
        }
    }

    /** Version du SERVEUR (règle standing : la version doit être visible).
     *  Best-effort : null si le serveur est plus ancien ou injoignable. */
    suspend fun fetchServerVersion(): String? = withContext(Dispatchers.IO) {
        try {
            http.newCall(req("/api/version").build()).execute().use { resp ->
                if (!resp.isSuccessful) null
                else json.decodeFromString(VersionResponse.serializer(), resp.body!!.string()).version
            }
        } catch (_: Exception) { null }
    }

    /** Last N conductor chat messages (user + conductor bubbles). */
    // 120 since 0.182.4: 60 messages were ~13 h of thread, too short to filter by musician.
    // project (server >= 0.186.2): only that musician's messages, read further back.
    suspend fun fetchConductorChat(n: Int = 120, project: String? = null): List<ConductorChatEntry> = withContext(Dispatchers.IO) {
        try {
            val q = project?.takeIf { it.isNotBlank() }?.let { "&project=" + java.net.URLEncoder.encode(it, "UTF-8") }.orEmpty()
            http.newCall(req("/api/conductor-chat?n=$n$q").build()).execute().use { resp ->
                if (!resp.isSuccessful) emptyList()
                else json.decodeFromString(ListSerializer(ConductorChatEntry.serializer()), resp.body!!.string())
            }
        } catch (_: Exception) { emptyList() }
    }

    /**
     * Authoritative fleet snapshot (state, stall, PID liveness, turn/silence
     * timers, quota). Throws on failure so the caller can flag the data as
     * stale instead of silently showing values that stopped updating.
     */
    suspend fun fetchPupitre(): PupitreSnapshot = withContext(Dispatchers.IO) {
        http.newCall(req("/api/pupitre").build()).execute().use { resp ->
            if (!resp.isSuccessful) error("pupitre ${resp.code}")
            json.decodeFromString(PupitreSnapshot.serializer(), resp.body!!.string())
        }
    }

    /** Journal du chef — source des lignes de mission au rechargement : on y
     *  cherche les `tool_use Bash` dont la commande contient `dispatch.mjs <X>`.
     *  Fenêtre bornée côté serveur (500 événements / 2 Mio) ; l'UI le dit. */
    suspend fun fetchConductorEvents(conductor: String, n: Int = 500): List<RawEvent> =
        fetchProjectEvents(conductor, n)

    /** Last N raw stream-json events for a project (for hydrating the ring). */
    suspend fun fetchProjectEvents(project: String, n: Int = 120): List<RawEvent> = withContext(Dispatchers.IO) {
        try {
            http.newCall(req("/api/project/$project/events?n=$n").build()).execute().use { resp ->
                if (!resp.isSuccessful) emptyList()
                else json.decodeFromString(ListSerializer(RawEvent.serializer()), resp.body!!.string())
            }
        } catch (_: Exception) { emptyList() }
    }

    /**
     * Stream-upload a file (image or video) from a content URI.
     * Uses a streaming RequestBody so large videos don't need to be
     * fully buffered in memory before sending.
     */
    suspend fun uploadFile(context: Context, uri: Uri, mimeType: String): String = withContext(Dispatchers.IO) {
        val contentLength = try {
            context.contentResolver.openFileDescriptor(uri, "r")?.use { it.statSize } ?: -1L
        } catch (_: Exception) { -1L }

        val mediaType = mimeType.toMediaType()
        val body = object : RequestBody() {
            override fun contentType() = mediaType
            override fun contentLength() = contentLength
            override fun writeTo(sink: BufferedSink) {
                context.contentResolver.openInputStream(uri)?.use { ins ->
                    sink.writeAll(ins.source())
                }
            }
        }
        http.newCall(
            req("/api/attach/image").post(body).header("Content-Type", mimeType).build()
        ).execute().use { resp ->
            if (!resp.isSuccessful) error("upload file ${resp.code}: ${resp.body?.string()}")
            json.decodeFromString(AttachResponse.serializer(), resp.body!!.string()).path
        }
    }

    suspend fun dispatch(
        project: String,
        prompt: String,
        attachmentPaths: List<String> = emptyList(),
        videoPaths: List<String> = emptyList(),
        choice: PipelineChoice = PipelineChoice.AUTO,
    ) = withContext(Dispatchers.IO) {
        val payload = dispatchPayload(project, prompt, attachmentPaths, videoPaths, choice)
        val body = Json.encodeToString(payload).toRequestBody("application/json".toMediaType())
        http.newCall(
            req("/api/dispatch").post(body).header("Content-Type", "application/json").build()
        ).execute().use { resp ->
            if (!resp.isSuccessful) error("dispatch ${resp.code}: ${resp.body?.string()}")
        }
    }

    /** Append `tool` to the project's allowed-tools list in config.json. */
    suspend fun addTool(project: String, tool: String) = withContext(Dispatchers.IO) {
        val payload = buildJsonObject { put("tool", tool) }
        val body = Json.encodeToString(payload).toRequestBody("application/json".toMediaType())
        http.newCall(
            req("/api/project/$project/add-tool").post(body).header("Content-Type", "application/json").build()
        ).execute().use { resp ->
            if (!resp.isSuccessful) error("addTool ${resp.code}: ${resp.body?.string()}")
        }
    }

    /** Demandes d'autorisation en attente (serveur ≥ 0.45.0 ; null sinon). */
    suspend fun fetchPermissions(): PermissionsResponse? = withContext(Dispatchers.IO) {
        try {
            http.newCall(req("/api/permissions").build()).execute().use { resp ->
                if (!resp.isSuccessful) null
                else json.decodeFromString(PermissionsResponse.serializer(), resp.body!!.string())
            }
        } catch (_: Exception) { null }
    }

    /** Détails complets d'une demande (entrée entière, secrets masqués par le serveur). */
    suspend fun fetchPermissionDetails(id: String): PermissionRequest = withContext(Dispatchers.IO) {
        http.newCall(req("/api/permission/$id/details").build()).execute().use { resp ->
            val r = json.decodeFromString(PermissionDetailsResponse.serializer(), resp.body!!.string())
            r.request ?: error(r.error ?: "demande indisponible (${resp.code})")
        }
    }

    /** Décision : allow_once | allow_always (avec `rule`) | deny (avec `message` optionnel). */
    suspend fun decidePermission(id: String, decision: String, rule: String? = null, message: String? = null) = withContext(Dispatchers.IO) {
        val payload = buildJsonObject {
            put("decision", decision)
            put("by", "android")
            if (!rule.isNullOrBlank()) put("rule", rule)
            if (!message.isNullOrBlank()) put("message", message)
        }
        val body = Json.encodeToString(payload).toRequestBody("application/json".toMediaType())
        http.newCall(
            req("/api/permission/$id/decide").post(body).header("Content-Type", "application/json").build()
        ).execute().use { resp ->
            if (!resp.isSuccessful) {
                val err = runCatching { json.parseToJsonElement(resp.body!!.string()).let { (it as? kotlinx.serialization.json.JsonObject)?.get("error")?.toString()?.trim('"') } }.getOrNull()
                error(err ?: "décision refusée (${resp.code})")
            }
        }
    }

    /** Langue de discussion (serveur 0.51.0) : code courant, ou null si la route n'existe pas encore. */
    suspend fun fetchLanguage(): String? = withContext(Dispatchers.IO) {
        try {
            http.newCall(req("/api/language").build()).execute().use { resp ->
                if (!resp.isSuccessful) null
                else (json.parseToJsonElement(resp.body!!.string()) as? kotlinx.serialization.json.JsonObject)
                    ?.get("default")?.toString()?.trim('"')
            }
        } catch (_: Exception) { null }
    }

    /** Change la langue de discussion (chef et musiciens), pour tous les projets sans exception. */
    suspend fun setLanguage(lang: String) = withContext(Dispatchers.IO) {
        val payload = buildJsonObject { put("default", lang); put("by", "android") }
        val body = Json.encodeToString(payload).toRequestBody("application/json".toMediaType())
        http.newCall(
            req("/api/language").put(body).header("Content-Type", "application/json").build()
        ).execute().use { resp ->
            if (!resp.isSuccessful) error("langue refusée (${resp.code})")
        }
    }

    suspend fun markRead(project: String) = withContext(Dispatchers.IO) {
        val payload = buildJsonObject {
            put("project", project)
            put("timestamp", java.time.Instant.now().toString())
        }
        val body = Json.encodeToString(payload).toRequestBody("application/json".toMediaType())
        runCatching {
            http.newCall(
                req("/api/mark-read").post(body).header("Content-Type", "application/json").build()
            ).execute().use { /* fire-and-forget */ }
        }
    }

    /**
     * Presence heartbeat (server 0.123.0): the user is in the app and using it,
     * so the automatic answer must not take them for inactive. Fire-and-forget.
     */
    suspend fun userActivity(kind: String) = withContext(Dispatchers.IO) {
        val body = Json.encodeToString(buildJsonObject { put("kind", kind) })
            .toRequestBody("application/json".toMediaType())
        runCatching {
            http.newCall(
                req("/api/user-activity").post(body).header("Content-Type", "application/json").build()
            ).execute().use { /* fire-and-forget */ }
        }
    }

    /** URL for the aggregate SSE stream (no token — gate disabled server-side). */
    fun fleetSseUrl(): String = "${baseUrl()}/api/sse/fleet"

    /** Lightweight health-check; used to verify the server is reachable. */
    suspend fun healthz(): Boolean = withContext(Dispatchers.IO) {
        try {
            http.newCall(req("/healthz").build()).execute().use { it.isSuccessful }
        } catch (_: Exception) { false }
    }
}
