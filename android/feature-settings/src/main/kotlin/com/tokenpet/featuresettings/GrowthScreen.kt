package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.LocalFireDepartment
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Paid
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.outlined.Cancel
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Fmt
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Theme
import com.tokenpet.notify.Growth
import com.tokenpet.notify.GrowthStore
import com.tokenpet.notify.Reward
import com.tokenpet.pet.Accessory
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.LiveMood
import com.tokenpet.pet.Mood
import com.tokenpet.pet.MoodDex
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetSection
import com.tokenpet.uikit.Store
import com.tokenpet.uikit.ToggleRow
import kotlinx.coroutines.delay
import kotlin.math.max

/** 设置里的“成长和图鉴”：等级、进度、所有成就和奖励 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GrowthScreen(onOpen: (SettingsPage) -> Unit, onDone: () -> Unit) {
    val s = GrowthStore.stats
    val lv = Growth.level(s)
    val skins = Store.skins
    var accessoryRaw by stringPref(GrowthStore.ACCESSORY_KEY, Accessory.None.raw)
    var themeId by stringPref("theme", com.tokenpet.core.Theme.neon.id)
    var styleRaw by stringPref("petStyle", PetStyle.Visor.raw)
    var hint by remember { mutableStateOf<String?>(null) }

    fun inUse(r: Reward): Boolean = when (r) {
        is Reward.Theme -> themeId == r.id
        is Reward.Style -> styleRaw == r.style.raw
        is Reward.Accessory -> accessoryRaw == r.id
    }

    fun apply(r: Reward) {
        when (r) {
            is Reward.Theme -> themeId = r.id
            is Reward.Style -> styleRaw = r.style.raw
            is Reward.Accessory -> accessoryRaw = r.id
        }
        hint = null
        Haptics.detent()
    }

    SheetPage(localized(R.string.growth_screen_growth_collection), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        SheetSection(footer = localized(R.string.growth_screen_level_is_based_on_total_tokens_your)) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(verticalAlignment = Alignment.Bottom) {
                    Text("LV.${lv.lv}", color = Sheet.text, fontSize = 30.sp, fontWeight = FontWeight.Black, modifier = Modifier.alignByBaseline())
                    Spacer(Modifier.width(8.dp))
                    Text(lv.title, color = Sheet.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.alignByBaseline().weight(1f))
                }
                Text(localized(R.string.growth_screen_tokens_eaten_in_total, Fmt.tokens(s.totalTokens)), color = Sheet.dim, fontSize = 15.sp)
                ProgressBar(lv.progress)
                lv.next?.let { next ->
                    Footnote(localized(R.string.growth_screen_more_tokens_to_reach_lv, Fmt.tokens(max(0.0, next - s.totalTokens)), lv.lv + 1))
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Fact(Icons.Filled.LocalFireDepartment, localized(R.string.growth_screen_day_streak, s.streak))
                    Fact(Icons.Filled.Paid, localized(R.string.growth_screen_total_value, Fmt.usd(s.totalValue)))
                    Fact(Icons.Outlined.Cancel, localized(R.string.growth_screen_peak_payoff, Fmt.decimal(s.peakMultiple, 1)))
                }
            }
        }

        // 表情图鉴入口
        SheetSection(footer = localized(R.string.growth_screen_how_fast_you_tap_where_you_tap)) {
            val seen = remember(LocalPrefsTick.current) { MoodDex.seen.toSet() }
            NavRow(localized(R.string.growth_screen_expression_gallery), localized(R.string.growth_screen_seen, Mood.catalog.count { it.raw in seen }, Mood.catalog.size)) { onOpen(SettingsPage.MoodGallery) }
        }

        SheetSection(header = localized(R.string.growth_screen_accessories)) {
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                for (a in Accessory.entries) {
                    val unlocked = skins || Growth.isUnlockedAccessory(a.raw, s.unlocked, false)
                    val shape = RoundedCornerShape(14.dp)
                    Column(
                        Modifier.alpha(if (unlocked) 1f else 0.45f).clickable(interactionSource = null, indication = null) {
                            if (unlocked) {
                                accessoryRaw = a.raw
                                hint = null
                                Haptics.detent()
                            } else {
                                hint = GrowthStore.lockedHint(a.raw)
                                Haptics.warning()
                            }
                        },
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(
                            Modifier.size(54.dp).clip(shape).background(Sheet.dim.copy(alpha = 0.12f))
                                .border(2.5.dp, if (accessoryRaw == a.raw) Sheet.accent else Color.Transparent, shape),
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(if (unlocked) accessoryIcon(a.icon) else Icons.Filled.Lock, null, tint = Sheet.text, modifier = Modifier.size(24.dp))
                        }
                        Text(a.displayName, color = Sheet.text, fontSize = 12.sp)
                    }
                }
            }
            val h = hint
            if (h != null && !skins) {
                RowDivider()
                LockedHintRow(h) {
                    Haptics.button()
                    onOpen(SettingsPage.Paywall)
                }
            }
        }

        SheetSection(header = localized(R.string.growth_screen_achievements)) {
            Growth.badges.forEachIndexed { i, b ->
                if (i > 0) RowDivider()
                val p = b.progress(s)
                val done = b.id in s.unlocked
                Row(
                    Modifier.fillMaxWidth().alpha(if (done) 1f else 0.7f).padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(Modifier.width(34.dp), contentAlignment = Alignment.Center) {
                        Icon(badgeIcon(b.symbol), null, tint = if (done) Orange else Sheet.dim, modifier = Modifier.size(22.dp))
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(b.title, color = Sheet.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                            b.reward?.let {
                                Spacer(Modifier.width(8.dp))
                                Text(it.name, color = if (done) Sheet.accent else Sheet.dim, fontSize = 12.sp, maxLines = 1)
                            }
                        }
                        Footnote(b.detail)
                        if (!done && p > 0) ProgressBar(p, color = Orange)
                    }
                    val r = b.reward
                    if (done && r != null) {
                        Spacer(Modifier.width(8.dp))
                        if (inUse(r)) {
                            Text(localized(R.string.growth_screen_in_use), color = Sheet.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        } else {
                            Text(
                                localized(R.string.growth_screen_use), color = Sheet.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.clip(RoundedCornerShape(50)).background(Sheet.dim.copy(alpha = 0.15f))
                                    .clickable { apply(r) }.padding(horizontal = 10.dp, vertical = 4.dp),
                            )
                        }
                    }
                    if (done) {
                        Spacer(Modifier.width(8.dp))
                        Icon(Icons.Filled.Verified, null, tint = Orange, modifier = Modifier.size(20.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun Fact(icon: ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Sheet.dim, modifier = Modifier.size(14.dp))
        Spacer(Modifier.width(4.dp))
        Text(text, color = Sheet.dim, fontSize = 13.sp, maxLines = 1)
    }
}

/** 表情馆：大图实时演选中的表情，下面每格都在动，点哪个演哪个 */
@Composable
internal fun MoodGalleryScreen(onDone: () -> Unit) {
    val theme = Theme.byId(stringPref("theme", Theme.neon.id).value)
    val style = PetStyle.byRaw(stringPref("petStyle", PetStyle.Visor.raw).value)
    val accessory = Accessory.byRaw(stringPref(GrowthStore.ACCESSORY_KEY, Accessory.None.raw).value)
    var picked by remember { mutableStateOf(Mood.Happy) }
    var autoPlay by remember { mutableStateOf(false) }
    var token by remember { mutableIntStateOf(0) }
    val seen = remember { MoodDex.seen.toSet() }

    LaunchedEffect(autoPlay) {
        while (autoPlay) {
            delay(3200)
            val i = Mood.catalog.indexOf(picked)
            if (i >= 0) picked = Mood.catalog[(i + 1) % Mood.catalog.size]
        }
    }

    SheetPage(localized(R.string.growth_screen_expression_gallery), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        Box(
            Modifier.padding(top = 8.dp).fillMaxWidth().height(230.dp).clip(RoundedCornerShape(22.dp))
                .background(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom)))
                .clickable(interactionSource = null, indication = null) { token += 1 },
        ) {
            LiveMood(picked, theme, style, Modifier.fillMaxSize(), accessory = accessory, fps = 60.0, minimal = false, replayEvery = 3.5, replayToken = token)
        }

        Column(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(picked.title, color = Sheet.text, fontSize = 22.sp, fontWeight = FontWeight.Black)
                if (picked.raw in seen) {
                    Spacer(Modifier.width(8.dp))
                    Icon(Icons.Filled.Verified, null, tint = Orange, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(3.dp))
                    Text(localized(R.string.growth_screen_seen_before), color = Orange, fontSize = 12.sp)
                }
            }
            Footnote(localized(R.string.growth_screen_how_to_get_it, picked.hint))
        }

        SheetSection { ToggleRow(localized(R.string.growth_screen_auto_play), autoPlay) { autoPlay = it } }

        // 像素造型格子太粗，小图看不清表情，换成面罩双眼画
        val cellStyle = if (style == PetStyle.Pixel) PetStyle.Visor else style
        Column(Modifier.padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            for (row in Mood.catalog.chunked(4)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (m in row) {
                        val shape = RoundedCornerShape(12.dp)
                        Column(
                            Modifier.weight(1f).clickable(interactionSource = null, indication = null) {
                                if (picked == m) token += 1 else picked = m
                                autoPlay = false
                            },
                            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Box(
                                Modifier.fillMaxWidth().height(50.dp).clip(shape).background(theme.bgBottom)
                                    .border(2.5.dp, if (picked == m) Sheet.accent else Color.Transparent, shape),
                            ) {
                                LiveMood(m, theme, cellStyle, Modifier.fillMaxSize())
                            }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                if (m.raw in seen) {
                                    Box(Modifier.size(5.dp).clip(CircleShape).background(Orange))
                                    Spacer(Modifier.width(2.dp))
                                }
                                Text(m.title, color = Sheet.text, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                            }
                        }
                    }
                    repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
        Footnote(
            localized(R.string.growth_screen_orange_dots_are_ones_you_ve_already, Mood.catalog.count { it.raw in seen }, Mood.catalog.size),
            modifier = Modifier.padding(top = 8.dp, start = 4.dp, end = 4.dp),
        )
    }
}

/**
 * 全部表情一屏摆开，调试和拍视频素材用（对应 iOS 的启动参数 -moodSheet YES）。
 * 横屏整屏显示，不是表单页；要不要接启动参数由 app 模块决定。
 */
@Composable
fun MoodSheetScreen() {
    val theme = Theme.byId(stringPref("theme", Theme.neon.id).value)
    val style = PetStyle.byRaw(stringPref("petStyle", PetStyle.Visor.raw).value)
    Column(
        Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom))).padding(horizontal = 50.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
    ) {
        for (row in Mood.catalog.chunked(9)) {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                for (m in row) {
                    Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        LiveMood(m, theme, style, Modifier.fillMaxWidth().height(62.dp), fps = 30.0)
                        Text(m.title, color = theme.text, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    }
                }
                repeat(9 - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}
