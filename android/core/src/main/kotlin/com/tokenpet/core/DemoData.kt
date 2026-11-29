package com.tokenpet.core

import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** 没连电脑时用的演示数据：拍视频、给审核看都用它。数字和 iOS 端一致 */
object DemoData {
    private fun demoText(zh: String, en: String) = if (AppLanguage.tag == "zh") zh else en

    private fun weekend(d: LocalDate) = d.dayOfWeek == DayOfWeek.SATURDAY || d.dayOfWeek == DayOfWeek.SUNDAY

    fun snapshot(now: Instant = Instant.now()): Snapshot {
        fun at(hours: Double) = isoString(now.plusSeconds((hours * 3600).toLong()))
        val today = ZonedDateTime.ofInstant(now, ZoneId.systemDefault()).toLocalDate()

        fun daily(seed: Double, scale: Double): List<DailyUsage> = (0 until 30).map { i ->
            val d = today.plusDays((i - 29).toLong())
            val wave = 0.55 + 0.45 * sin(i * 0.7 + seed)
            val w = if (weekend(d)) 0.35 else 1.0
            val tokens = max(0.0, scale * wave * w * (0.6 + ((i * 37) % 10) / 15.0))
            DailyUsage(d.toString(), tokens, tokens / 1e6 * 0.38)
        }

        val codexDaily = daily(1.0, 4.2e6)
        val claudeDaily = daily(2.3, 4.4e8)
        fun totals(ds: List<DailyUsage>): TokenTotals {
            val t = ds.sumOf { it.tokens }
            return TokenTotals(t, t * 0.02, t * 0.01, t * 0.95, t * 0.02, ds.sumOf { it.costUSD })
        }
        val codex = ProviderSnapshot(
            id = "codex", name = "Codex", kind = "subscription", status = "ok", plan = "Plus", monthlyPriceUSD = 20.0,
            windows = listOf(
                QuotaWindow("primary", demoText("5 小时", "5-hour"), 24.0, at(2.6), 300),
                QuotaWindow("secondary", demoText("本周", "Weekly"), 33.0, at(21.5), 10080),
            ),
            usage = UsageSummary(TokenTotals(tokens = 3.6e6, costUSD = 3.16), totals(codexDaily), codexDaily,
                listOf(ModelUsage("gpt-6.1-terra", 7.4e7, 14.08))),
            updatedAt = at(0.0),
        )
        val claude = ProviderSnapshot(
            id = "claude", name = "Claude Code", kind = "subscription", status = "ok", plan = "Max 5x", monthlyPriceUSD = 100.0,
            windows = listOf(
                QuotaWindow("five_hour", demoText("5 小时", "5-hour"), 62.0, at(1.2), 300),
                QuotaWindow("seven_day", demoText("本周", "Weekly"), 41.0, at(80.0), 10080),
            ),
            usage = UsageSummary(TokenTotals(tokens = 7.4e7, costUSD = 55.6), totals(claudeDaily), claudeDaily,
                listOf(ModelUsage("claude-opus-5-5", 1.3e10, 4846.0))),
            updatedAt = at(0.0),
        )
        val ag = ProviderSnapshot(
            id = "antigravity", name = "Antigravity", kind = "subscription", status = "ok",
            windows = listOf(
                QuotaWindow("g5", demoText("Gemini 5 小时", "Gemini 5-hour"), 8.0, at(3.0), 300),
                QuotaWindow("gw", demoText("Gemini 本周", "Gemini Weekly"), 12.0, at(150.0), 10080),
                QuotaWindow("c5", demoText("Claude/GPT 5 小时", "Claude/GPT 5-hour"), 0.0, at(3.0), 300),
                QuotaWindow("cw", demoText("Claude/GPT 本周", "Claude/GPT Weekly"), 52.0, at(150.0), 10080),
            ),
            updatedAt = at(0.0),
        )
        val ds = ProviderSnapshot(id = "deepseek", name = "DeepSeek", kind = "balance", status = "ok",
            balance = Balance(86.42, "CNY", demoText("充值 80.00 · 赠送 6.42", "Top-up 80.00 · Bonus 6.42")), updatedAt = at(0.0))
        val kimi = ProviderSnapshot(id = "kimi", name = demoText("Kimi 开放平台", "Kimi Open Platform"), kind = "balance", status = "ok",
            balance = Balance(23.10, "CNY", demoText("现金 15.00 · 代金券 8.10", "Cash 15.00 · Voucher 8.10")), updatedAt = at(0.0))

        val cost = codex.usage!!.last30d.costUSD + claude.usage!!.last30d.costUSD
        return Snapshot(
            version = 1, generatedAt = at(0.0), host = HostInfo("demo", demoText("演示数据", "Demo data")),
            providers = listOf(codex, claude, ag, ds, kimi),
            serviceStatus = serviceStatus(now),
            topProjectsToday = insights(1, now).projects.take(3).map { TopProject(it.name, it.tokens, it.costUSD) },
            totals = Totals(cost, 120.0, cost - 120, 7.76e7, 58.77),
        )
    }

    fun insights(days: Int, now: Instant = Instant.now()): Insights {
        val scale = (if (days == 1) 1.0 else days.toDouble()) * (if (days == 1) 1.0 else 0.8)
        val raw = listOf(Triple("token-pet", 0.46, 0.8), Triple("video-studio", 0.31, 0.95), Triple("lili-wiki", 0.12, 0.2),
            Triple("blog", 0.07, 1.0), Triple("dotfiles", 0.04, 0.5))
        val total = 58.77 * scale
        val projects = raw.map { (name, share, claudeShare) ->
            val cost = total * share
            val tok = cost / 58.77 * 7.76e7
            InsightsProject(name, tok, cost,
                listOf(InsightsTool("claude", tok * claudeShare, cost * claudeShare),
                    InsightsTool("codex", tok * (1 - claudeShare), cost * (1 - claudeShare))).filter { it.costUSD > 0.001 },
                isoString(now.minusSeconds(name.length * 600L)))
        }
        val zone = ZoneId.systemDefault()
        val zNow = ZonedDateTime.ofInstant(now, zone)
        val buckets = mutableListOf<InsightsBucket>()
        if (days == 1) {
            val start = zNow.toLocalDate().atStartOfDay(zone)
            for (h in 0..zNow.hour) {
                val w = if (h < 9) 0.05 else 0.6 + 0.4 * sin(h * 0.9)
                buckets += InsightsBucket(isoString(start.plusHours(h.toLong()).toInstant()), 6e6 * w, 4.5 * w)
            }
        } else {
            for (i in 0 until days) {
                val d = zNow.toLocalDate().plusDays((i - days + 1).toLong())
                val w = (if (weekend(d)) 0.3 else 1.0) * (0.6 + 0.4 * sin(i * 0.7))
                buckets += InsightsBucket(isoString(d.atStartOfDay(zone).toInstant()), 7.7e7 * w, 58 * w)
            }
        }
        val models = listOf(ModelUsage("claude-opus-5-5", 6.1e7 * scale, 44 * scale),
            ModelUsage("gpt-6.1-terra", 1.2e7 * scale, 9.6 * scale),
            ModelUsage("claude-haiku-5-5", 4e6 * scale, 1.2 * scale))
        return Insights(days, isoString(now), TokenCost(7.76e7 * scale, total), projects, buckets, models)
    }

    /** 演示用的额度历史：从窗口开始到现在，用量一段段往上涨，最后落在当前值 */
    fun quotaHistory(provider: String, w: QuotaWindow, now: Instant = Instant.now()): QuotaHistory {
        val len = (w.windowMinutes ?: 300) * 60.0
        val reset = w.resetDate ?: now.plusSeconds((len / 2).toLong())
        val start = reset.minusSeconds(len.toLong())
        val n = 40
        val elapsed = max(60.0, (now.toEpochMilli() - start.toEpochMilli()) / 1000.0)
        val samples = (0..n).map { i ->
            val t = start.plusMillis((elapsed * i / n * 1000).toLong())
            val k = i.toDouble() / n
            val wobble = k + 0.08 * sin(k * 9)
            QuotaSample(isoString(t), max(0.0, min(w.usedPercent, w.usedPercent * wobble)), w.resetsAt)
        }
        return QuotaHistory(provider, QuotaHistoryWindow(w.id, w.label, w.windowMinutes, w.resetsAt, w.usedPercent), samples)
    }

    fun serviceStatus(now: Instant = Instant.now()): List<ServiceStatus> {
        val at = isoString(now)
        fun ok(id: String, name: String, comps: List<String>, url: String) = ServiceStatus(
            id, name, "ok", demoText("正常", "Normal"), comps.map { ServiceComponent(it, "operational") }, emptyList(), url, at)
        val codexOk = ok("codex", "Codex / OpenAI", listOf("Codex in ChatGPT Desktop", "Responses", "Login"), "https://status.openai.com")
        val codex = codexOk.copy(
            level = "minor", summary = demoText("部分功能变慢或报错：Responses变慢", "Some features slow or failing: Responses slow"),
            components = codexOk.components.mapIndexed { i, c -> if (i == 1) c.copy(status = "degraded_performance") else c },
            incidents = listOf(StatusIncident("Elevated errors on Codex cloud tasks", "minor", "monitoring", at,
                "We have applied a mitigation and are monitoring the results.")),
        )
        return listOf(
            ok("claude", "Claude", listOf("claude.ai", "Claude API (api.anthropic.com)", "Claude Code"), "https://status.claude.com"),
            codex,
            ok("antigravity", "Gemini / Antigravity", emptyList(), "https://www.google.com/appsstatus/dashboard/"),
            ok("kimi", demoText("Kimi（月之暗面）", "Kimi (Moonshot AI)"), listOf("Kimi"), "https://status.moonshot.cn"),
            ServiceStatus("deepseek", "DeepSeek", "unknown", demoText("查不到", "Unknown"), emptyList(), emptyList(),
                "https://status.deepseek.com", at, demoText("连不上状态页（可能被网络拦了）", "Can't reach the status page (it may be blocked by your network)")),
        )
    }
}
