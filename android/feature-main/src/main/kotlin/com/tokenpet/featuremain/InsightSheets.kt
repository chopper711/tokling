package com.tokenpet.featuremain

import com.tokenpet.core.localized
import android.graphics.Paint
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Fmt
import com.tokenpet.core.Insights
import com.tokenpet.core.InsightsProject
import com.tokenpet.core.Pace
import com.tokenpet.core.Privacy
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.QuotaHistory
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.Theme
import com.tokenpet.core.hex
import com.tokenpet.core.pace
import com.tokenpet.core.parseIsoDate
import com.tokenpet.core.shortProviderName
import com.tokenpet.data.HelperClient
import com.tokenpet.notify.ToolColor
import com.tokenpet.pet.Haptics
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetRow
import com.tokenpet.uikit.SheetSection
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt

private val dayTime: DateTimeFormatter
    get() = DateTimeFormatter.ofPattern(localized(R.string.insight_sheets_mmm_d_hh_mm), com.tokenpet.core.AppLanguage.locale)
private val shortDay: DateTimeFormatter = DateTimeFormatter.ofPattern("M/d")
private val shortTime: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")

private fun Instant.fmt(f: DateTimeFormatter): String = f.format(atZone(ZoneId.systemDefault()))

/** 图表里的小字：直接用系统画笔写在画布上 */
private fun DrawScope.chartText(text: String, x: Float, y: Float, color: Color, align: Paint.Align = Paint.Align.LEFT, sizeDp: Float = 10f) {
    drawIntoCanvas { cv ->
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = color.toArgb()
        p.textSize = sizeDp.dp.toPx()
        p.textAlign = align
        cv.nativeCanvas.drawText(text, x, y, p)
    }
}

/** 分组标题 */
@Composable
private fun SectionTitle(text: String) {
    Text(text, color = Sheet.dim, fontSize = 13.sp, modifier = Modifier.padding(start = 14.dp, top = 10.dp))
}

// ---- 额度详情：消耗曲线

/** 点额度环打开：这个窗口从开始到现在用了多少、照现在的速度会不会提前用完 */
@Composable
internal fun QuotaDetailSheet(
    client: HelperClient, provider: ProviderSnapshot, window: QuotaWindow, theme: Theme,
    onDone: () -> Unit,
) {
    var history by remember { mutableStateOf<QuotaHistory?>(null) }
    var loaded by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        history = client.fetchQuotaHistory(provider.id, window)
        loaded = true
    }

    val now = remember { Instant.now() }
    val length = (window.windowMinutes ?: 300) * 60.0
    val reset = window.resetDate
    val start = reset?.minusSeconds(length.toLong())

    // 本周期的采样，最后补一个“现在”的点
    val points: List<Pair<Instant, Double>> = if (start == null) emptyList() else buildList {
        for (s in history?.samples ?: emptyList()) {
            val d = s.date ?: continue
            if (!d.isBefore(start)) add(d to s.usedPercent)
        }
        if (firstOrNull()?.let { Duration.between(start, it.first).seconds > 600 } != false) add(0, start to 0.0)
        add(now to window.usedPercent)
    }
    // 上一个周期结束时用到了多少
    val lastPeriodEnd = start?.let { st -> history?.samples?.lastOrNull { (it.date ?: Instant.MAX).isBefore(st) }?.usedPercent }

    SheetPage("${shortProviderName(provider)} · ${window.label}", onDone) {
        SheetSection {
            val used = window.usedPercent
            val elapsed = start?.let { (Duration.between(it, now).toMillis() / 1000.0 / length).coerceIn(0.0, 1.0) * 100 }
            val pace = window.pace(now)
            Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("${used.toInt()}%", color = Sheet.text, fontSize = 34.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
                    Spacer(Modifier.width(8.dp))
                    Text(localized(R.string.insight_sheets_used), color = Sheet.dim, fontSize = 16.sp)
                    Spacer(Modifier.weight(1f))
                    if (elapsed != null) {
                        Column(horizontalAlignment = Alignment.End) {
                            Text("${elapsed.toInt()}%", color = Sheet.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
                            Text(localized(R.string.insight_sheets_time_elapsed), color = Sheet.dim, fontSize = 12.sp)
                        }
                    }
                }
                Text(verdict(window, pace, elapsed), color = Sheet.text, fontSize = 15.sp)
                if (reset != null) Text(localized(R.string.insight_sheets_label, reset.fmt(dayTime), Fmt.resetIn(reset, now)), color = Sheet.dim, fontSize = 12.sp)
            }
        }

        SectionTitle(localized(R.string.insight_sheets_usage_curve))
        Column(Modifier.padding(top = 0.dp)) {
            SheetSection(
                footer = if (history == null && loaded && !client.isDemo) {
                    localized(R.string.insight_sheets_the_helper_on_your_computer_has_no)
                } else {
                    localized(R.string.insight_sheets_the_dashed_line_is_an_even_pace)
                },
            ) {
                if (!loaded) {
                    Box(Modifier.fillMaxWidth().heightIn(min = 200.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(Modifier.size(24.dp), color = Sheet.dim, strokeWidth = 2.dp)
                    }
                } else {
                    QuotaChart(points, start, reset, now, length, window.usedPercent, theme, Modifier.fillMaxWidth().height(232.dp).padding(horizontal = 14.dp, vertical = 12.dp))
                    Row(Modifier.padding(start = 14.dp, end = 14.dp, bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        LegendKey(theme.dataColor, localized(R.string.insight_sheets_actual_usage), dash = false)
                        LegendKey(Sheet.dim, localized(R.string.insight_sheets_even_pace), dash = true)
                        LegendKey(theme.warn, localized(R.string.insight_sheets_current_pace), dash = true)
                    }
                }
            }
        }

        if (lastPeriodEnd != null) {
            SheetSection(header = localized(R.string.insight_sheets_last_cycle)) {
                SheetRow {
                    Text(localized(R.string.insight_sheets_used_by_the_end), color = Sheet.text, fontSize = 16.sp)
                    Spacer(Modifier.weight(1f))
                    Text("${lastPeriodEnd.toInt()}%", color = Sheet.dim, fontSize = 15.sp)
                }
                RowDivider()
                SheetRow {
                    Footnote(
                        if (lastPeriodEnd < 60) localized(R.string.insight_sheets_plenty_was_left_last_cycle_your_plan)
                        else if (lastPeriodEnd >= 99) localized(R.string.insight_sheets_you_used_it_all_last_cycle_the)
                        else localized(R.string.insight_sheets_you_made_good_use_of_the_last),
                    )
                }
            }
        }
    }
}

private fun verdict(window: QuotaWindow, pace: Pace?, elapsed: Double?): String {
    pace?.runOut?.let { return localized(R.string.insight_sheets_at_this_pace_you_ll_run_out, it.fmt(dayTime)) }
    if (elapsed != null && elapsed > 1) {
        val end = min(100.0, window.usedPercent / elapsed * 100) // 照现在速度到重置时会用到多少
        if (pace?.leftover == true || end < 70) return localized(R.string.insight_sheets_at_this_pace_you_ll_have_about, (100 - end).toInt())
        return if (window.usedPercent > elapsed) localized(R.string.insight_sheets_a_bit_faster_than_an_even_pace) else localized(R.string.insight_sheets_slower_than_an_even_pace_plenty_of)
    }
    return localized(R.string.insight_sheets_can_t_estimate_the_pace_yet)
}

@Composable
private fun QuotaChart(
    points: List<Pair<Instant, Double>>, start: Instant?, reset: Instant?, now: Instant, length: Double, used: Double,
    theme: Theme, modifier: Modifier,
) {
    Canvas(modifier) {
        val axisW = 34.dp.toPx()
        val top = 16.dp.toPx()
        val bottom = 16.dp.toPx()
        val pw = size.width - axisW
        val ph = size.height - top - bottom
        val t0 = (start ?: now.minusSeconds(length.toLong())).toEpochMilli()
        val t1 = max((reset ?: now).toEpochMilli(), t0 + 1)
        fun x(t: Instant): Float = (((t.toEpochMilli() - t0).toDouble() / (t1 - t0)).coerceIn(0.0, 1.0) * pw).toFloat()
        fun y(v: Double): Float = (top + ph * (1 - v.coerceIn(0.0, 100.0) / 100)).toFloat()

        // 横向网格和右边的刻度
        for (v in listOf(0, 25, 50, 75, 100)) {
            val gy = y(v.toDouble())
            drawLine(Sheet.line, Offset(0f, gy), Offset(pw, gy), 0.5.dp.toPx())
            chartText("$v%", pw + 6.dp.toPx(), gy + 3.5.dp.toPx(), Sheet.dim)
        }
        if (start != null && reset != null) {
            // 匀速用完的参考线
            drawLine(
                Sheet.dim, Offset(x(start), y(0.0)), Offset(x(reset), y(100.0)), 1.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(4.dp.toPx(), 4.dp.toPx())),
            )
            val nx = x(now)
            drawLine(theme.dim.copy(alpha = 0.4f), Offset(nx, top), Offset(nx, top + ph), 1.dp.toPx())
            chartText(localized(R.string.insight_sheets_now), nx + 3.dp.toPx(), top - 4.dp.toPx(), Sheet.dim)
            chartText(start.fmt(if (length > 86400) shortDay else shortTime), 0f, size.height - 2.dp.toPx(), Sheet.dim)
            chartText(reset.fmt(if (length > 86400) shortDay else shortTime), pw, size.height - 2.dp.toPx(), Sheet.dim, Paint.Align.RIGHT)
        }
        if (points.isNotEmpty()) {
            val line = Path()
            points.forEachIndexed { i, p -> if (i == 0) line.moveTo(x(p.first), y(p.second)) else line.lineTo(x(p.first), y(p.second)) }
            val area = Path().apply {
                addPath(line)
                lineTo(x(points.last().first), y(0.0))
                lineTo(x(points.first().first), y(0.0))
                close()
            }
            drawPath(area, Brush.verticalGradient(listOf(theme.dataColor.copy(alpha = 0.35f), theme.dataColor.copy(alpha = 0.02f)), top, top + ph))
            drawPath(line, theme.dataColor, style = Stroke(2.2.dp.toPx()))
        }
        // 照现在速度往后推的预测线
        val last = points.lastOrNull()
        if (last != null && start != null && reset != null && last.first.isAfter(start) && used > 0) {
            val rate = used / (Duration.between(start, last.first).toMillis() / 1000.0)
            val hitSec = min(
                Duration.between(last.first, reset).toMillis() / 1000.0,
                (100 - used) / max(rate, 1e-9),
            ).coerceAtLeast(0.0)
            val hit = last.first.plusMillis((hitSec * 1000).toLong())
            drawLine(
                theme.warn.copy(alpha = 0.8f), Offset(x(last.first), y(used)), Offset(x(hit), y(min(100.0, used + rate * hitSec))), 1.5.dp.toPx(),
                pathEffect = PathEffect.dashPathEffect(floatArrayOf(2.dp.toPx(), 3.dp.toPx())),
            )
        }
    }
}

@Composable
private fun LegendKey(c: Color, t: String, dash: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Canvas(Modifier.size(18.dp, 2.dp)) {
            drawLine(
                c, Offset(0f, size.height / 2), Offset(size.width, size.height / 2), 2.dp.toPx(),
                pathEffect = if (dash) PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 3.dp.toPx())) else null,
            )
        }
        Text(t, color = Sheet.dim, fontSize = 12.sp)
    }
}

// ---- 花费分析

/** 钱花在哪：按项目、按时间、按模型。今天 / 7 天 / 30 天 */
@Composable
internal fun InsightsSheet(client: HelperClient, theme: Theme, onDone: () -> Unit) {
    PrefWatch.version // 录屏开关一变就重画
    var days by remember { mutableIntStateOf(1) }
    val data = remember { mutableStateMapOf<Int, Insights>() }
    var failed by remember { mutableStateOf(false) }
    LaunchedEffect(days) {
        if (data[days] != null) return@LaunchedEffect
        val d = client.fetchInsights(days)
        if (d != null) {
            data[days] = d
            failed = false
        } else {
            failed = true
        }
    }

    SheetPage(localized(R.string.insight_sheets_cost_analysis), onDone) {
        Segmented(listOf(1 to localized(R.string.insight_sheets_today), 7 to localized(R.string.insight_sheets_7_days), 30 to localized(R.string.insight_sheets_30_days)), days, Modifier.fillMaxWidth().padding(top = 10.dp)) { days = it }
        val d = data[days]
        if (d != null) {
            InsightsContent(d, theme)
        } else if (failed) {
            SheetSection { SheetRow { Footnote(localized(R.string.insight_sheets_the_helper_on_your_computer_is_outdated)) } }
        } else {
            SheetSection {
                Box(Modifier.fillMaxWidth().heightIn(min = 120.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(Modifier.size(24.dp), color = Sheet.dim, strokeWidth = 2.dp)
                }
            }
        }
    }
}

/** 分段选择，对应 iOS 的 segmented Picker */
@Composable
private fun <V> Segmented(options: List<Pair<V, String>>, selected: V, modifier: Modifier = Modifier, onPick: (V) -> Unit) {
    Row(modifier.clip(RoundedCornerShape(9.dp)).background(Sheet.group).padding(2.dp)) {
        for ((value, label) in options) {
            val on = value == selected
            Text(
                label, color = Sheet.text, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                textAlign = TextAlign.Center,
                modifier = Modifier.weight(1f).clip(RoundedCornerShape(7.dp)).background(if (on) hex(0x636366) else Color.Transparent)
                    .clickable { Haptics.tick(); onPick(value) }.padding(vertical = 7.dp),
            )
        }
    }
}

@Composable
private fun InsightsContent(d: Insights, theme: Theme) {
    SheetSection(header = if (d.days == 1) localized(R.string.insight_sheets_today_by_hour) else localized(R.string.insight_sheets_daily)) {
        Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.Bottom) {
                Text(Fmt.usd(d.totals.costUSD, decimals = true), color = Sheet.text, fontSize = 30.sp, fontWeight = FontWeight.Bold, style = TextStyle(fontFeatureSettings = "tnum"))
                Spacer(Modifier.width(8.dp))
                Text(
                    localized(R.string.insight_sheets_estimated_at_api_list_prices_for_reference), color = Sheet.dim, fontSize = 12.sp, maxLines = 2,
                    modifier = Modifier.weight(1f).padding(bottom = 5.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(Fmt.tokens(d.totals.tokens) + " token", color = Sheet.dim, fontSize = 15.sp, modifier = Modifier.padding(bottom = 4.dp))
            }
            CostBars(d, theme, Modifier.fillMaxWidth().height(150.dp))
        }
    }

    SheetSection(
        header = localized(R.string.insight_sheets_by_project),
        footer = localized(R.string.insight_sheets_projects_are_grouped_by_the_session_s),
    ) {
        val top = d.projects.firstOrNull()?.costUSD ?: 1.0
        d.projects.forEachIndexed { i, p ->
            if (i > 0) RowDivider()
            ProjectRow(p, top, d.totals.costUSD)
        }
        if (d.projects.isEmpty()) SheetRow { Footnote(localized(R.string.insight_sheets_no_ai_usage_on_your_computer_in)) }
    }

    if (d.models.isNotEmpty()) {
        SheetSection(header = localized(R.string.insight_sheets_by_model)) {
            d.models.forEachIndexed { i, m ->
                if (i > 0) RowDivider()
                SheetRow(minHeight = 42.dp) {
                    Text(Fmt.modelName(m.model), color = Sheet.text, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    Spacer(Modifier.width(8.dp))
                    Text(Fmt.tokens(m.tokens), color = Sheet.dim, fontSize = 12.sp)
                    Text(
                        Fmt.usd(m.costUSD, decimals = true), color = Sheet.text, fontSize = 15.sp, fontWeight = FontWeight.SemiBold,
                        textAlign = TextAlign.End, modifier = Modifier.widthIn(min = 72.dp),
                    )
                }
            }
        }
    }
}

/** 往上取一个好看的整数刻度：1、2、5 乘 10 的几次方 */
private fun niceCeil(v: Double): Double {
    if (v <= 0) return 1.0
    val base = 10.0.pow(floor(log10(v)))
    val k = v / base
    return base * (if (k <= 1) 1.0 else if (k <= 2) 2.0 else if (k <= 5) 5.0 else 10.0)
}

/** 每小时 / 每天花了多少的柱状图 */
@Composable
private fun CostBars(d: Insights, theme: Theme, modifier: Modifier) {
    Canvas(modifier) {
        val axisW = 44.dp.toPx()
        val top = 6.dp.toPx()
        val bottom = 16.dp.toPx()
        val pw = size.width - axisW
        val ph = size.height - top - bottom
        val maxV = niceCeil(d.buckets.maxOfOrNull { it.costUSD } ?: 0.0)
        for (i in 0..4) {
            val v = maxV * i / 4
            val gy = top + ph * (1 - i / 4f)
            drawLine(Sheet.line, Offset(0f, gy), Offset(pw, gy), 0.5.dp.toPx())
            if (i % 2 == 0) chartText(Fmt.usd(v), pw + 6.dp.toPx(), gy + 3.5.dp.toPx(), Sheet.dim)
        }
        val n = d.buckets.size
        if (n == 0) return@Canvas
        val slot = pw / n
        val bw = max(1.dp.toPx(), slot * 0.72f)
        val brush = Brush.verticalGradient(listOf(theme.dataColor, theme.dataColor.copy(alpha = 0.7f)), top, top + ph)
        val radius = CornerRadius(min(2.dp.toPx(), bw / 2))
        d.buckets.forEachIndexed { i, b ->
            val h = (ph * (b.costUSD / maxV).coerceIn(0.0, 1.0)).toFloat()
            if (h > 0f) drawRoundRect(brush, Offset(i * slot + (slot - bw) / 2, top + ph - h), Size(bw, h), radius)
        }
        // 横轴只标头、中、尾三处
        val fmt = if (d.days == 1) shortTime else shortDay
        for (i in listOf(0, n / 2, n - 1).distinct()) {
            val at = d.buckets[i].date ?: continue
            val align = if (i == 0) Paint.Align.LEFT else if (i == n - 1) Paint.Align.RIGHT else Paint.Align.CENTER
            val tx = if (i == 0) 0f else if (i == n - 1) pw else i * slot + slot / 2
            chartText(at.fmt(fmt), tx, size.height - 2.dp.toPx(), Sheet.dim, align)
        }
    }
}

@Composable
private fun ProjectRow(project: InsightsProject, maxCost: Double, total: Double) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                Privacy.project(project.name) ?: project.name, color = Sheet.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(8.dp))
            if (total > 0) Text("${(project.costUSD / total * 100).roundToInt()}%", color = Sheet.dim, fontSize = 12.sp)
            Spacer(Modifier.width(8.dp))
            Text(Fmt.usd(project.costUSD, decimals = true), color = Sheet.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
        }
        // 横条：长度按费用，里面按工具分色
        val parts = project.tools.map { it.tool to (if (maxCost > 0) it.costUSD / maxCost else 0.0).toFloat() }.filter { it.second > 0f }
        val used = parts.sumOf { it.second.toDouble() }.toFloat().coerceAtMost(1f)
        Row(Modifier.fillMaxWidth().height(6.dp)) {
            if (used > 0f) {
                Row(Modifier.weight(used).height(6.dp).clip(CircleShape)) {
                    for ((tool, k) in parts) Box(Modifier.weight(k).height(6.dp).background(hex(ToolColor.hex(tool))))
                }
            }
            if (used < 1f) Spacer(Modifier.weight(1f - used))
        }
        Text(localized(R.string.insight_sheets_tokens_last_used, Fmt.tokens(project.tokens), Fmt.ago(parseIsoDate(project.lastAt))), color = Sheet.dim, fontSize = 12.sp)
    }
}
