package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.compose.runtime.*
import com.tokenpet.core.AISession
import com.tokenpet.data.ControlFeed
import com.tokenpet.data.PcHistoryPage
import com.tokenpet.data.pcHistory
import com.tokenpet.uikit.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

private object HistoryLabels {
    val heading get() = localized(R.string.pc_session_remote_recent_chats)
    val setup get() = localized(R.string.pc_session_remote_set_up_remote_control_to_see_the)
    val upgrade get() = localized(R.string.pc_session_remote_upgrade_remote_control_to_chat_to_see)
    val old get() = localized(R.string.pc_session_remote_update_tokenpet_on_your_computer_to_see)
    val adopt get() = localized(R.string.pc_session_remote_continue_on_phone)
    val resume get() = localized(R.string.pc_session_remote_open_this_chat_on_phone)
}

@Composable
internal fun PcSessionRemote(s: AISession, feed: ControlFeed, open: (String) -> Unit) {
    if (s.tool !in RemoteText.tools) return
    val full = feed.isDemo || feed.control.state == "granted" && feed.control.scope == "full"
    val old = !feed.isDemo && "chatHistory" !in feed.control.capabilities
    if (!full || old) {
        SheetSection(header = HistoryLabels.heading) {
            val label = if (old) HistoryLabels.old else if (feed.control.scope == "approve") HistoryLabels.upgrade else HistoryLabels.setup
            LabeledRow(label, "", onClick = if (old) null else ({ open("control") }))
        }
        if (!full && (feed.isDemo || "chatAdopt" in feed.control.capabilities)) {
            SheetSection { LabeledRow(HistoryLabels.adopt, "", onClick = { open("control") }) }
        }
        return
    }
    val lock = remember(s.key) { Mutex() }
    val scope = rememberCoroutineScope()
    var page by remember(s.key) { mutableStateOf<PcHistoryPage?>(null) }
    var error by remember(s.key) { mutableStateOf<String?>(null) }
    var retry by remember(s.key) { mutableIntStateOf(0) }
    val running = s.state != "idle" && s.state != "gone"
    LaunchedEffect(s.key, running, retry) {
        do {
            remoteAction({ error = it }) {
                lock.withLock {
                    val next = feed.pcHistory(s.key, s.title.orEmpty())
                    page = page?.refresh(next) ?: next
                    error = null
                }
            }
            if (running) delay(4000)
        } while (running)
    }
    SheetSection(header = HistoryLabels.heading) {
        val current = page
        error?.let { LabeledRow(it, localized(R.string.chat_screen_retry), onClick = { retry++ }) }
        if (current == null && error == null) Footnote(localized(R.string.pc_session_remote_loading_the_conversation))
        if (current != null) {
            if (current.items.isEmpty()) Footnote(localized(R.string.pc_session_remote_no_messages_in_this_session_yet))
            if (current.more) LabeledRow(localized(R.string.pc_session_remote_load_earlier), "", onClick = {
                scope.launch {
                    remoteAction({ error = it }) {
                        lock.withLock {
                            val previous = page ?: return@withLock
                            val before = previous.items.firstOrNull()?.n ?: return@withLock
                            page = previous.prepend(feed.pcHistory(s.key, s.title.orEmpty(), before))
                        }
                    }
                }
            })
            current.items.forEach { item -> key(item.n) { MessageRow(item) } }
        }
    }
    if (!feed.isDemo && "chatAdopt" !in feed.control.capabilities) return
    val existing = feed.chats.any { it.key == s.key }
    SheetSection { LabeledRow(if (existing) HistoryLabels.resume else HistoryLabels.adopt, "",
        onClick = { open(if (existing) "chat/${s.key}" else "adopt") }) }
}
