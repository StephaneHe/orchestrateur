package com.orchestrateur.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// User request 2026-11-17: « Oui rajoutes ça, au plus vite. J'en ai besoin en prod »
// (accept PDF, Word .docx, text .txt/.md, spreadsheet .xlsx/.csv as attachments).
// Same accepted types as public/attach-policy.js; documents go by path.
class AttachTypesTest {
    private val docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    private val xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

    @Test fun documentsAccepted() {
        assertEquals("application/pdf", AttachTypes.canonical("application/pdf", "devis.pdf"))
        assertEquals(docx, AttachTypes.canonical(docx, "cr.docx"))
        assertEquals(xlsx, AttachTypes.canonical(xlsx, "budget.xlsx"))
        assertEquals("text/plain", AttachTypes.canonical("text/plain", "notes.txt"))
        assertEquals("text/csv", AttachTypes.canonical("text/csv", "data.csv"))
        assertEquals("text/markdown", AttachTypes.canonical("text/markdown", "lisez.md"))
        for (m in listOf("application/pdf", docx, xlsx, "text/plain", "text/csv", "text/markdown")) {
            assertEquals(AttachTypes.Kind.DOCUMENT, AttachTypes.kindOf(m))
        }
    }

    @Test fun extensionDecidesWhenTheTypeIsVagueOrWrong() {
        assertEquals("text/markdown", AttachTypes.canonical("text/plain", "lisez.md"))
        assertEquals("text/csv", AttachTypes.canonical("application/vnd.ms-excel", "data.csv"))
        assertEquals("application/pdf", AttachTypes.canonical("application/octet-stream", "Devis.PDF"))
        assertEquals("application/pdf", AttachTypes.canonical(null, "devis.pdf"))
        assertEquals("text/csv", AttachTypes.canonical("text/comma-separated-values", "x"))
    }

    @Test fun imagesAndVideosUnchanged() {
        assertEquals("image/png", AttachTypes.canonical("image/png", "a.png"))
        assertEquals("image/jpeg", AttachTypes.canonical("image/jpg", "a.jpg"))
        assertEquals("video/x-matroska", AttachTypes.canonical("application/octet-stream", "r.mkv"))
        assertEquals(AttachTypes.Kind.IMAGE, AttachTypes.kindOf("image/png"))
        assertEquals(AttachTypes.Kind.VIDEO, AttachTypes.kindOf("video/mp4"))
    }

    @Test fun othersRefused() {
        assertNull(AttachTypes.canonical("application/zip", "a.zip"))
        assertNull(AttachTypes.canonical("application/msword", "vieux.doc"))
        assertNull(AttachTypes.canonical("image/heic", "photo.heic"))
        assertNull(AttachTypes.canonical("application/octet-stream", "x.exe"))
    }

    @Test fun pickerOffersDocuments() {
        val t = AttachTypes.PICKER_TYPES.toSet()
        assertTrue("application/pdf" in t && docx in t && xlsx in t && "text/csv" in t && "text/plain" in t)
    }
}
