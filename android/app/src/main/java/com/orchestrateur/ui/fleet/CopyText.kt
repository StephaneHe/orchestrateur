package com.orchestrateur.ui.fleet

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.orchestrateur.data.IdLinks
import com.orchestrateur.ui.theme.Palette
import kotlinx.coroutines.delay

/**
 * « ⧉ copier » under a message: the whole message as [CopyText] to the clipboard.
 * The label turns to « ✓ copié » for 2.5 s — the confirmation on every Android
 * version (the system shows its own only from Android 13).
 */
@Composable
internal fun CopyButton(src: String, html: Boolean = true, modifier: Modifier = Modifier) {
    val clipboard = LocalClipboardManager.current
    var copiedAt by remember { mutableLongStateOf(0L) }
    LaunchedEffect(copiedAt) { if (copiedAt > 0) { delay(2500); copiedAt = 0 } }
    Text(
        if (copiedAt > 0) "✓ copié" else "⧉ copier",
        color = if (copiedAt > 0) Palette.Accent else Palette.Fg3,
        fontSize = 10.sp, fontFamily = FontFamily.Monospace,
        modifier = modifier
            .testTag("copy-message")
            .heightIn(min = 36.dp)
            .clickable {
                clipboard.setText(AnnotatedString(CopyText.of(src, html)))
                copiedAt = System.currentTimeMillis()
            }
            .padding(horizontal = 8.dp, vertical = 8.dp),
    )
}

/**
 * A message as readable plain text for the clipboard (app 1.5.0): the same
 * block parsing as [Markdown], without its marks. Line breaks between blocks,
 * list markers and tables are kept, `[[…]]` identifier marks are removed,
 * code blocks are copied verbatim.
 */
internal object CopyText {

    /** [html] false for user prompts, like [Markdown]. */
    fun of(src: String, html: Boolean = true): String =
        render(parseBlocks(prepareMarkdown(src, html)))

    internal fun render(blocks: List<MdBlock>): String {
        val out = StringBuilder()
        var prev: MdBlock? = null
        for (b in blocks) {
            if (prev != null) out.append(if (isListItem(prev) && prev::class == b::class) "\n" else "\n\n")
            out.append(block(b))
            prev = b
        }
        return out.toString().trimEnd()
    }

    private fun isListItem(b: MdBlock) = b is MdBlock.Bullet || b is MdBlock.Ordered

    private fun block(b: MdBlock): String = when (b) {
        is MdBlock.H1 -> inline(b.text)
        is MdBlock.H2 -> inline(b.text)
        is MdBlock.H3 -> inline(b.text)
        is MdBlock.Para -> inline(b.text)
        is MdBlock.Bullet -> "• " + inline(b.text)
        is MdBlock.Ordered -> "${b.n}. " + inline(b.text)
        is MdBlock.Quote -> "  " + inline(b.text)
        is MdBlock.Code -> b.text
        is MdBlock.Hr -> "──────────"
        is MdBlock.Table -> table(b)
    }

    /** Columns padded to their widest cell, " | " between them, a rule under the header. */
    private fun table(t: MdBlock.Table): String {
        val cols = maxOf(t.header.size, t.rows.maxOfOrNull { it.size } ?: 0).coerceAtLeast(1)
        val rows = (listOf(t.header) + t.rows).map { r -> List(cols) { c -> inline(r.getOrNull(c) ?: "") } }
        val widths = List(cols) { c -> rows.maxOf { it[c].length } }
        fun line(r: List<String>) = r.mapIndexed { c, s -> s.padEnd(widths[c]) }.joinToString(" | ").trimEnd()
        val rule = widths.joinToString("-+-") { "-".repeat(it.coerceAtLeast(1)) }
        return (listOf(line(rows.first()), rule) + rows.drop(1).map(::line)).joinToString("\n")
    }

    /** Inline Markdown → text: emphasis marks dropped, link label kept (with its URL when it differs). */
    // Marks are removed before parsing: "_" or "*" inside an identifier must not read as emphasis.
    internal fun inline(src: String): String = nodes(parseInline(IdLinks.strip(src), null))

    private fun nodes(ns: List<MdInline>): String = ns.joinToString("") { n ->
        when (n) {
            is MdInline.Text -> n.text
            is MdInline.Bold -> nodes(n.children)
            is MdInline.Italic -> nodes(n.children)
            is MdInline.Code -> n.text
            is MdInline.IdRef -> n.display
            is MdInline.Link -> {
                val label = nodes(n.children)
                if (label == n.url || !n.url.startsWith("http")) label else "$label (${n.url})"
            }
        }
    }
}
