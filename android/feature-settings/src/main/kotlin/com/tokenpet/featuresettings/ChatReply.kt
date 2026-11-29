package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.data.ChatItem
import com.tokenpet.uikit.Sheet
import kotlinx.coroutines.delay

private data class ReplyBlock(val code: Boolean, val text: String, val language: String = "")

private fun blocks(text: String): List<ReplyBlock> = buildList {
    val lines = mutableListOf<String>()
    var code = false
    var language = ""
    fun flush() {
        if (lines.isNotEmpty()) add(ReplyBlock(code, lines.joinToString("\n"), language))
        lines.clear()
    }
    text.lineSequence().forEach { line ->
        val fence = line.trimStart()
        if (fence.startsWith("```")) {
            flush()
            code = !code
            language = if (code) fence.removePrefix("```").trim() else ""
        } else lines += line
    }
    flush()
}

private val inline = Regex("""\*\*([^*\n]+)\*\*|`([^`\n]+)`|\[([^\]\n]+)]\((https?://[^\s)]+)\)|\*([^*\n]+)\*""")
private val heading = Regex("""^(#{1,6})\s+(.+)""")

private fun rich(s: String) = buildAnnotatedString {
    var start = 0
    inline.findAll(s).forEach { m ->
        append(s.substring(start, m.range.first))
        when {
            m.groups[1] != null -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(m.groupValues[1]) }
            m.groups[2] != null -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, background = Sheet.group)) { append(m.groupValues[2]) }
            m.groups[3] != null -> withLink(LinkAnnotation.Url(m.groupValues[4])) {
                withStyle(SpanStyle(color = Sheet.accent, textDecoration = TextDecoration.Underline)) { append(m.groupValues[3]) }
            }
            else -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(m.groupValues[5]) }
        }
        start = m.range.last + 1
    }
    append(s.substring(start))
}

@Composable
internal fun ReplyBody(item: ChatItem) {
    var shown by remember(item.n) { mutableIntStateOf(item.text.length) }
    LaunchedEffect(item.text, item.streaming) {
        if (!item.streaming) shown = item.text.length
        else {
            shown = shown.coerceAtMost(item.text.length)
            while (shown < item.text.length) {
                shown += maxOf(1, (item.text.length - shown) / 4)
                delay(32)
            }
        }
    }
    val text = if (item.streaming) item.text.take(shown) + " ▍" else item.text
    SelectionContainer {
        Column(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
            remember(text) { blocks(text) }.forEach { block ->
                if (block.code) CodeBlock(block.text, block.language)
                else block.text.lineSequence().forEach { line ->
                    val h = heading.matchEntire(line)
                    val quote = line.startsWith("> ")
                    val display = when {
                        h != null -> h.groupValues[2]
                        quote -> "▏ " + line.drop(2)
                        line.startsWith("- ") || line.startsWith("* ") -> "• " + line.drop(2)
                        else -> line
                    }
                    Text(remember(display) { rich(display) }, color = if (quote) Sheet.dim else Sheet.text,
                        fontSize = if (h == null) 15.sp else (21 - h.groupValues[1].length.coerceAtMost(4)).sp,
                        fontWeight = if (h != null) FontWeight.Bold else FontWeight.Normal)
                }
            }
        }
    }
}

@Composable
internal fun CodeBlock(text: String, language: String, diff: Boolean = false) {
    val clipboard = LocalClipboardManager.current
    var copied by remember(text) { mutableStateOf(false) }
    LaunchedEffect(copied) { if (copied) { delay(1200); copied = false } }
    Column(Modifier.fillMaxWidth().background(Sheet.group, RoundedCornerShape(8.dp)).padding(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(language, color = Sheet.dim, modifier = Modifier.weight(1f))
            TextButton(onClick = { clipboard.setText(AnnotatedString(text)); copied = true }) { Text(if (copied) localized(R.string.chat_reply_copied) else localized(R.string.chat_reply_copy)) }
        }
        Column(Modifier.horizontalScroll(rememberScrollState())) {
            text.lineSequence().forEach { line ->
                val tint = when {
                    diff && line.startsWith("+") -> Sheet.green
                    diff && line.startsWith("-") -> Sheet.red
                    else -> Sheet.text
                }
                Text(line, color = tint, fontSize = 13.sp, fontFamily = FontFamily.Monospace)
            }
        }
    }
}
