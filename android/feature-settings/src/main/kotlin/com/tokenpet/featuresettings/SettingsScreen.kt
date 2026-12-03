package com.tokenpet.featuresettings

import com.tokenpet.core.localized
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tokenpet.core.DisplayPrefs
import com.tokenpet.core.Entitlements
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Privacy
import com.tokenpet.core.Theme
import com.tokenpet.data.ControlFeed
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.notify.Growth
import com.tokenpet.notify.GrowthStore
import com.tokenpet.notify.Reminders
import com.tokenpet.notify.Reward
import com.tokenpet.pet.Accessory
import com.tokenpet.core.AppLanguage
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.Mood
import com.tokenpet.pet.PetBrain
import com.tokenpet.pet.PetView
import com.tokenpet.pet.Vec
import com.tokenpet.uikit.Footnote
import com.tokenpet.uikit.LabeledRow
import com.tokenpet.uikit.PaywallScreen
import com.tokenpet.uikit.RowDivider
import com.tokenpet.uikit.Sheet
import com.tokenpet.uikit.SheetPage
import com.tokenpet.uikit.SheetRow
import com.tokenpet.uikit.SheetSection
import com.tokenpet.uikit.Store
import com.tokenpet.uikit.ToggleRow
import kotlinx.coroutines.launch

/** 设置页下面能打开的子页面 */
internal sealed interface SettingsPage {
    data object Paywall : SettingsPage
    data object Pairing : SettingsPage
    data object DirectKeys : SettingsPage
    data object ProviderOrder : SettingsPage
    data object Growth : SettingsPage
    data object MoodGallery : SettingsPage
    data object Control : SettingsPage
    data object SessionAlerts : SettingsPage
}

/**
 * 设置页。子页面（配对、填 Key、服务顺序、成长图鉴、表情馆、任务提醒、付费页）都在这里面自己导航。
 * onPurchased：付费页里买成功了，让主界面的宠物庆祝一下。
 */
@Composable
fun SettingsScreen(client: HelperClient, feed: SessionFeed, remote: ControlFeed, onDone: () -> Unit, onPurchased: () -> Unit = {}) {
    val stack = remember { PageStack<SettingsPage>() }
    PageHost(
        stack,
        root = { covered -> SettingsRoot(client, feed, covered, stack::push, onDone) },
    ) { page ->
        when (page) {
            SettingsPage.Paywall -> PaywallScreen(onDone = stack::pop, onPurchased = onPurchased,
                looks = localized(R.string.settings_screen_eye_styles_themes_and_accessories_all_unlocked, Growth.lockedStyles.size, Growth.lockedThemes.size, Growth.lockedAccessories.size))
            SettingsPage.Control -> RemoteScreen(remote, "control", stack::pop)
            SettingsPage.Pairing -> PairingScreen(client, feed, onDone = stack::pop)
            SettingsPage.DirectKeys -> DirectKeysScreen(client, onDone = stack::pop)
            SettingsPage.ProviderOrder -> ProviderOrderScreen(client, onDone = stack::pop)
            SettingsPage.Growth -> GrowthScreen(onOpen = stack::push, onDone = stack::pop)
            SettingsPage.MoodGallery -> MoodGalleryScreen(onDone = stack::pop)
            SettingsPage.SessionAlerts -> SessionAlertSettingsScreen(client, onDone = stack::pop)
        }
    }
}

@Composable
private fun SettingsRoot(client: HelperClient, feed: SessionFeed, covered: Boolean, open: (SettingsPage) -> Unit, onDone: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var themeId by stringPref("theme", Theme.neon.id)
    var styleRaw by stringPref("petStyle", PetStyle.Visor.raw)
    var hapticsOn by boolPref("hapticsOn", true)
    var hapticsStrength by doublePref("hapticsStrength", 1.0)
    var nightDim by boolPref("nightDim", true)
    var lowPower by boolPref("lowPower", false)
    var minimal by boolPref("minimal", false)
    var pure by boolPref("pure", false)
    var ambient by boolPref("ambient", true)
    var remindReset by boolPref(Reminders.resetKey, true)
    var remindLeftover by boolPref(Reminders.leftoverKey, true)
    var remindRunOut by boolPref(Reminders.runOutKey, true)
    var remindAuth by boolPref(Reminders.authKey, true)
    var recordingMode by boolPref(Privacy.KEY, false)
    var showUsed by boolPref(DisplayPrefs.SHOW_USED_KEY, false)
    var resetClock by boolPref(DisplayPrefs.RESET_CLOCK_KEY, false)
    var thresholdsRaw by stringPref(Reminders.thresholdsKey, "80,95,100")
    val accessory = stringPref(GrowthStore.ACCESSORY_KEY, Accessory.None.raw)

    var confirmUnpair by remember { mutableStateOf(false) }
    var intervalNote by remember { mutableStateOf<String?>(null) }
    var lockedHint by remember { mutableStateOf<String?>(null) }

    val skins = Store.skins
    val stats = GrowthStore.stats

    fun openPaywall() {
        Haptics.button()
        open(SettingsPage.Paywall)
    }

    val thresholdSet: Set<Int> = thresholdsRaw.split(',').mapNotNull { it.trim().toIntOrNull() }.toSet()

    fun toggleThreshold(t: Int) {
        val set = thresholdSet.toMutableSet()
        if (!set.remove(t)) set.add(t)
        thresholdsRaw = set.sorted().joinToString(",")
        Haptics.tick()
    }

    // 通知权限：安卓 13 以上要先问一次，给了再排提醒
    val askPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted && !client.isDemo) Reminders.reschedule(context, client.snapshot)
    }

    fun rescheduleReminders() {
        if (client.isDemo) return
        if (Reminders.needsPermissionRequest(context)) askPermission.launch(Reminders.PERMISSION)
        else Reminders.reschedule(context, client.snapshot)
    }

    SheetPage(localized(R.string.settings_screen_settings), onDone) {
        if (Entitlements.STORE_ENABLED) SheetSection {
            SheetRow({ openPaywall() }) {
                Text("🎨", fontSize = 16.sp)
                Spacer(Modifier.width(8.dp))
                Text(localized(R.string.settings_screen_unlock_all_looks), color = Sheet.text, fontSize = 16.sp)
                Spacer(Modifier.weight(1f).width(12.dp))
                Text(
                    if (skins) localized(R.string.settings_screen_unlocked) else localized(R.string.settings_screen_all_eyes_themes_and_accessories_unlocked),
                    color = Sheet.dim, fontSize = 15.sp, maxLines = 1,
                )
                Text("  ›", color = Sheet.dim, fontSize = 18.sp)
            }
        }

        SheetSection(header = localized(R.string.settings_screen_computer)) {
            LabeledRow(localized(R.string.remote_screen_remote_control), "", onClick = { open(SettingsPage.Control) })
            RowDivider()
            val p = client.paired
            if (p != null) {
                LabeledRow(localized(R.string.settings_screen_paired), Privacy.host(p.name))
                client.snapshot.helperVersion?.let {
                    RowDivider()
                    LabeledRow(localized(R.string.settings_screen_helper_version), it)
                }
                client.snapshot.helperNotice?.let {
                    RowDivider()
                    SheetRow { Footnote(it, color = Sheet.orange) }
                }
                RowDivider()
                PickerRow(localized(R.string.settings_screen_quota_refresh_on_computer), listOf(5, 10, 20).map { it to localized(R.string.settings_screen_min, it) }, client.snapshot.refreshMinutes ?: 10) { m ->
                    scope.launch { intervalNote = client.setRefreshMinutes(m) }
                }
                intervalNote?.let {
                    RowDivider()
                    SheetRow { Footnote(it, color = Sheet.red) }
                }
                RowDivider()
                SheetRow({ confirmUnpair = true }) { Text(localized(R.string.settings_screen_unpair_and_go_back_to_demo_mode), color = Sheet.red, fontSize = 16.sp) }
            } else {
                NavRow(localized(R.string.pairing_screen_connect_to_computer)) { open(SettingsPage.Pairing) }
                RowDivider()
                NavRow(localized(R.string.settings_screen_no_computer_app_enter_api_keys_to)) { open(SettingsPage.DirectKeys) }
            }
            RowDivider()
            PickerRow(localized(R.string.settings_screen_quota_numbers), listOf(false to localized(R.string.settings_screen_show_remaining), true to localized(R.string.settings_screen_show_used)), showUsed) {
                showUsed = it
                client.reapplyProviderPrefs()
            }
            RowDivider()
            PickerRow(localized(R.string.settings_screen_reset_time), listOf(false to localized(R.string.settings_screen_time_left), true to localized(R.string.settings_screen_reset_time_5ba593)), resetClock) {
                resetClock = it
                client.reapplyProviderPrefs()
            }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_privacy_mode_replace_project_and_computer_names), checked = recordingMode) { on ->
                recordingMode = on
                client.reapplyProviderPrefs()
            }
            RowDivider()
            NavRow(localized(R.string.provider_order_screen_services_order), remember(client.raw, LocalPrefsTick.current) { providerSummary(client.raw) }) { open(SettingsPage.ProviderOrder) }
        }

        SheetSection(
            header = localized(R.string.settings_screen_pet),
            footer = localized(R.string.settings_screen_the_last_three_eye_styles_and_locked),
        ) {
            val theme = Theme.byId(themeId)
            // 每种造型都实时动起来，直接看效果再选
            Column(Modifier.padding(horizontal = 12.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                for (row in PetStyle.entries.chunked(4)) {
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        for (st in row) {
                            // 读 skins 这个状态，买了外观包以后这里马上开锁
                            val opened = skins || Growth.isUnlockedStyle(st, stats.unlocked, false)
                            val kept = !opened && GrowthStore.isLegacyStyle(st, styleRaw)
                            StylePreview(st, theme, selected = st.raw == styleRaw, live = !covered, locked = !opened && !kept, kept = kept,
                                modifier = Modifier.weight(1f)) {
                                if (opened || kept) {
                                    styleRaw = st.raw
                                    lockedHint = null
                                } else {
                                    lockedHint = GrowthStore.lockedHint(Reward.Style(st))
                                    Haptics.warning()
                                }
                            }
                        }
                        repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
            RowDivider()
            Row(
                Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                for (t in Theme.all) {
                    // 读 skins 这个状态，买了外观包以后这里马上开锁
                    val opened = skins || Growth.isUnlockedTheme(t.id, stats.unlocked, false)
                    val kept = !opened && GrowthStore.isLegacyTheme(t.id, themeId)
                    val unlocked = opened || kept
                    ThemeChip(t, selected = t.id == themeId, locked = !unlocked, kept = kept) {
                        if (unlocked) {
                            themeId = t.id
                            lockedHint = null
                            Haptics.detent()
                        } else {
                            lockedHint = GrowthStore.lockedHint(Reward.Theme(t.id))
                            Haptics.warning()
                        }
                    }
                }
            }
            RowDivider()
            AccessoryChips(accessory, skins, modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) { lockedHint = it }
            val hint = lockedHint
            if (hint != null && !skins) {
                RowDivider()
                LockedHintRow(hint) { openPaywall() }
            }
            RowDivider()
            val lv = Growth.level(stats)
            NavRow(localized(R.string.growth_screen_growth_collection), "LV.${lv.lv} ${lv.title} · ${Growth.badges.count { it.id in stats.unlocked }}/${Growth.badges.size}") {
                open(SettingsPage.Growth)
            }
            RowDivider()
            NavRow(localized(R.string.growth_screen_expression_gallery), localized(R.string.settings_screen_expressions_tap_one_to_see_it, Mood.catalog.size)) { open(SettingsPage.MoodGallery) }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_minimal_mode_just_two_eyes_full_screen), minimal) { minimal = it }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_pure_mode_black_background_just_two_eyes), pure) {
                pure = it
                if (it) minimal = true
            }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_floating_particles_and_scanlines), ambient) { ambient = it }
        }

        SheetSection(
            header = localized(R.string.settings_screen_alerts),
            footer = localized(R.string.settings_screen_your_phone_schedules_these_alerts_locally_each),
        ) {
            ToggleRow(localized(R.string.settings_screen_alert_when_quota_resets), remindReset) { remindReset = it; rescheduleReminders() }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_alert_when_a_lot_is_left_close), remindLeftover) { remindLeftover = it; rescheduleReminders() }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_alert_when_the_current_pace_won_t), remindRunOut) { remindRunOut = it; rescheduleReminders() }
            RowDivider()
            Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(localized(R.string.settings_screen_alert_when_quota_reaches_these_levels), color = Sheet.text, fontSize = 16.sp)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (t in Reminders.thresholdChoices) {
                        val picked = t in thresholdSet
                        Text(
                            if (t == 100) localized(R.string.settings_screen_used_up) else "$t%",
                            color = Color.White, fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clip(RoundedCornerShape(50)).background(if (picked) Sheet.accent else Sheet.dim.copy(alpha = 0.15f))
                                .clickable { toggleThreshold(t) }.padding(horizontal = 10.dp, vertical = 5.dp),
                        )
                    }
                }
            }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_alert_when_sign_in_expires_or_a), remindAuth) { remindAuth = it; rescheduleReminders() }
        }

        SheetSection(footer = localized(R.string.settings_screen_choose_vibration_and_sound_for_when_claude)) {
            NavRow(localized(R.string.sessions_screen_ai_task_alerts)) { open(SettingsPage.SessionAlerts) }
        }

        SheetSection(header = localized(R.string.sessions_screen_vibration)) {
            ToggleRow(localized(R.string.settings_screen_haptic_feedback), hapticsOn) { hapticsOn = it }
            if (hapticsOn) {
                RowDivider()
                SheetRow {
                    Text(localized(R.string.settings_screen_intensity), color = Sheet.text, fontSize = 16.sp)
                    Spacer(Modifier.width(14.dp))
                    Slider(
                        value = hapticsStrength.toFloat().coerceIn(0.3f, 1f),
                        onValueChange = { hapticsStrength = it.toDouble() },
                        onValueChangeFinished = { Haptics.happy() },
                        valueRange = 0.3f..1f,
                        colors = SliderDefaults.colors(thumbColor = Color.White, activeTrackColor = Sheet.accent, inactiveTrackColor = Sheet.line),
                        modifier = Modifier.weight(1f),
                    )
                }
            }
        }

        SheetSection(
            header = localized(R.string.settings_screen_always_on),
            footer = localized(R.string.settings_screen_the_screen_stays_awake_while_tokenpet_is),
        ) {
            ToggleRow(localized(R.string.settings_screen_dim_from_11_pm_to_7_am), nightDim) { nightDim = it }
            RowDivider()
            ToggleRow(localized(R.string.settings_screen_power_saving_fps), lowPower) { lowPower = it }
        }

        SheetSection(header = localized(R.string.settings_screen_language)) {
            PickerRow(
                localized(R.string.settings_screen_app_language),
                listOf("auto" to localized(R.string.settings_screen_language_system), "zh" to "简体中文", "en" to "English"),
                AppLanguage.choice,
            ) { v ->
                // 旧语言写的提示条不留；页面重建后会按新语言重拉电脑的数据、重连事件流
                client.refreshNote = null
                // 安卓 13 起系统会自己重建页面；更早的版本手动重建，文字才会换过来
                if (AppLanguage.choose(v)) (context as? android.app.Activity)?.recreate()
            }
        }

        Footnote(
            localized(R.string.settings_screen_costs_are_estimated_from_each_provider_s),
            modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 10.dp),
        )
    }

    if (confirmUnpair) {
        val name = client.paired?.name ?: ""
        AlertDialog(
            onDismissRequest = { confirmUnpair = false },
            title = { Text(localized(R.string.settings_screen_unpair_from, name)) },
            text = { Text(localized(R.string.settings_screen_you_ll_need_a_new_pairing_code)) },
            confirmButton = {
                TextButton({
                    confirmUnpair = false
                    intervalNote = null
                    client.unpair()
                    feed.restart()
                }) { Text(localized(R.string.settings_screen_unpair), color = Sheet.red) }
            },
            dismissButton = { TextButton({ confirmUnpair = false }) { Text(localized(R.string.chat_screen_cancel), color = Sheet.accent) } },
            containerColor = Sheet.group, titleContentColor = Sheet.text, textContentColor = Sheet.dim,
        )
    }
}

/** 设置页里的造型预览：一只真的会动的小宠物，点它会开心并震一下 */
@Composable
internal fun StylePreview(
    style: PetStyle, theme: Theme, selected: Boolean, live: Boolean, modifier: Modifier = Modifier,
    /** 要成就解锁、还没解锁：盖一层锁，点了只交给 onSelect（由它提示还差什么） */
    locked: Boolean = false,
    /** 老用户升级前就在用、现在要成就解锁的：照常能用，标一下“已在用” */
    kept: Boolean = false,
    onSelect: () -> Unit,
) {
    val brain = remember { PetBrain().apply { ambient = false } }
    val shape = RoundedCornerShape(14.dp)
    val tap = tap@{
        onSelect()
        if (locked) return@tap
        Haptics.detent()
        brain.ambient = false
        brain.touchDown(Vec.Zero)
        brain.touchUp(isDrag = false, wasLongPress = false)
        brain.touchDown(Vec.Zero)
        brain.touchUp(isDrag = false, wasLongPress = false) // 连点两下 = 开心
    }
    Column(
        // 整块（预览 + 名字）都能点：选中，同时宠物开心一下
        modifier.clip(shape).clickable(onClick = tap),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            Modifier.fillMaxWidth().height(92.dp).clip(shape)
                .background(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom)))
                .border(if (selected) 2.5.dp else 1.dp, if (selected) Sheet.accent else Sheet.dim.copy(alpha = 0.25f), shape),
        ) {
            // 被子页面盖住时不画，省得在看不见的地方白跑动画
            // 只让选中的那只动：7 只一起按 30 帧画，滚动设置页会卡
            if (live) PetView(brain, theme, style, modifier = Modifier.fillMaxSize(), fps = 30.0, paused = !selected, motion = false)
            if (locked) {
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.5f)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Filled.Lock, null, tint = Color.White, modifier = Modifier.size(18.dp))
                }
            }
            // 盖一层接住点击：点预览是“选这个造型”，不是逗里面那只
            Box(Modifier.fillMaxSize().clickable(interactionSource = null, indication = null, onClick = tap))
        }
        Text(
            if (kept) localized(R.string.settings_screen_in_use, style.title) else style.title,
            color = if (selected) Sheet.accent else if (locked) Sheet.dim else Sheet.text, fontSize = 12.sp, maxLines = 1,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
        )
    }
}

@Composable
internal fun ThemeChip(theme: Theme, selected: Boolean, locked: Boolean = false, kept: Boolean = false, onClick: () -> Unit) {
    val shape = RoundedCornerShape(12.dp)
    Column(
        Modifier.clickable(interactionSource = null, indication = null, onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            Modifier.size(68.dp, 52.dp).clip(shape).background(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom)))
                .border(2.5.dp, if (selected) Sheet.accent else Color.Transparent, shape),
            contentAlignment = Alignment.Center,
        ) {
            Box(Modifier.size(46.dp, 30.dp).clip(RoundedCornerShape(8.dp)).background(theme.plate))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                repeat(2) {
                    Box(
                        Modifier.size(8.dp, 14.dp).shadow(4.dp, RoundedCornerShape(3.dp), ambientColor = theme.eye, spotColor = theme.eye)
                            .clip(RoundedCornerShape(3.dp)).background(theme.eye),
                    )
                }
            }
            if (locked) {
                Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.5f)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Filled.Lock, null, tint = Color.White, modifier = Modifier.size(18.dp))
                }
            }
        }
        Text(if (kept) localized(R.string.settings_screen_in_use, theme.name) else theme.name, color = if (locked) Sheet.dim else Sheet.text, fontSize = 12.sp)
    }
}

/** 饰品那一排小胶囊：解锁了的点一下戴上，没解锁的说差什么 */
@Composable
private fun AccessoryChips(accessory: MutableState<String>, skins: Boolean, modifier: Modifier = Modifier, onHint: (String?) -> Unit) {
    val stats = GrowthStore.stats
    Row(Modifier.horizontalScroll(rememberScrollState()).then(modifier), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        for (a in Accessory.entries) {
            val unlocked = skins || Growth.isUnlockedAccessory(a.raw, stats.unlocked, false)
            val on = accessory.value == a.raw
            val shape = RoundedCornerShape(50)
            Row(
                Modifier.alpha(if (unlocked) 1f else 0.5f).clip(shape)
                    .background(if (on) Sheet.accent.copy(alpha = 0.18f) else Sheet.dim.copy(alpha = 0.1f))
                    .border(1.5.dp, if (on) Sheet.accent else Color.Transparent, shape)
                    .clickable {
                        if (unlocked) {
                            accessory.value = a.raw
                            onHint(null)
                            Haptics.detent()
                        } else {
                            onHint(GrowthStore.lockedHint(a.raw))
                            Haptics.warning()
                        }
                    }
                    .padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(if (unlocked) accessoryIcon(a.icon) else Icons.Filled.Lock, null, tint = Sheet.text, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(6.dp))
                Text(a.displayName, color = Sheet.text, fontSize = 14.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal)
            }
        }
    }
}

/** 没解锁时的提示，旁边带“直接全解锁” */
@Composable
internal fun LockedHintRow(hint: String, onUnlockAll: () -> Unit) {
    SheetRow {
        Icon(Icons.Filled.Lock, null, tint = Sheet.dim, modifier = Modifier.size(14.dp))
        Spacer(Modifier.width(6.dp))
        Footnote(hint, modifier = Modifier.weight(1f))
        if (Entitlements.STORE_ENABLED) LinkText(localized(R.string.settings_screen_unlock_all_now), onClick = onUnlockAll)
    }
}
