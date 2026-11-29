package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.DragHandle
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import com.tokenpet.core.Fmt
import com.tokenpet.core.ProviderPrefs
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.Snapshot
import com.tokenpet.core.shortProviderName
import com.tokenpet.data.HelperClient
import com.tokenpet.pet.Haptics
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetRow
import com.tokenpet.uikit.SheetSection
import kotlinx.coroutines.launch

private data class ProviderItem(val id: String, val name: String, val detail: String)

private val RowHeight = 60.dp

/**
 * 服务显示和顺序：开关决定显不显示，拖右边的把手排先后。
 * 面板翻页、宠物表情、小组件、提醒都按这里来；省钱金额只算显示的那几家。
 */
@Composable
internal fun ProviderOrderScreen(client: HelperClient, onDone: () -> Unit) {
    val scope = rememberCoroutineScope()
    val items = remember { mutableStateListOf<ProviderItem>() }
    var hidden by remember { mutableStateOf(ProviderPrefs.hidden) }
    var note by remember { mutableStateOf<String?>(null) }
    // 正在拖哪一行、拖出去多远
    var dragging by remember { mutableStateOf<String?>(null) }
    var dragY by remember { mutableFloatStateOf(0f) }
    val rowPx = with(LocalDensity.current) { RowHeight.toPx() }

    fun load() {
        val ps = ProviderPrefs.sorted(client.raw.providers)
        items.clear()
        items.addAll(ps.map { ProviderItem(it.id, it.name, providerDetail(it)) })
        // 电脑上已经停用的，开关显示为关
        hidden = hidden + ps.filter { it.status == "disabled" }.map { it.id }
        ProviderPrefs.hidden = hidden
    }

    LaunchedEffect(client.raw.providers.map { it.id }) { load() }

    fun setShown(id: String, on: Boolean) {
        hidden = if (on) hidden - id else hidden + id
        ProviderPrefs.hidden = hidden
        client.reapplyProviderPrefs()
        Haptics.tick()
        if (client.isDemo) return
        scope.launch {
            note = client.setProviderEnabled(id, on)
            if (on) load()
        }
    }

    fun move(from: Int, to: Int) {
        items.add(to, items.removeAt(from))
        ProviderPrefs.order = items.map { it.id }
        client.reapplyProviderPrefs()
        Haptics.detent()
    }

    SheetPage(localized(R.string.provider_order_screen_services_order), onDone, doneLabel = localized(R.string.growth_screen_back)) {
        SheetSection(footer = localized(R.string.provider_order_screen_drag_the_handles_on_the_right_to)) {
            items.forEachIndexed { i, it ->
                key(it.id) {
                    val shown = it.id !in hidden
                    val lifted = dragging == it.id
                    Box(
                        Modifier.fillMaxWidth().height(RowHeight).zIndex(if (lifted) 1f else 0f)
                            .graphicsLayer { translationY = if (lifted) dragY else 0f }
                            .background(if (lifted) Sheet.line else Color.Transparent),
                    ) {
                        Row(Modifier.fillMaxSize().padding(start = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text(it.name, color = Sheet.text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
                                Text(it.detail, color = Sheet.dim, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Switch(
                                shown, onCheckedChange = { on -> setShown(it.id, on) },
                                enabled = !(shown && items.size - hidden.size <= 1), // 至少留一家
                                colors = SwitchDefaults.colors(checkedTrackColor = Sheet.green, checkedThumbColor = Color.White),
                            )
                            Box(
                                Modifier.size(48.dp, RowHeight).pointerInput(it.id) {
                                    detectDragGestures(
                                        onDragStart = { _ ->
                                            dragging = it.id
                                            dragY = 0f
                                        },
                                        onDragEnd = { dragging = null; dragY = 0f },
                                        onDragCancel = { dragging = null; dragY = 0f },
                                    ) { change, d ->
                                        change.consume()
                                        dragY += d.y
                                        // 拖过半行就和邻居换位置
                                        val idx = items.indexOfFirst { x -> x.id == it.id }
                                        if (dragY > rowPx / 2 && idx in 0 until items.lastIndex) {
                                            move(idx, idx + 1)
                                            dragY -= rowPx
                                        } else if (dragY < -rowPx / 2 && idx > 0) {
                                            move(idx, idx - 1)
                                            dragY += rowPx
                                        }
                                    }
                                },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Filled.DragHandle, localized(R.string.provider_order_screen_drag_to_reorder), tint = Sheet.dim)
                            }
                        }
                        if (i > 0 && !lifted) Box(Modifier.align(Alignment.TopStart)) { RowDivider() }
                    }
                }
            }
        }
        note?.let { Footnote(it, color = Orange, modifier = Modifier.padding(horizontal = 14.dp)) }

        val ag = client.raw.providers.firstOrNull { it.id == "antigravity" }
        if (ag != null) {
            SheetSection(
                header = localized(R.string.provider_order_screen_plan),
                footer = localized(R.string.provider_order_screen_the_antigravity_api_doesn_t_report_your),
            ) {
                PickerRow(
                    localized(R.string.provider_order_screen_antigravity_plan),
                    listOf("" to localized(R.string.provider_order_screen_not_set), "free" to localized(R.string.provider_order_screen_free), "pro" to localized(R.string.provider_order_screen_google_ai_pro_19_99_mo), "ultra" to localized(R.string.provider_order_screen_google_ai_ultra_249_99_mo)),
                    agPlanKey(ag.plan),
                ) { v ->
                    Haptics.tick()
                    if (!client.isDemo) scope.launch { note = client.setPlan("antigravity", v.ifEmpty { null }) }
                }
            }
        }

        if (hidden.isNotEmpty()) {
            SheetSection {
                SheetRow({
                    val was = hidden
                    hidden = emptySet()
                    ProviderPrefs.hidden = emptySet()
                    client.reapplyProviderPrefs()
                    if (!client.isDemo) scope.launch { for (id in was) note = client.setProviderEnabled(id, true) }
                }) { Text(localized(R.string.provider_order_screen_show_all), color = Sheet.accent, fontSize = 16.sp) }
            }
        }
    }
}

private fun agPlanKey(plan: String?): String = when (plan) {
    "Free", "免费" -> "free"
    "Google AI Pro" -> "pro"
    "Google AI Ultra" -> "ultra"
    else -> ""
}

private fun providerDetail(p: ProviderSnapshot): String {
    if (p.status == "disabled") return localized(R.string.provider_order_screen_turned_off_not_fetched_on_the_computer)
    if (p.isBalance) return p.balance?.let { localized(R.string.provider_order_screen_balance) + Fmt.money(it.amount, it.currency) } ?: localized(R.string.provider_order_screen_pay_as_you_go)
    val parts = mutableListOf<String>()
    p.plan?.let { parts += it }
    p.windows.maxByOrNull { it.usedPercent }?.let { parts += localized(R.string.provider_order_screen_lowest_remaining_quota, (100 - it.usedPercent).toInt()) }
    if (p.status == "error") parts += localized(R.string.provider_order_screen_read_error)
    return if (parts.isEmpty()) localized(R.string.provider_order_screen_subscription) else parts.joinToString(" · ")
}

/** 设置页那一行右边的小字 */
internal fun providerSummary(s: Snapshot): String {
    val hide = ProviderPrefs.hidden
    val shown = ProviderPrefs.sorted(s.providers).filter { it.id !in hide }
    val hiddenCount = s.providers.size - shown.size
    val first = shown.firstOrNull()?.let { shortProviderName(it) } ?: ""
    return if (hiddenCount > 0) localized(R.string.provider_order_screen_first_hidden, first, hiddenCount) else localized(R.string.provider_order_screen_first, first)
}
