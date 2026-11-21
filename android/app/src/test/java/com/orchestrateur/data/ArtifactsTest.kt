package com.orchestrateur.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * User request (2026-11-20): « j'essaie d'atteindre les fichiers pour vérifier les mises en
 * page, et je suis sur l'application mobile. je ne vois pas d'onglet artefact […] donc je ne
 * peux pas y accéder à partir de mon téléphone portable, de l'application. corrige ».
 * Protects the « Artefacts » tab of the app: parsing of GET /api/project/:name/artifacts,
 * files read by id only, PDF opened inside the phone, 127.0.0.1 never handed to the phone.
 */
class ArtifactsTest {
    private val sample = """
        {"project":"demo","total":5,
         "counts":{"link":1,"apk":1,"image":1,"video":0,"audio":0,"document":2},
         "items":[
           {"id":"a1","kind":"document","name":"interior-v3.pdf","path":"I:\\Dev\\demo\\output\\interiors\\interior-v3.pdf",
            "size":2411724,"date":"2026-11-19T21:04:12.000Z","open":"pdf","how":"créé",
            "origin":{"at":"2026-11-19T21:00:00.000Z","prompt":"Refais la mise en page","turnId":"t1"}},
           {"id":"a2","kind":"image","name":"cover.png","path":"I:\\Dev\\demo\\output\\cover.png","size":2048,"open":"image","how":"cité","origin":{}},
           {"id":"a3","kind":"link","name":"gestion","url":"http://127.0.0.1:8095/livres?x=1","date":"2026-11-19T20:00:00.000Z","origin":{"prompt":""}},
           {"id":"a4","kind":"apk","name":"latest.apk","path":"I:\\orchestrateur\\builds\\demo\\latest.apk","open":"download","how":"publié"},
           {"id":"a5","kind":"document","name":"notes.md","path":"I:\\Dev\\demo\\out\\notes.md","open":"text"}
         ],
         "sites":[
           {"id":"s1","port":8095,"name":"Gestion des livres","url":"http://127.0.0.1:8095/","paths":[{"url":"http://127.0.0.1:8095/livres","path":"/livres"}],
            "phoneUrl":"https://stephane.tailc33f78.ts.net:8095/","phoneHow":"tailscale serve (https, tailnet)","state":"up"},
           {"id":"s2","port":5173,"name":"Aperçu","url":"http://127.0.0.1:5173/","phoneNote":"écoute seulement sur ce PC (127.0.0.1) : à publier avec tailscale serve pour le téléphone","state":"down"}
         ],
         "sitesScan":"fait"}
    """.trimIndent()

    private val view = Artifacts.parse(parseJsonOrNull(sample))

    @Test fun parsesItemsSitesAndCounts() {
        assertEquals(5, view.items.size)
        assertEquals(5, view.total)
        val pdf = view.items[0]
        assertEquals("interior-v3.pdf", pdf.name)
        assertEquals(2411724L, pdf.size)
        assertEquals("Refais la mise en page", pdf.originPrompt)
        assertNull(view.items[2].originPrompt)          // blank prompt dropped
        assertEquals(2, Artifacts.countOf(view, "document"))
        assertEquals(2, view.sites.size)
        assertEquals(8095, view.sites[0].port)
        assertEquals("/livres", view.sites[0].paths.single().path)
    }

    /**
     * User requirement (2026-11-20): « chaque musicien peut facilement exposer ses docs. Toutes
     * les documentations, écritures, ... sauf code (équivalent des artefacts en fait) doivent
     * apparaitre ici » — the tab links to the musician's folder on the documents site.
     */
    @Test fun docSiteLinkOfTheMusician() {
        val v = Artifacts.parse(parseJsonOrNull("""{"items":[],"counts":{},"docSite":"http://100.64.1.2:7790/psy/"}"""))
        assertEquals("http://100.64.1.2:7790/psy/", v.docSite)
        assertNull(Artifacts.parse(parseJsonOrNull("""{"items":[],"counts":{},"docSite":"javascript:alert(1)"}""")).docSite)
        assertNull(Artifacts.parse(parseJsonOrNull("""{"items":[],"counts":{}}""")).docSite)
    }

    @Test fun toleratesAnOlderServerOrGarbage() {
        val empty = Artifacts.parse(parseJsonOrNull("""{"items":[{"name":"no id"}],"counts":{}}"""))
        assertTrue(empty.items.isEmpty())
        assertTrue(empty.sites.isEmpty())
        assertTrue(Artifacts.parse(null).items.isEmpty())
    }

    @Test fun filterKeepsServerOrder() {
        assertEquals(listOf("a1", "a5"), Artifacts.filter(view.items, "document").map { it.id })
        assertEquals(view.items, Artifacts.filter(view.items, null))
        assertTrue(Artifacts.KINDS.containsAll(listOf("link", "apk", "image", "video", "audio", "document")))
    }

    @Test fun fileIsReadByIdNeverByPath() {
        val u = Artifacts.fileUrl("http://100.64.0.1:7777/", "collection trad", "a1", "tok en", download = true)
        assertEquals("http://100.64.0.1:7777/api/project/collection%20trad/artifacts/file?id=a1&download=1&token=tok%20en", u)
        for (it in view.items.filter { it.path != null }) {
            val a = Artifacts.action(it, "http://h:7777", "demo", null, view.sites)!!
            assertTrue(a.url, a.url.contains("/artifacts/file?id=${it.id}"))
            assertFalse(a.url, a.url.contains("Dev") || a.url.contains("path="))
        }
    }

    @Test fun pdfOpensInsideThePhone() {
        val a = Artifacts.action(view.items[0], "http://h:7777", "demo", null, view.sites)
        assertTrue(a is ArtifactAction.Pdf)
        assertEquals("Lire le PDF", Artifacts.openLabel(a!!))
        assertTrue(Artifacts.action(view.items[1], "http://h:7777", "demo", null, view.sites) is ArtifactAction.Image)
        assertTrue((Artifacts.action(view.items[4], "http://h:7777", "demo", null, view.sites) as ArtifactAction.Text).markdown)
        val apk = Artifacts.action(view.items[3], "http://h:7777", "demo", null, view.sites) as ArtifactAction.External
        assertEquals(Artifacts.APK_MIME, apk.mime)
        assertEquals("Installer", Artifacts.openLabel(apk))
        assertEquals("application/pdf", Artifacts.mimeOf("A.PDF"))
    }

    @Test fun localhostBecomesThePhoneAddress() {
        val l = Artifacts.phoneLink("http://127.0.0.1:8095/livres?x=1", view.sites)
        assertEquals("https://stephane.tailc33f78.ts.net:8095/livres?x=1", l.url)
        assertEquals("tailscale serve (https, tailnet)", l.how)
        assertEquals("https://stephane.tailc33f78.ts.net:8095/livres?x=1",
            (Artifacts.action(view.items[2], "http://h:7777", "demo", null, view.sites) as ArtifactAction.Link).url)
        assertEquals("https://stephane.tailc33f78.ts.net:8095/livres", Artifacts.phoneLink("http://localhost:8095/livres", view.sites).url)
    }

    @Test fun localhostWithoutPhoneAddressIsSaidPcOnly() {
        val bound = Artifacts.phoneLink("http://127.0.0.1:5173/", view.sites)
        assertNull(bound.url)
        assertTrue(bound.note!!.startsWith(Artifacts.ONLY_PC))
        assertTrue(bound.note!!.contains("tailscale serve"))
        val unknown = Artifacts.phoneLink("http://127.0.0.1:9999/x", view.sites)
        assertNull(unknown.url)
        assertEquals(Artifacts.ONLY_PC, unknown.note)
        // A link with no phone address is not openable from the app.
        val it = ArtifactItem(id = "z", kind = "link", name = "x", url = "http://127.0.0.1:9999/x")
        assertNull(Artifacts.action(it, "http://h:7777", "demo", null, view.sites))
        assertNull(Artifacts.sitePhone(view.sites[1]).url)
        assertEquals("https://stephane.tailc33f78.ts.net:8095/", Artifacts.sitePhone(view.sites[0]).url)
    }

    @Test fun publicLinksAreUnchanged() {
        val l = Artifacts.phoneLink("https://example.org/a?b=c", view.sites)
        assertEquals("https://example.org/a?b=c", l.url)
        assertNull(l.note)
        assertFalse(Artifacts.isLocalUrl("http://stephane:8095/"))
        assertTrue(Artifacts.isLocalUrl("http://127.0.0.2:80/"))
    }

    @Test fun cacheNameNeverCarriesThePath() {
        // The other app shows the real name (« interior-v3.pdf »), never an id.
        assertEquals("a1/interior-v3.pdf", Artifacts.cacheName(view.items[0]))
        assertEquals("abc/f.pdf", Artifacts.cacheName(ArtifactItem(id = "../a\\b/c", kind = "document", name = "x.p/d\\f.pdf")))
        assertEquals("abc/fichier", Artifacts.cacheName(ArtifactItem(id = "abc", kind = "document", name = "..")))
        assertEquals("z/mon_rapport_.pdf", Artifacts.cacheName(ArtifactItem(id = "z", kind = "document", name = "mon:rapport?.pdf")))
    }

    @Test fun sameNameShowsItsFolder() {
        val a = ArtifactItem(id = "1", kind = "document", name = "interior.pdf", path = """I:\Dev\c\output\interiors\happy_prince\interior.pdf""")
        val b = ArtifactItem(id = "2", kind = "document", name = "interior.pdf", path = """I:\Dev\c\output\interiors\cinderella\interior.pdf""")
        assertEquals("happy_prince/interior.pdf", Artifacts.displayName(a, listOf(a, b)))
        assertEquals("cinderella/interior.pdf", Artifacts.displayName(b, listOf(a, b)))
        assertEquals("interior.pdf", Artifacts.displayName(a, listOf(a)))
        assertEquals("cover.png", Artifacts.displayName(view.items[1], view.items))
    }

    @Test fun sizeAndDateText() {
        assertEquals("", Artifacts.sizeText(null))
        assertEquals("512 o", Artifacts.sizeText(512))
        assertEquals("2,3 Mo", Artifacts.sizeText(2411724))
        assertEquals("19/11 21:04", Artifacts.dateText("2026-11-19T21:04:12.000Z", java.time.ZoneOffset.UTC))
        assertEquals("", Artifacts.dateText("nope"))
    }
}
