package com.tokenpet.core

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import java.time.Instant
import java.time.OffsetDateTime

// 与 helper/src/types.ts、ios/TokenPet/Services/Models.swift 一一对应，改字段要三边一起改

/** 全应用统一用这个解析：电脑端加了新字段不报错 */
val TokenPetJson = Json {
    ignoreUnknownKeys = true
    explicitNulls = false
    encodeDefaults = true
    isLenient = true
}

@Serializable
data class QuotaWindow(
    val id: String,
    val label: String,
    val usedPercent: Double,
    val resetsAt: String? = null,
    val windowMinutes: Int? = null,
) {
    val resetDate: Instant? get() = resetsAt?.let(::parseIsoDate)
}

@Serializable
data class TokenTotals(
    val tokens: Double = 0.0,
    val inputTokens: Double = 0.0,
    val outputTokens: Double = 0.0,
    val cacheReadTokens: Double = 0.0,
    val cacheWriteTokens: Double = 0.0,
    val costUSD: Double = 0.0,
) {
    companion object { val zero = TokenTotals() }
}

@Serializable
data class DailyUsage(val date: String, val tokens: Double, val costUSD: Double)

@Serializable
data class ModelUsage(val model: String, val tokens: Double, val costUSD: Double)

@Serializable
data class UsageSummary(
    val today: TokenTotals,
    val last30d: TokenTotals,
    val daily: List<DailyUsage> = emptyList(),
    val topModels: List<ModelUsage> = emptyList(),
    val unpricedModels: List<String> = emptyList(),
)

@Serializable
data class Balance(
    val amount: Double,
    val currency: String,
    val detail: String? = null,
    val spentToday: Double? = null,
    val spent30d: Double? = null,
    val trackedDays: Double? = null,
)

@Serializable
data class ProviderSnapshot(
    val id: String,
    val name: String,
    val kind: String, // subscription / balance
    val status: String, // ok / error / notConfigured / disabled
    val error: String? = null,
    val note: String? = null, // 额度不是刚取的时候的说明
    val plan: String? = null,
    val monthlyPriceUSD: Double? = null,
    val windows: List<QuotaWindow> = emptyList(),
    val balance: Balance? = null,
    val usage: UsageSummary? = null,
    val updatedAt: String = "",
    val quotaUpdatedAt: String? = null, // 额度最后一次真正拉到的时间
    val source: String? = null, // 数据从哪来
) {
    val isBalance: Boolean get() = kind == "balance"
    val maxUsedPercent: Double get() = windows.maxOfOrNull { it.usedPercent } ?: 0.0
}

@Serializable
data class Totals(
    val last30dCostUSD: Double = 0.0,
    val subscriptionUSD: Double = 0.0,
    val savedUSD: Double = 0.0,
    val todayTokens: Double = 0.0,
    val todayCostUSD: Double = 0.0,
)

@Serializable
data class RefreshReport(val fresh: List<String> = emptyList(), val stale: List<String> = emptyList())

@Serializable
data class HostInfo(val id: String, val name: String)

/** 小助手的新版本 */
@Serializable
data class HelperUpdate(val version: String, val notes: String? = null, val url: String? = null)

@Serializable
data class Snapshot(
    val version: Int = 1,
    val generatedAt: String = "",
    val host: HostInfo,
    val providers: List<ProviderSnapshot> = emptyList(),
    val refreshMinutes: Int? = null, // 电脑多久自动拉一次
    val activeRefreshMinutes: Int? = null, // 现在实际的间隔：电脑上有 AI 在干活时更短
    val serviceStatus: List<ServiceStatus>? = null, // 各家官方状态页
    val topProjectsToday: List<TopProject>? = null, // 今天最费的 3 个项目
    val refresh: RefreshReport? = null, // 只在手动刷新的回复里有
    val helperVersion: String? = null, // 电脑上小助手的版本，旧版小助手没有
    val helperUpdate: HelperUpdate? = null, // 小助手有新版本时才有
    val totals: Totals = Totals(),
) {
    /** 电脑上的小助手该不该更新：太旧了用不了新功能，或者小助手自己查到了新版本。不用提示时为空 */
    val helperNotice: String?
        get() {
            val v = helperVersion
            if (v == null || compareVersions(v, MIN_HELPER_VERSION) < 0) return localized(R.string.models_the_helper_on_your_computer_is_too)
            val u = helperUpdate ?: return null
            return localized(R.string.models_helper_is_available_open_the_helper_from, u.version)
        }

    companion object {
        /** 这一版手机要求的最低小助手版本。手机用到小助手新加的接口时调高它 */
        const val MIN_HELPER_VERSION = "0.2.0"

        /** 比较 "0.2.0" 这种版本号，a 新返回正数 */
        fun compareVersions(a: String, b: String): Int {
            fun parts(v: String) = v.trim().removePrefix("v").removePrefix("V")
                .split('.', '-').take(3).map { it.toIntOrNull() ?: 0 }
            val x = parts(a)
            val y = parts(b)
            for (i in 0 until 3) {
                val d = x.getOrElse(i) { 0 } - y.getOrElse(i) { 0 }
                if (d != 0) return d
            }
            return 0
        }
    }

    val generatedDate: Instant? get() = parseIsoDate(generatedAt)

    /** 所有订阅里最紧张的那个额度 */
    val worstUsedPercent: Double get() = providers.filter { !it.isBalance }.maxOfOrNull { it.maxUsedPercent } ?: 0.0

    /** 最紧张的那个额度窗口（订阅类） */
    val worstWindow: Pair<ProviderSnapshot, QuotaWindow>?
        get() = providers.filter { !it.isBalance }
            .flatMap { p -> p.windows.map { p to it } }
            .maxByOrNull { it.second.usedPercent }

    /** 订阅回本倍数：API 价 / 月费 */
    val payoffMultiple: Double? get() = if (totals.subscriptionUSD > 0) totals.last30dCostUSD / totals.subscriptionUSD else null

    /** 近 30 天所有 token 里缓存读取占多少 */
    val cacheReadShare: Double?
        get() {
            val u = providers.mapNotNull { it.usage?.last30d }
            val all = u.sumOf { it.tokens }
            return if (all > 0) u.sumOf { it.cacheReadTokens } / all else null
        }
}

fun shortProviderName(p: ProviderSnapshot): String = when (p.id) {
    "codex" -> "Codex"
    "claude" -> "Claude"
    "antigravity" -> "AG"
    else -> p.name
}

/** ISO 时间，兼容带不带小数秒、Python 风格的 6 位小数 */
fun parseIsoDate(s: String): Instant? =
    runCatching { Instant.parse(s) }.getOrNull()
        ?: runCatching { OffsetDateTime.parse(s).toInstant() }.getOrNull()

fun isoString(t: Instant): String = t.toString()

// ---- 各家官方状态页（helper/src/status.ts）

@Serializable
data class StatusIncident(
    val name: String,
    val impact: String,
    val status: String,
    val updatedAt: String,
    val update: String? = null,
)

@Serializable
data class ServiceComponent(val name: String, val status: String)

@Serializable
data class ServiceStatus(
    val id: String,
    val name: String,
    val level: String, // ok / minor / major / critical / maintenance / unknown
    val summary: String,
    val components: List<ServiceComponent> = emptyList(),
    val incidents: List<StatusIncident> = emptyList(),
    val url: String = "",
    val checkedAt: String = "",
    val error: String? = null,
) {
    /** 数字越大越严重，用来挑最坏的那个 */
    val rank: Int get() = mapOf("ok" to 0, "unknown" to 1, "maintenance" to 1, "minor" to 2, "major" to 3, "critical" to 4)[level] ?: 1
}

@Serializable
data class ServiceStatusReport(val checkedAt: String, val services: List<ServiceStatus>)

// ---- 花费分析（/v1/insights）和额度历史（/v1/history/quota）

@Serializable
data class InsightsTool(val tool: String, val tokens: Double, val costUSD: Double)

@Serializable
data class InsightsProject(
    val name: String,
    val tokens: Double,
    val costUSD: Double,
    val tools: List<InsightsTool> = emptyList(),
    val lastAt: String = "",
)

@Serializable
data class InsightsBucket(val at: String, val tokens: Double, val costUSD: Double) {
    val date: Instant? get() = parseIsoDate(at)
}

@Serializable
data class TokenCost(val tokens: Double, val costUSD: Double)

@Serializable
data class Insights(
    val days: Int,
    val generatedAt: String,
    val totals: TokenCost,
    val projects: List<InsightsProject> = emptyList(),
    val buckets: List<InsightsBucket> = emptyList(),
    val models: List<ModelUsage> = emptyList(),
)

@Serializable
data class TopProject(val name: String, val tokens: Double, val costUSD: Double)

@Serializable
data class QuotaSample(val at: String, val usedPercent: Double, val resetsAt: String? = null) {
    val date: Instant? get() = parseIsoDate(at)
}

@Serializable
data class QuotaHistoryWindow(
    val id: String,
    val label: String,
    val windowMinutes: Int? = null,
    val resetsAt: String? = null,
    val usedPercent: Double,
)

@Serializable
data class QuotaHistory(val provider: String, val window: QuotaHistoryWindow, val samples: List<QuotaSample> = emptyList())

// ---- 电脑上的 AI 会话（设计文档 10.3）

@Serializable
data class SessionAction(
    val kind: String, // read / edit / shell / search / web / agent / other
    val name: String,
    val summary: String? = null,
    val startedAt: String,
)

@Serializable
data class SessionTurn(
    val startedAt: String,
    val tokens: Double = 0.0,
    val costUSD: Double = 0.0,
    val toolCalls: Int = 0,
    val subagents: Int = 0,
    val queued: Int = 0,
)

@Serializable
data class SessionLast(
    val outcome: String, // done / aborted / failed
    val endedAt: String,
    val durationSec: Double = 0.0,
    val tokens: Double = 0.0,
    val reason: String? = null,
)

@Serializable
data class AISession(
    val key: String,
    val tool: String, // claude / codex / antigravity
    val entry: String? = null,
    val project: String? = null,
    val title: String? = null,
    val branch: String? = null,
    val model: String? = null,
    val state: String, // working / needsAction / failed / stalled / idle / gone
    val phase: String? = null, // thinking / tool / writing / compacting / retrying / subagent
    val need: String? = null, // permission / choice / reply
    val confidence: String = "high", // high / guess
    val source: String? = null, // log / infer
    val action: SessionAction? = null,
    val turn: SessionTurn? = null,
    val last: SessionLast? = null,
    val contextPercent: Double? = null,
    val updatedAt: String = "",
    val acked: Boolean? = null,
) {
    val isGuess: Boolean get() = confidence == "guess"
    val toolName: String get() = when (tool) { "codex" -> "Codex"; "claude" -> "Claude"; "antigravity" -> "Antigravity"; else -> tool.replaceFirstChar { it.uppercase() } }
    val turnStart: Instant? get() = turn?.let { parseIsoDate(it.startedAt) }
    val updated: Instant? get() = parseIsoDate(updatedAt)

    /** 排序和眼睛聚合用的优先级：数字越小越紧急 */
    val rank: Int
        get() = when (state) {
            "needsAction" -> 0
            "failed" -> if (acked == true) 5 else 1
            "stalled" -> 2
            "working" -> 3
            "idle" -> 4
            else -> 9
        }

    val isActive: Boolean get() = state in setOf("working", "needsAction", "stalled") || (state == "failed" && acked != true)
}

@Serializable
data class SessionsToday(
    val turnsDone: Int = 0,
    val turnsAborted: Int = 0,
    val workSec: Double = 0.0,
    val longestTurnSec: Double = 0.0,
) {
    companion object { val zero = SessionsToday() }
}

@Serializable
data class SessionsState(
    val version: Int = 1,
    val now: String = "",
    val seq: Int = 0,
    val contentLevel: String = "project",
    val sessions: List<AISession> = emptyList(),
    val today: SessionsToday = SessionsToday(),
)

@Serializable
data class SessionEvent(
    val seq: Int,
    val at: String,
    val key: String,
    val type: String, // started / progress / needsAction / resolved / done / aborted / failed / stalled / resumed / ended
    val replayed: Boolean? = null,
    val quiet: Boolean? = null,
    val session: AISession,
)

/** GET /v1/sessions/:key 的返回：本轮每个工具调用一条 */
@Serializable
data class SessionTimelineItem(
    val at: String,
    val kind: String,
    val name: String,
    val summary: String? = null,
    val durationSec: Double? = null,
    val status: String, // running / ok / error / denied
)

@Serializable
data class SessionDetailData(
    val session: AISession,
    val timeline: List<SessionTimelineItem> = emptyList(),
    val lastReply: String? = null,
)
