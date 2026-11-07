package com.orchestrateur.ui.fleet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * App 1.5.0 — user request 2026-11-07: « il faudrait que je puisse faire des
 * copies collers depuis l'application Orchestrateur ». The « ⧉ copier » button
 * copies a message as readable text: line breaks, lists and tables kept, no
 * Markdown marks, identifiers without their [[…]].
 */
class CopyTextTest {

    // Shaped like a real chef reply drafted for someone else (project names anonymised).
    private val chefReply = """
        ## Point sur la semaine

        Bonjour, voici **le résumé** demandé pour [[projet:projetA]] :

        | Projet | État | Version |
        |---|---|---|
        | projetA | livré | [[v0.165.1]] |
        | projetB | *en cours* | — |

        - item [[t-1a2b3c]] « titre » fait
        - commit [[commit:256262e]] poussé

        1. Relire `README.md`
        2. Voir [la doc](https://example.org/doc)

        ```
        npm test
        | pas un tableau |
        ```
    """.trimIndent()

    @Test fun chefReplyBecomesReadableText() {
        val expected = """
            Point sur la semaine

            Bonjour, voici le résumé demandé pour projetA :

            Projet  | État     | Version
            --------+----------+---------
            projetA | livré    | v0.165.1
            projetB | en cours | —

            • item t-1a2b3c « titre » fait
            • commit 256262e poussé

            1. Relire README.md
            2. Voir la doc (https://example.org/doc)

            npm test
            | pas un tableau |
        """.trimIndent()
        assertEquals(expected, CopyText.of(chefReply))
    }

    @Test fun noMarkdownMarksAndNoIdentifierBrackets() {
        val out = CopyText.of(chefReply)
        for (mark in listOf("**", "##", "[[", "]]", "`", "|---", "](")) assertFalse("mark $mark left in: $out", mark in out)
    }

    @Test fun identifierWithUnderscoresIsNotReadAsEmphasis() {
        assertEquals("voir scripts/_test_a_b.mjs", CopyText.of("voir [[fichier:scripts/_test_a_b.mjs]]"))
    }

    @Test fun codeBlockIsVerbatim() {
        val src = "```\n**pas gras** et [[t-1]]\n  indenté\n```"
        assertEquals("**pas gras** et [[t-1]]\n  indenté", CopyText.of(src))
    }

    @Test fun userPromptIsNotReadAsHtml() {
        assertEquals("<b>tel quel</b>", CopyText.of("<b>tel quel</b>", html = false))
        assertEquals("gras", CopyText.of("<p><b>gras</b></p>", html = true))
    }

    @Test fun plainTextAndUrlsStay() {
        assertEquals("https://example.org/x", CopyText.of("https://example.org/x"))
        assertEquals("Un message simple.", CopyText.of("Un message simple."))
        assertTrue(CopyText.of("a\n\nb").contains("a\n\nb"))
    }
}
