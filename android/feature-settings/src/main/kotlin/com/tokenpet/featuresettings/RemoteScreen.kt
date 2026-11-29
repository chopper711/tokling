package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.outlined.MoreHoriz
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Privacy
import com.tokenpet.data.Approval
import com.tokenpet.data.ControlFeed
import com.tokenpet.notify.ToolColor
import com.tokenpet.core.hex
import com.tokenpet.uikit.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.Instant

internal object RemoteText {
    val control get() = localized(R.string.remote_screen_remote_control)
    val newChat get() = localized(R.string.remote_screen_start_a_new_chat)
    val setup get() = localized(R.string.remote_screen_set_up)
    val approval get() = localized(R.string.remote_screen_needs_approval)
    val demo get() = localized(R.string.remote_screen_this_is_a_demo_once_connected_you)
    val hidden get() = localized(R.string.remote_screen_hidden_in_privacy_mode)
    val startTitle get() = localized(R.string.remote_screen_control_ai_on_your_computer_from_your)
    val startNote get() = localized(R.string.remote_screen_approve_commands_and_file_edits_from_ai)
    val codeNote get() = localized(R.string.remote_screen_look_at_your_computer_a_tokenpet_confirmation)
    val timeout get() = localized(R.string.remote_screen_don_t_see_the_dialog_it_may)
    val revoke get() = localized(R.string.remote_screen_stop_remote_control_of_this_computer)
    val revokeNote get() = localized(R.string.remote_screen_this_phone_will_no_longer_be_able)
    val tools = mapOf("claude" to "Claude Code", "codex" to "Codex", "antigravity" to "Antigravity")
    fun name(tool: String) = tools[tool] ?: tool
}

internal fun ControlFeed.toolIds(): List<String> = RemoteText.tools.keys.filter { tool ->
    isDemo || (control.tools[tool] as? JsonObject)?.get("installed")?.jsonPrimitive?.booleanOrNull == true ||
        (control.tools.isEmpty() && tool != "antigravity")
}

internal suspend fun remoteAction(error: (String) -> Unit, action: suspend () -> Unit) {
    try {
        action()
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        error(e.message ?: localized(R.string.remote_screen_couldn_t_connect_to_your_computer_try))
    }
}

@Composable
fun RemoteScreen(remote: ControlFeed, page: String, onDone: () -> Unit) {
    var route by rememberSaveable(page) { mutableStateOf(page) }
    fun back() {
        if (route == page || page == "newchat" && route.startsWith("chat/")) onDone() else route = page
    }
    val canChat = remote.isDemo || remote.control.state == "granted" && remote.control.scope == "full"
    when {
        route == "control" || !canChat && route == "newchat" -> RemoteSettings(remote, ::back) { route = "newchat" }
        route == "newchat" -> ComposeChat(remote, ::back) { route = "chat/$it" }
        route.startsWith("chat/") -> Conversation(remote, route.removePrefix("chat/"), ::back)
        route == "chat" && remote.chats.isNotEmpty() -> Conversation(remote, remote.chats.first().key, ::back)
        else -> SheetPage(localized(R.string.chat_screen_chat), ::back) { RemoteSessions(remote) { route = it } }
    }
}

@Composable
internal fun RemoteSessions(feed: ControlFeed, open: (String) -> Unit) {
    if (feed.control.state == "unsupported" && !feed.isDemo) return
    if (feed.isDemo || feed.control.state == "granted" || feed.control.state == "off") {
        feed.approvals.forEach { key(it.id) { ApprovalCard(feed, it) } }
    }
    if (feed.isDemo || feed.control.scope == "full" && feed.control.state == "granted") {
        SheetSection(header = localized(R.string.chat_screen_chat)) {
            LabeledRow(RemoteText.newChat, "", onClick = { open("newchat") })
            feed.chats.forEach { chat ->
                RowDivider()
                LabeledRow(if (Privacy.on) RemoteText.name(chat.tool) else chat.title,
                    if (chat.running) localized(R.string.remote_screen_working) else Privacy.project(chat.project).orEmpty(),
                    onClick = { open("chat/${chat.key}") })
            }
        }
    } else {
        SheetSection(header = RemoteText.startTitle, footer = RemoteText.startNote) {
            LabeledRow(when {
                feed.control.state == "enrolling" -> localized(R.string.remote_screen_see_code_to_match)
                feed.control.scope == "approve" -> localized(R.string.remote_screen_upgrade_to_chat)
                else -> RemoteText.setup
            }, "", onClick = { open("control") })
        }
    }
}

@Composable
private fun RemoteSettings(feed: ControlFeed, back: () -> Unit, start: () -> Unit) {
    val client = feed.control
    val scope = rememberCoroutineScope()
    var revoke by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(client) { client.refreshStatus() }
    val state = if (feed.isDemo) "granted" else client.state
    val full = feed.isDemo || client.scope == "full"
    val left = ((client.cooldownUntil - rememberNow().toEpochMilli() + 999) / 1000).coerceAtLeast(0)
    fun enroll(level: String) {
        if (busy || left > 0) return
        scope.launch {
            busy = true
            try { remoteAction({ note = it }) { client.enroll(level) } } finally { busy = false }
        }
    }
    SheetPage(RemoteText.control, back) {
        when (state) {
            "unsupported" -> SheetSection(header = if (client.waitingForHelper) localized(R.string.remote_screen_can_t_reach_your_computer) else localized(R.string.remote_screen_tokenpet_on_your_computer_is_too_old),
                footer = if (client.waitingForHelper) localized(R.string.remote_screen_make_sure_your_computer_is_on_tokenpet)
                    else localized(R.string.remote_screen_this_version_can_t_do_remote_control)) {
                LabeledRow(if (client.waitingForHelper) localized(R.string.remote_screen_reconnect) else localized(R.string.remote_screen_it_s_installed_check_again), "", onClick = { scope.launch { client.refreshStatus() } })
            }
            "enrolling" -> SheetSection(header = RemoteText.codeNote, footer = RemoteText.timeout) {
                Text(client.code.orEmpty(), color = Sheet.text, fontSize = 44.sp, letterSpacing = 6.sp,
                    modifier = Modifier.align(Alignment.CenterHorizontally).padding(12.dp))
                LabeledRow(localized(R.string.chat_screen_cancel), "", onClick = { client.cancelEnroll(); note = localized(R.string.remote_screen_if_a_confirmation_dialog_is_already_showing) })
            }
            else -> {
                if (state != "granted" || !full) {
                    SheetSection(header = RemoteText.startTitle, footer = RemoteText.startNote) {
                        TextButton(enabled = !busy && left == 0L, onClick = { enroll("full") }) {
                            Text(if (left > 0) localized(R.string.remote_screen_try_again_in_s, left) else if (state == "granted") localized(R.string.remote_screen_upgrade_to_chat) else RemoteText.setup)
                        }
                        if (state != "granted") TextButton(enabled = !busy && left == 0L, onClick = { enroll("approve") }) {
                            Text(localized(R.string.remote_screen_approvals_only_no_chats_from_the_phone))
                        }
                    }
                }
                if (state == "granted") {
                    if (full) SheetSection(header = localized(R.string.remote_screen_installed_on_computer)) {
                        val available = feed.toolIds()
                        if (available.isEmpty()) Footnote(localized(R.string.chat_screen_install_and_sign_in_to_claude_code))
                        RemoteText.tools.forEach { (tool, name) ->
                            val info = client.tools[tool] as? JsonObject
                            val installed = tool in available
                            if (tool != "antigravity" || info != null || installed || available.isEmpty()) {
                                LabeledRow(name, if (installed) info?.get("version")?.jsonPrimitive?.contentOrNull
                                    ?: localized(R.string.remote_screen_installed) else localized(R.string.remote_screen_not_installed))
                                if (!installed) ToolInstallLine(tool, showName = false)
                            }
                        }
                        if (available.size < RemoteText.tools.size) {
                            ToolInstallFooter { scope.launch { client.refreshStatus() } }
                        }
                        if (available.isNotEmpty()) LabeledRow(RemoteText.newChat, "", onClick = start)
                    }
                    SheetSection {
                        LabeledRow(localized(R.string.remote_screen_status), if (feed.connected || feed.isDemo) localized(R.string.remote_screen_connected) else localized(R.string.remote_screen_connecting))
                        LabeledRow(localized(R.string.remote_screen_access), if (full) localized(R.string.remote_screen_approve_and_chat) else localized(R.string.remote_screen_approve_only))
                        if (!feed.isDemo) LabeledRow(RemoteText.revoke, "", labelColor = Sheet.red, onClick = { revoke = true })
                    }
                }
            }
        }
        Footnote(localized(R.string.guide_approval_needs_app))
        (note ?: client.lastError)?.let { Footnote(it, Sheet.orange) }
    }
    if (revoke) AlertDialog(onDismissRequest = { revoke = false }, title = { Text(localized(R.string.remote_screen_revoke_question)) },
        text = { Text(RemoteText.revokeNote) }, confirmButton = { TextButton(onClick = { revoke = false; client.revoke() }) { Text(localized(R.string.remote_screen_stop_remote_control)) } },
        dismissButton = { TextButton(onClick = { revoke = false }) { Text(localized(R.string.chat_screen_cancel)) } })
}

@Composable
internal fun ApprovalCard(feed: ControlFeed, a: Approval) {
    val scope = rememberCoroutineScope()
    var busy by remember(a.id) { mutableStateOf(false) }
    var error by remember(a.id) { mutableStateOf<String?>(null) }
    var menu by remember(a.id) { mutableStateOf(false) }
    var expanded by remember(a.id) { mutableStateOf(false) }
    val tool = a.tool.takeIf { it in RemoteText.tools } ?: a.sessionKey.substringBefore(":")
    val expires = a.expiresAt?.let { runCatching { Instant.parse(it).plusMillis(feed.clockSkewMs) }.getOrNull() }
    val now = rememberNow()
    val enabled = !busy && (feed.isDemo || feed.control.state == "granted") &&
        (a.expiresAt == null || expires?.isAfter(now) == true)
    fun decide(value: String) {
        if (!enabled || busy) return
        busy = true
        scope.launch {
            try { remoteAction({ error = it }) { feed.decide(a.id, value) } } finally { busy = false }
        }
    }
    SheetSection(header = RemoteText.approval) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
                Box(Modifier.size(9.dp).background(hex(ToolColor.hex(tool)), CircleShape))
                Text(listOfNotNull(Privacy.project(a.project), RemoteText.name(tool)).joinToString(" · "), color = Sheet.text, fontWeight = FontWeight.Bold)
                if (a.source == "hook") Icon(Icons.Outlined.Terminal, localized(R.string.remote_screen_session_started_on_the_computer), tint = Sheet.dim, modifier = Modifier.size(17.dp))
            }
            Text(a.title, color = Sheet.text)
            Text(if (Privacy.on) RemoteText.hidden else a.detail, color = Sheet.dim, maxLines = if (expanded) Int.MAX_VALUE else 6,
                modifier = Modifier.clickable { expanded = !expanded })
            expires?.let { Text(if (it.isAfter(now)) localized(R.string.remote_screen_expires_in_sec, (it.epochSecond - now.epochSecond).coerceAtLeast(0)) else localized(R.string.remote_screen_expired), color = Sheet.orange) }
            if (!a.choices.isNullOrEmpty()) Footnote(localized(R.string.remote_screen_choose_this_on_your_computer))
            else Row {
                TextButton(onClick = { decide("deny") }, enabled = enabled) { Text(localized(R.string.remote_screen_deny), color = Sheet.red) }
                TextButton(onClick = { decide("allow") }, enabled = enabled) { Text(localized(R.string.remote_screen_approve)) }
                if (a.canAllowForSession) Box {
                    IconButton(onClick = { menu = true }, enabled = enabled) { Icon(Icons.Outlined.MoreHoriz, localized(R.string.remote_screen_more), tint = Sheet.dim) }
                    DropdownMenu(menu, onDismissRequest = { menu = false }) {
                        DropdownMenuItem(text = { Text(localized(R.string.chat_screen_approve_all_in_this_session)) }, onClick = { menu = false; decide("allowSession") })
                    }
                }
            }
            if (feed.control.state == "off") Footnote(localized(R.string.remote_screen_remote_control_was_turned_off_on_your))
            error?.let { Footnote(it, Sheet.red) }
        }
    }
}

@Composable
fun HomeApproval(remote: ControlFeed) {
    if (remote.isDemo || remote.control.state in setOf("granted", "off")) {
        remote.approvals.firstOrNull()?.let { key(it.id) { ApprovalCard(remote, it) } }
    }
}
