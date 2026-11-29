package com.tokenpet.pet

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import com.tokenpet.core.Prefs
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.random.Random

/**
 * 所有震动都在这里定义。强度统一乘设置里的“hapticsStrength”，总开关是“hapticsOn”。
 * 应用启动时先调 Haptics.init(context)。
 *
 * 每个震动由一串事件拼成：tr 是一下短促的点，cont 是一段持续的震。
 * 机型支持震动积木（API 30+）且整串都是短点时用积木，手感更脆；否则换算成一条波形。
 */
object Haptics {
    /** 代码里的临时开关（比如录屏时静音）；设置里的开关另算，两个都开才震 */
    var enabled = true

    private var vibrator: Vibrator? = null
    private var hasAmplitude = false
    private var hasPrimitives = false
    private var hasThud = false
    private var clickMs = 15
    private var tickMs = 10
    private var thudMs = 40
    private var purring = false
    private val handler = Handler(Looper.getMainLooper())
    private val resumePurr = Runnable { if (purring) startPurrWaveform() }

    fun init(context: Context) {
        if (vibrator != null) return
        val app = context.applicationContext
        val v = if (Build.VERSION.SDK_INT >= 31) {
            (app.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            app.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }
        if (v == null || !v.hasVibrator()) return
        vibrator = v
        hasAmplitude = v.hasAmplitudeControl()
        if (Build.VERSION.SDK_INT >= 30) {
            hasPrimitives = v.areAllPrimitivesSupported(
                VibrationEffect.Composition.PRIMITIVE_CLICK, VibrationEffect.Composition.PRIMITIVE_TICK,
            )
        }
        if (Build.VERSION.SDK_INT >= 31 && hasPrimitives) {
            hasThud = v.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_THUD)
            val d = v.getPrimitiveDurations(
                VibrationEffect.Composition.PRIMITIVE_CLICK, VibrationEffect.Composition.PRIMITIVE_TICK,
                VibrationEffect.Composition.PRIMITIVE_THUD,
            )
            if (d[0] > 0) clickMs = d[0]
            if (d[1] > 0) tickMs = d[1]
            if (d[2] > 0) thudMs = d[2]
        }
    }

    private val on: Boolean
        get() = enabled && vibrator != null && runCatching { Prefs.bool("hapticsOn", true) }.getOrDefault(true)

    private val strength: Double
        get() = runCatching { Prefs.double("hapticsStrength", 1.0) }.getOrDefault(1.0)

    // ---- 基础积木

    /** dur 为 0 表示一下短促的点 */
    private class Ev(val t: Double, val dur: Double, val intensity: Double, val sharpness: Double)

    private fun tr(t: Double, intensity: Double, sharpness: Double) = Ev(t, 0.0, intensity, sharpness)
    private fun cont(t: Double, dur: Double, intensity: Double, sharpness: Double) = Ev(t, dur, intensity, sharpness)

    /** curve：整体强度随时间的倍数（对应 iOS 的强度控制曲线） */
    private fun play(events: List<Ev>, curve: ((Double) -> Double)? = null) {
        if (!on || events.isEmpty()) return
        val v = vibrator ?: return
        val k = strength
        val effect = if (hasPrimitives && Build.VERSION.SDK_INT >= 30 && events.all { it.dur == 0.0 }) {
            composition(events, k, curve)
        } else {
            waveform(events, k, curve)
        } ?: return
        runCatching { v.vibrate(effect) }
        // 系统同一时间只能放一段震动：正在呼噜的话，这段放完再接着呼噜
        if (purring) {
            handler.removeCallbacks(resumePurr)
            val total = events.maxOf { it.t + max(it.dur, 0.03) }
            handler.postDelayed(resumePurr, (total * 1000).toLong() + 60)
        }
    }

    private fun composition(events: List<Ev>, k: Double, curve: ((Double) -> Double)?): VibrationEffect? {
        if (Build.VERSION.SDK_INT < 30) return null
        val comp = VibrationEffect.startComposition()
        var prevEnd = 0
        var added = 0
        for (e in events.sortedBy { it.t }) {
            val level = min(1.0, e.intensity * k * (curve?.invoke(e.t) ?: 1.0))
            if (level <= 0.01) continue
            val start = (e.t * 1000).toInt()
            val delay = max(0, start - prevEnd)
            // 又轻又脆的用小刻度，又钝又沉的用闷响，其余用普通的点
            if (e.sharpness >= 0.8 && e.intensity < 0.4) {
                comp.addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, min(1.0, level * 2).toFloat(), delay)
                prevEnd = start + tickMs
            } else if (hasThud && Build.VERSION.SDK_INT >= 31 && e.sharpness < 0.25) {
                comp.addPrimitive(VibrationEffect.Composition.PRIMITIVE_THUD, level.toFloat(), delay)
                prevEnd = start + thudMs
            } else {
                comp.addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, level.toFloat(), delay)
                prevEnd = start + clickMs
            }
            added++
        }
        return if (added > 0) comp.compose() else null
    }

    /** 按毫秒铺一条强度曲线，再合并成波形的分段 */
    private fun waveform(events: List<Ev>, k: Double, curve: ((Double) -> Double)?): VibrationEffect? {
        val totalMs = (events.maxOf { it.t + max(it.dur, 0.04) } * 1000).toInt() + 1
        val amp = IntArray(totalMs)
        for (e in events) {
            val start = (e.t * 1000).toInt()
            val transient = e.dur == 0.0
            // 短点：越脆越短；不能调强度的机型用长短代替轻重
            var len = if (transient) (10 + (1 - e.sharpness) * 20).toInt() else (e.dur * 1000).toInt()
            if (transient && !hasAmplitude) len = max(4, (len * min(1.0, e.intensity * k)).toInt())
            for (ms in start until min(totalMs, start + len)) {
                val at = if (transient) e.t else ms / 1000.0
                val level = min(1.0, e.intensity * k * (curve?.invoke(at) ?: 1.0))
                // 持续的震在不能调强度的机型上，太弱的直接不震
                val a = if (hasAmplitude) (level * 255).toInt() / 8 * 8 else if (transient || level >= 0.3) 255 else 0
                if (a > amp[ms]) amp[ms] = a
            }
        }
        val timings = ArrayList<Long>()
        val amps = ArrayList<Int>()
        var i = 0
        while (i < totalMs) {
            var j = i
            while (j < totalMs && amp[j] == amp[i]) j++
            timings.add((j - i).toLong())
            amps.add(min(255, amp[i]))
            i = j
        }
        // 去掉结尾的静音
        while (amps.isNotEmpty() && amps.last() == 0) {
            amps.removeAt(amps.size - 1)
            timings.removeAt(timings.size - 1)
        }
        if (amps.isEmpty()) return null
        return VibrationEffect.createWaveform(timings.toLongArray(), amps.toIntArray(), -1)
    }

    // ---- 宠物

    /** 单击：轻轻“啵”一下 */
    fun tap() = play(listOf(tr(0.0, 0.55, 0.55)))

    /** 双击开心：两下往上走 */
    fun happy() = play(listOf(tr(0.0, 0.5, 0.4), tr(0.09, 0.8, 0.7)))

    /** 拖动时的细小刻度 */
    fun tick() = play(listOf(tr(0.0, 0.28, 0.9)))

    /** 生气：两下重的 */
    fun angry() = play(listOf(tr(0.0, 1.0, 0.9), tr(0.11, 1.0, 1.0), cont(0.12, 0.18, 0.6, 0.2)))

    /** 被吓一跳（睡着时被碰） */
    fun startle() = play(listOf(tr(0.0, 0.9, 0.3), cont(0.02, 0.15, 0.5, 0.1)))

    /** 心跳：咚-咚 */
    fun heartbeat() = play(listOf(tr(0.0, 0.75, 0.15), tr(0.16, 0.5, 0.1)))

    /** 头晕：一阵乱抖，慢慢变弱 */
    fun dizzy() {
        val ev = ArrayList<Ev>()
        ev.add(cont(0.0, 1.1, 0.8, 0.3))
        for (i in 0 until 10) {
            val t = i * 0.1 + Random.nextDouble() * 0.04
            ev.add(tr(t, 1 - i / 12.0, 0.2 + Random.nextDouble() * 0.6))
        }
        play(ev) { t -> 1 - 0.9 * (t / 1.1).coerceIn(0.0, 1.0) }
    }

    /** 赚钱了：“叮叮叮”，一声比一声亮，最后一阵闪光 */
    fun kaChing(count: Int = 4) {
        val ev = ArrayList<Ev>()
        for (i in 0 until count) {
            val f = i.toDouble() / max(count - 1, 1)
            ev.add(tr(i * 0.085, 0.45 + 0.5 * f, 0.5 + 0.5 * f))
        }
        ev.add(cont(count * 0.085, 0.25, 0.35, 1.0))
        play(ev)
    }

    /** 额度告急 */
    fun warning() = play(listOf(tr(0.0, 0.7, 0.6), tr(0.2, 0.7, 0.6)))

    /** 开机：两下低沉的心跳 + 一段上扬 */
    fun boot() {
        play(listOf(tr(0.0, 0.6, 0.1), tr(0.17, 0.4, 0.1), cont(0.35, 0.5, 0.5, 0.5), tr(0.86, 0.8, 1.0))) { t ->
            if (t < 0.35) 1.0 else 0.1 + 0.9 * ((t - 0.35) / 0.5).coerceIn(0.0, 1.0)
        }
    }

    /** 开始思考（刷新数据） */
    fun thinking() = play(listOf(tr(0.0, 0.3, 0.8), tr(0.07, 0.3, 0.8), tr(0.14, 0.3, 0.8)))

    // ---- 呼噜（长按抚摸），循环播放直到松手

    fun purrStart() {
        if (!on) return
        purring = true
        startPurrWaveform()
    }

    private fun startPurrWaveform() {
        val v = vibrator ?: return
        val k = strength
        val n = 24 // 一秒 24 下，像猫打呼噜
        val timings = LongArray(n * 2)
        val amps = IntArray(n * 2)
        for (i in 0 until n) {
            val phase = sin(i.toDouble() / n * PI * 2)
            val pulse = min(1.0, (0.32 + 0.12 * phase) * k)
            val base = min(1.0, 0.18 * k)
            if (hasAmplitude) {
                timings[i * 2] = 14
                amps[i * 2] = max(1, (pulse * 255).toInt())
                timings[i * 2 + 1] = if (i % 3 == 0) 28 else 27 // 凑满一秒
                amps[i * 2 + 1] = (base * 255).toInt()
            } else {
                timings[i * 2] = max(4, (14 * pulse * 1.6).toLong())
                amps[i * 2] = 255
                timings[i * 2 + 1] = 42 - timings[i * 2]
                amps[i * 2 + 1] = 0
            }
        }
        runCatching { v.vibrate(VibrationEffect.createWaveform(timings, amps, 0)) }
    }

    fun purrStop() {
        if (!purring) return
        purring = false
        handler.removeCallbacks(resumePurr)
        runCatching { vibrator?.cancel() }
    }

    // ---- AI 会话状态（设计文档 5.1）

    /** 开工：轻点一下 */
    fun taskStarted() = play(listOf(tr(0.0, 0.45, 0.6)))

    /** 完成：两下轻震 */
    fun taskDone() = play(listOf(tr(0.0, 0.55, 0.5), tr(0.13, 0.7, 0.7)))

    /** 被中断：一下钝的 */
    fun taskAborted() = play(listOf(cont(0.0, 0.12, 0.6, 0.1)))

    /** 等你批准：连续三下 */
    fun taskNeedsPermission() = play(listOf(tr(0.0, 0.9, 0.7), tr(0.16, 0.9, 0.7), tr(0.32, 1.0, 0.8)))

    /** 在问你问题：两下 + 停顿 + 一下 */
    fun taskNeedsChoice() = play(listOf(tr(0.0, 0.7, 0.6), tr(0.13, 0.7, 0.6), tr(0.5, 0.8, 0.7)))

    /** 可能卡住：一下轻的 */
    fun taskStalled() = play(listOf(tr(0.0, 0.35, 0.3)))

    /** 出错：两下重的 */
    fun taskFailed() = play(listOf(tr(0.0, 1.0, 0.3), cont(0.01, 0.12, 0.7, 0.1), tr(0.22, 1.0, 0.3), cont(0.23, 0.12, 0.7, 0.1)))

    // ---- 面板

    /** 翻页卡位 */
    fun detent() = play(listOf(tr(0.0, 0.6, 0.75)))

    /** 额度环跑起来时的一串刻度，越接近用量越密 */
    fun ringSweep(percent: Double) {
        val steps = max(3, min(14, (percent / 8).toInt()))
        val ev = ArrayList<Ev>()
        for (i in 0 until steps) {
            val f = i.toDouble() / steps
            ev.add(tr(0.55 * (1 - (1 - f).pow(2)), 0.25 + 0.35 * f, 0.85))
        }
        if (percent >= 85) ev.add(tr(0.62, 0.9, 0.4))
        play(ev)
    }

    /** 哭：三下越来越弱的抽泣 */
    fun sob() = play(listOf(cont(0.0, 0.18, 0.55, 0.15), cont(0.3, 0.16, 0.42, 0.15), cont(0.58, 0.2, 0.3, 0.1)))

    /** 被摇晕：重重一下，再软软地塌下去 */
    fun knockout() = play(listOf(tr(0.0, 1.0, 0.8), cont(0.08, 0.5, 0.5, 0.05)))

    /** 按钮 */
    fun button() = play(listOf(tr(0.0, 0.5, 0.7)))
}
