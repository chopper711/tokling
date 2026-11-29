package com.tokenpet.core

import java.text.NumberFormat
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.abs
import kotlin.math.max

/** 数字、时间的统一写法，和 iOS 端的 Fmt 保持一致 */
object Fmt {
    fun decimal(n: Double, digits: Int, minimum: Int = digits, grouping: Boolean = true): String =
        NumberFormat.getNumberInstance(AppLanguage.locale).apply {
            minimumFractionDigits = minimum
            maximumFractionDigits = digits
            isGroupingUsed = grouping
        }.format(n)

    /** 中文沿用万、亿，英文用 K、M、B。 */
    fun tokens(n: Double): String = if (AppLanguage.tag == "zh") {
        when {
            n >= 1e8 -> localized(R.string.fmt_tokens_yi, decimal(n / 1e8, if (n >= 1e10) 0 else 1, grouping = false))
            n >= 1e4 -> localized(R.string.fmt_tokens_wan, decimal(n / 1e4, if (n >= 1e7) 0 else 1, grouping = false))
            else -> decimal(n, 0)
        }
    } else {
        when {
            n >= 1e9 -> localized(R.string.fmt_tokens_billion, decimal(n / 1e9, 1, 0))
            n >= 1e6 -> localized(R.string.fmt_tokens_yi, decimal(n / 1e6, 1, 0))
            n >= 1e3 -> localized(R.string.fmt_tokens_wan, decimal(n / 1e3, 1, 0))
            else -> decimal(n, 0)
        }
    }

    /** 日志里的模型 id 换成好认的名字：claude-opus-5-5 → Claude Opus 5.5。认不出来的原样显示 */
    fun modelName(id: String): String {
        val raw = id.substringAfterLast('/')
        val m = raw.lowercase()
        if (m.isEmpty() || m == "unknown") return localized(R.string.fmt_unknown_model)
        val parts = m.split('-').filter { it.isNotEmpty() }
        fun cap(s: String) = s.replaceFirstChar { it.uppercase() }
        return when (parts.firstOrNull()) {
            "claude" -> {
                val words = mutableListOf("Claude")
                val nums = mutableListOf<String>()
                for (p in parts.drop(1)) {
                    if (p.length == 8 && p.toIntOrNull() != null) continue // 末尾日期
                    if (p.toIntOrNull() != null) nums += p else words += cap(p)
                }
                (words + if (nums.isEmpty()) emptyList() else listOf(nums.joinToString("."))).joinToString(" ")
            }
            "gemini", "gemma" -> parts.joinToString(" ") { cap(it) }
            "gpt" ->
                if (parts.size > 1 && parts[1] == "oss") "GPT-OSS" + if (parts.size > 2) " " + parts.drop(2).joinToString(" ").uppercase() else ""
                else (listOf("GPT-" + (parts.getOrNull(1) ?: "")) + parts.drop(2).map { cap(it) }).joinToString(" ")
            "deepseek" -> "DeepSeek " + parts.drop(1).joinToString(" ") { cap(it) }
            "kimi" -> "Kimi " + parts.drop(1).joinToString(" ") { cap(it) }
            else -> raw
        }
    }

    fun list(values: List<String>): String = values.joinToString(localized(R.string.display_list_separator))

    fun detail(value: String): String = localized(R.string.display_detail_suffix, value)

    fun date(date: java.time.LocalDate): String =
        java.time.format.DateTimeFormatter.ofLocalizedDate(java.time.format.FormatStyle.MEDIUM)
            .withLocale(AppLanguage.locale).format(date)

    /** 月费：整数不带小数（$20），有零头才带（$19.99） */
    fun price(n: Double): String = "$" + decimal(n, if (n == Math.rint(n)) 0 else 2)

    fun usd(n: Double, decimals: Boolean = false): String {
        val two = decimals || abs(n) < 100
        return "$" + decimal(n, if (two) 2 else 0)
    }

    fun money(n: Double, currency: String): String {
        val sym = when (currency) { "CNY" -> "¥"; "USD" -> "$"; else -> "$currency " }
        return sym + decimal(n, 2)
    }

    /** "2 小时 31 分后重置" / "3 天 4 小时后重置" */
    fun resetIn(date: Instant?, now: Instant = Instant.now()): String {
        date ?: return ""
        val s = Duration.between(now, date).seconds
        if (s <= 0) return localized(R.string.fmt_resetting_soon)
        val d = s / 86400; val h = (s % 86400) / 3600; val m = (s % 3600) / 60
        if (d > 0) return if (h > 0) localized(R.string.fmt_resets_in_d_h, d, h) else localizedQuantity(R.plurals.fmt_resets_in_days, d.toInt(), d)
        if (h > 0) return localized(R.string.fmt_resets_in_h_m, h, m)
        return localized(R.string.fmt_resets_in_min, max(m, 1))
    }

    /** 紧凑版："2时31分后" / "3天4时后" */
    fun resetShort(date: Instant?, now: Instant = Instant.now()): String {
        date ?: return ""
        val s = Duration.between(now, date).seconds
        if (s <= 0) return localized(R.string.fmt_resetting_soon)
        val d = s / 86400; val h = (s % 86400) / 3600; val m = (s % 3600) / 60
        if (d > 0) return localized(R.string.fmt_in_d_h, d, h)
        if (h > 0) return localized(R.string.fmt_in_h_m, h, m)
        return localized(R.string.fmt_in_m, max(m, 1))
    }

    /** "15:20"，不是今天就带上"明天"/"周三" */
    fun clock(date: Instant, now: Instant = Instant.now()): String {
        val zone = ZoneId.systemDefault()
        val d = ZonedDateTime.ofInstant(date, zone)
        val n = ZonedDateTime.ofInstant(now, zone)
        val hm = String.format("%d:%02d", d.hour, d.minute)
        if (d.toLocalDate() == n.toLocalDate()) return hm
        if (d.toLocalDate() == n.toLocalDate().plusDays(1)) return localized(R.string.fmt_tomorrow, hm)
        val wd = listOf(localized(R.string.fmt_mon), localized(R.string.fmt_tue), localized(R.string.fmt_wed), localized(R.string.fmt_thu), localized(R.string.fmt_fri), localized(R.string.fmt_sat), localized(R.string.fmt_sun))[d.dayOfWeek.value - 1]
        return "$wd $hm"
    }

    fun ago(date: Instant?, now: Instant = Instant.now()): String {
        date ?: return ""
        val s = Duration.between(date, now).seconds
        if (s < 60) return localized(R.string.fmt_just_now)
        if (s < 3600) return localized(R.string.fmt_min_ago, s / 60)
        return localized(R.string.fmt_hr_ago, s / 3600)
    }
}

/** 会话状态给界面用的文字 */
object SessionText {
    fun phase(s: AISession): String = when (s.state) {
        "needsAction" -> when (s.need) {
            "choice" -> localized(R.string.fmt_has_a_question_for_you)
            "reply" -> localized(R.string.fmt_may_be_waiting_for_your_reply)
            else -> if (s.isGuess) localized(R.string.fmt_may_need_your_approval) else localized(R.string.fmt_needs_approval)
        }
        "failed" -> localized(R.string.fmt_stopped) + (s.last?.reason?.let(Fmt::detail) ?: "")
        "stalled" -> localized(R.string.fmt_no_activity_for_a_while_may_be)
        "idle" -> when (s.last?.outcome) {
            "done" -> localized(R.string.fmt_done)
            "aborted" -> localized(R.string.fmt_interrupted)
            "failed" -> localized(R.string.fmt_stopped_on_error)
            else -> localized(R.string.fmt_idle)
        }
        "gone" -> localized(R.string.fmt_closed)
        else -> when (s.phase) {
            "thinking" -> localized(R.string.fmt_thinking)
            "writing" -> localized(R.string.fmt_writing_reply)
            "compacting" -> localized(R.string.fmt_compacting_memory)
            "retrying" -> localized(R.string.fmt_api_error_retrying)
            "subagent" -> localized(R.string.fmt_subtask_running)
            "tool" -> action(s.action)
            else -> localized(R.string.fmt_in_progress)
        }
    }

    fun action(a: SessionAction?): String {
        a ?: return localized(R.string.fmt_using_a_tool)
        if (!a.summary.isNullOrEmpty()) return a.summary
        return when (a.kind) {
            "shell" -> localized(R.string.fmt_running_commands)
            "edit" -> localized(R.string.fmt_editing_files)
            "read" -> localized(R.string.fmt_reading_files)
            "search" -> localized(R.string.fmt_search)
            "web" -> localized(R.string.fmt_browsing_the_web)
            "agent" -> localized(R.string.fmt_starting_a_subtask)
            else -> if (a.name.startsWith("mcp") || a.name.length > 16) localized(R.string.fmt_using_a_tool) else a.name
        }
    }

    fun duration(sec: Double): String {
        val s = max(0.0, sec).toInt()
        if (s < 60) return localized(R.string.fmt_s, s)
        if (s < 3600) return localized(R.string.fmt_m, s / 60) + if (s % 60 >= 10 && s < 600) localized(R.string.fmt_sec, s % 60) else ""
        return localized(R.string.fmt_h_m, s / 3600, s % 3600 / 60)
    }

    fun clock(sec: Double): String {
        val s = max(0.0, sec).toInt()
        return if (s >= 3600) String.format("%d:%02d:%02d", s / 3600, s % 3600 / 60, s % 60) else String.format("%d:%02d", s / 60, s % 60)
    }

    fun name(s: AISession): String = Privacy.project(s.project) ?: s.toolName

    /** 首页会话条用：“项目 · 会话名称”。名称太长就截断；录屏模式不显示 */
    fun titled(s: AISession, max: Int = 14): String {
        val base = name(s)
        val t = s.title?.trim()
        if (Privacy.on || t.isNullOrEmpty()) return base
        return "$base · ${if (t.length > max) t.take(max - 1) + "…" else t}"
    }

    /** 事件流水里的短名 */
    fun event(t: String): String = when (t) {
        "started" -> localized(R.string.fmt_started)
        "done" -> localized(R.string.fmt_done)
        "aborted" -> localized(R.string.fmt_aborted)
        "failed" -> localized(R.string.fmt_error)
        "needsAction" -> localized(R.string.fmt_needs_you)
        "resolved" -> localized(R.string.fmt_continued)
        "stalled" -> localized(R.string.fmt_stuck)
        "resumed" -> localized(R.string.fmt_restore)
        "ended" -> localized(R.string.fmt_close)
        else -> t
    }

    /** 事件后面跟的一点细节：完成用了多久、等你干什么、为什么停 */
    fun eventDetail(e: SessionEvent): String? {
        val s = e.session
        return when (e.type) {
            "done", "aborted" -> s.last?.let { localized(R.string.fmt_took, duration(it.durationSec)) }
            "failed" -> s.last?.reason
            "needsAction" -> if (s.need == "permission") localized(R.string.fmt_approve, action(s.action)) else phase(s)
            "started", "resolved", "resumed" -> if (s.state == "working") phase(s) else null
            else -> null
        }
    }

    fun kindName(kind: String): String = when (kind) {
        "read" -> localized(R.string.fmt_reading_files)
        "edit" -> localized(R.string.fmt_editing_files)
        "shell" -> localized(R.string.fmt_running_commands)
        "search" -> localized(R.string.fmt_search)
        "web" -> localized(R.string.fmt_browsing_the_web)
        "agent" -> localized(R.string.fmt_subtasks)
        else -> localized(R.string.fmt_tool)
    }
}
