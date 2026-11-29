package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Cancel
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.PanTool
import androidx.compose.material.icons.filled.Vibration
import androidx.compose.material.icons.automirrored.filled.VolumeUp
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.AISession
import com.tokenpet.core.Fmt
import com.tokenpet.core.Prefs
import com.tokenpet.core.Privacy
import com.tokenpet.core.SessionDetailData
import com.tokenpet.core.SessionText
import com.tokenpet.core.SessionTimelineItem
import com.tokenpet.core.Theme
import com.tokenpet.core.hex
import com.tokenpet.core.parseIsoDate
import com.tokenpet.data.ControlFeed
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.notify.SessionAlerts
import com.tokenpet.notify.ToolColor
import com.tokenpet.pet.Haptics
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.LabeledRow
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetRow
import com.tokenpet.uikit.SheetSection
import com.tokenpet.uikit.ToggleRow
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter

private val K = SessionAlerts.Key
private val hourMinute: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

private fun clockText(t: Instant): String = hourMinute.format(t.atZone(ZoneId.systemDefault()))

private fun secondsBetween(from: Instant, to: Instant): Double = Duration.between(from, to).toMillis() / 1000.0

/** 电脑上的 AI：会话列表 + 今日统计 + 最近事件 + 静音。点一行进会话详情。client 这一页暂时用不到，留着和设置页的签名一致 */
@Composable
fun SessionsScreen(client: HelperClient, feed: SessionFeed, remote: ControlFeed, onDone: () -> Unit) {
    // 栈里放的是点开时的那份会话；详情页自己去事件流里找最新状态
    val stack = remember { PageStack<AISession>() }
    var page by remember { mutableStateOf<String?>(null) }
    page?.let { RemoteScreen(remote, it) { page = null }; return }
    PageHost(
        stack,
        root = { SessionsRoot(feed, remote, onRemote = { page = it }, onOpen = stack::push, onDone = onDone) },
    ) { s -> SessionDetailScreen(s, feed, remote, onDone = stack::pop) }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SessionsRoot(feed: SessionFeed, remote: ControlFeed, onRemote: (String) -> Unit, onOpen: (AISession) -> Unit, onDone: () -> Unit) {
    val warn = Theme.byId(Prefs.string("theme")).warn
    var mutedNote by remember { mutableStateOf<String?>(null) }
    // 静音、隐藏的项目存在偏好里，改了以后拨一下让列表重读
    var version by remember { mutableIntStateOf(0) }
    val now = rememberNow()

    SheetPage(localized(R.string.sessions_screen_ai_on_your_computer), onDone) {
        RemoteSessions(remote, onRemote)
        feed.state?.today?.let { t ->
            SheetSection(header = localized(R.string.sessions_screen_today)) {
                Row(Modifier.fillMaxWidth().padding(vertical = 10.dp)) {
                    Stat("${feed.sessions.count { it.state == "working" }}", localized(R.string.sessions_screen_running))
                    Stat("${feed.sessions.count { it.state == "needsAction" }}", localized(R.string.sessions_screen_needs_you))
                    Stat("${t.turnsDone}", localized(R.string.chat_screen_done))
                    Stat("${t.turnsAborted}", localized(R.string.sessions_screen_aborted))
                }
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_ai_work_time), SessionText.duration(t.workSec))
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_longest_turn), SessionText.duration(t.longestTurnSec))
            }
        }

        SheetSection(
            header = localized(R.string.sessions_screen_sessions),
            footer = localized(R.string.sessions_screen_status_is_read_from_session_logs_on),
        ) {
            val list = remember(feed.state, version) { feed.sessions.filter { !SessionAlerts.isHidden(it) } }
            if (list.isEmpty()) {
                SheetRow { Text(localized(R.string.sessions_screen_no_claude_code_or_codex_sessions_on), color = Sheet.dim, fontSize = 16.sp) }
            }
            list.forEachIndexed { i, s ->
                if (i > 0) RowDivider()
                var menu by remember(s.key) { mutableStateOf(false) }
                val needsAck = s.state == "needsAction" || s.state == "failed" || s.state == "stalled"
                // 没有项目名、也没什么要确认的会话，长按没有可选的
                val hasMenu = s.project != null || needsAck
                Box(
                    Modifier.fillMaxWidth().combinedClickable(
                        onClick = { onOpen(s) },
                        onLongClick = {
                            if (hasMenu) {
                                Haptics.tick()
                                menu = true
                            }
                        },
                    ).padding(horizontal = 14.dp, vertical = 10.dp),
                ) {
                    SessionRow(s, feed, now)
                    DropdownMenu(menu, onDismissRequest = { menu = false }, containerColor = Sheet.line) {
                        val p = s.project
                        if (p != null) {
                            val muted = p in SessionAlerts.list(K.mutedProjects)
                            val shownName = Privacy.project(p) ?: p
                            MenuItem(if (muted) localized(R.string.sessions_screen_unmute, shownName) else localized(R.string.sessions_screen_mute, shownName)) {
                                val l = SessionAlerts.list(K.mutedProjects)
                                SessionAlerts.setList(K.mutedProjects, if (muted) l - p else l + p)
                                menu = false
                                version += 1
                            }
                            MenuItem(localized(R.string.sessions_screen_hide_completely, shownName), color = Sheet.red) {
                                SessionAlerts.setList(K.hiddenProjects, SessionAlerts.list(K.hiddenProjects) + p)
                                menu = false
                                version += 1
                            }
                        }
                        if (needsAck) {
                            MenuItem(localized(R.string.sessions_screen_got_it_stop_reminding)) {
                                feed.ack(s.key)
                                SessionAlerts.stop(s.key)
                                menu = false
                            }
                        }
                    }
                }
            }
        }

        if (feed.recent.isNotEmpty()) {
            SheetSection(header = localized(R.string.sessions_screen_recent)) {
                feed.recent.forEachIndexed { i, e ->
                    if (i > 0) RowDivider()
                    SheetRow(minHeight = 40.dp) {
                        Text(
                            SessionText.event(e.type), fontSize = 15.sp, fontWeight = FontWeight.SemiBold,
                            color = if (e.type == "needsAction" || e.type == "failed") warn else Sheet.text,
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(SessionText.name(e.session), color = Sheet.dim, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(Fmt.ago(feed.local(parseIsoDate(e.at)), now), color = Sheet.dim, fontSize = 12.sp)
                    }
                }
            }
        }

        SheetSection(footer = mutedNote ?: localized(R.string.sessions_screen_muting_only_stops_vibration_and_sound_the)) {
            fun mute(sec: Double) {
                SessionAlerts.mute(sec)
                mutedNote = localized(R.string.sessions_screen_muted_until, clockText(Instant.now().plusMillis((sec * 1000).toLong())))
            }
            val until = SessionAlerts.mutedUntil?.takeIf { it.isAfter(now) }
            if (until != null) {
                SheetRow({
                    SessionAlerts.mute(null)
                    mutedNote = null
                }) { Text(localized(R.string.sessions_screen_unmute_muted_until, clockText(until)), color = Sheet.accent, fontSize = 16.sp) }
            } else {
                SheetRow({ mute(1800.0) }) { Text(localized(R.string.sessions_screen_mute_for_30_minutes), color = Sheet.accent, fontSize = 16.sp) }
                RowDivider()
                SheetRow({ mute(3600.0) }) { Text(localized(R.string.sessions_screen_mute_for_1_hour), color = Sheet.accent, fontSize = 16.sp) }
                RowDivider()
                SheetRow({ mute(untilMorning()) }) { Text(localized(R.string.sessions_screen_mute_until_7_am), color = Sheet.accent, fontSize = 16.sp) }
            }
        }
    }
}

/** 到下一个早上 7 点还有多少秒 */
private fun untilMorning(): Double {
    val now = ZonedDateTime.now()
    var d = now.with(LocalTime.of(7, 0))
    if (!d.isAfter(now)) d = d.plusDays(1)
    return Duration.between(now, d).seconds.toDouble()
}

@Composable
private fun MenuItem(text: String, color: Color = Sheet.text, onClick: () -> Unit) {
    DropdownMenuItem(text = { Text(text, color = color, fontSize = 16.sp) }, onClick = onClick)
}

@Composable
private fun androidx.compose.foundation.layout.RowScope.Stat(value: String, label: String) {
    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(value, color = Sheet.text, fontSize = 20.sp, fontWeight = FontWeight.Bold)
        Text(label, color = Sheet.dim, fontSize = 12.sp)
    }
}

@Composable
private fun SessionRow(s: AISession, feed: SessionFeed, now: Instant) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(9.dp).clip(CircleShape).background(hex(ToolColor.hex(s.tool))))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(SessionText.name(s), color = Sheet.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                Spacer(Modifier.width(6.dp))
                Text(s.toolName, color = Sheet.dim, fontSize = 12.sp, maxLines = 1)
            }
            val title = s.title
            if (title != null && !Privacy.on) Text(title, color = Sheet.dim, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                SessionText.phase(s), fontSize = 14.sp, maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = if (s.state == "needsAction" || s.state == "failed") Orange else Sheet.dim,
            )
        }
        Spacer(Modifier.width(8.dp))
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(2.dp)) {
            val started = feed.local(s.turnStart)
            val last = s.last
            if (s.state != "idle" && started != null) {
                Text(SessionText.clock(secondsBetween(started, now)), color = Sheet.text, fontSize = 14.sp)
            } else if (last != null) {
                Text(Fmt.ago(feed.local(parseIsoDate(last.endedAt)), now), color = Sheet.dim, fontSize = 12.sp)
            }
            val tokens = s.turn?.tokens ?: s.last?.tokens
            if (tokens != null && tokens > 0) Text(Fmt.tokens(tokens), color = Sheet.dim, fontSize = 12.sp)
        }
    }
}

/**
 * 一个会话的细节：本轮在干什么、每个工具调用、用了多少、上一轮怎么结束的。
 * 打开时向小助手要一次本轮时间线，会话还在进行就每 5 秒刷新；旧版小助手没有这个接口，只显示现有内容。
 */
@Composable
internal fun SessionDetailScreen(session: AISession, feed: SessionFeed, remote: ControlFeed, onDone: () -> Unit) {
    var data by remember { mutableStateOf<SessionDetailData?>(null) }
    // 事件流里的最新状态优先，其次是详情接口带回来的
    val s = feed.sessions.firstOrNull { it.key == session.key } ?: data?.session ?: session
    var destination by remember(session.key) { mutableStateOf<String?>(null) }
    destination?.let { page ->
        if (page == "adopt") {
            ComposeChat(remote, { destination = null }, initialAdoptKey = s.key, initialTool = s.tool,
                initialProject = s.project) { destination = "chat/$it" }
        } else RemoteScreen(remote, page) { destination = null }
        return
    }
    val now = rememberNow()

    LaunchedEffect(session.key) {
        while (true) {
            feed.detail(session.key)?.let { data = it }
            val cur = feed.sessions.firstOrNull { it.key == session.key } ?: data?.session ?: session
            if (cur.state == "idle" || cur.state == "gone") break // 结束了的会话拉一次就够
            delay(5000)
        }
    }

    SheetPage(SessionText.name(s), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        SheetSection {
            LabeledRow(localized(R.string.remote_screen_status), SessionText.phase(s))
            if (s.isGuess) {
                RowDivider()
                SheetRow(minHeight = 36.dp) { Footnote(localized(R.string.sessions_screen_this_is_a_guess_based_on_the)) }
            }
            s.action?.let {
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_current_action), SessionText.action(it))
            }
            val started = feed.local(s.turnStart)
            if (s.state != "idle" && started != null) {
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_time_this_turn), SessionText.clock(secondsBetween(started, now)))
            }
        }

        PcSessionRemote(s, remote) { destination = it }

        val reply = data?.lastReply
        if (!reply.isNullOrEmpty()) {
            SheetSection(header = localized(R.string.sessions_screen_last_reply)) {
                SheetRow { Text(if (reply.length > 120) reply.take(120) + "…" else reply, color = Sheet.dim, fontSize = 15.sp, lineHeight = 21.sp) }
            }
        }

        val items = data?.timeline
        if (!items.isNullOrEmpty()) {
            SheetSection(
                header = if (s.state == "idle") localized(R.string.sessions_screen_what_the_last_turn_did) else localized(R.string.sessions_screen_this_turn_s_timeline),
                footer = localizedQuantity(R.plurals.sessions_screen_tool_calls_5035ff, items.size, items.size) + if (s.state == "idle") "" else localized(R.string.sessions_screen_refreshes_every_5_seconds),
            ) {
                items.forEachIndexed { i, it ->
                    if (i > 0) RowDivider()
                    TimelineRow(it)
                }
            }
        }

        s.turn?.let { t ->
            SheetSection(header = localized(R.string.sessions_screen_this_turn)) {
                LabeledRow("Token", Fmt.tokens(t.tokens))
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_estimated_cost), Fmt.usd(t.costUSD))
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_tool_calls), localized(R.string.sessions_screen_label_e893a8, t.toolCalls))
                if (t.subagents > 0) {
                    RowDivider()
                    LabeledRow(localized(R.string.sessions_screen_subtasks), localized(R.string.sessions_screen_label_78c0ff, t.subagents))
                }
                if (t.queued > 0) {
                    RowDivider()
                    LabeledRow(localized(R.string.sessions_screen_queued_instructions), localized(R.string.sessions_screen_label, t.queued))
                }
            }
        }

        s.last?.let { l ->
            SheetSection(header = localized(R.string.sessions_screen_last_turn)) {
                LabeledRow(localized(R.string.sessions_screen_outcome), when (l.outcome) { "done" -> localized(R.string.chat_screen_done); "aborted" -> localized(R.string.sessions_screen_interrupted); else -> localized(R.string.chat_screen_error) })
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_duration), SessionText.duration(l.durationSec))
                RowDivider()
                LabeledRow("Token", Fmt.tokens(l.tokens))
                l.reason?.let {
                    RowDivider()
                    LabeledRow(localized(R.string.sessions_screen_reason), it)
                }
            }
        }

        SheetSection(header = localized(R.string.sessions_screen_sessions)) {
            LabeledRow(localized(R.string.sessions_screen_tool), s.toolName + (s.entry?.let { " · $it" } ?: ""))
            Privacy.project(s.project)?.let {
                RowDivider()
                LabeledRow(localized(R.string.chat_screen_project), it)
            }
            val branch = s.branch
            if (branch != null && !Privacy.on) {
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_branch), branch)
            }
            s.model?.let {
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_model), it)
            }
            s.contextPercent?.let {
                RowDivider()
                LabeledRow(localized(R.string.sessions_screen_context_used), "${it.toInt()}%")
            }
        }
    }
}

/** 时间线的一行：类别图标、摘要（没有就是工具名）、耗时、结果 */
@Composable
private fun TimelineRow(item: SessionTimelineItem) {
    SheetRow(minHeight = 44.dp) {
        Box(Modifier.width(22.dp), contentAlignment = Alignment.Center) {
            Icon(kindIcon(item.kind), null, tint = Sheet.dim, modifier = Modifier.size(15.dp))
        }
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(item.summary?.takeIf { it.isNotEmpty() } ?: item.name, color = Sheet.text, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.MiddleEllipsis)
            Text(SessionText.kindName(item.kind) + if (item.summary != null) " · ${item.name}" else "", color = Sheet.dim, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(6.dp))
        item.durationSec?.let { d ->
            Text(if (d < 1) localized(R.string.sessions_screen_1s) else SessionText.duration(d), color = Sheet.dim, fontSize = 12.sp)
            Spacer(Modifier.width(8.dp))
        }
        when (item.status) {
            "running" -> CircularProgressIndicator(Modifier.size(14.dp), color = Sheet.dim, strokeWidth = 2.dp)
            "error" -> Icon(Icons.Filled.Cancel, localized(R.string.chat_screen_error), tint = Sheet.red, modifier = Modifier.size(17.dp))
            "denied" -> Icon(Icons.Filled.PanTool, localized(R.string.sessions_screen_denied), tint = Orange, modifier = Modifier.size(16.dp))
            else -> Icon(Icons.Filled.CheckCircle, localized(R.string.chat_screen_done), tint = Sheet.green, modifier = Modifier.size(17.dp))
        }
    }
}

/** 设置 → AI 任务提醒（设计文档第 8、9 节） */
@Composable
internal fun SessionAlertSettingsScreen(client: HelperClient, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    var claudeOn by boolPref(K.tool("claude"), true)
    var antigravityOn by boolPref(K.tool("antigravity"), true)
    var codexOn by boolPref(K.tool("codex"), true)
    var shortSec by doublePref(K.shortSec, 20.0)
    var repeatMin by doublePref(K.repeatMin, 2.0)
    var repeatCount by intPref(K.repeatCount, 3)
    var quietAll by boolPref(K.quietAll, false)
    var restJustDone by doublePref(K.restJustDone, 5.0)
    var restDoze by doublePref(K.restDoze, 30.0)
    var restSleep by doublePref(K.restSleep, 120.0)
    var contentLevel by stringPref(K.contentLevel, "project")
    var levelNote by remember { mutableStateOf<String?>(null) }
    var muted by remember { mutableStateOf(SessionAlerts.list(K.mutedProjects)) }
    var hidden by remember { mutableStateOf(SessionAlerts.list(K.hiddenProjects)) }

    SheetPage(localized(R.string.sessions_screen_ai_task_alerts), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        SheetSection(header = localized(R.string.sessions_screen_by_status), footer = localized(R.string.sessions_screen_tap_a_name_to_try_its_vibration)) {
            SessionAlerts.kinds.forEachIndexed { i, k ->
                if (i > 0) RowDivider()
                KindRow(k.type, k.name, k.vibrate, k.sound)
            }
        }

        SheetSection(header = localized(R.string.sessions_screen_tool)) {
            ToggleRow("Claude Code", claudeOn) { claudeOn = it }
            RowDivider()
            ToggleRow("Codex", codexOn) { codexOn = it }
            RowDivider()
            ToggleRow("Antigravity", antigravityOn) { antigravityOn = it }
        }

        SheetSection(footer = localized(R.string.sessions_screen_short_back_and_forth_chats_just_make)) {
            PickerRow(localized(R.string.sessions_screen_skip_short_tasks), listOf(10.0 to localized(R.string.sessions_screen_under_10_seconds), 20.0 to localized(R.string.sessions_screen_under_20_seconds), 60.0 to localized(R.string.sessions_screen_under_1_minute), 0.0 to localized(R.string.sessions_screen_alert_for_all)), shortSec) { shortSec = it }
            RowDivider()
            PickerRow(localized(R.string.sessions_screen_remind_again_if_not_handled), listOf(0 to localized(R.string.sessions_screen_don_t_repeat), 3 to localized(R.string.sessions_screen_up_to_3_times), -1 to localized(R.string.sessions_screen_until_handled)), repeatCount) { repeatCount = it }
            if (repeatCount != 0) {
                RowDivider()
                PickerRow(localized(R.string.sessions_screen_interval), listOf(1.0 to localized(R.string.sessions_screen_1_minute), 2.0 to localized(R.string.sessions_screen_2_minutes), 5.0 to localized(R.string.sessions_screen_5_minutes)), repeatMin) { repeatMin = it }
            }
            RowDivider()
            ToggleRow(localized(R.string.sessions_screen_silence_everything_at_night), quietAll) { quietAll = it }
        }

        SheetSection(
            header = localized(R.string.sessions_screen_privacy),
            footer = levelNote ?: localized(R.string.sessions_screen_this_level_is_stored_on_your_computer),
        ) {
            PickerRow(localized(R.string.sessions_screen_show_on_screen), listOf("tool" to localized(R.string.sessions_screen_tool_only), "project" to localized(R.string.sessions_screen_project_and_action), "detail" to localized(R.string.sessions_screen_detailed_with_commands)), contentLevel) { v ->
                contentLevel = v
                scope.launch { levelNote = client.setContentLevel(v) ?: localized(R.string.sessions_screen_changed_your_computer_will_send_at_this) }
            }
        }

        SheetSection(header = localized(R.string.sessions_screen_rest), footer = localized(R.string.sessions_screen_when_nothing_is_running_on_your_computer)) {
            StepperRow(localized(R.string.sessions_screen_just_finished_min, restJustDone.toInt()), restJustDone, 1.0..30.0) { restJustDone = it }
            RowDivider()
            StepperRow(localized(R.string.sessions_screen_dozing_after_min_idle, restDoze.toInt()), restDoze, 10.0..120.0, step = 5.0) { restDoze = it }
            RowDivider()
            StepperRow(localized(R.string.sessions_screen_sleeping_after_min_idle, restSleep.toInt()), restSleep, 30.0..480.0, step = 30.0) { restSleep = it }
        }

        if (muted.isNotEmpty() || hidden.isNotEmpty()) {
            SheetSection(header = localized(R.string.sessions_screen_muted_hidden_projects)) {
                (muted + hidden).sorted().forEachIndexed { i, p ->
                    if (i > 0) RowDivider()
                    SheetRow {
                        Text(p, color = Sheet.text, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                        Text(if (p in hidden) localized(R.string.sessions_screen_hidden) else localized(R.string.sessions_screen_muted), color = Sheet.dim, fontSize = 15.sp)
                        Spacer(Modifier.width(6.dp))
                        LinkText(localized(R.string.sessions_screen_restore)) {
                            muted = muted - p
                            hidden = hidden - p
                            SessionAlerts.setList(K.mutedProjects, muted)
                            SessionAlerts.setList(K.hiddenProjects, hidden)
                        }
                    }
                }
            }
        }
    }
}

/** 一种状态一行：点名字试震动，后面是震动、声音两个开关 */
@Composable
private fun KindRow(type: String, name: String, defVibrate: Boolean, defSound: Boolean) {
    var vibrate by boolPref(K.vibrate(type), defVibrate)
    var sound by boolPref(K.sound(type), defSound)
    val colors = SwitchDefaults.colors(checkedTrackColor = Sheet.green, checkedThumbColor = Color.White)
    SheetRow {
        Text(
            name, color = Sheet.text, fontSize = 16.sp,
            modifier = Modifier.weight(1f).clickable(interactionSource = null, indication = null) {
                when (type) {
                    "started" -> Haptics.taskStarted()
                    "done" -> Haptics.taskDone()
                    "aborted" -> Haptics.taskAborted()
                    "needsAction" -> Haptics.taskNeedsPermission()
                    "stalled" -> Haptics.taskStalled()
                    "failed" -> Haptics.taskFailed()
                }
            }.padding(vertical = 6.dp),
        )
        Switch(vibrate, onCheckedChange = { vibrate = it }, colors = colors, modifier = Modifier.scale(0.8f))
        Icon(Icons.Filled.Vibration, localized(R.string.sessions_screen_vibration), tint = Sheet.dim, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(6.dp))
        Switch(sound, onCheckedChange = { sound = it }, colors = colors, modifier = Modifier.scale(0.8f))
        Icon(Icons.AutoMirrored.Filled.VolumeUp, localized(R.string.sessions_screen_sound), tint = Sheet.dim, modifier = Modifier.size(18.dp))
    }
}
