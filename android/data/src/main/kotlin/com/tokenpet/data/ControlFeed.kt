package com.tokenpet.data

import com.tokenpet.core.localized
import androidx.compose.runtime.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.collectLatest
import kotlinx.serialization.json.*
import java.net.URLEncoder
import java.time.Instant
import java.util.UUID

private const val BASE = "/v1/control"
private fun now() = Instant.now().toString()
private fun segment(id: String) = URLEncoder.encode(id, "UTF-8").replace("+", "%20")

data class ApprovalReceipt(val approval: Approval, val decision: String)

class ControlFeed(val control: ControlClient) : ControlStore() {
    var receipts by mutableStateOf(emptyMap<String, List<ApprovalReceipt>>())
        private set
    var onNewApproval: ((Approval) -> Unit)? = null
    val isDemo get() = control.isDemo
    val clockSkewMs get() = control.clockSkewMillis
    var connected by mutableStateOf(false)
        private set
    private var monitor: Job? = null
    private var demoScope: CoroutineScope? = null
    private val turns = mutableMapOf<String, MutableList<Job>>()
    private val demoLocked = mutableSetOf<String>()
    private val demoReconciled = mutableSetOf<String>()
    private val freshChats = mutableMapOf<String, Long>()
    private val decisionsInFlight = mutableSetOf<String>()
    private val removedChats = mutableSetOf<String>()
    private val demoDecision = mutableMapOf<String, String>()
    private val loads = mutableMapOf<String, Int>()
    private val arrivals = mutableMapOf<String, MutableList<ChatItem>>()
    private var lastHost = control.hostId
    private val openKeys = mutableSetOf<String>()
    private var generation = 0
    private var placeholder = -1

    fun start(scope: CoroutineScope) {
        if (monitor?.isActive == true) return
        monitor = scope.launch {
            launch {
                snapshotFlow { Triple(control.hostId, control.helperState, control.controlReady to control.isDemo) }.collectLatest {
                    do {
                        try { control.refreshStatus() }
                        catch (e: CancellationException) { currentCoroutineContext().ensureActive() }
                        delay(15_000)
                    } while (isActive)
                }
            }
            snapshotFlow { Access(control.hostId, control.isDemo, control.state, control.scope) }.collectLatest { access ->
                val sameHost = lastHost == access.host
                if (!sameHost) {
                    openKeys.clear()
                    receipts = emptyMap()
                }
                lastHost = access.host
                connected = false
                // 电脑关闭遥控时保留当前卡片和对话，让用户能看到原因，操作在界面和发送层停用。
                if (sameHost && !access.demo && access.state == "off") return@collectLatest
                clear()
                loads.clear()
                arrivals.clear()
                turns.clear()
                freshChats.clear()
                decisionsInFlight.clear()
                removedChats.clear()
                demoDecision.clear()
                demoLocked.clear()
                demoReconciled.clear()
                if (access.demo && access.state == "granted") coroutineScope {
                    demoScope = this
                    seedDemo()
                    connected = true
                    try { awaitCancellation() } finally { demoScope = null }
                } else if (access.state == "granted") {
                    listen(access.scope == "full")
                }
            }
        }
    }

    private data class Access(val host: String?, val demo: Boolean, val state: String, val scope: String?)

    private suspend fun listen(full: Boolean) {
        var failures = 0
        var synced = false
        while (currentCoroutineContext().isActive) {
            try {
                // 只在第一次连上时全量拉；断线重连从记下的序号续传，断线期间的待批准照常提醒（同 iOS）。
                // 小助手续不上时会发 resync，consume 里再全量拉。
                if (!synced || seq == null) { sync(full); synced = true } else connected = true
                if (failures < 2) {
                    var bad = 0
                    var got = false
                    control.events(seq).collect {
                        try { consume(it); bad = 0; got = true; failures = 0 }
                        catch (e: CancellationException) { throw e }
                        catch (e: Exception) { if (++bad >= 3) throw e }
                    }
                    // 正常结束但一条都没收到，多半是代理截断了事件流，累计两次改走长轮询
                    if (!got) failures++
                } else {
                    // 有些代理会截断事件流。长轮询同样走加密通道，续上最后确认的序号。
                    val response = control.request("GET", "$BASE/events/poll", query = listOf("since" to seq.toString(), "wait" to "25"))
                    if (response["type"]?.jsonPrimitive?.content == "resync") sync(full) else {
                        response["events"]?.jsonArray?.forEach { consume(it.jsonObject) }
                        val cursor = response["seq"]?.jsonPrimitive?.longOrNull
                        if (cursor != null && cursor >= (seq ?: 0)) seq = cursor
                    }
                    continue
                }
            } catch (e: CancellationException) {
                currentCoroutineContext().ensureActive()
            } catch (_: Exception) {
                failures++
                control.refreshStatus()
            }
            connected = false
            delay(1500)
        }
    }

    private suspend fun consume(e: JsonObject) {
        val oldSeq = seq
        val type = e["type"]?.jsonPrimitive?.content
        val before = approvals
        val needsSnapshot = event(e)
        if (type == "approval" && e["op"]?.jsonPrimitive?.content == "add") {
            val id = (e["approval"] as? JsonObject)?.get("id")?.jsonPrimitive?.content
            if (before.none { it.id == id }) approvals.find { it.id == id && !it.quiet }?.let { onNewApproval?.invoke(it) }
        }
        if (type == "control" && needsSnapshot) {
            val enabled = e["enabled"]?.jsonPrimitive?.booleanOrNull
            val granted = e["granted"]?.jsonPrimitive?.booleanOrNull
            if (enabled != null && granted != null) {
                control.applyControlEvent(enabled, granted)
                if (!enabled || !granted) return
            }
        }
        val key = e["key"]?.jsonPrimitive?.content
        if (e["type"]?.jsonPrimitive?.content == "chat" && seq != oldSeq) {
            arrivals[key]?.add(e.value("item"))
        }
        if (needsSnapshot) {
            control.refreshStatus()
            if (control.state == "granted") sync(control.scope == "full")
        }
    }

    fun stop() {
        monitor?.cancel()
        monitor = null
        connected = false
    }

    private suspend fun sync(full: Boolean) {
        // 先取游标再拉全量。取全量期间发生的事件由续传补齐。
        val cursor = control.request("GET", "$BASE/events/poll")["seq"]!!.jsonPrimitive.long
        val pending = control.request("GET", "$BASE/approvals").value<List<Approval>>("approvals")
        val list = if (full) control.request("GET", "$BASE/sessions").value<List<ManagedChat>>("sessions") else emptyList()
        replaceApprovals(pending)
        freshChats.entries.removeAll { it.value <= System.currentTimeMillis() }
        val recent = chats.filter { c -> c.key in freshChats && list.none { it.key == c.key } }
        chats = (list.filterNot { it.key in removedChats } + recent).sortedByDescending { it.updatedAt }
        removedChats.retainAll(list.map { it.key }.toSet())
        items = items.filterKeys { key -> chats.any { it.key == key } }
        for (key in openKeys.toList()) if (key in openKeys && chats.any { it.key == key }) openChat(key)
        seq = cursor
        connected = true
    }

    suspend fun openChat(key: String) {
        openKeys.add(key)
        if (isDemo) return
        val gen = ++generation
        loads[key] = gen
        arrivals[key] = mutableListOf()
        items = items + (key to items[key].orEmpty())
        var after = 0
        val fetched = mutableMapOf<Int, ChatItem>()
        try {
            for (page in 1..20) {
                val r = control.request("GET", "$BASE/sessions/${segment(key)}/messages", query = listOf("after" to after.toString(), "limit" to "200"))
                if (loads[key] != gen) return
                val row = r.value<List<ChatItem>>("items")
                fetched.putAll(row.associateBy { it.n })
                val last = r["last"]?.jsonPrimitive?.intOrNull ?: break
                if (row.size < 200 || last <= after) break
                after = last
            }
            val confirmed = fetched.values.mapNotNull { it.clientMsgId }.toSet()
            val optimistic = items[key].orEmpty().filter { it.n < 0 && it.clientMsgId !in confirmed }
            items = items + (key to (fetched.values.sortedBy { it.n } + optimistic))
            for (item in arrivals[key].orEmpty()) putItem(key, item)
        } finally {
            if (loads[key] == gen) { loads.remove(key); arrivals.remove(key) }
        }
    }

    fun closeChat(key: String) {
        openKeys.remove(key)
        if (isDemo) return
        loads.remove(key)
        arrivals.remove(key)
        items = items - key
    }

    suspend fun decide(id: String, decision: String) {
        check(isDemo || control.state == "granted" && control.controlReady) { localized(R.string.control_feed_approval_is_unavailable_respond_on_your_computer) }
        val a = approvals.firstOrNull { it.id == id } ?: error(localized(R.string.control_feed_already_handled))
        require(a.accepts(decision, System.currentTimeMillis() - clockSkewMs)) { localized(R.string.control_feed_this_request_expired_or_no_longer_accepts) }
        check(connected && (isDemo || control.state == "granted")) { localized(R.string.control_client_not_connected_to_a_computer_yet) }
        check(decisionsInFlight.add(id)) { localized(R.string.control_feed_working_on_it) }
        try {
            if (isDemo) demoDecision[id] = decision else {
                val r = control.request("POST", "$BASE/approvals/${segment(id)}", buildJsonObject { put("decision", decision) })
                if (r["ok"]?.jsonPrimitive?.booleanOrNull != true) {
                    val error = r["error"]?.jsonPrimitive?.content
                    // 兼容尚未按 Accept-Language 返回的旧版小助手。
                    if (error == "已经处理过了" || error == "Already handled") {
                        removeApproval(id)
                        error(localized(R.string.control_feed_already_handled))
                    }
                    error(error ?: localized(R.string.control_feed_action_didn_t_complete))
                }
            }
            removeApproval(id)
            val history = receipts[a.sessionKey].orEmpty()
            receipts = receipts + (a.sessionKey to (history + ApprovalReceipt(a, decision)).takeLast(50))
        } finally { decisionsInFlight.remove(id) }
    }

    suspend fun stop(key: String) {
        if (!isDemo) { control.request("POST", "$BASE/sessions/${segment(key)}/interrupt"); return }
        turns.remove(key)?.forEach { it.cancel() }
        approvals.filter { it.sessionKey == key }.forEach { removeApproval(it.id) }
        items[key].orEmpty().filter { it.streaming || it.status == "running" }.forEach {
            putItem(key, it.copy(streaming = false, status = if (it.status == "running") "error" else it.status))
        }
        append(key, "system", localized(R.string.control_feed_stopped))
        running(key, false)
    }

    suspend fun deleteChat(key: String) {
        if (!isDemo) control.request("DELETE", "$BASE/sessions/${segment(key)}")
        turns.remove(key)?.forEach { it.cancel() }
        loads.remove(key)
        arrivals.remove(key)
        freshChats.remove(key)
        removedChats.add(key)
        openKeys.remove(key)
        chats = chats.filterNot { it.key == key }
        items = items - key
        approvals.filter { it.sessionKey == key }.forEach { removeApproval(it.id) }
    }

    /** mode 不为空时随这条消息切换模式（小助手要有 bypassMode），成功后和模型一样写回本地会话。 */
    suspend fun send(key: String, text: String, clientMsgId: String, choice: ChatSelection? = null, mode: String? = null) {
        require(text.isNotBlank())
        val safeMode = mode?.takeIf { "bypassMode" in control.capabilities && it in ChatMode.options(control.capabilities) }
        if (isDemo) {
            val chat = chats.find { it.key == key } ?: error(localized(R.string.control_feed_couldn_t_find_this_session_on_your))
            if (chat.origin == "pc" && !chat.forked && demoReconciled.add(key)) {
                if (chat.tool == "codex") {
                    putItem(key, append(key, "user", text, clientMsgId).copy(status = "failed", failReason = "locked"))
                    append(key, "system", localized(R.string.control_feed_this_chat_is_open_in_codex_on))
                    return
                }
                append(key, "system", localized(R.string.control_feed_below_later_chats_on_your_computer))
                append(key, "user", localized(R.string.control_feed_make_the_skeleton_gray_a_bit_lighter))
                putItem(key, append(key, "activity", "src/components/Skeleton.css").copy(kind = "edit", status = "ok"))
                append(key, "assistant", localized(R.string.control_feed_lightened_it_background_from_e5e7eb_to_f1f3f5))
            }
            append(key, "user", text, clientMsgId)
            applySent(key, choice, safeMode)
            reply(key)
            return
        }
        putItem(key, ChatItem(placeholder--, now(), "user", text, clientMsgId = clientMsgId))
        try {
            control.request("POST", "$BASE/sessions/${segment(key)}/messages", buildJsonObject {
                put("text", text)
                put("clientMsgId", clientMsgId)
                putChoice(choice)
                safeMode?.let { put("mode", it) }
            })
            applySent(key, choice, safeMode)
        } catch (e: Exception) {
            items[key]?.let { list -> items = items + (key to list.filterNot { it.n < 0 && it.clientMsgId == clientMsgId }) }
            throw e
        }
    }

    private fun applySent(key: String, choice: ChatSelection?, mode: String?) {
        val chat = chats.find { it.key == key } ?: return
        var next = chat
        if (choice?.model != null) next = next.copy(model = choice.model, effort = choice.effort, modelMismatch = null)
        if (mode != null) next = next.copy(mode = mode)
        if (next != chat) putChat(next)
    }

    suspend fun startChat(choice: ChatSelection, text: String, clientMsgId: String, adoptKey: String? = null, fork: Boolean = false): String {
        require(text.isNotBlank())
        require(!(choice.tool == "antigravity" && fork)) { localized(R.string.control_feed_antigravity_can_continue_in_the_same_chat) }
        val safeChoice = choice.copy(mode = ChatMode.valid(choice.mode, control.capabilities))
        if (isDemo) {
            if (adoptKey != null && safeChoice.tool == "codex" && !fork && demoLocked.add(adoptKey)) {
                throw ControlException("sessionOpen", localized(R.string.control_feed_this_chat_is_open_in_codex_on_7055c4))
            }
            val info = adoptKey?.let { adoptInfo(it) }
            val key = if (adoptKey != null && !fork) adoptKey else "${safeChoice.tool}:demo-${UUID.randomUUID()}"
            val title = history(safeChoice.tool, safeChoice.projectId).find { it.key == adoptKey }?.title ?: text.take(40)
            val project = projects(safeChoice.tool).firstOrNull { it.id == safeChoice.projectId }?.name
                ?: if (adoptKey != null) "my-app" else error(localized(R.string.control_feed_choose_a_project))
            putChat(ManagedChat(key, safeChoice.tool, project, title,
                safeChoice.mode, true, now(), safeChoice.model, safeChoice.effort, if (adoptKey == null) "phone" else "pc", fork, info?.client, info?.clientName))
            items = items + (key to items[key].orEmpty())
            if (adoptKey != null) {
                append(key, "user", localized(R.string.control_feed_run_the_related_tests_when_you_re, title))
                val codex = safeChoice.tool == "codex"
                val file = if (codex) "src/render/subtitle.ts" else "src/pages/Home.tsx"
                putItem(key, append(key, "activity", file).copy(kind = "edit", status = "ok"))
                putItem(key, append(key, "activity", if (codex) "npm test -- subtitle" else "npm test -- Home").copy(kind = "shell", status = "ok"))
                append(key, "assistant", if (codex) localized(R.string.control_feed_done_long_captions_now_wrap_at_word) else localized(R.string.control_feed_done_all_related_tests_passed))
                append(key, "system", localized(R.string.control_feed_above_chat_on_your_computer))
            }
            append(key, "user", text, clientMsgId)
            reply(key)
            return key
        }
        val path = if (adoptKey == null) "$BASE/sessions" else "$BASE/sessions/adopt"
        val response = control.request("POST", path, startBody(safeChoice, text, clientMsgId, adoptKey, fork))
        return response.value<ManagedChat>("session").also {
            removedChats.remove(it.key)
            freshChats[it.key] = System.currentTimeMillis() + 30_000
            putChat(it)
        }.key
    }

    suspend fun projects(tool: String): List<ControlProject> {
        if (!isDemo) {
            val query = if ("chatPicker" in control.capabilities) listOf("tool" to tool) else emptyList()
            return control.request("GET", "$BASE/projects", query = query).value("projects")
        }
        val names = when (tool) {
            "claude" -> listOf("my-app", "tokling", "blog")
            "codex" -> listOf("my-app", "video-studio")
            else -> listOf("my-app")
        }
        return (names + "scripts").mapIndexed { i, name ->
            ControlProject("demo-$name", name, Instant.now().minusSeconds(180L + i * 1500).toString())
        }
    }

    suspend fun models(tool: String): List<ControlModel> {
        if (!isDemo) {
            if ("chatPicker" !in control.capabilities) return emptyList()
            val r = control.request("GET", "$BASE/models", query = listOf("tool" to tool))
            return catalog(r)
        }
        val levels = listOf("low", "medium", "high", "xhigh")
        return when (tool) {
            "claude" -> listOf(ControlModel("opus", "Opus 5.5", levels + "max", "high", true), ControlModel("sonnet", "Sonnet 5", levels + "max", "medium"), ControlModel("haiku", "Haiku 5"))
            "codex" -> listOf(ControlModel("gpt-6.1-terra", "GPT-6.1 Terra", listOf("minimal") + levels, "medium", true), ControlModel("gpt-6.1-terra-mini", "GPT-6.1 Terra Mini", levels.take(3), "medium"))
            else -> emptyList()
        }
    }

    suspend fun history(tool: String, projectId: String): List<PCHistoryItem> {
        if (!isDemo) {
            if ("chatAdopt" !in control.capabilities) return emptyList()
            return control.request("GET", "$BASE/history", query = listOf("tool" to tool, "projectId" to projectId)).value("sessions")
        }
        val titles = when (projectId) {
            "demo-my-app" -> if (tool == "claude") listOf(localized(R.string.control_feed_replace_the_home_loading_animation_with_skeleton), localized(R.string.control_feed_retry_automatically_when_the_login_api_fails), localized(R.string.control_feed_upgrade_to_react_19)) else listOf(localized(R.string.control_feed_add_unit_tests_for_the_settings_page), localized(R.string.control_feed_use_yyyy_mm_dd_for_all_dates))
            "demo-tokling" -> listOf(localized(R.string.control_feed_add_live_page_and_timeline_on_the), localized(R.string.control_feed_add_a_quota_ring_to_the_watch))
            "demo-video-studio" -> listOf(localized(R.string.control_feed_fix_neon_caption_wrapping), localized(R.string.control_feed_add_a_progress_bar_to_export))
            "demo-blog" -> listOf(localized(R.string.control_feed_write_a_new_weekly_report_template), localized(R.string.control_feed_add_full_text_to_the_rss_feed))
            else -> listOf(localized(R.string.control_feed_tidy_up_the_scripts_folder))
        }
        return titles.mapIndexed { i, title -> PCHistoryItem("$tool:demo-h-$projectId-$i", title, Instant.now().minusSeconds(360L + i * 18000).toString(), i == 0) }.filterNot { h -> chats.any { it.key == h.key } }
    }

    suspend fun adoptInfo(key: String): AdoptInfo {
        if (!isDemo) return com.tokenpet.core.TokenPetJson.decodeFromJsonElement(control.request("GET", "$BASE/adopt/info", query = listOf("key" to key)))
        val tool = key.substringBefore(':')
        return when (tool) {
            "claude" -> AdoptInfo(tool, "terminal", localized(R.string.control_feed_claude_code_in_the_terminal))
            "codex" -> AdoptInfo(tool, "desktop", localized(R.string.control_feed_codex_desktop_app))
            else -> AdoptInfo(tool, "ide", "Antigravity")
        }
    }

    private fun running(key: String, active: Boolean) {
        chats.find { it.key == key }?.let { putChat(it.copy(running = active, updatedAt = now())) }
    }

    private fun append(key: String, role: String, text: String, id: String? = null): ChatItem {
        val item = ChatItem((items[key]?.maxOfOrNull { it.n } ?: 0) + 1, now(), role, text, clientMsgId = id)
        putItem(key, item)
        return item
    }

    private suspend fun stream(key: String, text: String) {
        val item = append(key, "assistant", "")
        var size = 0
        while (size < text.length) {
            delay(70)
            size = (size + 2).coerceAtMost(text.length)
            putItem(key, item.copy(text = text.take(size), streaming = size < text.length))
        }
    }

    private fun enqueue(key: String, task: suspend () -> Unit) {
        val scope = demoScope ?: return
        val jobs = turns.getOrPut(key) { mutableListOf() }
        jobs.removeAll { it.isCompleted }
        val preceding = jobs.lastOrNull()
        jobs += scope.launch {
            preceding?.join()
            task()
        }
    }

    private fun reply(key: String) {
        enqueue(key) {
            running(key, true)
            stream(key, ChatDemo.reply)
            running(key, false)
        }
    }

    private fun seedDemo() {
        val key = ChatDemo.chatKey
        putChat(ManagedChat(key, "claude", "my-app", localized(R.string.control_feed_login_button_does_nothing), "edits", false, now(),
            model = null, effort = null, origin = "phone",
            activeModel = "claude-opus-5", activeModelName = "Opus 5",
            modelMismatch = ModelMismatch("claude-opus-5-5", "Opus 5.5", "opus")))
        items = mapOf(key to emptyList())
        append(key, "user", localized(R.string.control_feed_the_log_in_button_on_the_login))
        fun step(kind: String, text: String, detailKind: String, detail: String) {
            putItem(key, append(key, "activity", text).copy(kind = kind, status = "ok", detailKind = detailKind, detail = detail))
        }
        step("read", "src/components/LoginForm.tsx", "text", ChatDemo.readFile)
        step("search", "onSubmit", "text", ChatDemo.searchResult)
        append(key, "assistant", localized(R.string.control_feed_found_it_the_log_in_button_is))
        step("edit", "src/components/LoginForm.tsx", "diff", ChatDemo.fixDiff)
        step("shell", "npm test -- LoginForm", "output", ChatDemo.firstRun)
        append(key, "assistant", ChatDemo.firstSummary)
        enqueue(key) {
            delay(5000)
            running(key, true)
            append(key, "user", ChatDemo.liveAsk)
            delay(1500)
            stream(key, ChatDemo.livePlan)
            step("edit", "src/components/LoginForm.test.tsx", "diff", ChatDemo.liveDiff)
            delay(4200)
            val cmd = append(key, "activity", "npm test").copy(kind = "shell", status = "running")
            putItem(key, cmd)
            val ask = Approval("demo-chat-ask", key, "managed", "claude", "shell", localized(R.string.control_feed_wants_to_run_a_command), "npm test", true, now(), "my-app", Instant.now().plusSeconds(10).toString())
            replaceApprovals(approvals + ask)
            withTimeoutOrNull(10000) { while (ask.id !in demoDecision) delay(100) }
            removeApproval(ask.id)
            if (demoDecision.remove(ask.id) in setOf("allow", "allowSession")) {
                val output = mutableListOf<String>()
                for (line in ChatDemo.liveOutput) {
                    delay(350)
                    output += line
                    putItem(key, cmd.copy(detailKind = "output", detail = output.joinToString("\n")))
                }
                putItem(key, cmd.copy(status = "ok", detailKind = "output", detail = output.joinToString("\n"), exitCode = 0))
                stream(key, ChatDemo.liveSummary)
            } else {
                putItem(key, cmd.copy(status = "denied"))
                stream(key, localized(R.string.control_feed_ok_no_tests_for_now_let_me))
            }
            running(key, false)
        }
    }
}
