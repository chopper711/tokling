package com.tokenpet.featuresettings

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import com.tokenpet.core.localized
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.unit.dp
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.Sheet
import kotlinx.coroutines.delay

/** 官网（GitHub Pages，仓库 chopper711/tokenpet），电脑端小助手从这里下载；和 iOS 的 Links.helperDownload 一致 */
internal const val HELPER_DOWNLOAD_URL = "https://chopper711.github.io/tokenpet/"

/** 把小助手下载链接用系统分享发出去（发到微信、邮件等，在电脑上打开），跟 iOS 的「把下载链接发到电脑」一样 */
@Composable
internal fun HelperDownloadButton() {
    val context = LocalContext.current
    val subject = localized(R.string.guide_download_subject)
    val message = localized(R.string.guide_download_message)
    val title = localized(R.string.guide_send_download_link)
    TextButton(onClick = {
        val send = android.content.Intent(android.content.Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(android.content.Intent.EXTRA_SUBJECT, subject)
            putExtra(android.content.Intent.EXTRA_TEXT, "$message\n$HELPER_DOWNLOAD_URL")
        }
        context.startActivity(android.content.Intent.createChooser(send, title))
    }) { Text(title) }
}

@Composable
internal fun HelperBlockedTips() {
    var expanded by remember { mutableStateOf(false) }
    TextButton(onClick = { expanded = !expanded }) {
        Text((if (expanded) "▾ " else "▸ ") + localized(R.string.guide_blocked))
    }
    if (expanded) {
        Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Footnote(localized(R.string.guide_mac_blocked))
            Footnote(localized(R.string.guide_windows_blocked))
        }
    }
}

@Composable
internal fun ToolInstallLine(tool: String, showName: Boolean = true) {
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (showName) Text(localized(R.string.guide_install_tool, RemoteText.name(tool)), color = Sheet.text)
        when (tool) {
            "claude" -> TerminalInstall("npm install -g @anthropic-ai/claude-code", R.string.guide_claude_login)
            "codex" -> TerminalInstall("npm install -g @openai/codex", R.string.guide_codex_login)
            "antigravity" -> Footnote(localized(R.string.guide_antigravity_install) + localized(R.string.guide_antigravity_login))
        }
    }
}

@Composable
private fun TerminalInstall(command: String, login: Int) {
    val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
    val copyLabel = localized(R.string.guide_tap_to_copy)
    var copyCount by remember(command) { mutableIntStateOf(0) }
    var copied by remember(command) { mutableStateOf(false) }
    LaunchedEffect(copyCount) {
        if (copyCount > 0) {
            delay(2500)
            copied = false
        }
    }
    Footnote(localized(R.string.guide_run_in_terminal))
    TextButton(onClick = {
        clipboard.setPrimaryClip(ClipData.newPlainText(copyLabel, command))
        copied = true
        copyCount++
    }) {
        Text(command, fontFamily = FontFamily.Monospace)
    }
    Footnote(localized(if (copied) R.string.guide_copied else R.string.guide_tap_to_copy))
    Footnote(localized(login))
}

@Composable
internal fun ToolInstallFooter(onRefresh: () -> Unit) {
    Column(Modifier.padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Footnote(localized(R.string.guide_refresh_tip))
        Footnote(localized(R.string.guide_panel_tip))
        TextButton(onClick = onRefresh) { Text(localized(R.string.guide_recheck)) }
    }
}
