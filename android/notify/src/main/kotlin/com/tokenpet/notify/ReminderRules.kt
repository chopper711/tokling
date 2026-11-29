package com.tokenpet.notify

import com.tokenpet.core.localized
import com.tokenpet.core.Fmt
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.Snapshot
import com.tokenpet.core.fullName
import com.tokenpet.core.pace
import com.tokenpet.core.shortProviderName
import com.tokenpet.core.windowLength
import java.time.Duration
import java.time.Instant
import kotlin.math.max
import kotlin.math.min

// 额度提醒的规则，和 ios/TokenPet/Services/Reminders.swift 对应。不碰 Android，可以在 JVM 上单测

/** 设置里的开关和阈值档位 */
data class ReminderSettings(
    val reset: Boolean = true,
    val leftover: Boolean = true,
    val runOut: Boolean = true,
    val auth: Boolean = true,
    val thresholds: List<Int> = ReminderRules.defaultThresholds,
)

/**
 * 一条要发的提醒。at 为 null 就是马上发；
 * onceKey 不为空的，真正发出去之后把这个标记记成 true（“撑不到重置”每一轮只说一次）。
 */
data class PlannedNotice(
    val id: String,
    val at: Instant?,
    val title: String,
    val body: String,
    val onceKey: String? = null,
)

/** 这一轮重排的结果：要发哪些提醒，以及“已经提醒过”的记录怎么改 */
data class ReminderPlan(
    val notices: List<PlannedNotice>,
    val setInts: Map<String, Int>,
    val setFlags: Set<String>,
    val clearFlags: Set<String>,
)

object ReminderRules {
    val thresholdChoices: List<Int> = listOf(50, 80, 90, 95, 100)
    val defaultThresholds: List<Int> = listOf(80, 95, 100)

    /** raw 是逗号分隔的档位，空字符串表示关掉，没设过用默认三档 */
    fun thresholds(raw: String?): List<Int> {
        return (raw ?: "80,95,100").split(',').mapNotNull { it.toIntOrNull() }.sorted()
    }

    /** 这一轮额度的标识：重置时间取整到分钟（有的接口每次返回的小数秒不一样） */
    fun roundId(w: QuotaWindow): String {
        val d = w.resetDate ?: return w.resetsAt ?: ""
        return Math.round(d.toEpochMilli() / 60000.0).toString()
    }

    // 旧版小助手会返回中文，新版会按请求头返回中文或英文。
    private val authPattern = Regex(
        """登录已过期|没登录|登录过期|令牌过期|Key 无效|没有权限|sign-in expired|(?:isn['’]t|not) signed in|invalid (?:API )?key|\b401\b|\b403\b""",
        RegexOption.IGNORE_CASE,
    )

    /** 登录过期、Key 失效才算；限流和网络问题不算 */
    fun isAuthProblem(text: String): Boolean = text.isNotEmpty() && authPattern.containsMatchIn(text)

    /**
     * 按最新数据把提醒整个重排一遍。
     * intOf / flagOf 读“已经提醒过”的记录（没有就是 0 / false），返回值里带着要写回去的改动。
     */
    fun plan(
        s: Snapshot,
        now: Instant,
        settings: ReminderSettings,
        intOf: (String) -> Int,
        flagOf: (String) -> Boolean,
    ): ReminderPlan {
        val notices = mutableListOf<PlannedNotice>()
        val setInts = mutableMapOf<String, Int>()
        val setFlags = mutableSetOf<String>()
        val clearFlags = mutableSetOf<String>()

        thresholds(s, now, settings.thresholds, intOf, notices, setInts)
        if (settings.auth) auth(s, flagOf, notices, setFlags, clearFlags)

        for (p in s.providers) {
            if (p.isBalance) continue
            for (w in p.windows) {
                val reset = w.resetDate ?: continue
                if (!reset.isAfter(now)) continue
                val name = w.fullName(shortProviderName(p))
                val remain = (100 - min(100.0, max(0.0, w.usedPercent))).toInt()
                val key = "${p.id}.${w.id}"

                // 1. 重置那一刻：用掉一小半以上才值得说
                if (settings.reset && w.usedPercent >= 30) {
                    notices += PlannedNotice(
                        "reset.$key", reset,
                        localized(R.string.reminder_rules_quota_has_reset, name),
                        localized(R.string.reminder_rules_you_used_last_time_your_quota_is, w.usedPercent.toInt()),
                    )
                }
                // 2. 快重置还剩一大截：周额度提前约 20 小时，5 小时额度提前约 36 分钟
                val len = w.windowLength
                if (settings.leftover && len != null && remain >= 40) {
                    val at = reset.minusMillis((len * 0.12 * 1000).toLong())
                    if (at.isAfter(now.plusSeconds(60))) {
                        notices += PlannedNotice(
                            "leftover.$key", at,
                            localized(R.string.reminder_rules_has_left, name, remain),
                            localized(R.string.reminder_rules_anything_unused_will_be_lost, Fmt.resetIn(reset, at)),
                        )
                    }
                }
                // 3. 照现在的速度撑不到重置：提前半小时说；已经来不及就立刻说，每一轮只说一次
                val out = if (settings.runOut) w.pace(now)?.runOut else null
                if (out != null) {
                    val onceKey = "tp.notified.runout.$key.${roundId(w)}"
                    if (!flagOf(onceKey)) {
                        val early = out.minusSeconds(30 * 60)
                        val soon = now.plusSeconds(5)
                        val at = if (early.isAfter(soon)) early else soon
                        notices += PlannedNotice(
                            "runout.$key", at,
                            localized(R.string.reminder_rules_at_this_pace_runs_out_around, name, Fmt.clock(out, now)),
                            localized(R.string.reminder_rules_you_ve_used_with_until_reset_pace, w.usedPercent.toInt(), Fmt.resetIn(reset, now).removePrefix(localized(R.string.reminder_rules_reset_prefix)).removeSuffix(localized(R.string.reminder_rules_until_reset))),
                            onceKey = onceKey,
                        )
                        if (Duration.between(now, at).toMillis() < 10_000) setFlags += onceKey
                    }
                }
            }
        }
        return ReminderPlan(notices, setInts, setFlags, clearFlags)
    }

    /** 额度用到设定的档位：立刻提醒。同一轮额度里每一档只说一次；一次跨过好几档只说最高的那档 */
    private fun thresholds(
        s: Snapshot,
        now: Instant,
        levels: List<Int>,
        intOf: (String) -> Int,
        notices: MutableList<PlannedNotice>,
        setInts: MutableMap<String, Int>,
    ) {
        if (levels.isEmpty()) return
        val sorted = levels.sorted()
        for (p in s.providers) {
            if (p.isBalance || p.status == "disabled") continue
            for (w in p.windows) {
                val used = w.usedPercent
                val top = sorted.lastOrNull { it <= used + 0.001 } ?: continue
                val round = "tp.notified.level.${p.id}.${w.id}.${roundId(w)}"
                if (top <= intOf(round)) continue
                setInts[round] = top
                val name = w.fullName(shortProviderName(p))
                val reset = w.resetDate?.let { Fmt.resetIn(it, now) } ?: ""
                val shown = Math.round(used).toInt()
                notices += if (top >= 100) {
                    PlannedNotice(
                        "level.${p.id}.${w.id}", null,
                        localized(R.string.reminder_rules_is_used_up, name),
                        if (reset.isEmpty()) localized(R.string.reminder_rules_use_another_one_for_now_or_wait) else localized(R.string.reminder_rules_switch_to_another_one_until_then, reset),
                    )
                } else {
                    // 两个数加起来正好 100
                    PlannedNotice(
                        "level.${p.id}.${w.id}", null,
                        localized(R.string.reminder_rules_has_reached_usage, name, shown),
                        if (reset.isEmpty()) localized(R.string.reminder_rules_left, 100 - shown) else localized(R.string.reminder_rules_left_65a644, 100 - shown, reset),
                    )
                }
            }
        }
    }

    /** 登录过期、Key 失效。每家出一次问题提醒一次，恢复正常后再出问题会再提醒 */
    private fun auth(
        s: Snapshot,
        flagOf: (String) -> Boolean,
        notices: MutableList<PlannedNotice>,
        setFlags: MutableSet<String>,
        clearFlags: MutableSet<String>,
    ) {
        for (p in s.providers) {
            if (p.status == "disabled") continue
            val text = listOfNotNull(p.error, p.note).joinToString(" ")
            val key = "tp.notified.auth.${p.id}"
            if (!isAuthProblem(text)) {
                if (p.status == "ok" && p.note == null) clearFlags += key // 恢复了
                continue
            }
            if (flagOf(key)) continue
            setFlags += key
            val fix = if (p.isBalance) localized(R.string.reminder_rules_set_your_key_again_on_your_computer, p.id) else localized(R.string.reminder_rules_open_on_your_computer_and_sign_in, p.name)
            notices += PlannedNotice(
                "auth.${p.id}", null,
                localized(R.string.reminder_rules_can_t_read_quota, p.name),
                localized(R.string.reminder_rules_sign_in_expired_or_the_key_is, fix),
            )
        }
    }
}
