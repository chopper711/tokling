package com.tokenpet.notify

import com.tokenpet.core.localized
import com.tokenpet.core.AISession
import com.tokenpet.core.Fmt
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.SessionText

// 会话提醒的规则，和 ios/TokenPet/Services/SessionAlerts.swift 对应。不碰 Android，可以在 JVM 上单测

/** 震动的样子，界面层照着震（SessionAlerts.perform 里有一套现成的） */
enum class AlertHaptic {
    Started, // 开工：一下轻的
    Done, // 完成：两下轻震
    Aborted, // 被中断：一下钝的
    NeedsPermission, // 等你批准：连续三下
    NeedsChoice, // 在问你问题：两下 + 停顿 + 一下
    Stalled, // 可能卡住：一下轻的
    Failed, // 出错：两下重的
}

enum class AlertSound { Normal, Urgent }

/**
 * 一条事件要怎么提醒。
 * passed：过了所有屏蔽规则（静音、夜间、短任务……）；haptic / sound 还要看这个类型的震动、声音开关。
 */
data class AlertResult(
    val passed: Boolean = false,
    val haptic: AlertHaptic? = null,
    val sound: AlertSound? = null,
    /** “需要你操作”没人理的话要按设置重复提醒 */
    val repeat: Boolean = false,
) {
    /** 不震也不响 */
    val isSilent: Boolean get() = haptic == null && sound == null

    companion object {
        val None = AlertResult()
    }
}

/** 可屏蔽的提醒类型和默认值（设计文档第 8 节） */
data class AlertKind(val type: String, val nameRes: Int, val vibrate: Boolean, val sound: Boolean) {
    /** 用到时再按当前语言取，切换语言后跟着变 */
    val name: String get() = localized(nameRes)
}

/** 提醒设置的一份快照 */
data class AlertConfig(
    val vibrate: Map<String, Boolean> = SessionAlertRules.kinds.associate { it.type to it.vibrate },
    val sound: Map<String, Boolean> = SessionAlertRules.kinds.associate { it.type to it.sound },
    /** 按工具的总开关；没列出来的工具当作关 */
    val tools: Map<String, Boolean> = mapOf("claude" to true, "codex" to true),
    val mutedProjects: Set<String> = emptySet(),
    val hiddenProjects: Set<String> = emptySet(),
    /** 临时静音到什么时候（毫秒时间戳），0 是没静音 */
    val muteUntilMs: Long = 0,
    /** 短任务阈值（秒），0 是关闭 */
    val shortSec: Double = 20.0,
    val repeatMin: Double = 2.0,
    /** 重复几次，-1 一直，0 不重复 */
    val repeatCount: Int = 3,
    /** 夜间全部静音 */
    val quietAll: Boolean = false,
)

object SessionAlertRules {
    val kinds: List<AlertKind> = listOf(
        AlertKind("started", R.string.session_alert_rules_started, true, false),
        AlertKind("done", R.string.session_alert_rules_done, true, false),
        AlertKind("aborted", R.string.session_alert_rules_interrupted, true, false),
        AlertKind("needsAction", R.string.session_alert_rules_needs_your_action, true, true),
        AlertKind("stalled", R.string.session_alert_rules_may_be_stuck, true, false),
        AlertKind("failed", R.string.session_alert_rules_stopped_on_error, true, false),
    )

    /** 夜间时段：23 点到早上 7 点 */
    fun isNightHour(hour: Int): Boolean = hour >= 23 || hour < 7

    /** 被项目设置“完全隐藏”的会话，列表和眼睛都不管 */
    fun isHidden(s: AISession, hiddenProjects: Set<String>): Boolean = s.project?.let { it in hiddenProjects } ?: false

    /** 这个会话的提醒有没有被屏蔽（工具、项目、临时静音） */
    fun isMuted(s: AISession, cfg: AlertConfig, nowMs: Long): Boolean {
        if (cfg.tools[s.tool] != true) return true
        val p = s.project
        if (p != null && (p in cfg.mutedProjects || p in cfg.hiddenProjects)) return true
        return cfg.muteUntilMs > nowMs
    }

    /** 状态变了就该停掉这个会话的重复提醒 */
    fun stopsRepeat(type: String): Boolean = type != "needsAction" && type != "progress"

    /** 这条事件要不要震、要不要响 */
    fun decide(ev: SessionEvent, cfg: AlertConfig, isNight: Boolean, nowMs: Long): AlertResult {
        val s = ev.session
        if (ev.type == "progress" || isMuted(s, cfg, nowMs)) return AlertResult.None
        val urgent = ev.type == "needsAction" || ev.type == "failed"
        if (isNight && (cfg.quietAll || !urgent)) return AlertResult.None
        // 短任务只给眼睛小反应
        if (ev.type == "done" || ev.type == "aborted") {
            val short = cfg.shortSec
            if (ev.quiet == true && short > 0) return AlertResult.None
            val d = s.last?.durationSec
            if (short > 0 && d != null && d < short) return AlertResult.None
        }
        // 只给“等你回复”这种低把握的推测改表情，不震
        if (ev.type == "needsAction" && s.need == "reply") return AlertResult.None
        return play(ev.type, s.need, cfg).copy(repeat = ev.type == "needsAction" && cfg.repeatCount != 0)
    }

    /** 重复提醒到点时再判断一次：临时静音了、夜里全静音了就跳过这一下 */
    fun repeatResult(need: String?, cfg: AlertConfig, isNight: Boolean, nowMs: Long): AlertResult {
        if (cfg.muteUntilMs > nowMs || (isNight && cfg.quietAll)) return AlertResult.None
        return play("needsAction", need, cfg)
    }

    /** 重复提醒隔多少毫秒 */
    fun repeatEveryMs(cfg: AlertConfig): Long = (maxOf(1.0, cfg.repeatMin) * 60_000).toLong()

    private fun play(type: String, need: String?, cfg: AlertConfig): AlertResult {
        if (type == "resolved" || type == "resumed") return AlertResult(passed = true)
        val haptic = if (cfg.vibrate[type] == true) {
            when (type) {
                "started" -> AlertHaptic.Started
                "done" -> AlertHaptic.Done
                "aborted" -> AlertHaptic.Aborted
                "needsAction" -> if (need == "permission") AlertHaptic.NeedsPermission else AlertHaptic.NeedsChoice
                "stalled" -> AlertHaptic.Stalled
                "failed" -> AlertHaptic.Failed
                else -> null
            }
        } else null
        val sound = if (cfg.sound[type] == true) (if (type == "needsAction") AlertSound.Urgent else AlertSound.Normal) else null
        return AlertResult(passed = true, haptic = haptic, sound = sound)
    }

    /** 系统通知的标题和正文 */
    data class Notice(val title: String, val body: String, val urgent: Boolean)

    /**
     * 应用在后台时发的系统通知：只有完成、需要操作、出错才发，文案和 iOS 实时活动的提醒一致。
     * level 是“显示多少内容”那一档（tool / project / detail）；projectName 是已经过了录屏模式处理的项目名。
     */
    fun notice(ev: SessionEvent, level: String, projectName: String?): Notice? {
        val s = ev.session
        val name = if (level == "tool" || projectName == null) s.toolName else "$projectName · ${s.toolName}"
        return when (ev.type) {
            "done" -> {
                var body = s.last?.let { localized(R.string.session_alert_rules_took) + SessionText.duration(it.durationSec) } ?: localized(R.string.session_alert_rules_this_turn_finished)
                val tk = s.last?.tokens
                if (tk != null && tk > 0) body += " · ${Fmt.tokens(tk)} token"
                Notice(localized(R.string.session_alert_rules_finished, name), body, urgent = false)
            }
            "needsAction" -> {
                if (s.need == "reply") return null // 低把握的推测只改表情
                val action = if (level != "detail") s.action?.copy(summary = null) else s.action
                val what = if (level == "tool") "" else action?.let { Fmt.detail(SessionText.action(it)) } ?: ""
                val title = if (s.need == "choice") localized(R.string.session_alert_rules_has_a_question_for_you, name) else "$name ${if (s.isGuess) localized(R.string.session_alert_rules_may_need_your_approval) else localized(R.string.session_alert_rules_needs_approval)}$what"
                Notice(title, localized(R.string.session_alert_rules_handle_it_on_your_computer), urgent = true)
            }
            "failed" -> Notice(localized(R.string.session_alert_rules_stopped, name), s.last?.reason?.takeIf { it.isNotEmpty() } ?: localized(R.string.session_alert_rules_check_on_your_computer), urgent = true)
            else -> null
        }
    }
}
