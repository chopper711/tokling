package com.tokenpet.featuremain

import com.tokenpet.core.AppLanguage
import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.ChevronRight
import androidx.compose.material.icons.filled.IosShare
import androidx.compose.material.icons.filled.MonitorHeart
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material.icons.filled.Visibility
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.tokenpet.core.Fmt
import com.tokenpet.core.Privacy
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.SessionText
import com.tokenpet.core.Theme
import com.tokenpet.core.TopProject
import com.tokenpet.core.Totals
import com.tokenpet.core.hex
import com.tokenpet.core.parseIsoDate
import com.tokenpet.data.ConnectionState
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.notify.SessionAlerts
import com.tokenpet.notify.ToolColor
import com.tokenpet.pet.Haptics
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.abs
import kotlin.math.max

private val CHAT_LABEL get() = localized(R.string.dashboard_chat)
private val NEW_CHAT_LABEL get() = localized(R.string.dashboard_put_ai_to_work)

/** 面板上发生的、宠物需要知道的事 */
internal sealed interface DashEvent {
    data object PageChanged : DashEvent
    data object RingTapped : DashEvent
    data object SavingsTapped : DashEvent

    /** 右边正在看哪家服务（“现场”页为 null）：宠物按这一家的额度出表情 */
    data class Focus(val id: String?) : DashEvent
}

/** 右侧面板：省了多少 + “现场”页和服务商卡片轮播 + 底部状态 */
@Composable
internal fun DashboardView(
    client: HelperClient,
    /** 电脑上的 AI 会话；小助手支持会话时，轮播第一页是“现场” */
    feed: SessionFeed,
    theme: Theme,
    modifier: Modifier = Modifier,
    onSettings: () -> Unit,
    onChat: (() -> Unit)?,
    pendingApprovals: Int,
    chatRunning: Boolean,
    approvalCard: @Composable () -> Unit,
    onRefresh: () -> Unit,
    onMinimal: () -> Unit,
    onShare: () -> Unit,
    onStatus: () -> Unit,
    onInsights: () -> Unit,
    onQuota: (ProviderSnapshot, QuotaWindow) -> Unit,
    onEvent: (DashEvent) -> Unit,
) {
    val snap = client.snapshot
    val showLive = feed.supported
    val pageCount = snap.providers.size + if (showLive) 1 else 0
    var page by remember { mutableIntStateOf(0) }
    var lastTouch by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val count by rememberUpdatedState(pageCount)
    val send by rememberUpdatedState(onEvent)

    // 当前这一页是哪家服务
    val focusedId = snap.providers.getOrNull(page - if (showLive) 1 else 0)?.id

    val seen = remember { arrayOf<Any?>(pageCount, showLive, page) }
    LaunchedEffect(pageCount) {
        if (seen[0] != pageCount) {
            seen[0] = pageCount
            if (page >= pageCount) page = 0
        }
    }
    // “现场”页出现时翻到它（连上电脑、演示开始）；消失时当前看的服务商页不跳
    LaunchedEffect(showLive) {
        if (seen[1] != showLive) {
            seen[1] = showLive
            page = if (showLive) 0 else (page - 1).coerceIn(0, max(0, pageCount - 1))
        }
    }
    LaunchedEffect(page) {
        if (seen[2] != page) {
            seen[2] = page
            send(DashEvent.PageChanged)
        }
    }
    LaunchedEffect(focusedId) { send(DashEvent.Focus(focusedId)) }
    // 一阵子没人碰就自动翻页
    LaunchedEffect(Unit) {
        while (true) {
            delay(9000)
            if (System.currentTimeMillis() - lastTouch > 15_000 && count > 1) page = (page + 1) % count
        }
    }

    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        val share by rememberUpdatedState(onShare)
        Box(
            Modifier.fillMaxWidth().pointerInput(Unit) {
                detectTapGestures(
                    onTap = { send(DashEvent.SavingsTapped) }, // 点省钱的数字：宠物撒一把金币
                    onLongPress = { share() }, // 长按直接出分享卡
                )
            },
        ) {
            if (client.lightMode) LightModeHeader(snap.providers, theme) else SavingsHeader(snap.totals, theme, client.isDemo)
        }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            ProviderPager(
                snap.providers, if (showLive) feed else null, client, theme, page.coerceIn(0, max(0, pageCount - 1)),
                Modifier.fillMaxSize(),
                onChat = onChat, approvalCard = approvalCard,
                onPage = { page = it },
                onTouch = { lastTouch = System.currentTimeMillis() },
                onRingTap = { p, w ->
                    send(DashEvent.RingTapped)
                    onQuota(p, w)
                },
                onInsights = onInsights,
            )
            Box(Modifier.align(Alignment.BottomCenter).offset(y = 8.dp)) { PageDots(pageCount, page, theme) }
        }
        Box(Modifier.fillMaxWidth().height(36.dp), contentAlignment = Alignment.Center) {
            StatusBar(client, theme, onSettings, onRefresh, onMinimal, onShare, onStatus, onChat, pendingApprovals, chatRunning)
        }
    }
}

// ---- 省了多少

private fun goldBrush(theme: Theme) = Brush.verticalGradient(listOf(theme.gold, theme.gold.copy(alpha = 0.75f)))

@Composable
private fun goldShadow(theme: Theme): Shadow? =
    if (theme.isLight) null else Shadow(theme.gold.copy(alpha = 0.55f), Offset.Zero, with(LocalDensity.current) { 14.dp.toPx() })

/** 轻量模式（没连电脑，只在手机上填了 API Key）的顶部：余额合计 + 提示装电脑端 */
@Composable
private fun LightModeHeader(providers: List<ProviderSnapshot>, theme: Theme) {
    val bal = providers.mapNotNull { it.balance }
    val cny = bal.filter { it.currency == "CNY" }.sumOf { it.amount }
    val usd = bal.filter { it.currency != "CNY" }.sumOf { it.amount }
    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            T(localized(R.string.dashboard_api_balance_direct_from_phone), 13f, theme.dim, weight = FontWeight.Medium)
            T(
                if (cny > 0 || usd == 0.0) Fmt.money(cny, "CNY") else Fmt.money(usd, "USD"), 46f, theme.gold,
                weight = FontWeight.Black, shrink = 0.5f, brush = goldBrush(theme), shadow = goldShadow(theme),
            )
        }
        Column(Modifier.padding(bottom = 14.dp), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
            T(localized(R.string.dashboard_install_the_helper_on_your_computer), 11.5f, theme.dim)
            T(localized(R.string.dashboard_see_plan_quotas_and_get_done_alerts), 11.5f, theme.dim)
        }
    }
}

@Composable
private fun SavingsHeader(totals: Totals, theme: Theme, isDemo: Boolean) {
    val saved = totals.savedUSD
    // 数字从 0 滚上去，之后每次变化也滚过去
    val shown = remember { Animatable(0f) }
    LaunchedEffect(saved) { shown.animateTo(saved.toFloat(), spring(dampingRatio = 0.9f, stiffness = 27f)) }
    Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                T(if (saved >= 0) localized(R.string.dashboard_saved_in_30_days) else localized(R.string.dashboard_to_break_even), 13f, theme.dim, weight = FontWeight.Medium)
                if (isDemo) {
                    T(
                        localized(R.string.dashboard_demo_data), 10f, theme.accent, weight = FontWeight.Bold,
                        modifier = Modifier.clip(CircleShape).background(theme.accent.copy(alpha = 0.25f)).padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
            }
            Row(verticalAlignment = Alignment.Top) {
                T(
                    Fmt.usd(abs(shown.value.toDouble())), 46f, theme.gold, Modifier.weight(1f, fill = false), weight = FontWeight.Black, shrink = 0.5f,
                    brush = goldBrush(theme), shadow = goldShadow(theme),
                )
                // 回本倍数：订阅费 × 几（和分享卡同一个角标，小一号）
                if (totals.subscriptionUSD > 0) {
                    PayoffBadgeView(totals.last30dCostUSD / totals.subscriptionUSD, theme, Modifier.padding(start = 5.dp, top = 4.dp), scale = 0.8f)
                }
            }
        }
        // 省下的钱怎么算出来的：API 标价 − 订阅月费
        Column(Modifier.padding(bottom = 14.dp), horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(3.dp)) {
            T(localized(R.string.dashboard_at_api_prices, Fmt.usd(totals.last30dCostUSD)), 11.5f, theme.dim)
            T(localized(R.string.dashboard_plans_total_mo, Fmt.price(totals.subscriptionUSD)), 11.5f, theme.dim)
            T(localized(R.string.dashboard_list_price_estimate), 9.5f, theme.dim.copy(alpha = theme.dim.alpha * 0.7f))
        }
    }
}

// ---- 服务商轮播

@Composable
private fun PageDots(count: Int, page: Int, theme: Theme) {
    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        for (i in 0 until count) {
            val w by animateDpAsState(if (i == page) 14.dp else 5.dp, spring(dampingRatio = 0.8f, stiffness = 320f), label = "dot")
            Box(Modifier.size(w, 5.dp).clip(CircleShape).background(if (i == page) theme.dataColor else theme.dim.copy(alpha = 0.4f)))
        }
    }
}

@Composable
private fun ProviderPager(
    providers: List<ProviderSnapshot>,
    /** 不为空时第一页是“现场” */
    live: SessionFeed?,
    client: HelperClient,
    theme: Theme,
    page: Int,
    modifier: Modifier,
    onChat: (() -> Unit)?,
    approvalCard: @Composable () -> Unit,
    onPage: (Int) -> Unit,
    onTouch: () -> Unit,
    onRingTap: (ProviderSnapshot, QuotaWindow) -> Unit,
    onInsights: () -> Unit,
) {
    val first = if (live == null) 0 else 1
    val count = providers.size + first
    val curPage by rememberUpdatedState(page)
    val curCount by rememberUpdatedState(count)
    val scope = rememberCoroutineScope()
    // 轮播滑到哪了，单位是“页”；跟手时直接改，松手后弹到整页
    val pos = remember { Animatable(page.toFloat()) }
    val snapSpring = remember { spring<Float>(dampingRatio = 0.82f, stiffness = 224f) }
    LaunchedEffect(page) { pos.animateTo(page.toFloat(), snapSpring) }

    BoxWithConstraints(modifier.clipToBounds()) {
        val w = constraints.maxWidth.toFloat()
        val step = w + with(LocalDensity.current) { 16.dp.toPx() }
        var total by remember { mutableFloatStateOf(0f) }
        val drag = rememberDraggableState { dx ->
            total += dx
            // 两头拉不动时加阻尼
            val edge = (curPage == 0 && total > 0) || (curPage == curCount - 1 && total < 0)
            val shift = if (edge) total * 0.3f else total
            scope.launch { pos.snapTo(curPage - shift / step) }
        }
        Box(
            Modifier.fillMaxSize().draggable(
                drag, Orientation.Horizontal,
                onDragStarted = { total = 0f },
                onDragStopped = { v ->
                    onTouch()
                    val predicted = total + v * 0.2f
                    val threshold = w * 0.18f
                    var np = curPage
                    if (predicted < -threshold) np = (curPage + 1).coerceAtMost(curCount - 1)
                    if (predicted > threshold) np = (curPage - 1).coerceAtLeast(0)
                    total = 0f
                    if (np != curPage) {
                        Haptics.detent()
                        onPage(np)
                    } else {
                        pos.animateTo(curPage.toFloat(), snapSpring)
                    }
                },
            ),
        ) {
            if (live != null) {
                Box(Modifier.fillMaxSize().graphicsLayer {
                    translationX = (0 - pos.value) * step
                    alpha = if (abs(pos.value) <= 1.05f) 1f else 0f
                }) { LiveCard(live, theme, client, onInsights, onChat, approvalCard) }
            }
            providers.forEachIndexed { j, p ->
                val i = j + first
                key(p.id) {
                    Box(Modifier.fillMaxSize().graphicsLayer {
                        translationX = (i - pos.value) * step
                        alpha = if (abs(i - pos.value) <= 1.05f) 1f else 0f
                    }) {
                        ProviderCard(
                            p, theme, active = i == page,
                            onRingTap = { win -> onRingTap(p, win) },
                            onEdgeSwipe = { dir ->
                                // 额度环翻到头了再往外划：交给外面翻到隔壁服务
                                onTouch()
                                val np = (curPage + dir).coerceIn(0, curCount - 1)
                                if (np != curPage) {
                                    Haptics.detent()
                                    onPage(np)
                                }
                            },
                        )
                    }
                }
            }
        }
    }
}

// ---- 现场

/** 时长拆成“数字 + 单位”几段，数字大、单位小：2 时 36 分、23 分、40 秒 */
private fun durationParts(sec: Double): List<Pair<String, String>> {
    val s = max(0.0, sec).toInt()
    if (s < 60) return listOf(AppLanguage.number(s) to localized(R.string.dashboard_s))
    if (s < 3600) return listOf(AppLanguage.number(s / 60) to localized(R.string.dashboard_m))
    val m = s % 3600 / 60
    return if (m == 0) listOf(AppLanguage.number(s / 3600) to localized(R.string.dashboard_h)) else listOf(AppLanguage.number(s / 3600) to localized(R.string.dashboard_h), AppLanguage.number(m) to localized(R.string.dashboard_m))
}

/** “现场”页：电脑上的 AI 此刻在干什么、今天干了多少，下面是最近十条事件流水（设计文档 5.3） */
@Composable
private fun LiveCard(feed: SessionFeed, theme: Theme, client: HelperClient, onInsights: () -> Unit, onChat: (() -> Unit)?, approvalCard: @Composable () -> Unit) {
    PrefWatch.version // 录屏开关、隐藏的项目一变就重画，不用等下一条数据
    val list = feed.sessions.filter { !SessionAlerts.isHidden(it) }
    val running = list.count { it.state == "working" || it.state == "stalled" }
    val waiting = list.count { it.state == "needsAction" }
    val today = feed.today
    Column(
        Modifier.fillMaxSize().card(theme).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(Modifier.height(24.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T(localized(R.string.dashboard_live), 19f, theme.text, weight = FontWeight.Bold)
            LiveTag(theme, hot = running + waiting > 0)
            Spacer(Modifier.weight(1f))
            if (onChat != null) T(NEW_CHAT_LABEL, 12f, theme.accent, Modifier.clickable(onClick = onChat))
        }

        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            item { approvalCard() }
            if (client.isDemo && onChat != null) item {
                Column(Modifier.fillMaxWidth().clickable(onClick = onChat), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    T(localized(R.string.dashboard_remote_intro_title), 13f, theme.text, weight = FontWeight.SemiBold)
                    T(localized(R.string.dashboard_remote_intro_body), 11f, theme.dim, maxLines = 5)
                }
            }
            item {
                SpreadRow(6.dp, Modifier.fillMaxWidth()) {
                    LiveStat(listOf(AppLanguage.number(running) to localizedQuantity(R.plurals.dashboard_items, running)), localized(R.string.dashboard_running), if (running > 0) theme.dataColor else theme.dim, theme)
                    LiveStat(listOf(AppLanguage.number(waiting) to localizedQuantity(R.plurals.dashboard_items, waiting)), localized(R.string.dashboard_needs_you), if (waiting > 0) theme.warn else theme.dim, theme)
                    LiveStat(listOf(AppLanguage.number(today.turnsDone) to localizedQuantity(R.plurals.dashboard_runs, today.turnsDone)), localized(R.string.dashboard_done), theme.text, theme)
                    LiveStat(durationParts(today.workSec), localized(R.string.dashboard_ai_time), theme.gold, theme)
                    LiveStat(durationParts(today.longestTurnSec), localized(R.string.dashboard_longest), theme.text, theme)
                }
            }
            item {
                val top = client.snapshot.topProjectsToday
                if (!top.isNullOrEmpty()) {
                    TopProjectsLine(top, theme, Modifier.tap(onInsights))
                } else {
                    Row(Modifier.fillMaxWidth().tap(onInsights), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        Ic(Icons.Filled.BarChart, theme.dim, 13.dp)
                        T(localized(R.string.dashboard_cost_analysis_which_projects_the_money_went), 11f, theme.dim, weight = FontWeight.SemiBold)
                        Spacer(Modifier.weight(1f))
                        Ic(Icons.Filled.ChevronRight, theme.dim, 13.dp)
                    }
                }
            }
            item { Box(Modifier.fillMaxWidth().height(1.dp).background(theme.dataColor.copy(alpha = 0.12f))) }
            if (feed.recent.isEmpty()) {
                item { T(localized(R.string.dashboard_no_new_events_yet_they_ll_scroll), 11f, theme.dim, maxLines = 2) }
            }
            items(feed.recent, key = { it.seq }) { e -> EventLine(e, feed, theme, Modifier.animateItem()) }
        }
    }
}

/** “现场”页一行：今天最费钱的 3 个项目，横条按费用比例 */
@Composable
private fun TopProjectsLine(projects: List<TopProject>, theme: Theme, modifier: Modifier) {
    val maxCost = projects.maxOfOrNull { it.costUSD }?.takeIf { it > 0 } ?: 1.0
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        T(localized(R.string.dashboard_top_today), 10f, theme.dim, weight = FontWeight.SemiBold, maxLines = 2)
        for (p in projects.take(3)) {
            // 名字一行、金额加比例条一行，名字能占满整格
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T(Privacy.project(p.name) ?: p.name, 11f, theme.text, weight = FontWeight.SemiBold, shrink = 0.7f)
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    T(Fmt.usd(p.costUSD, decimals = p.costUSD < 10), 11f, theme.gold, weight = FontWeight.Bold)
                    Box(
                        Modifier.size(max(4f, (34 * p.costUSD / maxCost).toFloat()).dp, 3.dp).clip(CircleShape)
                            .background(theme.dataColor.copy(alpha = 0.7f)),
                    )
                }
            }
        }
        Ic(Icons.Filled.ChevronRight, theme.dim, 12.dp)
    }
}

/** 标题旁的 LIVE 小标：有任务在跑时圆点呼吸 */
@Composable
private fun LiveTag(theme: Theme, hot: Boolean) {
    val c = if (hot) theme.warn else theme.dim
    // 只在有任务时才跑循环动画；没任务时圆点不变，循环动画照样每帧刷新，白耗电
    val pulse = if (hot) {
        rememberInfiniteTransition(label = "live").animateFloat(
            1f, 0.35f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "pulse",
        ).value
    } else 1f
    Row(
        Modifier.border(1.dp, c.copy(alpha = c.alpha * 0.6f), CircleShape).padding(horizontal = 6.dp, vertical = 2.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(Modifier.size(6.dp).alpha(pulse).clip(CircleShape).background(c))
        T("LIVE", 9.5f, c, weight = FontWeight.Black, mono = true)
    }
}

@Composable
private fun LiveStat(value: List<Pair<String, String>>, label: String, color: Color, theme: Theme) {
    Column(
        Modifier.clip(RoundedCornerShape(10.dp)).background(theme.dataColor.copy(alpha = if (theme.isLight) 0.08f else 0.06f))
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Row(horizontalArrangement = Arrangement.spacedBy(1.dp)) {
            for ((num, unit) in value) {
                T(num, 20f, color, weight = FontWeight.Black, modifier = Modifier.alignByBaseline(), overflow = androidx.compose.ui.text.style.TextOverflow.Clip)
                T(unit, 10f, theme.dim, weight = FontWeight.SemiBold, modifier = Modifier.alignByBaseline().padding(end = 2.dp))
            }
        }
        T(label, 10f, theme.dim)
    }
}

private val eventClock: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm:ss")

/** 事件流水一行：时刻、工具色点、事件、项目、细节 */
@Composable
private fun EventLine(e: SessionEvent, feed: SessionFeed, theme: Theme, modifier: Modifier) {
    val tone = when (e.type) {
        "needsAction", "failed" -> theme.warn
        "done" -> theme.gold
        "started" -> theme.dataColor
        else -> theme.text.copy(alpha = 0.75f)
    }
    val at = feed.local(parseIsoDate(e.at)) ?: Instant.now()
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp)) {
        T(eventClock.format(at.atZone(ZoneId.systemDefault())), 10f, theme.dim, mono = true)
        Box(Modifier.size(6.dp).clip(CircleShape).background(hex(ToolColor.hex(e.session.tool))))
        T(SessionText.event(e.type), 11.5f, tone, weight = FontWeight.Bold, modifier = Modifier.width(34.dp))
        T(SessionText.name(e.session), 11.5f, theme.text.copy(alpha = 0.9f), weight = FontWeight.SemiBold, modifier = Modifier.weight(1f, fill = false))
        SessionText.eventDetail(e)?.let { T(it, 11f, theme.dim, modifier = Modifier.weight(1f, fill = false)) }
    }
}

// ---- 底部状态

@Composable
private fun StatusBar(
    client: HelperClient, theme: Theme,
    onSettings: () -> Unit, onRefresh: () -> Unit, onMinimal: () -> Unit, onShare: () -> Unit, onStatus: () -> Unit,
    onChat: (() -> Unit)?, pendingApprovals: Int, chatRunning: Boolean,
) {
    PrefWatch.version
    val now = rememberNow(20_000)
    val state = client.state
    val dot = when (state) {
        ConnectionState.Connected -> hex(0x3DFF8A)
        ConnectionState.Demo -> theme.accent
        ConnectionState.Searching -> theme.gold
        is ConnectionState.Offline -> theme.warn
    }
    val text = when (state) {
        ConnectionState.Demo ->
            if (client.lightMode) localized(R.string.dashboard_balances_only_updated, Fmt.ago(client.snapshot.generatedDate, now)) else localized(R.string.dashboard_demo_mode_connect_to_a_computer_in)
        ConnectionState.Searching -> localized(R.string.dashboard_looking_for_on_the_local_network, client.paired?.let { Privacy.host(it.name) } ?: localized(R.string.dashboard_computer))
        ConnectionState.Connected -> localized(R.string.dashboard_updated, Fmt.ago(client.snapshot.generatedDate, now))
        is ConnectionState.Offline -> state.message
    }
    // 各家状态里最坏的那个等级；没数据时算“查不到”
    val worst = client.snapshot.serviceStatus?.maxByOrNull { it.rank }?.level ?: "unknown"

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.size(7.dp).clip(CircleShape).background(dot))
        // 中间要留给页码点
        T(text.substringBefore(" · "), 11.5f, theme.dim, modifier = Modifier.weight(1f))
        if (onChat != null) {
            Row(Modifier.clip(CircleShape).background(theme.accent.copy(alpha = 0.15f))
                .clickable(onClick = onChat).padding(horizontal = 9.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                T(CHAT_LABEL, 13f, theme.accent, weight = FontWeight.Bold)
                if (pendingApprovals > 0) {
                    T(pendingApprovals.toString(), 11f, Color.White,
                        Modifier.background(Color(0xFFD64145), CircleShape).padding(horizontal = 4.dp))
                } else if (chatRunning) {
                    Box(Modifier.size(6.dp).background(theme.gold, CircleShape))
                }
            }
        }
        // 点按区放大了，最右边图标的视觉边仍对齐卡片右边
        Row(Modifier.offset(x = 10.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            StatusIcon(Icons.Filled.MonitorHeart, theme, { Haptics.button(); onStatus() }) {
                Box(Modifier.align(Alignment.TopEnd).offset(x = (-7).dp, y = 7.dp).size(6.dp).clip(CircleShape).background(statusColor(worst, theme)))
            }
            val spin = if (client.refreshing) {
                val a by rememberInfiniteTransition(label = "refresh").animateFloat(
                    0f, 360f, infiniteRepeatable(tween(900, easing = LinearEasing)), label = "spin",
                )
                a
            } else 0f
            StatusIcon(Icons.Filled.Refresh, theme, { Haptics.button(); onRefresh() }, rotation = spin)
            StatusIcon(Icons.Filled.IosShare, theme, { Haptics.button(); onShare() })
            StatusIcon(Icons.Filled.Visibility, theme, onMinimal)
            StatusIcon(Icons.Filled.Tune, theme, { Haptics.button(); onSettings() })
        }
    }
}

/** 底部图标按钮：36×36 的点按区，按下时稍微变暗 */
@Composable
private fun StatusIcon(
    icon: ImageVector, theme: Theme, onClick: () -> Unit, rotation: Float = 0f,
    badge: @Composable (androidx.compose.foundation.layout.BoxScope.() -> Unit)? = null,
) {
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    Box(
        Modifier.size(36.dp).alpha(if (pressed) 0.5f else 1f).clickable(src, indication = null, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Ic(icon, theme.dim, 18.dp, Modifier.rotate(rotation))
        badge?.invoke(this)
    }
}
