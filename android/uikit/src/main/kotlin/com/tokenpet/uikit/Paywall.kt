package com.tokenpet.uikit

import com.tokenpet.core.localized
import android.app.Activity
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.Prefs
import com.tokenpet.core.Theme
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.MiniEyes

/**
 * 付费页：只卖一样东西，外观全解锁（眼睛、主题、饰品）。功能全部免费。
 * 从设置页顶部、没解锁的眼睛、主题和饰品都能打开。
 * onPurchased：买成功了，让挂机屏上的宠物庆祝一下。
 */
@Composable
fun PaywallScreen(
    onDone: () -> Unit,
    onPurchased: () -> Unit = {},
    /** 卖点第一行，比如 "3 种眼睛、7 套主题、4 个饰品直接全开"。哪些要锁由成就决定（在 notify 里），这里只管显示 */
    looks: String = localized(R.string.paywall_unlock_all_achievement_eyes_themes_and_accessories),
) {
    val activity = LocalContext.current as? Activity
    val theme = Theme.byId(Prefs.string("theme"))
    var happy by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) {
        Store.note = null
        Store.loadProducts()
    }
    LaunchedEffect(Store.justBought) {
        if (Store.justBought != null) {
            Store.justBought = null
            happy = true
            Haptics.kaChing()
            onPurchased()
        }
    }

    SheetPage(localized(R.string.paywall_unlock_all_looks), onDone) {
        Column(Modifier.fillMaxWidth().padding(top = 8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            MiniEyes(style = Prefs.string("petStyle") ?: "visor", color = theme.eye, mood = if (happy) 1 else 0, glow = true,
                modifier = Modifier.size(120.dp, 60.dp))
            Spacer(Modifier.height(10.dp))
            Text(localized(R.string.paywall_one_time_purchase_no_subscription), color = Sheet.text, fontSize = 17.sp, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(4.dp))
            Footnote(localized(R.string.paywall_every_feature_is_free_only_looks_are))
        }

        SheetSection(footer = localized(R.string.paywall_you_can_also_unlock_every_look_over)) {
            ProductCard(activity, Store.SKINS_ID, localized(R.string.paywall_unlock_all_looks), localized(R.string.paywall_unlock_looks),
                listOf(looks, localized(R.string.paywall_includes_future_looks), localized(R.string.paywall_achievements_still_count_and_collection_progress_isn)))
        }
        SheetSection(footer = localized(R.string.paywall_tap_restore_purchases_after_reinstalling_or_switching)) {
            SheetRow({ if (Store.busy == null) { Haptics.button(); Store.restore() } }) {
                Text(localized(R.string.paywall_restore_purchases), color = Sheet.accent, fontSize = 16.sp)
                Spacer(Modifier.weight(1f))
                if (Store.busy == "restore") CircularProgressIndicator(Modifier.size(18.dp), color = Sheet.dim, strokeWidth = 2.dp)
            }
            Store.note?.let {
                RowDivider()
                SheetRow { Footnote(it) }
            }
        }
    }
}

@Composable
private fun ProductCard(activity: Activity?, id: String, title: String, action: String, points: List<String>) {
    val owned = Store.skins
    val price = Store.price(id)
    Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(title, color = Sheet.text, fontSize = 20.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f))
            if (owned) Text(localized(R.string.paywall_unlocked), color = Sheet.green, fontSize = 15.sp, fontWeight = FontWeight.SemiBold)
            else if (price != null) Text(price, color = Sheet.text, fontSize = 20.sp, fontWeight = FontWeight.SemiBold)
        }
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            for (p in points) Row {
                Text("·", color = Sheet.dim, fontSize = 15.sp, modifier = Modifier.width(18.dp))
                Text(p, color = Sheet.text, fontSize = 15.sp)
            }
        }
        if (!owned) {
            val ready = price != null && activity != null
            Box(
                Modifier.fillMaxWidth().alpha(if (ready) 1f else 0.45f).clip(RoundedCornerShape(12.dp)).background(Sheet.proGradient)
                    .clickable(enabled = ready && Store.busy == null) { Haptics.button(); Store.buy(activity!!, id) }
                    .padding(vertical = 12.dp),
                contentAlignment = Alignment.Center,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    if (Store.busy == id) {
                        CircularProgressIndicator(Modifier.size(16.dp), color = Color.Black, strokeWidth = 2.dp)
                        Spacer(Modifier.width(8.dp))
                    }
                    Text(
                        if (price == null) (if (Store.loadFailed) localized(R.string.paywall_can_t_buy_right_now_try_again) else localized(R.string.paywall_loading_price)) else action,
                        color = Color.Black, fontSize = 16.sp, fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}
