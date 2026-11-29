package com.tokenpet.core

import java.time.Duration
import java.time.Instant
import kotlin.math.max
import kotlin.math.min

/** 额度的使用节奏：按窗口已经过去的时间，算出“均匀用”应该用到多少，以及照现在的速度几点用完 */
data class Pace(
    /** 均匀使用的话，此刻应该用到的百分比 */
    val expected: Double,
    /** 照窗口开始到现在的平均速度，会在重置前用完的时间点；不会用完就是 null */
    val runOut: Instant?,
    /** 快重置了还剩一大截，提醒去用 */
    val leftover: Boolean,
) {
    /** 比均匀节奏快多少个百分点（正数 = 用快了） */
    fun ahead(used: Double): Double = used - expected
}

/** 窗口长度（秒） */
val QuotaWindow.windowLength: Double? get() = windowMinutes?.takeIf { it > 0 }?.let { it * 60.0 }

fun QuotaWindow.pace(now: Instant = Instant.now()): Pace? {
    val reset = resetDate ?: return null
    val len = windowLength ?: return null
    val remain = Duration.between(now, reset).toMillis() / 1000.0
    if (remain <= 0 || remain > len * 1.01) return null
    val elapsed = max(0.0, len - remain)
    val expected = min(100.0, elapsed / len * 100)
    var runOut: Instant? = null
    // 窗口刚开头几分钟的速度不准，过了 5% 再预测
    if (usedPercent > 0 && usedPercent < 100 && elapsed > len * 0.05) {
        val rate = usedPercent / elapsed // 每秒用掉的百分比
        val left = (100 - usedPercent) / rate
        if (left < remain) runOut = now.plusMillis((left * 1000).toLong())
    }
    val leftover = remain < len * 0.15 && usedPercent < 60
    return Pace(expected, runOut, leftover)
}

/** 窗口里最适合放在提醒和小组件里的短名字，比如 "Codex 5 小时" */
fun QuotaWindow.fullName(provider: String): String = if (label.startsWith(provider)) label else "$provider $label"
