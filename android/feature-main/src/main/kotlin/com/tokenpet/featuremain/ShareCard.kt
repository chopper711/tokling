package com.tokenpet.featuremain

import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import android.Manifest
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.text.style.TextAlign
import com.tokenpet.notify.Growth
import com.tokenpet.notify.GrowthStats
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.graphics.rememberGraphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.tokenpet.core.Fmt
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Snapshot
import com.tokenpet.core.Theme
import com.tokenpet.notify.GrowthStore
import com.tokenpet.pet.Accessory
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.Mood
import com.tokenpet.pet.PetFrame
import com.tokenpet.pet.Vec
import com.tokenpet.pet.drawPet
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.Sheet
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.time.ZoneId
import kotlin.math.roundToInt

/** 卡片按 360 × 450 排版，按 3 倍画出来就是 1080 × 1350 */
private const val CARD_W = 360
private const val CARD_H = 450
private const val CARD_SCALE = 3f

/** 分享卡有三张，一张只晒一件事 */
internal enum class ShareKind(private val titleRes: Int) {
    Saved(R.string.share_card_savings), Appetite(R.string.share_card_appetite), Profile(R.string.share_card_profile);

    val title: String get() = localized(titleRes)
}

/**
 * 省钱卡金额旁的回本倍数（按 API 价要花的 ÷ 订阅费），和 iOS 的 PayoffBadge 一致。
 * 不到 1 倍字很小、灰的；越往上字越大越亮，99 倍封顶写 ×99+。数字一律往下取，不会把 98.6 吹成 99
 */
internal object PayoffBadge {
    data class Tier(val rank: Int, val title: String, val size: Float)

    fun tier(m: Double): Tier = when {
        m >= 99 -> Tier(6, localized(R.string.share_card_legendary), 30f)
        m >= 30 -> Tier(5, localized(R.string.share_card_freeloader_king), 27f)
        m >= 10 -> Tier(4, localized(R.string.share_card_milking_it), 24f)
        m >= 5 -> Tier(3, localized(R.string.share_card_big_win), 21f)
        m >= 2 -> Tier(2, localized(R.string.share_card_in_profit), 18f)
        m >= 1 -> Tier(1, localized(R.string.share_card_broke_even), 16f)
        else -> Tier(0, localized(R.string.share_card_warming_up), 13f)
    }

    fun text(m: Double): String = when {
        !m.isFinite() || m >= 99 -> "×99+"
        m >= 10 -> "×${m.toInt()}"
        m < 0.1 -> "×<0.1"
        else -> "×" + Fmt.decimal(kotlin.math.floor(m * 10) / 10, 1)
    }
}

/** 金额右上角的回本倍数角标：倍数越大字越大、越亮，下面一个称号。分享卡和首页共用，scale 整体缩放 */
@Composable
internal fun PayoffBadgeView(m: Double, theme: Theme, modifier: Modifier = Modifier, scale: Float = 1f) {
    val tier = PayoffBadge.tier(m)
    val color = when (tier.rank) {
        0 -> theme.dim
        1, 2 -> theme.text
        else -> theme.gold
    }
    val brush = if (tier.rank >= 5) Brush.linearGradient(listOf(theme.gold, theme.accent)) else null
    val glow = tier.rank >= 3 && !theme.isLight
    val shadow = if (glow) {
        Shadow(theme.gold.copy(alpha = if (tier.rank >= 5) 0.9f else 0.5f), Offset.Zero, with(LocalDensity.current) { ((if (tier.rank >= 5) 10 else 6) * scale).dp.toPx() })
    } else null
    Column(modifier.graphicsLayer { rotationZ = -6f }, verticalArrangement = Arrangement.spacedBy(1.dp)) {
        T(PayoffBadge.text(m), tier.size * scale, color, weight = FontWeight.Black, brush = brush, shadow = shadow, italic = true)
        T(tier.title, 9f * maxOf(scale, 1f), if (tier.rank == 0) theme.dim else theme.eye, weight = FontWeight.Black)
    }
}

/** 2026-11-18 → 11 月 18 日 */
private fun dayText(key: String): String {
    val p = key.split("-").mapNotNull { it.toIntOrNull() }
    return if (p.size == 3) localized(R.string.share_card_label, p[1], p[2]) else key
}

/**
 * 分享卡：竖版 4:5，发朋友圈、小红书、X 都合适。
 * 宠物是主角，每张卡只有一个大数字；API 价的口径用一行小字写在卡上，免得被说“大头是缓存”。
 */
@Composable
private fun ShareCard(
    kind: ShareKind, snapshot: Snapshot, theme: Theme, style: PetStyle, accessory: Accessory, mood: Mood,
    stats: GrowthStats, hideMoney: Boolean, modifier: Modifier = Modifier,
) {
    val level = Growth.level(stats)
    val date = (snapshot.generatedDate ?: java.time.Instant.now()).atZone(ZoneId.systemDefault())
    val glowX = if (kind == ShareKind.Appetite) 0.78f else 0.5f
    val glowY = if (kind == ShareKind.Appetite) 0.22f else 0.28f

    Box(
        modifier.background(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom))).drawWithContent {
            // 宠物背后的光
            drawRect(
                Brush.radialGradient(
                    listOf(theme.eye.copy(alpha = if (theme.isLight) 0.10f else 0.22f), Color.Transparent),
                    center = Offset(size.width * glowX, size.height * glowY), radius = 230.dp.toPx(),
                ),
            )
            drawRect(
                Brush.radialGradient(
                    listOf(theme.accent.copy(alpha = if (theme.isLight) 0.05f else 0.10f), Color.Transparent),
                    center = Offset(size.width * 0.95f, size.height), radius = 240.dp.toPx(),
                ),
            )
            // 点阵，越往下越淡
            val step = 16.dp.toPx()
            val r = 0.6.dp.toPx()
            val base = if (theme.isLight) 0.16f else 0.13f
            var y = 12.dp.toPx()
            while (y < size.height * 0.75f) {
                val a = base * (1f - y / (size.height * 0.75f))
                var x = 12.dp.toPx()
                while (x < size.width) { drawCircle(theme.eye.copy(alpha = a), r, Offset(x, y)); x += step }
                y += step
            }
            // 内描边
            val inset = 9.dp.toPx()
            drawRoundRect(
                theme.eye.copy(alpha = if (theme.isLight) 0.18f else 0.14f), Offset(inset, inset),
                Size(size.width - inset * 2, size.height - inset * 2), CornerRadius(14.dp.toPx()), style = Stroke(1.dp.toPx()),
            )
            drawContent()
        },
    ) {
        Column(Modifier.fillMaxSize().padding(horizontal = 24.dp, vertical = 20.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                T("TOKENPET", 11f, theme.eye, weight = FontWeight.Black, mono = true)
                Spacer(Modifier.weight(1f))
                T(Fmt.date(date.toLocalDate()), 10f, theme.dim, weight = FontWeight.Medium, mono = true)
            }
            Column(Modifier.weight(1f).fillMaxWidth()) {
                when (kind) {
                    ShareKind.Saved -> SavedBody(snapshot, theme, style, accessory, mood, hideMoney)
                    ShareKind.Appetite -> AppetiteBody(snapshot, theme, style, accessory, mood, stats)
                    ShareKind.Profile -> ProfileBody(theme, style, accessory, mood, stats)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                if (kind != ShareKind.Profile) {
                    T("LV.${level.lv} ${level.title}", 10f, theme.eye, weight = FontWeight.Bold, mono = true)
                    Spacer(Modifier.weight(1f))
                    T(localized(R.string.share_card_turn_a_spare_phone_into_an_ai), 9.5f, theme.dim)
                } else {
                    T(localized(R.string.share_card_turn_a_spare_phone_into_an_ai), 9.5f, theme.dim, Modifier.fillMaxWidth(), align = TextAlign.Center)
                }
            }
        }
    }
}

@Composable
private fun CardPet(theme: Theme, style: PetStyle, accessory: Accessory, mood: Mood, modifier: Modifier) {
    Canvas(modifier) {
        val f = PetFrame(
            time = 1.3, mood = mood, gaze = Vec.Zero, open = 1.0, squashX = 1.0, squashY = 1.0, bob = 0.0,
            tiltAngle = 0.0, pupil = 1.0, spin = 0.0, scan = 0.0, glow = 1.0, particles = emptyList(),
        )
        drawPet(f, theme, style, accessory = accessory)
    }
}

@Composable
private fun Hero(text: String, size: Float, color: Color, theme: Theme, modifier: Modifier = Modifier, align: TextAlign? = null) {
    T(
        text, size, color, modifier, weight = FontWeight.Black, shrink = 0.4f, align = align,
        shadow = if (theme.isLight) null else Shadow(color.copy(alpha = 0.45f), Offset.Zero, with(LocalDensity.current) { 14.dp.toPx() }),
    )
}

/** 没有底框的小数据：大字在上，说明在下；中间用细线隔开 */
@Composable
private fun StatRow(theme: Theme, items: List<Pair<String, String>>, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        items.forEachIndexed { i, (v, k) ->
            if (i > 0) Box(Modifier.width(1.dp).height(24.dp).background(theme.dim.copy(alpha = 0.25f)))
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                T(v, 16f, theme.text, weight = FontWeight.Black, shrink = 0.5f)
                T(k, 9.5f, theme.dim)
            }
        }
    }
}

// 省钱

@Composable
private fun ColumnScope.SavedBody(snapshot: Snapshot, theme: Theme, style: PetStyle, accessory: Accessory, mood: Mood, hideMoney: Boolean) {
    val totals = snapshot.totals
    val m = snapshot.payoffMultiple
    val ahead = totals.savedUSD >= 0
    val label = if (ahead) localized(R.string.share_card_30_days_my_subscriptions_saved_me) else localized(R.string.share_card_30_days_short_of_breaking_even_by)
    val hero = if (hideMoney) "$ •••" else Fmt.usd(kotlin.math.abs(totals.savedUSD))
    // 倍数已经在角标上了，这里不再重复
    val quip = when {
        m == null -> localized(R.string.share_card_at_api_prices_this_is_how_much)
        hideMoney -> if (m >= 1) localized(R.string.share_card_your_plan_paid_for_itself_long_ago) else localized(R.string.share_card_not_paid_off_yet_keep_going)
        m >= 20 -> localized(R.string.share_card_your_plan_paid_for_itself_long_ago)
        m >= 5 -> localized(R.string.share_card_worth_every_penny)
        m >= 1 -> localized(R.string.share_card_already_paid_off_keep_going)
        else -> localized(R.string.share_card_you_ve_used_only_of_your_subscription, (m * 100).roundToInt())
    }
    var footnote = localized(R.string.share_card_api_value_uses_each_provider_s_published)
    snapshot.cacheReadShare?.let { c ->
        if (c > 0.05) footnote += localized(R.string.share_card_with_of_tokens_read_from_cache_and, (c * 100).roundToInt())
    }
    footnote += localized(R.string.share_card_use_it_to_compare_subscription_value_your)

    CardPet(theme, style, accessory, mood, Modifier.padding(top = 2.dp).fillMaxWidth().height(158.dp))
    T(label, 13f, theme.dim, Modifier.fillMaxWidth(), weight = FontWeight.SemiBold, align = TextAlign.Center)
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.Top) {
        Hero(hero, 66f, theme.gold, theme, Modifier.weight(1f, fill = false))
        if (m != null) PayoffBadgeView(m, theme, Modifier.padding(start = 6.dp, top = 4.dp))
    }
    T(quip, 12f, theme.text.copy(alpha = 0.85f), Modifier.fillMaxWidth(), weight = FontWeight.Medium, align = TextAlign.Center)

    // 订阅费和 API 价画在同一条上：订阅那一小截有多短，一眼就看出值不值
    val sub = totals.subscriptionUSD
    val api = totals.last30dCostUSD
    val whole = maxOf(sub, api, 0.01)
    Canvas(Modifier.padding(top = 14.dp).fillMaxWidth().height(10.dp)) {
        val r = CornerRadius(size.height / 2)
        val min = 10.dp.toPx()
        drawRoundRect(theme.dim.copy(alpha = 0.18f), cornerRadius = r)
        val apiW = (size.width * (api / whole).coerceIn(0.0, 1.0).toFloat()).coerceAtLeast(min)
        drawRoundRect(Brush.horizontalGradient(listOf(theme.gold.copy(alpha = 0.55f), theme.gold), endX = apiW), size = Size(apiW, size.height), cornerRadius = r)
        val subW = (size.width * (sub / whole).coerceIn(0.0, 1.0).toFloat()).coerceAtLeast(min)
        drawRoundRect(theme.eye, size = Size(subW, size.height), cornerRadius = r)
    }
    Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(theme.eye))
        T(if (hideMoney) localized(R.string.share_card_plan_cost) else localized(R.string.share_card_plan_mo, Fmt.usd(sub)), 11f, theme.text, weight = FontWeight.SemiBold)
        Spacer(Modifier.weight(1f))
        T(if (hideMoney) localized(R.string.share_card_cost_at_api_prices) else localized(R.string.share_card_at_api_prices, Fmt.usd(api)), 11f, theme.gold, weight = FontWeight.SemiBold)
        Box(Modifier.size(6.dp).clip(CircleShape).background(theme.gold))
    }

    Spacer(Modifier.weight(1f))
    T(footnote, 8f, theme.dim.copy(alpha = 0.9f), Modifier.fillMaxWidth().padding(bottom = 8.dp), maxLines = 3, align = TextAlign.Center)
}

// 饭量

@Composable
private fun ColumnScope.AppetiteBody(snapshot: Snapshot, theme: Theme, style: PetStyle, accessory: Accessory, mood: Mood, stats: GrowthStats) {
    // 各家的每日用量按日期合起来，取最近 30 天
    val days = remember(snapshot) {
        val m = sortedMapOf<String, Double>()
        for (p in snapshot.providers) for (d in p.usage?.daily.orEmpty()) m[d.date] = (m[d.date] ?: 0.0) + d.tokens
        m.entries.map { it.key to it.value }.takeLast(30)
    }
    val peak = days.maxByOrNull { it.second }
    val top = peak?.second ?: 0.0
    val tokens30d = snapshot.providers.sumOf { it.usage?.last30d?.tokens ?: 0.0 }
    val topModel = remember(snapshot) {
        val m = mutableMapOf<String, Double>()
        for (p in snapshot.providers) for (t in p.usage?.topModels.orEmpty()) m[t.model] = (m[t.model] ?: 0.0) + t.tokens
        m.maxByOrNull { it.value }?.let { Fmt.modelName(it.key) }
    }

    Row(Modifier.padding(top = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            T(localized(R.string.share_card_fed_it_in_30_days), 13f, theme.dim, weight = FontWeight.SemiBold)
            Hero(Fmt.tokens(tokens30d), 56f, theme.eye, theme)
            T("T O K E N", 11f, theme.dim, weight = FontWeight.Black, mono = true)
        }
        CardPet(theme, style, accessory, mood, Modifier.size(118.dp, 110.dp))
    }

    if (peak != null && top > 0) {
        Row(Modifier.padding(top = 18.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
            Box(Modifier.size(6.dp).clip(CircleShape).background(theme.gold))
            T(localized(R.string.share_card_biggest_day, dayText(peak.first), Fmt.tokens(top)), 11f, theme.gold, weight = FontWeight.SemiBold)
        }
    }

    // 每日柱状图，最猛的那天标金色
    Canvas(Modifier.padding(top = 8.dp).fillMaxWidth().height(124.dp)) {
        val n = days.size.coerceAtLeast(1)
        val gap = 3.dp.toPx()
        val w = (size.width - gap * (n - 1)) / n
        val r = CornerRadius(minOf(2.5.dp.toPx(), w / 2))
        days.forEachIndexed { i, d ->
            val h = (size.height * (if (top > 0) d.second / top else 0.0).toFloat()).coerceAtLeast(2.dp.toPx())
            val c = if (d.first == peak?.first) theme.gold else theme.dataColor.copy(alpha = if (theme.isLight) 0.75f else 0.6f)
            drawRoundRect(c, Offset(i * (w + gap), size.height - h), Size(w, h), r)
        }
    }
    Row(Modifier.padding(top = 4.dp)) {
        T(days.firstOrNull()?.let { dayText(it.first) } ?: "", 9f, theme.dim, mono = true)
        Spacer(Modifier.weight(1f))
        T(localized(R.string.insight_sheets_today), 9f, theme.dim, mono = true)
    }

    Spacer(Modifier.weight(1f))
    StatRow(
        theme,
        listOf(
            (if (stats.streak >= 1) localizedQuantity(R.plurals.share_card_days, stats.streak, stats.streak) else "—") to localized(R.string.share_card_streak),
            Fmt.tokens(snapshot.totals.todayTokens) to localized(R.string.share_card_eaten_today),
            (topModel ?: "—") to localized(R.string.share_card_top_model),
        ),
        Modifier.padding(bottom = 14.dp),
    )
}

// 名片

@Composable
private fun ColumnScope.ProfileBody(theme: Theme, style: PetStyle, accessory: Accessory, mood: Mood, stats: GrowthStats) {
    val lv = Growth.level(stats)
    val got = Growth.badges.filter { it.id in stats.unlocked }
    // 最近到手的排前面，最多摆 6 个
    val shown = stats.unlocked.reversed().mapNotNull { id -> got.firstOrNull { it.id == id } }.take(6)

    CardPet(theme, style, accessory, mood, Modifier.padding(top = 2.dp).fillMaxWidth().height(156.dp))
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.Bottom) {
        T(
            "LV.${lv.lv}", 40f, theme.eye, weight = FontWeight.Black, mono = true,
            shadow = if (theme.isLight) null else Shadow(theme.eye.copy(alpha = 0.5f), Offset.Zero, with(LocalDensity.current) { 12.dp.toPx() }),
        )
        T(lv.title, 20f, theme.text, Modifier.padding(bottom = 7.dp).weight(1f, fill = false), weight = FontWeight.Black, shrink = 0.6f)
    }
    Canvas(Modifier.padding(top = 8.dp).fillMaxWidth().height(6.dp)) {
        val r = CornerRadius(size.height / 2)
        drawRoundRect(theme.dim.copy(alpha = 0.18f), cornerRadius = r)
        val w = (size.width * lv.progress.coerceIn(0.0, 1.0).toFloat()).coerceAtLeast(8.dp.toPx())
        drawRoundRect(Brush.horizontalGradient(listOf(theme.eye.copy(alpha = 0.6f), theme.eye), endX = w), size = Size(w, size.height), cornerRadius = r)
    }
    T(
        lv.next?.let { localized(R.string.share_card_more_tokens_to_lv, Fmt.tokens((it - stats.totalTokens).coerceAtLeast(0.0)), lv.lv + 1) } ?: localized(R.string.share_card_max_level),
        9.5f, theme.dim, Modifier.fillMaxWidth().padding(top = 5.dp), align = TextAlign.Center,
    )

    StatRow(
        theme,
        listOf(
            Fmt.tokens(stats.totalTokens) to localized(R.string.share_card_total_tokens_eaten),
            (if (stats.streak >= 1) localizedQuantity(R.plurals.share_card_days, stats.streak, stats.streak) else "—") to localized(R.string.share_card_streak),
            "${got.size} / ${Growth.badges.size}" to localized(R.string.share_card_achievements),
        ),
        Modifier.padding(top = 16.dp),
    )

    if (shown.isNotEmpty()) {
        Column(Modifier.padding(top = 12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            for (row in shown.chunked(3)) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (b in row) {
                        T(
                            b.title, 10f, theme.gold, weight = FontWeight.SemiBold, shrink = 0.7f, align = TextAlign.Center,
                            modifier = Modifier.weight(1f).clip(RoundedCornerShape(50))
                                .background(theme.gold.copy(alpha = if (theme.isLight) 0.12f else 0.10f))
                                .border(0.8.dp, theme.gold.copy(alpha = 0.35f), RoundedCornerShape(50))
                                .padding(horizontal = 6.dp, vertical = 4.dp),
                        )
                    }
                    repeat(3 - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

/** 分享页（竖屏）：左右滑着挑一张卡，换表情，存相册或者发出去 */
@Composable
internal fun ShareScreen(snapshot: Snapshot, theme: Theme, style: PetStyle, accessory: Accessory, onDone: () -> Unit) {
    BackHandler(onBack = onDone)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var kind by remember { mutableStateOf(ShareKind.Saved) }
    var mood by remember { mutableStateOf(if (snapshot.totals.savedUSD < 0) Mood.Cry else Mood.Smug) }
    var hideMoney by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    val layer = rememberGraphicsLayer()
    val stats = GrowthStore.stats
    val title = localized(R.string.share_card_tokenpet_card, kind.title)
    val moods = listOf(
        Mood.Smug, Mood.Happy, Mood.Love, Mood.Starry, Mood.Excited, Mood.Giggle,
        Mood.Shy, Mood.Surprised, Mood.Whistle, Mood.Sleepy, Mood.Cry, Mood.Dead,
    )

    fun pick(k: ShareKind) {
        if (k == kind) return
        kind = k
        note = null
        Haptics.tick()
    }
    fun save() {
        if (busy) return
        busy = true
        scope.launch {
            val ok = runCatching { saveToGallery(context, render(layer), title) }.getOrDefault(false)
            note = if (ok) localized(R.string.share_card_saved_to_photos) else localized(R.string.share_card_couldn_t_save_check_photo_permissions)
            busy = false
        }
    }
    // 安卓 9 及以下往相册写图要先拿存储权限
    val askStorage = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) save() else note = localized(R.string.share_card_allow_photo_access_to_save)
    }

    Column(
        Modifier.fillMaxSize().background(Sheet.bg)
            .pointerInput(Unit) { detectTapGestures {} } // 挡住点击，别漏到后面的挂机屏
            .windowInsetsPadding(WindowInsets.safeDrawing),
    ) {
        Box(Modifier.fillMaxWidth().height(52.dp).padding(horizontal = 16.dp)) {
            Text(localized(R.string.share_card_show_off), color = Sheet.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.align(Alignment.Center))
            Text(
                localized(R.string.session_bar_done), color = Sheet.accent, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.align(Alignment.CenterEnd).clip(RoundedCornerShape(8.dp)).clickable(onClick = onDone).padding(8.dp),
            )
        }
        BoxWithConstraints(Modifier.fillMaxSize()) {
            // 卡片尽量大，但要给下面的控件留够地方
            val shown = minOf((maxWidth.value - 48f) / CARD_W, (maxHeight.value - 250f) / CARD_H).coerceAtLeast(0.4f)
            Column(Modifier.fillMaxSize(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
                // 卡片按 3 倍密度排版和录制，再缩小了显示：看到的就是发出去的那张图
                val screen = LocalDensity.current
                val k = shown * screen.density / CARD_SCALE
                Box(
                    Modifier.padding(top = 8.dp).size((CARD_W * shown).dp, (CARD_H * shown).dp).clip(RoundedCornerShape(16.dp))
                        .pointerInput(Unit) {
                            // 左右滑换卡
                            var dx = 0f
                            detectHorizontalDragGestures(
                                onDragStart = { dx = 0f },
                                onDragEnd = {
                                    val all = ShareKind.entries
                                    if (dx < -60f) pick(all[(kind.ordinal + 1).coerceAtMost(all.lastIndex)])
                                    if (dx > 60f) pick(all[(kind.ordinal - 1).coerceAtLeast(0)])
                                },
                            ) { _, d -> dx += d }
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Box(
                        Modifier
                            .requiredSize(with(screen) { (CARD_W * CARD_SCALE).toDp() }, with(screen) { (CARD_H * CARD_SCALE).toDp() })
                            .graphicsLayer { scaleX = k; scaleY = k }
                            .drawWithContent {
                                layer.record { this@drawWithContent.drawContent() }
                                drawLayer(layer)
                            },
                    ) {
                        CompositionLocalProvider(LocalDensity provides Density(CARD_SCALE, 1f)) {
                            ShareCard(kind, snapshot, theme, style, accessory, mood, stats, hideMoney, Modifier.fillMaxSize())
                        }
                    }
                }

                // 选哪张卡
                Row(Modifier.padding(horizontal = 20.dp).fillMaxWidth().clip(RoundedCornerShape(9.dp)).background(Sheet.group).padding(2.dp)) {
                    for (kd in ShareKind.entries) {
                        val on = kd == kind
                        Text(
                            kd.title, color = Sheet.text, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal,
                            textAlign = TextAlign.Center,
                            modifier = Modifier.weight(1f).clip(RoundedCornerShape(7.dp)).background(if (on) Sheet.line else Color.Transparent)
                                .clickable { pick(kd) }.padding(vertical = 7.dp),
                        )
                    }
                }

                // 表情直接画成小头像，点哪个换哪个
                Row(
                    Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 20.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    for (m in moods) {
                        val shape = RoundedCornerShape(10.dp)
                        Canvas(
                            Modifier.size(58.dp, 46.dp).clip(shape).background(theme.bgBottom)
                                .border(2.5.dp, if (mood == m) Sheet.accent else Color.Transparent, shape)
                                .clickable { mood = m; Haptics.tick() },
                        ) {
                            val f = PetFrame(
                                time = 1.3, mood = m, gaze = Vec.Zero, open = 1.0, squashX = 1.0, squashY = 1.0, bob = 0.0,
                                tiltAngle = 0.0, pupil = 1.0, spin = 0.0, scan = 0.0, glow = 1.0, particles = emptyList(),
                            )
                            drawPet(f, theme, style)
                        }
                    }
                }

                if (kind == ShareKind.Saved) {
                    Row(Modifier.padding(horizontal = 20.dp).fillMaxWidth().clickable { hideMoney = !hideMoney }, verticalAlignment = Alignment.CenterVertically) {
                        Text(localized(R.string.share_card_hide_amounts_show_only_payoff), color = Sheet.text, fontSize = 15.sp, modifier = Modifier.weight(1f))
                        Switch(hideMoney, onCheckedChange = { hideMoney = it }, colors = SwitchDefaults.colors(checkedTrackColor = Sheet.green, checkedThumbColor = Color.White))
                    }
                }

                Spacer(Modifier.weight(1f))
                note?.let { Footnote(it, color = Sheet.dim) }
                Row(Modifier.padding(horizontal = 20.dp).padding(bottom = 12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    ActionButton(localized(R.string.share_card_save_to_photos), filled = false) {
                        val needAsk = Build.VERSION.SDK_INT < 29 &&
                            ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE) != PackageManager.PERMISSION_GRANTED
                        if (needAsk) askStorage.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE) else save()
                    }
                    ActionButton(localized(R.string.share_card_share), filled = true) {
                        scope.launch { runCatching { shareImage(context, render(layer), title) }.onFailure { note = localized(R.string.share_card_couldn_t_share) } }
                    }
                }
            }
        }
    }
}

@Composable
private fun RowScope.ActionButton(label: String, filled: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Text(
        label, color = if (filled) Color.White else Sheet.accent, fontSize = 17.sp, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center,
        modifier = Modifier.weight(1f).clip(shape)
            .then(if (filled) Modifier.background(Sheet.accent) else Modifier.border(1.dp, Sheet.accent, shape))
            .clickable { Haptics.button(); onClick() }.padding(vertical = 13.dp),
    )
}

/** 把录下来的卡片变成普通位图（录出来的是显卡里的位图，不能直接写文件） */
private suspend fun render(layer: GraphicsLayer): Bitmap {
    val hw = layer.toImageBitmap().asAndroidBitmap()
    return hw.copy(Bitmap.Config.ARGB_8888, false) ?: hw
}

private suspend fun shareImage(context: Context, bmp: Bitmap, title: String) {
    val file = withContext(Dispatchers.IO) {
        val dir = File(context.cacheDir, "share").apply { mkdirs() }
        File(dir, "tokenpet-card.png").also { f -> f.outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) } }
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.share", file)
    val send = Intent(Intent.ACTION_SEND).apply {
        type = "image/png"
        putExtra(Intent.EXTRA_STREAM, uri)
        putExtra(Intent.EXTRA_TITLE, title)
        clipData = ClipData.newRawUri(title, uri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    }
    context.startActivity(Intent.createChooser(send, title))
}

private suspend fun saveToGallery(context: Context, bmp: Bitmap, title: String): Boolean = withContext(Dispatchers.IO) {
    val name = "TokenPet-${System.currentTimeMillis()}.png"
    val resolver = context.contentResolver
    if (Build.VERSION.SDK_INT >= 29) {
        val values = ContentValues().apply {
            put(MediaStore.Images.Media.DISPLAY_NAME, name)
            put(MediaStore.Images.Media.MIME_TYPE, "image/png")
            put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/TokenPet")
            put(MediaStore.Images.Media.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values) ?: return@withContext false
        val ok = resolver.openOutputStream(uri)?.use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) } ?: false
        if (!ok) {
            resolver.delete(uri, null, null)
            return@withContext false
        }
        resolver.update(uri, ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }, null, null)
        true
    } else {
        @Suppress("DEPRECATION")
        MediaStore.Images.Media.insertImage(resolver, bmp, name, title) != null
    }
}
