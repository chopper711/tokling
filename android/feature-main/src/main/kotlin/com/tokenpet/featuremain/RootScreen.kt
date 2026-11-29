package com.tokenpet.featuremain

import com.tokenpet.core.localized
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseInOut
import androidx.compose.animation.core.VectorConverter
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Celebration
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.History
import androidx.compose.material.icons.filled.Notifications
import androidx.compose.material.icons.filled.NotificationsOff
import androidx.compose.material.icons.outlined.SpaceDashboard
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Prefs
import com.tokenpet.core.Privacy
import com.tokenpet.core.Theme
import com.tokenpet.data.ConnectionState
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.notify.Badge
import com.tokenpet.notify.Growth
import com.tokenpet.notify.GrowthStore
import com.tokenpet.notify.Reminders
import com.tokenpet.pet.Accessory
import com.tokenpet.pet.PetBrain
import com.tokenpet.pet.PetHUD
import com.tokenpet.pet.PetView
import com.tokenpet.pet.ScanSweep
import kotlinx.coroutines.delay
import kotlin.math.roundToInt
import kotlin.random.Random

/**
 * 挂机屏：左边宠物、右边额度面板，另有只剩眼睛的简洁模式和纯净版。
 * 快照、会话事件、成长、提醒到宠物的全部接线都在这里；消耗曲线、花费分析、服务状态、分享卡、付费页也从这里弹出。
 *
 * @param onOpenSettings 设置页在别的模块，由外面打开
 * @param onOpenSessions 会话列表页在别的模块，由外面打开
 * @param celebrateToken 每次加一，宠物庆祝一次（外面的付费页买成功时用）
 * @param covered 外面有页面盖住了挂机屏（设置、会话、遥控）：宠物和装饰停下，不在看不见的地方重画
 */
@Composable
fun RootScreen(
    client: HelperClient,
    feed: SessionFeed,
    onOpenSettings: () -> Unit,
    onOpenSessions: () -> Unit,
    onOpenChat: (() -> Unit)? = null,
    pendingApprovals: Int = 0,
    chatRunning: Boolean = false,
    approvalCard: @Composable () -> Unit = {},
    celebrateToken: Int = 0,
    openShare: Boolean = false, // 截图用：一启动就打开分享页
    covered: Boolean = false,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val brain = remember {
        Prefs.init(context)
        PrefWatch.attach()
        PetBrain()
    }
    val ctrl = remember(client, feed) { MainController(context.applicationContext, client, feed, brain, scope) }
    LaunchedEffect(Unit) { if (openShare) ctrl.overlay = Overlay.Share }

    // 偏好：设置页改了马上生效
    PrefWatch.version
    val theme = Theme.byId(Prefs.string("theme"))
    val styleRaw = Prefs.string("petStyle")
    val style = PetStyle.byRaw(styleRaw)
    val nightDim = Prefs.bool("nightDim", true)
    val lowPower = Prefs.bool("lowPower")
    val minimal = Prefs.bool("minimal")
    val ambient = Prefs.bool("ambient", true)
    val pure = Prefs.bool("pure")
    val accessoryRaw = Prefs.string(GrowthStore.ACCESSORY_KEY)
    val accessory = Accessory.byRaw(accessoryRaw).takeIf { GrowthStore.isUnlockedAccessory(it.raw) } ?: Accessory.None
    // 宠物平时 30 帧（摸它时临时 60）；省电开关、系统省电模式、夜里调暗时降到 24
    val powerManager = remember { context.getSystemService(android.content.Context.POWER_SERVICE) as android.os.PowerManager }
    var systemSaver by remember { mutableStateOf(powerManager.isPowerSaveMode) }
    DisposableEffect(powerManager) {
        val receiver = object : android.content.BroadcastReceiver() {
            override fun onReceive(c: android.content.Context?, i: android.content.Intent?) { systemSaver = powerManager.isPowerSaveMode }
        }
        context.registerReceiver(receiver, android.content.IntentFilter(android.os.PowerManager.ACTION_POWER_SAVE_MODE_CHANGED))
        onDispose { context.unregisterReceiver(receiver) }
    }
    val fps = if (lowPower || systemSaver || (nightDim && ctrl.isNight)) 24.0 else 30.0
    // 有页面盖住挂机屏：宠物、HUD、扫描线都停下
    val paused = covered || ctrl.overlay != null

    val online = client.state == ConnectionState.Connected
    val linkText = when (client.state) {
        ConnectionState.Demo -> if (client.lightMode) "PHONE ONLY" else "DEMO"
        ConnectionState.Connected -> Privacy.host(client.snapshot.host.name).uppercase()
        ConnectionState.Searching -> "SEARCHING…"
        is ConnectionState.Offline -> "OFFLINE"
    }

    // ---- 接线

    val askNotify = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) ctrl.notifyGranted()
    }
    ctrl.requestNotify = { askNotify.launch(Reminders.PERMISSION) }
    ctrl.openSessions = onOpenSessions

    DisposableEffect(ctrl) {
        ctrl.start()
        onDispose { ctrl.stop() }
    }
    ImmersiveBars()

    LaunchedEffect(client.snapshot) { ctrl.onSnapshot(client.snapshot) }
    OnChange(client.refreshing) { if (client.refreshing) brain.thinkingStarted() else brain.thinkingEnded() }
    LaunchedEffect(client.state) { brain.offline = client.state is ConnectionState.Offline }
    LaunchedEffect(ambient) { brain.ambient = ambient }
    // 换造型、主题、饰品：宠物“重启”一下
    OnChange(styleRaw, theme.id, accessoryRaw) { brain.boot() }
    OnChange(GrowthStore.announce.size) { ctrl.showNextUnlock() }
    OnChange(client.paired?.id) { ctrl.pairedChanged() }
    // 会话全貌、录屏开关、隐藏的项目变了：重算眼睛的常驻状态
    LaunchedEffect(feed.state, feed.supported, PrefWatch.version) { ctrl.updateActivity() }
    OnChange(celebrateToken) {
        delay(1200) // 付费页还盖着，等它收起来再庆祝
        brain.celebrate()
    }

    val dim by rememberUpdatedState(nightDim)
    LaunchedEffect(ctrl) {
        while (true) {
            ctrl.tick(dim)
            delay(1000)
        }
    }
    // 防烧屏：每 3 分钟整体慢慢挪几个像素
    val drift = remember { Animatable(Offset.Zero, Offset.VectorConverter) }
    LaunchedEffect(Unit) {
        while (true) {
            delay(180_000)
            drift.animateTo(
                Offset(Random.nextFloat() * 12 - 6, Random.nextFloat() * 10 - 5),
                tween(6000, easing = EaseInOut),
            )
        }
    }
    val driftMod = Modifier.offset { IntOffset((drift.value.x * density).roundToInt(), (drift.value.y * density).roundToInt()) }

    // ---- 画面

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        BoxWithConstraints(Modifier.fillMaxSize()) {
            val wide = maxWidth <= 0.dp || maxHeight <= 0.dp || maxWidth >= maxHeight * 1.15f
            Box(Modifier.fillMaxSize().graphicsLayer { alpha = ctrl.fade.value }) {
                // 背景铺满全屏；宠物和面板留在安全区里，避开挖孔和圆角
                if (minimal && pure) {
                    // 纯净版：OLED 纯黑底（亮色主题也是黑底），整屏只有眼睛发光
                    Box(Modifier.fillMaxSize().background(Color.Black))
                } else {
                    Backdrop(theme, minimal)
                }
                if (minimal) {
                    // 简洁模式：全屏只有两只大眼睛。右下角留一个淡淡的按钮回到面板；
                    // 纯净版连这个按钮也藏起来：碰一下屏幕才露出 3 秒
                    PetView(
                        brain, theme, style, modifier = Modifier.fillMaxSize().then(driftMod), fps = fps, paused = paused, minimal = true, pure = pure,
                        onTouch = if (pure) ctrl::revealExit else null, onTwoFingerTap = ctrl::toggleMute,
                    )
                    Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                        // 状态条居中靠下；纯净版只在有新动态时才露出来
                        SessionBar(
                            feed, theme, brain, Modifier.align(Alignment.BottomCenter).padding(bottom = 34.dp).padding(horizontal = if (wide) 90.dp else 24.dp),
                            compact = true, urgentOnly = pure, dismissToken = ctrl.pureTouches, onClick = onOpenSessions,
                        )
                        val shown = !pure || ctrl.exitShown
                        val exitAlpha by animateFloatAsState(if (shown) 0.6f else 0f, tween(300), label = "exit")
                        Box(
                            Modifier.align(Alignment.BottomEnd).padding(bottom = 30.dp, end = 24.dp).size(44.dp).alpha(exitAlpha)
                                .clip(CircleShape).background(theme.card.copy(alpha = theme.card.alpha * 0.55f))
                                .then(if (shown) Modifier.tap { ctrl.setMinimal(false) } else Modifier),
                            contentAlignment = Alignment.Center,
                        ) { Ic(Icons.Outlined.SpaceDashboard, theme.dim, 20.dp) }
                    }
                    if (ambient && !pure) ScanSweep(theme, Modifier.fillMaxSize(), paused = paused)
                } else {
                    BoxWithConstraints(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                        val w = maxWidth
                        val h = maxHeight
                        val petShare = if (w.value > 0f && h.value > 0f) {
                            (0.38f + (h / w - 1.1f) * 0.075f).coerceIn(0.38f, 0.44f)
                        } else 0.42f
                        val petPane: @Composable (Modifier) -> Unit = { modifier ->
                            Box(modifier) {
                                PetView(brain, theme, style, accessory, Modifier.fillMaxSize(), fps = fps, paused = paused, onTwoFingerTap = ctrl::toggleMute)
                                PetHUD(
                                    brain, theme, client.snapshot, linkText, online, Modifier.fillMaxSize(),
                                    level = GrowthStore.level.lv, showToday = !feed.supported, paused = paused,
                                )
                                SessionBar(
                                    feed, theme, brain, Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp).padding(horizontal = 16.dp),
                                    onClick = onOpenSessions,
                                )
                                // 扫描线只扫宠物这一侧，不划过右边的数字
                                if (ambient) ScanSweep(theme, Modifier.fillMaxSize(), paused = paused)
                            }
                        }
                        val panel: @Composable (Modifier) -> Unit = { modifier ->
                            DashboardView(
                                client, feed, theme,
                                modifier.padding(top = if (wide) 14.dp else 8.dp, bottom = if (wide) 14.dp else 10.dp, start = if (wide) 12.dp else 14.dp, end = 14.dp),
                                onSettings = onOpenSettings, onChat = onOpenChat,
                                pendingApprovals = pendingApprovals, chatRunning = chatRunning, approvalCard = approvalCard,
                                onRefresh = ctrl::refresh,
                                onMinimal = { ctrl.setMinimal(true) },
                                onShare = ctrl::openShare,
                                onStatus = { ctrl.overlay = Overlay.Status },
                                onInsights = { ctrl.overlay = Overlay.Insights },
                                onQuota = ctrl::openQuota,
                                onEvent = ctrl::handle,
                            )
                        }
                        val line = listOf(Color.Transparent, theme.dataColor.copy(alpha = 0.15f), Color.Transparent)
                        // 只改变测量和摆放方式，旋转时保留轮播页、滚动位置和宠物动画。
                        Layout(
                            modifier = Modifier.fillMaxSize().then(driftMod),
                            content = {
                                petPane(Modifier.fillMaxSize())
                                Box(Modifier.background(if (wide) Brush.verticalGradient(line) else Brush.horizontalGradient(line)))
                                panel(Modifier.fillMaxSize())
                            },
                        ) { children, bounds ->
                            val width = bounds.maxWidth
                            val height = bounds.maxHeight
                            val divider = 1.dp.roundToPx().coerceAtMost(if (wide) width else height)
                            val petWidth = if (wide) (width * 0.48f).roundToInt().coerceAtMost(width - divider) else width
                            val petHeight = if (wide) height else (height * petShare).roundToInt().coerceAtMost(height - divider)
                            val lineWidth = if (wide) divider else (width * 0.7f).roundToInt()
                            val lineHeight = if (wide) (height * 0.7f).roundToInt() else divider
                            val pet = children[0].measure(Constraints.fixed(petWidth, petHeight))
                            val rule = children[1].measure(Constraints.fixed(lineWidth, lineHeight))
                            val x = if (wide) petWidth + divider else 0
                            val y = if (wide) 0 else petHeight + divider
                            val dashboard = children[2].measure(Constraints.fixed(width - x, height - y))
                            layout(width, height) {
                                pet.placeRelative(0, 0)
                                rule.placeRelative(if (wide) petWidth else (width - lineWidth) / 2,
                                    if (wide) (height - lineHeight) / 2 else petHeight)
                                dashboard.placeRelative(x, y)
                            }
                        }
                    }
                }
            }

            // 顶上的横幅：解锁成就、刷新结果
            Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).padding(top = 10.dp), contentAlignment = Alignment.TopCenter) {
                TopBanner(ctrl.toast) { b ->
                    UnlockToast(b, theme, Modifier.tap { ctrl.dismissToast() },
                        onApply = if (ctrl.canApply(b)) ({ ctrl.applyReward(b) }) else null)
                }
                val note = client.refreshNote
                TopBanner(note) { text -> RefreshNote(text, theme, Modifier.tap { client.refreshNote = null }) }
                LaunchedEffect(note) {
                    if (note != null) {
                        delay(3500)
                        if (client.refreshNote == note) client.refreshNote = null
                    }
                }
            }

            // 夜间调暗
            val night by animateFloatAsState(if (nightDim && ctrl.isNight) 0.45f else 0f, tween(2000), label = "night")
            if (night > 0f) Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = night)))
        }

        when (val o = ctrl.overlay) {
            null -> {}
            Overlay.Status -> Cover { ServiceStatusSheet(client, theme) { ctrl.overlay = null } }
            Overlay.Insights -> Cover { InsightsSheet(client, theme, onDone = { ctrl.overlay = null }) }
            is Overlay.Quota -> Cover {
                QuotaDetailSheet(client, o.provider, o.window, theme, onDone = { ctrl.overlay = null })
            }
            Overlay.Share -> ShareScreen(client.snapshot, theme, style, accessory) { ctrl.overlay = null }
        }
    }
}

/** 第一次不跑，之后键一变就跑（对应 SwiftUI 的 onChange） */
@Composable
private fun OnChange(vararg keys: Any?, block: suspend () -> Unit) {
    val first = remember { booleanArrayOf(true) }
    val run by rememberUpdatedState(block)
    LaunchedEffect(*keys) {
        if (first[0]) first[0] = false else run()
    }
}

/** 盖住整屏的页面：挡住点击，别漏到后面的挂机屏 */
@Composable
private fun Cover(content: @Composable () -> Unit) {
    Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures {} }) { content() }
}

/** 挂机屏不要状态栏和导航条；从边缘划一下才临时出来 */
@Composable
private fun ImmersiveBars() {
    val activity = LocalContext.current.findActivity()
    DisposableEffect(activity) {
        val window = activity?.window
        val bars = window?.let { WindowCompat.getInsetsController(it, it.decorView) }
        bars?.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        bars?.hide(WindowInsetsCompat.Type.systemBars())
        onDispose { bars?.show(WindowInsetsCompat.Type.systemBars()) }
    }
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}

/** 从顶上滑下来的横幅；收起的时候还要画着原来的内容，所以记住最后一次不为空的值 */
@Composable
private fun <V : Any> TopBanner(value: V?, content: @Composable (V) -> Unit) {
    var last by remember { mutableStateOf(value) }
    if (value != null) last = value
    val bounce = spring<IntOffset>(dampingRatio = 0.8f, stiffness = 195f)
    AnimatedVisibility(
        visible = value != null,
        enter = slideInVertically(bounce) { -it * 2 } + fadeIn(),
        exit = slideOutVertically(bounce) { -it * 2 } + fadeOut(),
    ) {
        last?.let { content(it) }
    }
}

/** 背景：深色渐变 + 网格 + 暗角 */
@Composable
private fun Backdrop(theme: Theme, minimal: Boolean) {
    Canvas(Modifier.fillMaxSize()) {
        drawRect(Brush.verticalGradient(listOf(theme.bgTop, theme.bgBottom)))
        val step = 36.dp.toPx()
        val grid = theme.eye.copy(alpha = if (theme.isLight) 0.05f else 0.045f)
        val lw = 0.5.dp.toPx()
        var x = 0f
        while (x < size.width) { drawLine(grid, Offset(x, 0f), Offset(x, size.height), lw); x += step }
        var y = 0f
        while (y < size.height) { drawLine(grid, Offset(0f, y), Offset(size.width, y), lw); y += step }
        drawRect(
            Brush.radialGradient(
                listOf(theme.eye.copy(alpha = if (theme.isLight) 0.05f else 0.1f), Color.Transparent),
                center = if (minimal) center else Offset(size.width * 0.22f, size.height * 0.5f),
                radius = (if (minimal) 520 else 420).dp.toPx(),
            ),
        )
        if (!theme.isLight) {
            drawRect(
                Brush.radialGradient(
                    0f to Color.Transparent, 250f / 700f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.55f),
                    center = center, radius = 700.dp.toPx(),
                ),
            )
        }
    }
}

/** 手动刷新后顶部的一句话：拉到新数据，或者没拉到、先显示旧的 */
@Composable
private fun RefreshNote(text: String, theme: Theme, modifier: Modifier = Modifier) {
    val ok = text.startsWith(localized(R.string.root_screen_updated)) || text == localized(R.string.main_controller_unmuted)
    val muted = text.startsWith(localized(R.string.root_screen_muted))
    val tone = if (ok) theme.dataColor else theme.gold
    val icon = when {
        muted -> Icons.Filled.NotificationsOff
        text == localized(R.string.main_controller_unmuted) -> Icons.Filled.Notifications
        text.startsWith("🎉") -> Icons.Filled.Celebration
        ok -> Icons.Filled.CheckCircle
        else -> Icons.Filled.History
    }
    Row(
        modifier.clip(CircleShape).background(theme.card).border(1.dp, tone.copy(alpha = 0.4f), CircleShape)
            .padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Ic(icon, tone, 16.dp)
        T(text, 13f, theme.text, weight = FontWeight.SemiBold)
    }
}

/** 解锁成就时从顶部掉下来的横幅 */
@Composable
private fun UnlockToast(badge: Badge, theme: Theme, modifier: Modifier = Modifier, onApply: (() -> Unit)? = null) {
    val detail = Growth.toastLine(badge)
    Row(
        modifier.widthIn(max = 520.dp)
            .shadow(14.dp, CircleShape, clip = false, ambientColor = theme.gold, spotColor = theme.gold)
            .clip(CircleShape).background(theme.card).border(1.dp, theme.gold.copy(alpha = 0.5f), CircleShape)
            .padding(horizontal = 16.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Box(Modifier.size(38.dp).clip(CircleShape).background(theme.gold.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
            Ic(badgeIcon(badge.symbol), theme.gold, 22.dp)
        }
        Column(Modifier.weight(1f, fill = false), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            T(localized(R.string.root_screen_achievement_unlocked) + badge.title, 15f, theme.text, weight = FontWeight.Black)
            T(detail, 12f, theme.dim, maxLines = 2)
        }
        if (onApply != null) {
            T(
                localized(R.string.root_screen_use), 14f, if (theme.isLight) Color.White else theme.bgTop, weight = FontWeight.Bold,
                modifier = Modifier.clip(CircleShape).background(theme.gold).tap(onApply).padding(horizontal = 14.dp, vertical = 7.dp),
            )
        }
    }
}
