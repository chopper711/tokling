package com.tokenpet.featuremain

import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.tokenpet.core.AISession
import com.tokenpet.core.Fmt
import com.tokenpet.core.SessionText
import com.tokenpet.core.Theme
import com.tokenpet.core.hex
import com.tokenpet.data.SessionFeed
import com.tokenpet.notify.SessionAlerts
import com.tokenpet.notify.ToolColor
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.PetBrain
import com.tokenpet.pet.RestTier
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import kotlin.math.abs
import kotlin.math.roundToInt

private class BarLine(val text: String, val color: Color, val urgent: Boolean = false)

/**
 * 眼睛下方的状态条：显示眼睛正跟着的那个会话；没任务时显示刚完成的或今日战绩。点一下打开会话列表。
 * 有多个活跃会话时左右滑切换显示哪个（眼睛仍然跟最紧急的），半分钟没动就回到自动。
 *
 * @param urgentOnly 纯净版：有新动态才露出来，碰一下屏幕就收起，等下一条动态
 * @param dismissToken 纯净版里每碰一次屏幕加 1
 */
@Composable
internal fun SessionBar(
    feed: SessionFeed,
    theme: Theme,
    brain: PetBrain,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
    urgentOnly: Boolean = false,
    dismissToken: Int = 0,
    onClick: () -> Unit,
) {
    PrefWatch.version // 录屏开关一变就重画，不用等下一条数据
    val now = rememberNow(1000)

    // 最新一条算“动态”的事件：开始、完成、等你、出错、卡住……不算进度刷新、重放和静音的
    val latestSeq = feed.recent.firstOrNull { it.type != "progress" && it.type != "ended" && it.replayed != true && it.quiet != true }?.seq
    // 纯净版：这条动态已经看过了。进纯净版之前的旧动态不算
    var dismissedSeq by remember { mutableStateOf(latestSeq ?: -1) }
    LaunchedEffect(dismissToken) { dismissedSeq = latestSeq ?: -1 }
    val hasNews = latestSeq != null && latestSeq != dismissedSeq

    // 手动切到的会话；null = 自动（跟眼睛一样挑最紧急的）
    var pinned by remember { mutableStateOf<String?>(null) }
    var pinnedAt by remember { mutableLongStateOf(0L) }

    val visible = feed.sessions.filter { !SessionAlerts.isHidden(it) }
    // 能切到的几页：第一页是自动（眼睛跟着的），后面是其余的活跃会话
    val active = visible.filter { it.isActive }
    val pages: List<String?> = if (active.size <= 1) {
        listOf(null)
    } else {
        // 两个以上在等你时，自动页是汇总，不代表某一个会话，所以每个会话都单独列
        val waiting = active.count { it.state == "needsAction" }
        listOf<String?>(null) + (if (waiting >= 2) active else active.drop(1)).map { it.key }
    }
    val idx = if (pinned != null && now.toEpochMilli() - pinnedAt < 30_000) pages.indexOf(pinned).coerceAtLeast(0) else 0

    val line = barLine(feed, visible, pages[idx], now, brain.restTier, theme, compact) ?: return
    if (urgentOnly && !hasNews) return

    val scope = rememberCoroutineScope()
    val dens = LocalDensity.current.density
    val dragX = remember { Animatable(0f) }
    var total by remember { mutableFloatStateOf(0f) }
    val drag = rememberDraggableState { dx ->
        total += dx
        scope.launch { dragX.snapTo(total) }
    }
    val edge = if (line.urgent) theme.warn else line.color
    Row(
        modifier
            .offset { IntOffset((dragX.value * 0.35f).roundToInt(), 0) }
            .clip(CircleShape)
            .background(theme.card.copy(alpha = theme.card.alpha * 0.7f))
            .border(1.dp, edge.copy(alpha = 0.35f), CircleShape)
            .draggable(
                drag, Orientation.Horizontal, enabled = pages.size > 1,
                onDragStarted = { total = 0f },
                onDragStopped = {
                    val moved = total / dens
                    total = 0f
                    if (abs(moved) > 30) {
                        val n = pages.size
                        pinned = pages[(idx + (if (moved < 0) 1 else -1) + n) % n]
                        pinnedAt = System.currentTimeMillis()
                        Haptics.detent()
                    }
                    dragX.animateTo(0f, spring(dampingRatio = 0.8f, stiffness = 440f))
                },
            )
            .tap(onClick)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(line.color))
        T(
            line.text, if (compact) 11f else 12f, if (line.urgent) theme.warn else theme.text.copy(alpha = 0.85f),
            weight = FontWeight.SemiBold, shrink = 0.75f, modifier = Modifier.weight(1f, fill = false),
        )
        if (pages.size > 1) {
            // 第几个：小点，当前这个拉长
            Row(Modifier.padding(start = 2.dp), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
                for (i in pages.indices) {
                    Box(
                        Modifier.size(if (i == idx) 9.dp else 4.dp, 4.dp).clip(CircleShape)
                            .background(if (i == idx) line.color else theme.dim.copy(alpha = 0.45f)),
                    )
                }
            }
        }
    }
}

private fun barLine(
    feed: SessionFeed, list: List<AISession>, key: String?, now: Instant, restTier: RestTier?, theme: Theme, compact: Boolean,
): BarLine? {
    if (!feed.supported) return null
    if (key != null) list.firstOrNull { it.key == key }?.let { return sessionLine(feed, it, now, 0, compact) }
    val waiting = list.count { it.state == "needsAction" }
    if (waiting >= 2) return BarLine(localizedQuantity(R.plurals.session_bar_sessions_need_you, waiting, waiting), theme.warn, urgent = true)
    list.firstOrNull { it.isActive }?.let { return sessionLine(feed, it, now, list.count { s -> s.isActive } - 1, compact) }
    // 休息
    if (restTier == RestTier.JustDone) {
        val s = list.firstOrNull { it.last != null }
        val l = s?.last
        if (s != null && l != null) {
            val verb = when (l.outcome) { "done" -> localized(R.string.session_bar_done); "aborted" -> localized(R.string.session_bar_interrupted); else -> localized(R.string.session_bar_stopped) }
            var t = localized(R.string.session_bar_took, SessionText.titled(s, if (compact) 9 else 12), verb, SessionText.duration(l.durationSec))
            if (l.tokens > 0) t += " · ${Fmt.tokens(l.tokens)} token"
            return BarLine(t, hex(ToolColor.hex(s.tool)))
        }
    }
    if (restTier == RestTier.Doze || restTier == RestTier.Sleep) return null // 打瞌睡和睡觉时状态条隐去
    val today = feed.state?.today
    if (today == null || today.turnsDone <= 0) return BarLine(localized(R.string.session_bar_nothing_running_on_your_computer), theme.dim)
    return BarLine(localized(R.string.session_bar_turns_today_ai_worked, today.turnsDone, SessionText.duration(today.workSec)), theme.dataColor)
}

private fun sessionLine(feed: SessionFeed, s: AISession, now: Instant, others: Int, compact: Boolean): BarLine {
    val color = hex(ToolColor.hex(s.tool))
    val name = SessionText.titled(s, if (compact) 9 else 12)
    return when (s.state) {
        "needsAction" -> BarLine(
            "⚠ $name ${SessionText.phase(s)}" + (if (s.need == "permission") Fmt.detail(SessionText.action(s.action)) else ""), color, urgent = true,
        )
        "failed", "stalled" -> BarLine("$name ${SessionText.phase(s)}", color, urgent = s.state == "failed")
        else -> {
            val parts = mutableListOf(name, SessionText.phase(s))
            feed.local(s.turnStart)?.let { parts += SessionText.clock(Duration.between(it, now).toMillis() / 1000.0) }
            s.turn?.tokens?.takeIf { it > 0 }?.let { parts += Fmt.tokens(it) + " token" }
            if (others > 0 && !compact) parts += localized(R.string.session_bar_more_running, others)
            BarLine(parts.joinToString(" · "), color)
        }
    }
}
