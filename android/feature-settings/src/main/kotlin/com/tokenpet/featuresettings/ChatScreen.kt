package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Prefs
import com.tokenpet.core.Privacy
import com.tokenpet.data.*
import com.tokenpet.uikit.*
import kotlinx.coroutines.launch
import java.util.UUID

private object ChatCopy {
    val blank get() = localized(R.string.chat_screen_what_should_ai_on_your_computer_do)
    val hint get() = localized(R.string.chat_screen_type_a_message_below_to_get_started)
    val history get() = localized(R.string.chat_screen_recent_chats_on_your_computer)
    val same get() = localized(R.string.chat_screen_continue_in_the_same_chat)
    val fork get() = localized(R.string.chat_screen_start_a_copy)
    val computerDefault get() = localized(R.string.chat_screen_same_as_computer)
    val lock get() = localized(R.string.chat_screen_this_chat_is_open_on_your_computer_4a8006)
    val strengths get() = mapOf("none" to localized(R.string.chat_screen_no_thinking), "minimal" to localized(R.string.chat_screen_minimal), "low" to localized(R.string.chat_screen_low), "medium" to localized(R.string.chat_screen_medium), "high" to localized(R.string.chat_screen_high), "xhigh" to localized(R.string.chat_screen_very_high), "max" to localized(R.string.chat_screen_max), "ultra" to localized(R.string.chat_screen_ultra))
    fun modeLabel(mode: String) = when (mode) {
        ChatMode.EDITS -> localized(R.string.chat_screen_mode_edits)
        ChatMode.BYPASS -> localized(R.string.chat_screen_mode_bypass)
        else -> localized(R.string.chat_screen_mode_ask)
    }
}

@Composable
private fun ChatFrame(title: String, back: () -> Unit, actions: @Composable () -> Unit = {}, content: @Composable ColumnScope.() -> Unit) {
    BackHandler(onBack = back)
    Box(Modifier.fillMaxSize().background(Sheet.bg).systemBarsPadding().imePadding(), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 620.dp).fillMaxSize().padding(horizontal = 12.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(title, color = Sheet.text, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1,
                    overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                actions()
                TextButton(onClick = back) { Text(localized(R.string.chat_screen_done), color = Sheet.accent) }
            }
            content()
        }
    }
}

@Composable
private fun Chip(
    label: String,
    options: List<Pair<String, String>>,
    selected: String?,
    containerColor: Color = Sheet.group,
    textColor: Color = Sheet.text,
    optionColor: (String) -> Color = { if (it == selected) Sheet.accent else Sheet.text },
    change: (String) -> Unit,
) {
    var show by remember { mutableStateOf(false) }
    Box {
        TextButton(onClick = { show = true }, enabled = options.isNotEmpty(),
            colors = ButtonDefaults.textButtonColors(containerColor = containerColor)) { Text(label, color = textColor) }
        DropdownMenu(show, onDismissRequest = { show = false }, containerColor = Sheet.group) {
            options.forEach { (id, name) ->
                DropdownMenuItem(text = { Text(name, color = optionColor(id)) },
                    onClick = { show = false; change(id) })
            }
        }
    }
}

/** 批准模式胶囊：选“全部放行”先弹确认框，当前是全部放行时用警示色提醒。 */
@Composable
private fun ModeChip(mode: String, capabilities: Set<String>, change: (String) -> Unit) {
    var confirming by remember { mutableStateOf(false) }
    val bypass = mode == ChatMode.BYPASS
    val options = ChatMode.options(capabilities).map { it to ChatCopy.modeLabel(it) }
    Chip(
        label = ChatCopy.modeLabel(mode),
        options = options,
        selected = mode,
        containerColor = if (bypass) Sheet.orange.copy(alpha = 0.22f) else Sheet.group,
        textColor = if (bypass) Sheet.orange else Sheet.text,
        optionColor = { id ->
            when {
                id == ChatMode.BYPASS -> Sheet.orange
                id == mode -> Sheet.accent
                else -> Sheet.text
            }
        },
    ) { picked ->
        if (picked == mode) return@Chip
        if (picked == ChatMode.BYPASS) confirming = true else change(picked)
    }
    if (confirming) AlertDialog(
        onDismissRequest = { confirming = false },
        title = { Text(localized(R.string.chat_screen_bypass_confirm_title)) },
        text = { Text(localized(R.string.chat_screen_bypass_confirm_message)) },
        confirmButton = {
            TextButton(onClick = { confirming = false; change(ChatMode.BYPASS) }) {
                Text(localized(R.string.chat_screen_mode_bypass), color = Sheet.orange)
            }
        },
        dismissButton = {
            TextButton(onClick = { confirming = false }) {
                Text(localized(R.string.chat_screen_cancel))
            }
        },
    )
}

@Composable
internal fun ComposeChat(feed: ControlFeed, back: () -> Unit, initialAdoptKey: String? = null,
                         initialTool: String? = null, initialProject: String? = null, opened: (String) -> Unit) {
    val tools = feed.toolIds()
    val caps = feed.control.capabilities
    var choice by remember {
        mutableStateOf(ChatSelection.saved(initialTool ?: ChatSelection.lastTool()).let {
            it.copy(mode = ChatMode.valid(it.mode, caps))
        })
    }
    var projects by remember(choice.tool) { mutableStateOf(emptyList<ControlProject>()) }
    var models by remember(choice.tool) { mutableStateOf(emptyList<ControlModel>()) }
    var history by remember(choice.tool, choice.projectId) { mutableStateOf(emptyList<PCHistoryItem>()) }
    var draft by rememberSaveable { mutableStateOf("") }
    var reload by remember { mutableIntStateOf(0) }
    var ready by remember(choice.tool, reload) { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var selecting by remember(choice.tool, choice.projectId) { mutableStateOf<Pair<String, AdoptInfo>?>(null) }
    var adopt by rememberSaveable(choice.tool, choice.projectId) { mutableStateOf<String?>(null) }
    var fork by rememberSaveable(choice.tool, choice.projectId) { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var openedInitial by remember(initialAdoptKey) { mutableStateOf(false) }
    var conflict by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    LaunchedEffect(ready, initialAdoptKey) {
        if (!ready || initialAdoptKey == null || openedInitial) return@LaunchedEffect
        if (initialTool != null && initialTool != choice.tool) return@LaunchedEffect
        remoteAction({ error = it }) {
            if ("adoptChoice" in feed.control.capabilities && choice.tool == "claude") {
                selecting = initialAdoptKey to feed.adoptInfo(initialAdoptKey)
            } else adopt = initialAdoptKey
            openedInitial = true
        }
    }
    LaunchedEffect(tools, choice.tool, reload) {
        ready = false
        error = null
        if (tools.isEmpty()) return@LaunchedEffect
        if (choice.tool !in tools) {
            choice = ChatSelection.saved(tools.first()).let { it.copy(mode = ChatMode.valid(it.mode, caps)) }
            return@LaunchedEffect
        }
        remoteAction({ error = it }) {
            projects = feed.projects(choice.tool).filter { it.tools == null || it.manual || choice.tool in it.tools.orEmpty() }
            if (initialAdoptKey != null && !openedInitial) {
                projects.find { it.name == initialProject }?.let { choice = choice.copy(projectId = it.id) }
            }
            if ("chatPicker" in feed.control.capabilities) models = feed.models(choice.tool)
            choice = choice.resolve(projects, models, caps)
            choice.save()
            ready = true
        }
    }
    LaunchedEffect(ready, choice.tool, choice.projectId) {
        if (ready && initialAdoptKey == null && "chatAdopt" in feed.control.capabilities && choice.projectId.isNotBlank()) remoteAction({ error = it }) {
            history = feed.history(choice.tool, choice.projectId)
        }
    }
    fun select(value: ChatSelection) {
        choice = value.resolve(projects, models, caps)
        choice.save()
    }
    val requestId = remember(draft, choice, adopt, fork) { UUID.randomUUID().toString() }
    fun submit(copy: Boolean = fork) {
        if (busy || draft.isBlank()) return
        val message = draft.trim()
        val id = if (copy != fork) UUID.randomUUID().toString() else requestId
        busy = true
        error = null
        scope.launch {
            try {
                remoteAction({ error = it }) {
                    try { opened(feed.startChat(choice, message, id, adopt, copy)) }
                    catch (e: ControlException) {
                        if (e.code == "sessionOpen" && adopt != null && !copy) conflict = e.message else throw e
                    }
                }
            } finally { busy = false }
        }
    }
    var previous by remember { mutableStateOf(false) }
    ChatFrame(if (initialAdoptKey == null) localized(R.string.chat_screen_new_chat) else localized(R.string.chat_screen_continue), back, actions = {
        if (feed.chats.isNotEmpty()) Box {
            TextButton(onClick = { previous = true }) { Text(localized(R.string.chat_screen_chat_history)) }
            DropdownMenu(previous, onDismissRequest = { previous = false }, containerColor = Sheet.group) {
                feed.chats.forEach { chat -> DropdownMenuItem(text = { Text(if (Privacy.on) RemoteText.name(chat.tool) else chat.title, color = Sheet.text) },
                    onClick = { previous = false; opened(chat.key) }) }
            }
        }
    }) {
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (feed.isDemo) item { Footnote(RemoteText.demo) }
            items(feed.approvals, key = { it.id }) { ApprovalCard(feed, it) }
            if (tools.isEmpty()) {
                item { Footnote(localized(R.string.chat_screen_install_and_sign_in_to_claude_code)) }
                items(RemoteText.tools.keys.toList()) { tool -> ToolInstallLine(tool) }
                item { ToolInstallFooter { scope.launch { feed.control.refreshStatus(); reload++ } } }
            }
            if (tools.isNotEmpty() && feed.approvals.isEmpty() && initialAdoptKey == null) item {
                Column(Modifier.fillMaxWidth().padding(vertical = 20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                    Text(ChatCopy.blank, color = Sheet.text, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Footnote(ChatCopy.hint)
                }
            }
            if (history.isNotEmpty()) item { Footnote(ChatCopy.history) }
            items(history, key = { it.key }) { h ->
                val current = adopt == h.key
                LabeledRow(if (Privacy.on) localized(R.string.chat_screen_chat_on_your_computer) else h.title, if (current) localized(R.string.chat_screen_selected) else localized(R.string.chat_screen_continue),
                    onClick = if (busy) null else ({
                        busy = true
                        scope.launch {
                            try {
                                remoteAction({ error = it }) {
                                    if ("adoptChoice" in feed.control.capabilities && choice.tool == "claude") selecting = h.key to feed.adoptInfo(h.key)
                                    else { adopt = h.key; fork = false }
                                }
                            } finally { busy = false }
                        }
                    }))
            }
        }
        if (ready && projects.isEmpty() && initialAdoptKey == null) {
            Footnote(localized(R.string.chat_screen_you_haven_t_used_on_your_computer, RemoteText.name(choice.tool)))
            TextButton(onClick = { reload++ }) { Text(localized(R.string.chat_screen_reload)) }
        }
        error?.let { Footnote(it, Sheet.orange); TextButton(onClick = { reload++ }) { Text(localized(R.string.chat_screen_try_again)) } }
        val project = projects.find { it.id == choice.projectId }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            if (initialAdoptKey == null) Chip(RemoteText.name(choice.tool), tools.map { it to RemoteText.name(it) }, choice.tool) {
                choice = ChatSelection.saved(it).let { s -> s.copy(mode = ChatMode.valid(s.mode, caps)) }
            }
            if (initialAdoptKey == null) Chip(Privacy.project(project?.name) ?: localized(R.string.chat_screen_project), projects.map { it.id to Privacy.project(it.name).orEmpty() }, choice.projectId) {
                select(choice.copy(projectId = it))
            }
            if ("chatPicker" in caps) ModelChips(models, choice.model, choice.effort) { modelId, effort ->
                select(choice.copy(model = modelId, effort = effort))
            }
            if (tools.isNotEmpty() || initialAdoptKey != null) ModeChip(ChatMode.valid(choice.mode, caps), caps) { mode ->
                select(choice.copy(mode = mode))
            }
        }
        if (adopt != null) LabeledRow(if (fork) ChatCopy.fork else ChatCopy.same, localized(R.string.chat_screen_cancel), onClick = { if (initialAdoptKey == null) adopt = null else back() })
        Composer(draft, { draft = it }, localized(R.string.chat_screen_what_should_it_do), ready && !busy &&
            (adopt != null || initialAdoptKey == null && project != null), send = { submit() })
    }
    conflict?.let { reason ->
        AlertDialog(onDismissRequest = { conflict = null }, title = { Text(localized(R.string.chat_screen_this_chat_is_open_on_your_computer)) },
            text = { Column {
                Text(reason)
                TextButton(onClick = { conflict = null; submit() }) { Text(localized(R.string.chat_screen_retry)) }
                if (choice.tool != "antigravity") TextButton(onClick = { conflict = null; submit(true) }) { Text(ChatCopy.fork) }
            } }, confirmButton = { TextButton(onClick = { conflict = null }) { Text(localized(R.string.chat_screen_cancel)) } })
    }
    selecting?.let { (key, info) ->
        fun confirm(copy: Boolean) { adopt = key; fork = copy; selecting = null }
        AlertDialog(onDismissRequest = { selecting = null; if (initialAdoptKey != null) back() }, title = { Text(localized(R.string.chat_screen_how_do_you_want_to_continue)) },
            text = { Column {
                Text(localized(R.string.chat_screen_close_and_reopen_this_chat_in_on, info.clientName))
                TextButton(onClick = { confirm(false) }) { Text(ChatCopy.same) }
                if (info.tool == "claude") {
                    Text(localized(R.string.chat_screen_copy_it_and_keep_chatting_the_original))
                    TextButton(onClick = { confirm(true) }) { Text(ChatCopy.fork) }
                }
            } }, confirmButton = { TextButton(onClick = { selecting = null; if (initialAdoptKey != null) back() }) { Text(localized(R.string.chat_screen_cancel)) } })
    }
}

@Composable
private fun ModelChips(
    models: List<ControlModel>,
    modelId: String?,
    effort: String?,
    activeModel: String? = null,
    change: (String?, String?) -> Unit,
) {
    val selected = models.find { it.id == modelId }
    val effective = selected ?: models.find { it.isDefault }
    // 没指定模型时优先在“跟电脑上一样”后括号里显示小助手报的实际模型名
    val label = selected?.name
        ?: modelId
        ?: activeModel?.takeIf { it.isNotBlank() }?.let { localized(R.string.chat_screen_same_as_computer_with_model, it) }
        ?: localized(R.string.chat_screen_default_model)
    Chip(label, listOf("" to ChatCopy.computerDefault) + models.map { it.id to it.name }, modelId.orEmpty()) { id ->
        val model = models.find { it.id == id }
        change(model?.id, model?.defaultEffort?.takeIf { it in model.efforts })
    }
    if (effective != null && effective.efforts.isNotEmpty()) {
        val level = effort ?: effective.defaultEffort
        val options = effective.efforts.distinct().sortedBy { ChatCopy.strengths.keys.indexOf(it).let { n -> if (n < 0) Int.MAX_VALUE else n } }
        Chip(ChatCopy.strengths[level] ?: level ?: localized(R.string.chat_screen_default_effort), options.map { it to (ChatCopy.strengths[it] ?: it) }, level) {
            change(effective.id, it)
        }
    }
}

@Composable
private fun Composer(draft: String, change: (String) -> Unit, placeholder: String, enabled: Boolean,
                     stop: (() -> Unit)? = null, send: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        OutlinedTextField(draft, change, modifier = Modifier.weight(1f), maxLines = 5, shape = RoundedCornerShape(20.dp),
            textStyle = androidx.compose.ui.text.TextStyle(color = Sheet.text, fontSize = 15.sp),
            placeholder = { Text(placeholder, color = Sheet.dim, fontSize = 14.sp) })
        stop?.let { TextButton(onClick = it, enabled = enabled) { Text(localized(R.string.chat_screen_stop), color = Sheet.orange) } }
        if (stop == null || draft.isNotBlank()) TextButton(onClick = send, enabled = enabled && draft.isNotBlank()) { Text(localized(R.string.chat_screen_send)) }
    }
}

@Composable
internal fun Conversation(feed: ControlFeed, key: String, back: () -> Unit) {
    val chat = feed.chats.find { it.key == key }
    val messages = feed.items[key].orEmpty()
    val scope = rememberCoroutineScope()
    var draft by rememberSaveable(key) { mutableStateOf("") }
    var busy by remember(key) { mutableStateOf(false) }
    var error by remember(key) { mutableStateOf<String?>(null) }
    var retry by remember(key) { mutableIntStateOf(0) }
    var loaded by remember(key) { mutableStateOf(false) }
    val list = rememberLazyListState()
    var next by remember(key) { mutableStateOf<ChatSelection?>(null) }
    var nextMode by remember(key) { mutableStateOf<String?>(null) }
    var models by remember(key) { mutableStateOf(emptyList<ControlModel>()) }
    var delete by remember(key) { mutableStateOf(false) }
    val caps = feed.control.capabilities
    val canSwitchMode = ChatMode.BYPASS in ChatMode.options(caps)
    val enabled = feed.isDemo || feed.control.state == "granted" && feed.control.scope == "full"
    LaunchedEffect(enabled, chat?.tool) {
        val tool = chat?.tool
        if (enabled && tool != null && "chatPicker" in feed.control.capabilities) remoteAction({ error = it }) { models = feed.models(tool) }
    }
    val receipts = feed.receipts[key].orEmpty()
    val pending = feed.approvals.filter { it.sessionKey == key }
    val receiptSlots = remember(messages, receipts, pending) {
        fun time(at: String) = com.tokenpet.core.parseIsoDate(at) ?: java.time.Instant.MIN
        (receipts.map { it.approval to it } + pending.map { it to null })
            .sortedBy { time(it.first.createdAt) }
            .groupBy { (approval, _) -> messages.indexOfLast { time(it.at) <= time(approval.createdAt) } }
    }
    val requestId = remember(key, draft, next, nextMode) { UUID.randomUUID().toString() }
    DisposableEffect(feed, key) { onDispose { feed.closeChat(key) } }
    LaunchedEffect(key, retry) { remoteAction({ error = it }) { feed.openChat(key); loaded = true } }
    LaunchedEffect(messages.lastOrNull()) {
        if (messages.isNotEmpty() && list.firstVisibleItemIndex + list.layoutInfo.visibleItemsInfo.size >= messages.size - 1)
            list.scrollToItem(messages.lastIndex)
    }
    fun run(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        error = null
        scope.launch { try { remoteAction({ error = it }, action) } finally { busy = false } }
    }
    ChatFrame(if (Privacy.on) localized(R.string.chat_screen_chat) else chat?.title ?: localized(R.string.chat_screen_chat), back, actions = {
        if (enabled && chat != null) TextButton(enabled = !busy, onClick = { delete = true }) { Text(localized(R.string.chat_screen_delete_chat), color = Sheet.red) }
    }) {
        chat?.takeIf { it.origin == "pc" }?.let {
            val hint = when {
                it.forked -> localized(R.string.chat_screen_copied_from_a_chat_on_your_computer)
                it.tool == "antigravity" -> localized(R.string.chat_screen_on_your_computer_run_agy_conversation_to, it.key.substringAfter(':'))
                it.tool == "codex" && it.client == "desktop" -> localized(R.string.chat_screen_back_on_your_computer_reopen_this_chat)
                it.tool == "codex" -> localized(R.string.chat_screen_on_your_computer_run_codex_resume_to)
                it.client == "desktop" -> localized(R.string.chat_screen_back_on_your_computer_close_and_reopen_7c6f32)
                it.client == "ide" -> localized(R.string.chat_screen_back_on_your_computer_close_and_reopen)
                else -> localized(R.string.chat_screen_on_your_computer_close_the_old_window)
            }
            if (!Privacy.on) Footnote(hint)
        }
        chat?.let { Footnote(listOfNotNull(RemoteText.name(it.tool), Privacy.project(it.project), it.model ?: it.activeModelName ?: it.activeModel).joinToString(" · ")) }
        chat?.modelMismatch?.takeIf { chat.model == null && next?.model == null }?.let { mismatch ->
            val dismissKey = "chat.modelMismatch.dismissed.${chat.key}.${mismatch.pcModel}"
            var dismissed by remember(dismissKey) { mutableStateOf(Prefs.bool(dismissKey)) }
            if (!dismissed) {
                ModelMismatchBanner(
                    activeModel = chat.activeModelName?.takeIf { it.isNotBlank() } ?: chat.activeModel ?: "—",
                    mismatch = mismatch,
                    onSwitch = mismatch.pickId?.let { pickId ->
                        {
                            val m = models.find { it.id == pickId }
                            val effort = m?.defaultEffort?.takeIf { it in m.efforts }
                            next = ChatSelection(chat.tool, model = pickId, effort = effort)
                        }
                    },
                    onDismiss = {
                        Prefs.set(dismissKey, true)
                        dismissed = true
                    },
                )
            }
        }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), state = list, verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (messages.isEmpty() && loaded) item { Footnote(localized(R.string.chat_screen_no_messages_yet)) }
            fun LazyListScope.approvalsAfter(index: Int) {
                receiptSlots[index].orEmpty().forEach { (approval, receipt) ->
                    item(key = approval.id) {
                        if (receipt == null) ApprovalCard(feed, approval)
                        else {
                            val denied = receipt.decision == "deny"
                            val label = when (receipt.decision) {
                                "deny" -> localized(R.string.chat_screen_denied)
                                "allowSession" -> localized(R.string.chat_screen_approve_all_in_this_session)
                                else -> localized(R.string.chat_screen_approved)
                            }
                            val detail = if (Privacy.on || approval.kind == "edit") approval.title else approval.detail.lineSequence().first()
                            Footnote("$label · $detail", if (denied) Sheet.orange else Sheet.green)
                        }
                    }
                }
            }
            approvalsAfter(-1)
            messages.forEachIndexed { index, message ->
                item(key = message.n) {
                    MessageRow(message) {
                        draft = if (draft.isBlank()) message.text else draft.trimEnd() + "\n" + message.text
                    }
                }
                approvalsAfter(index)
            }
            if (chat?.running == true) item { Footnote(localized(R.string.chat_screen_is_thinking, RemoteText.name(chat.tool))) }
        }
        if (list.canScrollForward) TextButton(onClick = { scope.launch { list.animateScrollToItem((list.layoutInfo.totalItemsCount - 1).coerceAtLeast(0)) } },
            modifier = Modifier.align(Alignment.End)) { Text(localized(R.string.chat_screen_latest)) }
        error?.let { Footnote(it, Sheet.red); if (!loaded) TextButton(onClick = { retry++ }) { Text(localized(R.string.chat_screen_retry)) } }
        if (enabled && chat != null && (models.isNotEmpty() || canSwitchMode)) {
            val pendingMode = nextMode?.takeIf { it != chat.mode }
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                if (models.isNotEmpty()) {
                    ModelChips(
                        models,
                        if (next != null) next?.model else chat.model,
                        if (next != null) next?.effort else chat.effort,
                        activeModel = if (chat.model == null) chat.activeModelName ?: chat.activeModel else null,
                    ) { model, effort ->
                        next = if (model == chat.model && effort == chat.effort) null else ChatSelection(chat.tool, model = model, effort = effort)
                    }
                }
                if (canSwitchMode) {
                    ModeChip(pendingMode ?: chat.mode, caps) { picked ->
                        nextMode = if (picked == chat.mode) null else picked
                    }
                }
                if (next != null || pendingMode != null) Footnote(localized(R.string.chat_screen_from_next_message))
            }
        }
        if (!enabled) Footnote(localized(R.string.chat_screen_remote_control_was_turned_off_on_your))
        Composer(draft, { draft = it }, if (chat?.running == true) localized(R.string.chat_screen_ai_is_working_you_can_keep_typing) else localized(R.string.chat_screen_keep_chatting),
            enabled && !busy, stop = if (chat?.running == true) ({ run { feed.stop(key) } }) else null) {
            val text = draft
            val pick = next
            val rawMode = nextMode
            val pickedMode = rawMode?.takeIf { canSwitchMode && it != chat?.mode }
            run {
                feed.send(key, text.trim(), requestId, pick, mode = pickedMode)
                if (draft == text) draft = ""
                if (next == pick) next = null
                if (nextMode == rawMode) nextMode = null
            }
        }
    }
    if (delete) AlertDialog(onDismissRequest = { delete = false }, title = { Text(localized(R.string.chat_screen_delete_this_chat)) },
        text = { Text(localized(R.string.chat_screen_anything_running_on_your_computer_will_stop)) },
        confirmButton = { TextButton(onClick = { delete = false; run { feed.deleteChat(key); back() } }) { Text(localized(R.string.chat_screen_delete_chat), color = Sheet.red) } },
        dismissButton = { TextButton(onClick = { delete = false }) { Text(localized(R.string.chat_screen_cancel)) } })
}

/** 实际模型和电脑上不一致时的顶部黄色提示条 */
@Composable
private fun ModelMismatchBanner(
    activeModel: String,
    mismatch: ModelMismatch,
    onSwitch: (() -> Unit)?,
    onDismiss: () -> Unit,
) {
    val yellow = Color(0xFFFFD84A)
    val pcName = mismatch.displayName
    Column(
        Modifier
            .fillMaxWidth()
            .padding(vertical = 4.dp)
            .background(yellow.copy(alpha = 0.14f), RoundedCornerShape(12.dp))
            .border(1.dp, yellow.copy(alpha = 0.4f), RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.Top) {
            Text(
                localized(R.string.chat_screen_model_mismatch_title, activeModel, pcName),
                color = Sheet.text,
                fontSize = 13.sp,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.weight(1f).padding(top = 2.dp),
            )
            Text(
                "×",
                color = Sheet.dim,
                fontSize = 16.sp,
                fontWeight = FontWeight.Bold,
                modifier = Modifier
                    .clickable(onClick = onDismiss)
                    .padding(horizontal = 6.dp),
            )
        }
        mismatch.oldBin?.let { old ->
            Text(
                localized(R.string.chat_screen_model_mismatch_old_bin, old.version, old.newer),
                color = Sheet.dim,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )
        }
        if (onSwitch != null) {
            TextButton(
                onClick = onSwitch,
                colors = ButtonDefaults.textButtonColors(containerColor = yellow, contentColor = Color(0xFF1C1C1E)),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
                modifier = Modifier.height(30.dp),
            ) {
                Text(localized(R.string.chat_screen_model_mismatch_switch, pcName), fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
        } else if (mismatch.oldBin == null) {
            Text(
                localized(R.string.chat_screen_model_mismatch_fallback, pcName),
                color = Sheet.dim,
                fontSize = 12.sp,
                lineHeight = 16.sp,
            )
        }
    }
}

@Composable
internal fun MessageRow(message: ChatItem, restore: (() -> Unit)? = null) {
    var expanded by remember { mutableStateOf(false) }
    if (message.role == "assistant" && !Privacy.on) {
        ReplyBody(message)
        return
    }
    val mine = message.role == "user"
    Box(Modifier.fillMaxWidth(), contentAlignment = if (mine) Alignment.CenterEnd else Alignment.CenterStart) {
        Column(Modifier.widthIn(max = 490.dp).background(if (mine) Sheet.accent.copy(alpha = 0.17f) else Sheet.group, RoundedCornerShape(14.dp))
            .padding(12.dp)) {
            val activity = message.role == "activity"
            if (activity) Footnote(when (message.status) {
                "running" -> localized(R.string.chat_screen_running); "error" -> localized(R.string.chat_screen_error); "denied" -> localized(R.string.chat_screen_denied); else -> localized(R.string.chat_screen_tool_activity)
            })
            Text(if (Privacy.on) RemoteText.hidden else message.text + if (message.streaming) " ▍" else "", color = Sheet.text, fontSize = 15.sp)
            if (activity && !message.detail.isNullOrEmpty() && !Privacy.on) {
                TextButton(onClick = { expanded = !expanded }) { Text(if (expanded) localized(R.string.chat_screen_show_less) else localized(R.string.chat_screen_tap_to_see_all)) }
                if (expanded) CodeBlock(message.detail.orEmpty(), message.detailKind.orEmpty(), diff = message.detailKind == "diff")
            }
            if (mine && message.status == "failed") {
                TextButton(onClick = { restore?.invoke() }, enabled = !Privacy.on && restore != null) { Text(localized(R.string.chat_screen_not_sent), color = Sheet.red) }
                message.failReason?.let { Footnote(if (it == "locked") ChatCopy.lock else it, Sheet.red) }
            }
            if (mine && message.n < 0) Footnote(localized(R.string.chat_screen_sending))
            if (mine && message.status == "queued") Footnote(localized(R.string.chat_screen_queued))
        }
    }
}
