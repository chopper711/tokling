package com.tokenpet.featuremain

import com.tokenpet.core.Fmt
import com.tokenpet.core.localized
import com.tokenpet.core.localizedQuantity
import android.content.Context
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tokenpet.core.Prefs
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.Snapshot
import com.tokenpet.core.hex
import com.tokenpet.core.parseIsoDate
import com.tokenpet.core.shortProviderName
import com.tokenpet.data.HelperClient
import com.tokenpet.data.SessionFeed
import com.tokenpet.notify.Badge
import com.tokenpet.notify.GrowthStore
import com.tokenpet.notify.Reminders
import com.tokenpet.notify.Reward
import com.tokenpet.notify.SessionAlerts
import com.tokenpet.notify.ToolColor
import com.tokenpet.pet.Haptics
import com.tokenpet.pet.PetActivity
import com.tokenpet.pet.PetBrain
import com.tokenpet.pet.RestMinutes
import com.tokenpet.pet.Satellite
import com.tokenpet.pet.Vec
import com.tokenpet.uikit.Store
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Duration
import java.time.Instant
import java.time.LocalTime

/** 从主界面弹出来、盖住整屏的页面 */
internal sealed interface Overlay {
    data object Status : Overlay
    data object Insights : Overlay
    data object Share : Overlay
    data class Quota(val provider: ProviderSnapshot, val window: QuotaWindow) : Overlay
}

/**
 * 挂机屏的接线：把快照、会话事件、面板操作接到宠物大脑、成长、提醒上（对应 iOS 的 RootView 里那些方法）。
 * 只在主线程用。
 */
internal class MainController(
    private val app: Context,
    private val client: HelperClient,
    private val feed: SessionFeed,
    val brain: PetBrain,
    private val scope: CoroutineScope,
) {
    var overlay by mutableStateOf<Overlay?>(null)
    var toast by mutableStateOf<Badge?>(null)
        private set
    var isNight by mutableStateOf(false)
        private set

    /** 纯净版：碰一下屏幕，返回按钮露出 3 秒 */
    var exitShown by mutableStateOf(false)
        private set
    var pureTouches by mutableIntStateOf(0)
        private set

    /** 切换面板 / 简洁模式时整屏淡出淡入 */
    val fade = Animatable(1f)

    /** 界面层接上：弹系统的通知权限框、打开会话列表 */
    var requestNotify: (() -> Unit)? = null
    var openSessions: () -> Unit = {}

    private var restAnchor: Instant = Instant.now()
    private var booted = false
    private var lastSnapshot: Snapshot? = null
    private var toastJob: Job? = null
    private var exitJob: Job? = null

    fun start() {
        Haptics.init(app)
        SessionAlerts.registerDefaults()
        Store.start(app) // 内购：读购买记录，决定哪些功能解锁
        client.startPolling()
        feed.onEvent = { handleSession(it) }
        feed.start()
        brain.onTap = { ackLead() }
        brain.onPetted = { if (feed.lead != null) openSessions() }
        // 等你处理的会话没人理：到点再震一次
        SessionAlerts.onRepeat = { _, r -> SessionAlerts.perform(app, r) }
        scope.launch {
            delay(2000)
            if (!client.isDemo) publish(client.snapshot)
        }
        if (!booted) {
            booted = true
            lastSnapshot = client.snapshot
            brain.setData(client.snapshot, null)
            scope.launch {
                delay(300)
                brain.boot()
                // 一打开先撒一次金币：省钱是这个应用的爽点
                if (client.snapshot.totals.savedUSD > 0) {
                    delay(1300)
                    brain.celebrate()
                }
            }
        }
    }

    fun stop() {
        feed.onEvent = null
        brain.onTap = null
        brain.onPetted = null
        SessionAlerts.onRepeat = null
    }

    /** 每秒一次：夜间判断、休息分档阈值 */
    fun tick(nightDim: Boolean) {
        val h = LocalTime.now().hour
        isNight = h >= 23 || h < 7
        brain.nightMode = nightDim && isNight
        SessionAlerts.isNight = isNight
        brain.restMinutes = RestMinutes(
            number(SessionAlerts.Key.restJustDone, 5.0), number(SessionAlerts.Key.restDoze, 30.0), number(SessionAlerts.Key.restSleep, 120.0),
        )
    }

    /** 设置页可能把数存成整数或小数，两种都认 */
    private fun number(key: String, def: Double): Double = (Prefs.raw.all[key] as? Number)?.toDouble() ?: def

    // ---- 额度数据

    fun onSnapshot(new: Snapshot) {
        val old = lastSnapshot
        lastSnapshot = new
        if (old == null || old == new) return
        brain.setData(new, if (client.isDemo) null else old)
        if (!client.isDemo) {
            celebrateWeeklyReset(old, new)
            publish(new)
        }
    }

    /** 周额度重置了：撒彩屑 + 顶部一句话。用掉的比例突然大降，或者重置时间往后跳了好几天，都算重置 */
    private fun celebrateWeeklyReset(old: Snapshot, new: Snapshot) {
        val names = mutableListOf<String>()
        for (p in new.providers) {
            if (p.isBalance) continue
            val op = old.providers.firstOrNull { it.id == p.id } ?: continue
            for (w in p.windows) {
                if ((w.windowMinutes ?: 0) < 7 * 24 * 60 - 60) continue
                val ow = op.windows.firstOrNull { it.id == w.id } ?: continue
                if (ow.usedPercent < 5) continue
                val dropped = ow.usedPercent - w.usedPercent >= 15
                val before = ow.resetDate
                val after = w.resetDate
                val jumped = before != null && after != null && Duration.between(before, after).seconds > 3 * 86400
                if (dropped || jumped) {
                    names += shortProviderName(p)
                    break
                }
            }
        }
        if (names.isEmpty()) return
        brain.confetti()
        client.refreshNote = localized(R.string.main_controller_weekly_quota_has_reset_back_to_full, Fmt.list(names.toList()))
    }

    /** 真数据到手：记成长、重排提醒 */
    private fun publish(s: Snapshot) {
        GrowthStore.ingest(if (client.isDemo) s else client.raw) // 成长按全部服务算，藏起来的服务不影响等级
        if (Reminders.needsPermissionRequest(app)) {
            // 有了真数据才问通知权限，而且只主动问一次
            if (!Prefs.bool(ASKED_KEY)) {
                Prefs.set(ASKED_KEY, true)
                requestNotify?.invoke()
            }
        } else if (Reminders.canNotify(app)) {
            Reminders.reschedule(app, s)
        }
    }

    /** 用户在系统的权限框里点了允许 */
    fun notifyGranted() {
        if (!client.isDemo) Reminders.reschedule(app, client.snapshot)
    }

    fun pairedChanged() {
        feed.restart()
        restAnchor = Instant.now()
    }

    // ---- 电脑上的 AI 会话

    /** 会话全貌变了：重算眼睛的常驻状态和卫星 */
    fun updateActivity() {
        if (!feed.supported || feed.state == null) {
            brain.activity = PetActivity.Unknown
            brain.satellites = emptyList()
            return
        }
        val list = feed.sessions.filter { !SessionAlerts.isHidden(it) }
        val active = list.filter { it.isActive }
        val s = active.firstOrNull()
        if (s != null) {
            brain.activity = when (s.state) {
                "needsAction" -> PetActivity.NeedsAction(s.need)
                "failed" -> PetActivity.Failed
                "stalled" -> PetActivity.Stalled
                else -> PetActivity.Working(s.phase, s.action?.kind, brain.quotaTight)
            }
        } else {
            val ended = list.mapNotNull { x ->
                val l = x.last ?: return@mapNotNull null
                val d = feed.local(parseIsoDate(l.endedAt)) ?: return@mapNotNull null
                d to (l.outcome == "done")
            }.maxByOrNull { it.first }
            brain.activity = PetActivity.Rest(ended?.first ?: restAnchor, ended?.second ?: false)
        }
        // 卫星：最多 6 颗，再多合并到最后一颗
        val sats = active.take(6).map { x ->
            val mode = when (x.state) {
                "needsAction" -> Satellite.Mode.Needs
                "failed" -> Satellite.Mode.Failed
                "stalled" -> Satellite.Mode.Stalled
                else -> Satellite.Mode.Working
            }
            Satellite(hex(ToolColor.hex(x.tool)), mode)
        }.toMutableList()
        if (active.size > 6 && sats.isNotEmpty()) sats[sats.size - 1] = sats.last().copy(count = active.size - 5)
        brain.satellites = sats
    }

    private fun handleSession(ev: SessionEvent) {
        // 重建出来的、电脑休眠后补读的旧事件（10 分钟以上）、被隐藏的项目都不提醒
        if (ev.replayed == true) return
        val at = feed.local(parseIsoDate(ev.at))
        if (at != null && Duration.between(at, Instant.now()).seconds >= 600) return
        if (SessionAlerts.isHidden(ev.session)) return
        updateActivity()
        if (ev.type != "progress") {
            val short = number(SessionAlerts.Key.shortSec, 0.0)
            val quiet = ev.quiet == true || (short > 0 && (ev.session.last?.durationSec ?: Double.POSITIVE_INFINITY) < short)
            brain.sessionEvent(ev.type, quiet, ev.session.last?.durationSec)
        }
        // 演示剧本只演给眼睛看，不震不响：没配对时剧本会一直循环，接上提醒手机就会响个不停
        if (feed.isDemo) return
        val r = SessionAlerts.handle(app, ev)
        if (r.passed) SessionAlerts.perform(app, r)
    }

    /** 单击眼睛：有会话在等你、出错或卡住时算“知道了”，停掉重复提醒 */
    private fun ackLead(): Boolean {
        val s = feed.lead ?: return false
        if (s.state !in setOf("needsAction", "failed", "stalled") || s.acked == true) return false
        feed.ack(s.key)
        SessionAlerts.stop(s.key)
        updateActivity()
        return true
    }

    /** 两指点屏幕：静音 30 分钟，再点一下取消。眼睛做“嘘”：眨一下眯眼，再看着你 */
    fun toggleMute() {
        Haptics.detent()
        if (SessionAlerts.mutedUntil != null) {
            SessionAlerts.mute(null)
            brain.sessionEvent("resolved", true, null)
            client.refreshNote = localized(R.string.main_controller_unmuted)
        } else {
            SessionAlerts.mute(1800.0)
            brain.sessionEvent("aborted", true, null)
            brain.lookAt(Vec.Zero, 1.2)
            client.refreshNote = localized(R.string.main_controller_muted_for_30_minutes_two_finger_tap)
        }
    }

    // ---- 面板上的操作

    /** 面板上的操作，宠物要有反应 */
    fun handle(e: DashEvent) {
        when (e) {
            DashEvent.PageChanged -> brain.lookAt(Vec(0.95, 0.1), 1.0)
            DashEvent.RingTapped -> brain.lookAt(Vec(0.95, 0.2), 1.4)
            DashEvent.SavingsTapped -> brain.celebrate()
            is DashEvent.Focus -> brain.focus(e.id)
        }
    }

    /** 点了额度环：环转完一圈再弹出消耗曲线 */
    fun openQuota(p: ProviderSnapshot, w: QuotaWindow) {
        scope.launch {
            delay(450)
            if (overlay == null) overlay = Overlay.Quota(p, w)
        }
    }

    fun openShare() {
        brain.celebrate()
        scope.launch {
            delay(500)
            if (overlay == null) overlay = Overlay.Share
        }
    }

    fun refresh() = client.refresh()

    /** 内购成功：付费页还盖着，等一会儿再庆祝 */
    fun purchased() {
        scope.launch {
            delay(1200)
            brain.celebrate()
        }
    }

    fun setMinimal(v: Boolean) {
        Haptics.detent()
        scope.launch {
            fade.animateTo(0f, tween(200))
            Prefs.set("minimal", v)
            brain.boot()
            fade.animateTo(1f, tween(250))
        }
    }

    fun revealExit() {
        pureTouches += 1 // 碰一下屏幕：纯净版的动态条收起
        exitShown = true
        exitJob?.cancel()
        exitJob = scope.launch {
            delay(3000)
            exitShown = false
        }
    }

    // ---- 解锁成就的横幅

    /** 解锁弹窗一个一个出；一口气解锁太多（第一次连上电脑时）就合成一条 */
    fun showNextUnlock() {
        val queue = GrowthStore.announce
        if (toast != null || queue.isEmpty()) return
        val list = queue.toList()
        if (list.size >= 4) {
            queue.clear()
            val rewards = list.mapNotNull { it.reward?.name }
            toast = Badge(
                "bulk", localizedQuantity(R.plurals.main_controller_unlocked_achievements_at_once, list.size, list.size),
                if (rewards.isEmpty()) localized(R.string.main_controller_see_settings_growth_collection) else localized(R.string.main_controller_new_rewards) + Fmt.list(rewards),
                "sparkles", null,
            ) { _, _ -> 1.0 }
        } else {
            toast = queue.removeAt(0)
        }
        brain.celebrate()
        val stay = if (toast?.let(::canApply) == true) 7000L else 4500L // 带「换上」按钮的多留一会儿
        toastJob?.cancel()
        toastJob = scope.launch {
            delay(stay)
            toast = null
            delay(600)
            showNextUnlock()
        }
    }

    /** 解锁的是眼睛或主题、而且现在没在用：横幅上给「换上」按钮（饰品解锁时已经自动戴上） */
    fun canApply(b: Badge): Boolean = when (val r = b.reward) {
        is Reward.Style -> Prefs.string("petStyle") != r.style.raw
        is Reward.Theme -> Prefs.string("theme") != r.id
        else -> false
    }

    /** 点横幅上的「换上」：换上这次解锁的眼睛或主题 */
    fun applyReward(b: Badge) {
        when (val r = b.reward) {
            is Reward.Style -> Prefs.set("petStyle", r.style.raw)
            is Reward.Theme -> Prefs.set("theme", r.id)
            else -> return
        }
        Haptics.detent()
        brain.celebrate()
        dismissToast()
    }

    /** 点一下横幅：马上收起，接着出下一条 */
    fun dismissToast() {
        toastJob?.cancel()
        toast = null
        toastJob = scope.launch {
            delay(500)
            showNextUnlock()
        }
    }

    private companion object {
        /** 已经主动问过一次通知权限 */
        const val ASKED_KEY = "tp.notifyAsked"
    }
}
