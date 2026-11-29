package com.tokenpet.featuremain

import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import android.graphics.BlurMaskFilter
import android.graphics.Paint
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseOut
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.outlined.Verified
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.tokenpet.core.Balance
import com.tokenpet.core.DisplayPrefs
import com.tokenpet.core.Fmt
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.Theme
import com.tokenpet.core.UsageSummary
import com.tokenpet.core.pace
import com.tokenpet.core.parseIsoDate
import com.tokenpet.pet.Haptics
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 点一下，不要水波纹（面板上的点按都没有按压效果，和 iOS 一致） */
internal fun Modifier.tap(onClick: () -> Unit): Modifier = composed {
    clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClick)
}

/** 30 根柱子的总宽，右栏都按它对齐 */
private val sideW: Dp = (30 * 3.5 + 29 * 1.5).dp

/** 月费：跟在套餐胶囊后面的小字，比如 "$100/月" */
internal fun feeText(p: ProviderSnapshot): String? {
    if (p.kind != "subscription") return null
    val m = p.monthlyPriceUSD ?: return null
    return if (m > 0) localized(R.string.provider_card_mo, Fmt.price(m)) else if (p.plan == "Free" || p.plan == "免费") null else localized(R.string.provider_card_free)
}

/** 额度分组：两个以内一组；多了先按“Gemini / Claude/GPT”这种前缀分，分不开就两个一组 */
private fun quotaGroups(ws: List<QuotaWindow>): List<List<QuotaWindow>> {
    if (ws.size <= 2) return listOf(ws)
    val map = LinkedHashMap<String, MutableList<QuotaWindow>>()
    for (w in ws) {
        var k = w.label
        for (suf in listOf(localized(R.string.provider_card_5_hour), localized(R.string.provider_card_weekly))) if (k.endsWith(suf)) k = k.dropLast(suf.length)
        map.getOrPut(k) { mutableListOf() }.add(w)
    }
    val byPrefix = map.values.toList()
    if (byPrefix.size > 1 && byPrefix.size < ws.size && byPrefix.all { it.size <= 2 }) return byPrefix
    return ws.chunked(2)
}

@Composable
internal fun ProviderCard(
    provider: ProviderSnapshot,
    theme: Theme,
    active: Boolean,
    modifier: Modifier = Modifier,
    onRingTap: (QuotaWindow) -> Unit = {},
    /** 额度环翻到头还往外划：-1 往前一家，1 往后一家 */
    onEdgeSwipe: (Int) -> Unit = {},
) {
    var replay by remember { mutableIntStateOf(0) }
    /** 额度超过两个时分组显示，当前看第几组 */
    var group by remember { mutableIntStateOf(0) }
    LaunchedEffect(active) { if (active) replay += 1 }

    Column(
        modifier.fillMaxSize().card(theme).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(Modifier.height(24.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            T(provider.name, 19f, theme.text, weight = FontWeight.Bold)
            provider.plan?.let { plan ->
                T(
                    plan, 11f, theme.dataColor, weight = FontWeight.Bold,
                    modifier = Modifier.border(1.dp, theme.dataColor.copy(alpha = 0.7f), CircleShape).padding(horizontal = 7.dp, vertical = 2.dp),
                )
            }
            feeText(provider)?.let { T(it, 12f, theme.dim, weight = FontWeight.SemiBold) }
        }

        if (provider.status != "ok" && provider.windows.isEmpty() && provider.balance == null) {
            Spacer(Modifier.weight(1f))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Ic(Icons.Outlined.WarningAmber, theme.dim, 16.dp)
                T(provider.error ?: localized(R.string.provider_card_no_data_yet), 13f, theme.dim, maxLines = 2)
            }
            Spacer(Modifier.weight(1f))
        } else if (provider.balance != null) {
            Box(Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.CenterStart) { BalanceBlock(provider.balance!!, theme) }
        } else if (provider.windows.isEmpty()) {
            // 横屏高度有限：额度环在左，今天的用量和 30 天柱状图在右
            Row(Modifier.weight(1f).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                QuotaMissing(provider.error, theme)
                provider.usage?.let { u ->
                    Spacer(Modifier.weight(1f).widthIn(min = 16.dp))
                    UsageStrip(u, theme)
                }
            }
        } else {
            BoxWithConstraints(Modifier.weight(1f).fillMaxWidth()) {
                RingsRow(
                    provider, theme, maxWidth, maxHeight, group, replay,
                    onGroup = { group = it; replay += 1 },
                    onRing = { w ->
                        Haptics.ringSweep(w.usedPercent)
                        replay += 1
                        onRingTap(w)
                    },
                    onEdgeSwipe = onEdgeSwipe,
                )
            }
        }
        CardFooter(provider, theme)
    }
}

/** 左边当前一组额度环（多组时左右划切换），右边柱状图或全部额度一览 */
@Composable
private fun RingsRow(
    provider: ProviderSnapshot, theme: Theme, width: Dp, height: Dp, group: Int, replay: Int,
    onGroup: (Int) -> Unit, onRing: (QuotaWindow) -> Unit, onEdgeSwipe: (Int) -> Unit,
) {
    val gs = quotaGroups(provider.windows)
    val gi = min(group, gs.size - 1)
    val cur = gs[gi]
    val paged = gs.size > 1
    // 环的直径同时受卡片高度和宽度限制；右边留一块放柱状图或额度一览
    val n = max(1, cur.size)
    val twoLine = provider.windows.any { it.label.contains(localized(R.string.provider_card_5_hour)) || it.label.contains(localized(R.string.provider_card_weekly)) }
    val labels = 42f + (if (twoLine) 15f else 0f) + (if (paged) 12f else 0f)
    val byHeight = min(96f, height.value - labels)
    val side = provider.usage != null || paged
    val byWidth = (width.value - (if (side) sideW.value + 16f else 0f) - (n - 1) * 10f) / n - 24f
    val d = max(50f, min(byHeight, byWidth)).dp

    val dens = LocalDensity.current.density
    var drag by remember { mutableFloatStateOf(0f) }
    val dragState = rememberDraggableState { drag += it }
    Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Column(
            (if (side) Modifier else Modifier.weight(1f)).draggable(
                dragState, Orientation.Horizontal, enabled = paged,
                onDragStopped = { v ->
                    val dx = (drag + v * 0.2f) / dens
                    drag = 0f
                    if (abs(dx) > 40) {
                        val dir = if (dx < 0) 1 else -1
                        val ng = gi + dir
                        if (ng < 0 || ng >= gs.size) {
                            onEdgeSwipe(dir)
                        } else {
                            Haptics.tick()
                            onGroup(ng)
                        }
                    }
                },
            ),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            key(gi) {
                Row(
                    Modifier.offset { IntOffset((drag * 0.35f).roundToInt(), 0) },
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    for (w in cur) key(w.id) { QuotaRing(w, theme, diameter = d, replay = replay, onTap = { onRing(w) }) }
                }
            }
            if (paged) {
                Row(Modifier.height(6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                    for (i in gs.indices) {
                        Box(
                            Modifier.size(if (i == gi) 14.dp else 5.dp, 5.dp).clip(CircleShape)
                                .background(if (i == gi) theme.dataColor else theme.dim.copy(alpha = 0.35f)),
                        )
                    }
                }
            }
        }
        if (side) {
            Spacer(Modifier.weight(1f))
            val u = provider.usage
            if (u != null) {
                UsageStrip(u, theme)
            } else {
                WindowsOverview(gs, gi, theme, Modifier.width(sideW)) { i ->
                    Haptics.tick()
                    onGroup(i)
                }
            }
        }
    }
}

/** 卡片底部固定留一行：来源或“沿用旧数据”的说明；没有也占位，各卡片版式才对得齐 */
@Composable
private fun CardFooter(provider: ProviderSnapshot, theme: Theme) {
    val now = rememberNow(20_000)
    Row(Modifier.height(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        val note = provider.note
        val source = provider.source
        if (note != null) {
            Ic(Icons.Filled.History, theme.dim, 11.dp)
            T(note, 10f, theme.dim)
        } else if (source != null) {
            // 数据从哪个接口来、什么时候取的。让人知道这些数是真的
            Ic(if (provider.status == "ok") Icons.Outlined.Verified else Icons.Outlined.WarningAmber, theme.dim, 11.dp)
            T("$source · ${Fmt.ago(parseIsoDate(provider.updatedAt), now)}", 10f, theme.dim, shrink = 0.8f)
        }
    }
}

/** 没有本地用量的订阅（Antigravity）右边放全部额度一览：每个额度一条细进度条；点哪组左边就切到哪组 */
@Composable
private fun WindowsOverview(groups: List<List<QuotaWindow>>, current: Int, theme: Theme, modifier: Modifier, onPick: (Int) -> Unit) {
    PrefWatch.version
    Column(modifier, verticalArrangement = Arrangement.spacedBy(7.dp)) {
        groups.forEachIndexed { i, g ->
            val on = i == current
            Column(
                Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(theme.dataColor.copy(alpha = if (on) 0.1f else 0f))
                    .tap { onPick(i) }.padding(6.dp),
                verticalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                for (w in g) {
                    val pct = w.usedPercent.coerceIn(0.0, 100.0)
                    val shown = if (DisplayPrefs.showUsed) pct else 100 - pct
                    val color = if (pct >= 85) theme.warn else if (pct >= 60) theme.gold else theme.dataColor
                    Row(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
                        T(
                            w.label, 9.5f, if (on) theme.text else theme.dim, weight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                            shrink = 0.75f, modifier = Modifier.weight(1f),
                        )
                        T("${DisplayPrefs.number(pct)}${DisplayPrefs.unit}", 9.5f, theme.text.copy(alpha = if (on) 1f else 0.7f), weight = FontWeight.Bold)
                    }
                    Box(Modifier.fillMaxWidth().height(4.dp).clip(CircleShape).background(theme.dim.copy(alpha = 0.15f))) {
                        Box(
                            Modifier.fillMaxWidth((shown / 100).toFloat()).height(4.dp).clip(CircleShape)
                                .background(color.copy(alpha = if (on) 1f else 0.55f)),
                        )
                    }
                }
            }
        }
    }
}

// ---- 额度环

@Composable
internal fun QuotaRing(
    window: QuotaWindow,
    theme: Theme,
    compact: Boolean = false,
    diameter: Dp? = null, // 不传就用默认大小
    replay: Int = 0,
    onTap: (() -> Unit)? = null,
) {
    PrefWatch.version
    val pct = window.usedPercent.coerceIn(0.0, 100.0)
    val color = if (pct >= 85) theme.warn else if (pct >= 60) theme.gold else theme.dataColor
    val d = diameter ?: if (compact) 54.dp else 74.dp
    val lw = max(7f, d.value * 0.115f).dp
    val showUsed = DisplayPrefs.showUsed
    val now = rememberNow(30_000)
    val pace = window.pace(now)

    // 每次出现、被点、数字变了都从 0 重新跑一遍
    val progress = remember { Animatable(0f) }
    LaunchedEffect(replay, window.usedPercent) {
        progress.snapTo(0f)
        progress.animateTo(pct.toFloat(), tween(900, easing = EaseOut))
    }
    val glow = remember { Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND } }

    val labelW = d + if (compact) 16.dp else 24.dp
    Column(Modifier.widthIn(min = d), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.size(d).then(if (onTap != null) Modifier.tap(onTap) else Modifier), contentAlignment = Alignment.Center) {
            Canvas(Modifier.fillMaxSize()) {
                val lwPx = lw.toPx()
                val r = size.minDimension / 2
                drawCircle(theme.dim.copy(alpha = 0.13f), r, style = Stroke(lwPx))
                // 底轨上一圈细刻度，像仪表
                drawCircle(
                    theme.dim.copy(alpha = 0.22f), r - lwPx / 2 - 3.dp.toPx(),
                    style = Stroke(1.5.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(1.dp.toPx(), 5.dp.toPx()))),
                )
                // 弧长跟中间的数字一致（剩余或已用）
                val p = progress.value
                val frac = (if (showUsed) p else max(0f, 100 - p)) / 100
                if (frac > 0.001f) {
                    if (!theme.isLight) {
                        drawIntoCanvas { cv ->
                            glow.strokeWidth = lwPx
                            glow.color = color.copy(alpha = 0.7f).toArgb()
                            glow.maskFilter = BlurMaskFilter(6.dp.toPx(), BlurMaskFilter.Blur.NORMAL)
                            cv.nativeCanvas.drawArc(0f, 0f, size.width, size.height, -90f, 360 * frac, false, glow)
                        }
                    }
                    drawArc(color, -90f, 360 * frac, false, style = Stroke(lwPx, cap = StrokeCap.Round))
                }
                // 均匀节奏刻度：均匀用的话此刻应该还剩这么多；弧短于刻度 = 用快了
                if (pace != null) {
                    val mark = ((if (showUsed) pace.expected else 100 - pace.expected) / 100).toFloat()
                    val from = max(0f, mark - 0.006f)
                    val to = min(1f, mark + 0.006f)
                    drawArc(
                        theme.text.copy(alpha = 0.9f), -90f + 360 * from, 360 * (to - from), false,
                        style = Stroke(lwPx + 5.dp.toPx(), cap = StrokeCap.Butt),
                    )
                }
            }
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy((-2).dp)) {
                T("${DisplayPrefs.number(pct)}", max(17f, d.value * 0.31f), theme.text, weight = FontWeight.Black)
                T(DisplayPrefs.unit, max(10f, d.value * 0.12f), theme.dim, weight = FontWeight.Medium)
            }
        }
        // "Claude/GPT 本周" 这类长标签拆成两行，免得挤到隔壁
        T(
            window.label.replace(localized(R.string.provider_card_5_hour), localized(R.string.provider_card_5_hour_f0ca3c)).replace(localized(R.string.provider_card_weekly), localized(R.string.provider_card_weekly_052bcd)), if (compact) 10f else 12f, theme.text,
            weight = FontWeight.SemiBold, maxLines = 2, align = TextAlign.Center, modifier = Modifier.width(labelW),
        )
        val size = if (compact) 10f else 10.5f
        val out = pace?.runOut
        if (out != null) {
            // 照现在的速度撑不到重置
            T(localized(R.string.provider_card_runs_out_around, Fmt.clock(out, now)), size, theme.warn, weight = FontWeight.SemiBold, align = TextAlign.Center, shrink = 0.8f, modifier = Modifier.width(labelW))
        } else if (pace?.leftover == true) {
            T(localized(R.string.provider_card_resets_soon_use_it_up), size, theme.text.copy(alpha = 0.75f), align = TextAlign.Center, shrink = 0.8f, modifier = Modifier.width(labelW))
        } else {
            T(DisplayPrefs.reset(window.resetDate, now, short = compact), size, theme.dim, align = TextAlign.Center, shrink = 0.8f, modifier = Modifier.width(labelW))
        }
    }
}

// ---- 30 天柱状图

@Composable
internal fun UsageStrip(usage: UsageSummary, theme: Theme) {
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            T(localized(R.string.insight_sheets_today), 10.5f, theme.dim, modifier = Modifier.alignByBaseline())
            T(Fmt.tokens(usage.today.tokens), 16f, theme.text, weight = FontWeight.Bold, modifier = Modifier.alignByBaseline())
            T("≈ ${Fmt.usd(usage.today.costUSD)}", 11.5f, theme.dim, weight = FontWeight.SemiBold, modifier = Modifier.alignByBaseline())
        }
        val maxT = max(1.0, usage.daily.maxOfOrNull { it.tokens } ?: 1.0)
        Canvas(Modifier.size(sideW, 56.dp)) {
            val bw = 3.5.dp.toPx()
            val step = bw + 1.5.dp.toPx()
            val radius = CornerRadius(1.2.dp.toPx())
            usage.daily.forEachIndexed { i, day ->
                val k = (day.tokens / maxT).toFloat()
                val h = max(2f, 54 * k).dp.toPx()
                drawRoundRect(
                    if (i == usage.daily.size - 1) theme.gold else theme.dataColor.copy(alpha = 0.3f + 0.55f * k),
                    Offset(i * step, size.height - h), Size(bw, h), radius,
                )
            }
        }
        // 近 30 天按 API 标价折算多少钱
        T(localized(R.string.provider_card_tokens_in_30_days, Fmt.tokens(usage.last30d.tokens)), 10f, theme.dim)
        if (usage.last30d.costUSD > 0) {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                T(localized(R.string.provider_card_at_api_prices), 10f, theme.dim, modifier = Modifier.alignByBaseline())
                T(Fmt.usd(usage.last30d.costUSD), 14f, theme.gold, weight = FontWeight.Black, modifier = Modifier.alignByBaseline())
            }
        }
    }
}

@Composable
private fun BalanceBlock(balance: Balance, theme: Theme) {
    // 左边余额大数，右边明细；右栏和其他卡片的柱状图右边线对齐
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            T(localized(R.string.provider_card_account_balance), 12f, theme.dim)
            T(
                Fmt.money(balance.amount, balance.currency), 32f, if (balance.amount < 10) theme.warn else theme.text,
                weight = FontWeight.Bold, shrink = 0.6f,
            )
        }
        Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            balance.detail?.let { T(it, 12f, theme.dim) }
            val days = balance.trackedDays
            if (days != null && days > 0) {
                // 余额接口没有“花了多少”，这是小助手按余额下降累计出来的
                val today = balance.spentToday ?: 0.0
                DetailPair(localized(R.string.provider_card_spent_today), Fmt.money(today, balance.currency), today > 0, theme)
                if (days >= 2) {
                    val spent = balance.spent30d ?: 0.0
                    DetailPair(localizedQuantity(R.plurals.provider_card_last_days, min(30.0, days).toInt(), min(30.0, days).toInt()), Fmt.money(spent, balance.currency), spent > 0, theme)
                }
            }
        }
    }
}

@Composable
private fun DetailPair(label: String, value: String, highlight: Boolean, theme: Theme) {
    Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        T(label, 10f, theme.dim)
        T(value, 15f, if (highlight) theme.text else theme.dim, weight = if (highlight) FontWeight.SemiBold else FontWeight.Normal)
    }
}

/** 额度暂时读不到：说清楚原因，不留一块空白 */
@Composable
private fun QuotaMissing(message: String?, theme: Theme) {
    Column(Modifier.widthIn(max = 200.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Ic(Icons.Filled.Speed, theme.dim, 28.dp)
        T(localized(R.string.provider_card_can_t_read_quota_for_now), 14f, theme.text, weight = FontWeight.SemiBold)
        T(message ?: localized(R.string.provider_card_the_helper_on_your_computer_hasn_t), 11f, theme.dim, maxLines = 2)
        T(localized(R.string.provider_card_usage_and_costs_are_still_tracked), 10f, theme.dim.copy(alpha = 0.8f))
    }
}
