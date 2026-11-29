package com.tokenpet.featuremain

import android.content.SharedPreferences
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AccountBalance
import androidx.compose.material.icons.filled.AllInclusive
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Bedtime
import androidx.compose.material.icons.filled.CalendarMonth
import androidx.compose.material.icons.filled.Link
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Paid
import androidx.compose.material.icons.filled.Payments
import androidx.compose.material.icons.filled.Restaurant
import androidx.compose.material.icons.filled.Speed
import androidx.compose.material.icons.filled.Storage
import androidx.compose.material.icons.filled.WaterDrop
import androidx.compose.material.icons.filled.Whatshot
import androidx.compose.material.icons.outlined.Cancel
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import com.tokenpet.core.Prefs
import com.tokenpet.core.Theme
import kotlinx.coroutines.delay
import java.time.Instant
import kotlin.math.max

/**
 * 偏好一变就让界面重画。iOS 那边 @AppStorage 自带这个能力，安卓的 SharedPreferences 要自己听。
 * 用到偏好的 Composable 读一下 [version] 就订阅上了。
 */
internal object PrefWatch {
    private val tick = mutableIntStateOf(0)

    /** 这几个键是内部流水（代号表、表情图鉴、成长数据），变了不用重画 */
    private val ignored = setOf("recordingAliases", "seenMoods", "growth.v1", "tp.pending", "tokenpet.paired")

    // SharedPreferences 只弱引用监听器，这里要自己拿住
    private var listener: SharedPreferences.OnSharedPreferenceChangeListener? = null

    fun attach() {
        if (listener != null) return
        val l = SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key !in ignored) tick.intValue += 1 }
        listener = l
        Prefs.raw.registerOnSharedPreferenceChangeListener(l)
    }

    val version: Int get() = tick.intValue
}

/** 每隔一阵更新一次的“现在”，倒计时、几分钟前这类文字用 */
@Composable
internal fun rememberNow(periodMs: Long): Instant {
    var t by remember { mutableStateOf(Instant.now()) }
    LaunchedEffect(periodMs) {
        while (true) {
            delay(periodMs)
            t = Instant.now()
        }
    }
    return t
}

/** 字号按 dp 算、不跟系统字体缩放走：挂机屏的版式是按固定高度排的（iOS 那边也是固定字号） */
@Composable
internal fun fs(size: Float): TextUnit = with(LocalDensity.current) { size.dp.toSp() }

/**
 * 面板上的一段文字。数字一律等宽；shrink < 1 时放不下会缩小到这个比例（对应 iOS 的 minimumScaleFactor）。
 */
@Composable
internal fun T(
    text: String,
    size: Float,
    color: Color,
    modifier: Modifier = Modifier,
    weight: FontWeight = FontWeight.Normal,
    mono: Boolean = false,
    maxLines: Int = 1,
    align: TextAlign? = null,
    shrink: Float = 1f,
    brush: Brush? = null,
    shadow: Shadow? = null,
    overflow: TextOverflow = TextOverflow.Ellipsis,
    italic: Boolean = false,
) {
    val fontSize = fs(size)
    var style = TextStyle(
        color = color,
        fontSize = fontSize,
        fontWeight = weight,
        fontStyle = if (italic) FontStyle.Italic else FontStyle.Normal,
        fontFamily = if (mono) FontFamily.Monospace else FontFamily.Default,
        fontFeatureSettings = "tnum",
        textAlign = align ?: TextAlign.Unspecified,
        shadow = shadow,
    )
    if (brush != null) style = style.copy(brush = brush)
    if (shrink < 1f) {
        BasicText(
            text, modifier, style, maxLines = maxLines, softWrap = maxLines > 1, overflow = overflow,
            autoSize = TextAutoSize.StepBased(minFontSize = fs(size * shrink), maxFontSize = fontSize, stepSize = fs(0.5f)),
        )
    } else {
        BasicText(text, modifier, style, maxLines = maxLines, softWrap = maxLines > 1, overflow = overflow)
    }
}

@Composable
internal fun Ic(icon: ImageVector, tint: Color, size: Dp, modifier: Modifier = Modifier) =
    Icon(icon, contentDescription = null, tint = tint, modifier = modifier.size(size))

/** 卡片底：半透明底色 + 顶部一层淡淡的高光 + 上亮下暗的描边，卡片才有厚度 */
internal fun Modifier.card(theme: Theme): Modifier {
    val shape = RoundedCornerShape(22.dp)
    return this
        .clip(shape)
        .background(theme.card)
        .background(Brush.verticalGradient(0f to Color.White.copy(alpha = if (theme.isLight) 0.25f else 0.045f), 0.5f to Color.Transparent))
        .border(1.dp, Brush.verticalGradient(listOf(theme.dataColor.copy(alpha = 0.35f), theme.dataColor.copy(alpha = 0.06f))), shape)
}

/**
 * 一排格子：每格至少放得下自己的内容，多出来的宽度平分（对应 iOS 的 fixedSize + maxWidth: .infinity）。
 * 实在放不下就按比例一起缩。
 */
@Composable
internal fun SpreadRow(spacing: Dp, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { measurables, constraints ->
        val n = measurables.size
        if (n == 0) return@Layout layout(constraints.minWidth, constraints.minHeight) {}
        val gap = spacing.roundToPx()
        val total = constraints.maxWidth
        val free = max(0, total - gap * (n - 1))
        val want = measurables.map { it.maxIntrinsicWidth(constraints.maxHeight) }
        val sum = want.sum()
        val widths = if (sum <= free) {
            val extra = (free - sum) / n
            want.map { it + extra }
        } else {
            want.map { (it.toLong() * free / max(1, sum)).toInt() }
        }
        val placeables = measurables.mapIndexed { i, m -> m.measure(Constraints.fixedWidth(widths[i])) }
        val h = placeables.maxOf { it.height }
        layout(total, h) {
            var x = 0
            for (p in placeables) {
                p.placeRelative(x, 0)
                x += p.width + gap
            }
        }
    }
}

/** 成就带过来的是 iOS 的 SF Symbol 名字，这里换成样子最接近的 Material 图标 */
internal fun badgeIcon(symbol: String): ImageVector = when (symbol) {
    "link" -> Icons.Filled.Link
    "flame" -> Icons.Filled.LocalFireDepartment
    "fork.knife" -> Icons.Filled.Restaurant
    "dollarsign.circle" -> Icons.Filled.Paid
    "multiply.circle" -> Icons.Outlined.Cancel
    "gauge.with.dots.needle.100percent" -> Icons.Filled.Speed
    "drop" -> Icons.Filled.WaterDrop
    "moon.stars" -> Icons.Filled.Bedtime
    "cylinder.split.1x2" -> Icons.Filled.Storage
    "calendar" -> Icons.Filled.CalendarMonth
    "banknote" -> Icons.Filled.Payments
    "flame.circle" -> Icons.Filled.Whatshot
    "building.columns" -> Icons.Filled.AccountBalance
    "infinity" -> Icons.Filled.AllInclusive
    else -> Icons.Filled.AutoAwesome // sparkles 和认不出来的
}
