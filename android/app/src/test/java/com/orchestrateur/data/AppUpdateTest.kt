package com.orchestrateur.data

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** User request 2026-11-16: « rajoutes dans l'application Orchestrateur une vérification de mise à jour disponible ». */
class AppUpdateTest {
    private fun published(code: Int?, name: String?, pkg: String? = "com.orchestrateur.debug", published: Boolean = true) =
        parsePublishedApk(Json.parseToJsonElement(
            """{"app":"orchestrateur","published":$published,"versionName":${name?.let { "\"$it\"" }},"versionCode":$code,
               "packageName":${pkg?.let { "\"$it\"" }},"download":"/downloads/orchestrateur/apk","size":64505596}"""
        ))

    private fun status(p: PublishedApk, name: String = "1.11.0-debug", code: Int = 40) =
        updateStatus(name, code, "com.orchestrateur.debug", p)

    @Test fun newerCodeIsAnUpdate() {
        val s = status(published(41, "1.12.0-debug"))
        assertTrue(s is UpdateStatus.Available)
        s as UpdateStatus.Available
        assertEquals("1.12.0", s.version)
        assertEquals("/downloads/orchestrateur/apk", s.download)
        assertEquals("Mise à jour disponible : 1.12.0", updateLine(s))
    }

    @Test fun sameOrOlderCodeIsUpToDate() {
        assertEquals("À jour (1.11.0)", updateLine(status(published(40, "1.11.0-debug"))))
        assertTrue(status(published(38, "1.10.0-debug")) is UpdateStatus.UpToDate)
    }

    @Test fun codeDecidesOverName() {
        // A name that looks newer with a lower code: Android would refuse it.
        assertTrue(status(published(39, "9.0.0")) is UpdateStatus.UpToDate)
    }

    @Test fun nameDecidesWhenCodeUnreadable() {
        assertTrue(status(published(null, "1.12.0-debug")) is UpdateStatus.Available)
        assertTrue(status(published(null, "1.9.9-debug")) is UpdateStatus.UpToDate)
    }

    @Test fun otherVariantIsNotOffered() {
        val s = status(published(99, "2.0.0", pkg = "com.orchestrateur"))
        assertTrue(s is UpdateStatus.Unknown)
        assertTrue(updateLine(s).contains("autre variante"))
    }

    @Test fun notPublishedOrUnreachable() {
        assertTrue(status(published(null, null, published = false)) is UpdateStatus.Unknown)
        assertTrue(unknownFromHttp(404).reason.contains("0.183.0"))
        assertEquals("serveur injoignable", unknownFromHttp(-1).reason)
    }

    @Test fun versionNames() {
        assertTrue(compareVersionNames("1.10.0", "1.9.3") > 0)
        assertTrue(compareVersionNames("1.10.0-debug", "1.10.0") == 0)
        assertTrue(compareVersionNames("1.10", "1.10.1") < 0)
        assertEquals("1.10.0", displayVersion("1.10.0-debug"))
    }

    @Test fun throttleAndProgress() {
        assertTrue(shouldAutoCheck(1_000, 0))
        assertFalse(shouldAutoCheck(30_000, 1_000))
        assertTrue(shouldAutoCheck(61_000, 1_000))
        assertEquals("Téléchargement… 50 %", progressText(50, 100))
        assertEquals("Téléchargement… 2 Mo", progressText(2L * 1024 * 1024, -1))
    }
}
