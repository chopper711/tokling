package com.tokenpet.notify

import android.app.ActivityManager
import android.content.Context
import android.media.RingtoneManager
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tokenpet.core.AISession
import com.tokenpet.core.Prefs
import com.tokenpet.core.Privacy
import com.tokenpet.core.SessionEvent
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.LocalTime

/**
 * 会话事件要不要震、要不要响、要不要重复提醒。
 * 眼睛表情不归这里管（一定展示），这里只管能屏蔽的打扰。在主线程上用。
 */
object SessionAlerts {
    /** 设置项的键，设置页读写同一批键 */
    object Key {
        fun vibrate(type: String) = "alert.vib.$type"
        fun sound(type: String) = "alert.sound.$type"
        fun tool(tool: String) = "alert.tool.$tool"
        const val mutedProjects = "alert.mutedProjects" // 逗号分隔
        const val hiddenProjects = "alert.hiddenProjects"
        const val shortSec = "alert.shortSec"
        const val repeatMin = "alert.repeatMin"
        const val repeatCount = "alert.repeatCount" // -1 一直
        const val quietAll = "alert.quietAll" // 夜间全部静音
        const val muteUntil = "alert.muteUntil"
        const val restJustDone = "rest.justDone"
        const val restDoze = "rest.doze"
        const val restSleep = "rest.sleep"
        const val contentLevel = "session.contentLevel"
    }

    val kinds: List<AlertKind> get() = SessionAlertRules.kinds

    /**
     * 把默认值写进还没设过的键（安卓没有 iOS 那种“注册默认值”），设置页直接读就是对的。
     * 应用启动、Prefs.init 之后调一次。数值类的键：shortSec / repeatMin / rest.* 存小数，repeatCount 存整数。
     */
    fun registerDefaults() {
        fun def(key: String, v: Boolean) { if (!Prefs.has(key)) Prefs.set(key, v) }
        fun def(key: String, v: Double) { if (!Prefs.has(key)) Prefs.set(key, v) }
        fun def(key: String, v: Int) { if (!Prefs.has(key)) Prefs.set(key, v) }
        def(Key.shortSec, 20.0); def(Key.repeatMin, 2.0); def(Key.repeatCount, 3); def(Key.quietAll, false)
        listOf("claude", "codex", "antigravity").forEach { def(Key.tool(it), true) }
        def(Key.restJustDone, 5.0); def(Key.restDoze, 30.0); def(Key.restSleep, 120.0)
        for (k in kinds) {
            def(Key.vibrate(k.type), k.vibrate)
            def(Key.sound(k.type), k.sound)
        }
    }

    /** 现在是不是夜间时段（23 点到 7 点）。handle 每次都会刷新；界面层的定时器也可以自己写进来 */
    var isNight: Boolean by mutableStateOf(false)

    fun refreshNight(now: LocalTime = LocalTime.now()): Boolean {
        isNight = SessionAlertRules.isNightHour(now.hour)
        return isNight
    }

    /** 重复提醒到点时回调，界面层在这里震动、出声（可以直接调 perform） */
    var onRepeat: ((key: String, result: AlertResult) -> Unit)? = null

    private val repeats = mutableMapOf<String, Job>()
    private val scope by lazy { CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate) }
    private val muteTick = mutableIntStateOf(0) // 静音状态变了让界面重画

    fun list(key: String): Set<String> = (Prefs.string(key) ?: "").split(',').filter { it.isNotEmpty() }.toSet()

    fun setList(key: String, v: Set<String>) = Prefs.set(key, v.sorted().joinToString(","))

    /** 当前的提醒设置。没写过的键用默认值 */
    fun config(): AlertConfig {
        val all = Prefs.raw.all
        fun num(key: String, def: Double) = (all[key] as? Number)?.toDouble() ?: def
        fun flags(prefix: String, defaults: Map<String, Boolean>): Map<String, Boolean> {
            val m = defaults.toMutableMap()
            for ((k, v) in all) if (k.startsWith(prefix) && v is Boolean) m[k.removePrefix(prefix)] = v
            return m
        }
        return AlertConfig(
            vibrate = flags("alert.vib.", kinds.associate { it.type to it.vibrate }),
            sound = flags("alert.sound.", kinds.associate { it.type to it.sound }),
            tools = flags("alert.tool.", mapOf("claude" to true, "codex" to true, "antigravity" to true)),
            mutedProjects = list(Key.mutedProjects),
            hiddenProjects = list(Key.hiddenProjects),
            muteUntilMs = (all[Key.muteUntil] as? Number)?.toLong() ?: 0L,
            shortSec = num(Key.shortSec, 20.0),
            repeatMin = num(Key.repeatMin, 2.0),
            repeatCount = (all[Key.repeatCount] as? Number)?.toInt() ?: 3,
            quietAll = all[Key.quietAll] as? Boolean ?: false,
        )
    }

    /** 临时静音到什么时候；没静音或者已经过点就是 null */
    val mutedUntil: Instant?
        get() {
            muteTick.intValue
            val v = (Prefs.raw.all[Key.muteUntil] as? Number)?.toLong() ?: 0L
            return if (v > System.currentTimeMillis()) Instant.ofEpochMilli(v) else null
        }

    /** 临时静音这么多秒；传 null 取消静音 */
    fun mute(seconds: Double?) {
        // 存毫秒时间戳（Prefs 的小数是单精度，存不下时间戳）
        val until = seconds?.let { System.currentTimeMillis() + (it * 1000).toLong() } ?: 0L
        Prefs.raw.edit().putLong(Key.muteUntil, until).apply()
        muteTick.intValue += 1
        if (seconds != null) stopAll()
    }

    /** 被项目设置“完全隐藏”的会话，列表和眼睛都不管 */
    fun isHidden(s: AISession): Boolean = SessionAlertRules.isHidden(s, list(Key.hiddenProjects))

    /** 这个会话的提醒有没有被屏蔽（工具、项目、临时静音） */
    fun isMuted(s: AISession): Boolean = SessionAlertRules.isMuted(s, config(), System.currentTimeMillis())

    /**
     * 来了一条会话事件：决定要不要提醒、怎么提醒，结果交给界面层去震（或者直接 perform）。
     * 应用在后台时，完成 / 需要操作 / 出错另外发一条系统通知。
     */
    fun handle(context: Context, ev: SessionEvent): AlertResult {
        val app = context.applicationContext
        refreshNight()
        // 状态变了就停掉旧的重复提醒，等你处理的那条通知也收掉
        if (SessionAlertRules.stopsRepeat(ev.type)) {
            approvalAlerts.clearEvent(ev.key)
            stop(ev.key)
            Notices.cancel(app, tag(ev.key))
        }
        val cfg = config()
        val r = SessionAlertRules.decide(ev, cfg, isNight, System.currentTimeMillis())
        if (!r.passed) return r
        if (ev.replayed != true && !isForeground(app)) notify(app, ev)
        if (ev.type == "needsAction") scheduleRepeat(app, ev, cfg)
        if (ev.type == "needsAction" && !r.isSilent && !approvalAlerts.claim(ev.key, null, android.os.SystemClock.elapsedRealtime())) {
            return r.copy(haptic = null, sound = null)
        }
        return r
    }

    private val approvalAlerts = ApprovalAlertDedup()

    fun newApproval(context: Context, key: String, id: String, tool: String, project: String?, choice: Boolean) {
        val cfg = config()
        if (cfg.tools[tool] != true || project in cfg.mutedProjects || project in cfg.hiddenProjects) return
        val r = SessionAlertRules.repeatResult(if (choice) "choice" else "permission", cfg, refreshNight(), System.currentTimeMillis())
        if (!r.isSilent && approvalAlerts.claim(key, id, android.os.SystemClock.elapsedRealtime())) perform(context, r)
    }

    private fun tag(key: String) = "tp.session.$key"

    private fun notify(app: Context, ev: SessionEvent) {
        val level = Prefs.string(Key.contentLevel) ?: "project"
        val n = SessionAlertRules.notice(ev, level, Privacy.project(ev.session.project)) ?: return
        Notices.post(app, if (n.urgent) Notices.SESSION_URGENT else Notices.SESSION, tag(ev.key), n.title, n.body)
    }

    private fun scheduleRepeat(app: Context, ev: SessionEvent, cfg: AlertConfig) {
        stop(ev.key)
        val every = SessionAlertRules.repeatEveryMs(cfg)
        val count = cfg.repeatCount
        if (count == 0) return
        repeats[ev.key] = scope.launch {
            var n = 0
            while (count < 0 || n < count) {
                delay(every)
                val r = SessionAlertRules.repeatResult(ev.session.need, config(), refreshNight(), System.currentTimeMillis())
                if (r.passed) {
                    // 在后台震不了，改成再发一次通知
                    if (!isForeground(app)) notify(app, ev)
                    onRepeat?.invoke(ev.key, r)
                }
                n += 1
            }
        }
    }

    /** “知道了”或者状态变了：停掉重复提醒 */
    fun stop(key: String) {
        repeats.remove(key)?.cancel()
    }

    fun stopAll() {
        repeats.values.forEach { it.cancel() }
        repeats.clear()
    }

    /** 应用是不是正开在前台 */
    fun isForeground(context: Context): Boolean {
        val info = ActivityManager.RunningAppProcessInfo()
        ActivityManager.getMyMemoryState(info)
        return info.importance == ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND
    }

    /** 照结果震动、出声。界面层不想自己写震动的话直接调这个（要 VIBRATE 权限，本模块清单里已声明） */
    fun perform(context: Context, r: AlertResult) {
        r.haptic?.let { h ->
            @Suppress("DEPRECATION")
            val v = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            if (v != null && v.hasVibrator()) {
                val (timings, amps) = pattern(h)
                runCatching { v.vibrate(VibrationEffect.createWaveform(timings, amps, -1)) }
            }
        }
        r.sound?.let {
            runCatching {
                RingtoneManager.getRingtone(context.applicationContext, RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION))?.play()
            }
        }
    }

    /** 每种震动的节奏（毫秒）和力度（0～255），照 iOS 那套手感折算 */
    private fun pattern(h: AlertHaptic): Pair<LongArray, IntArray> = when (h) {
        AlertHaptic.Started -> longArrayOf(0, 20) to intArrayOf(0, 115)
        AlertHaptic.Done -> longArrayOf(0, 20, 110, 25) to intArrayOf(0, 140, 0, 180)
        AlertHaptic.Aborted -> longArrayOf(0, 120) to intArrayOf(0, 150)
        AlertHaptic.NeedsPermission -> longArrayOf(0, 25, 135, 25, 135, 30) to intArrayOf(0, 230, 0, 230, 0, 255)
        AlertHaptic.NeedsChoice -> longArrayOf(0, 22, 108, 22, 348, 25) to intArrayOf(0, 180, 0, 180, 0, 205)
        AlertHaptic.Stalled -> longArrayOf(0, 15) to intArrayOf(0, 90)
        AlertHaptic.Failed -> longArrayOf(0, 120, 100, 120) to intArrayOf(0, 255, 0, 255)
    }
}

/** 各个工具的代表色（0xRRGGBB） */
object ToolColor {
    fun hex(tool: String): Long = when (tool) {
        "claude" -> 0xFF8A3D // 橙
        "codex" -> 0x2EE6C9 // 青
        "antigravity" -> 0x8B7CFF // 蓝紫
        else -> 0xB0B8C8
    }
}
