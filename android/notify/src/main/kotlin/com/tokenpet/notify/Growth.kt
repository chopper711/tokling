package com.tokenpet.notify

import com.tokenpet.core.localized
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Snapshot
import kotlinx.serialization.Serializable
import java.time.LocalDate
import java.time.ZonedDateTime
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

// 和 ios/TokenPet/Services/Growth.swift 对应。这个文件不碰 Android，规则都能在 JVM 上单测

/** 每个额度窗口上一轮的状态，用来判断“用到见底才重置” */
@Serializable
data class WindowMark(val resetsAt: String, val used: Double)

/**
 * 成长：宠物“吃掉”的 token 越多等级越高；每个成就对应一样外观奖励（眼睛、主题或饰品）。
 * 一直能用的只有前四种眼睛和霓虹青、琥珀终端两套主题，其余都要靠成就解锁（买了外观全解锁就全开）。
 */
@Serializable
data class GrowthStats(
    val days: Map<String, Double> = emptyMap(), // 日期 → 那天所有服务加起来的 token
    val costDays: Map<String, Double>? = null, // 日期 → 那天按 API 标价算的钱
    val peakSaved: Double = 0.0, // 见过的最高“近 30 天省下”
    val peakMultiple: Double = 0.0, // 见过的最高回本倍数
    val linked: Boolean = false,
    val maxedOut: Boolean = false, // 有一轮额度用到 95% 以上
    val cleanFinish: Boolean = false, // 重置前把额度用到 90% 以上
    val nightOwl: Boolean = false, // 凌晨 2～5 点还在用
    val windows: Map<String, WindowMark> = emptyMap(),
    val unlocked: List<String> = emptyList(), // 已解锁的成就 id，按解锁顺序
) {
    val totalTokens: Double get() = days.values.sum()

    /** 累计按 API 标价算值多少钱。比“近 30 天省下”稳：重度用户第一天就能到的数，不拿来当成就 */
    val totalValue: Double get() = (costDays ?: emptyMap()).values.sum()

    /** 截至今天（今天没用就截至昨天）连续有用量的天数 */
    fun streak(today: LocalDate = LocalDate.now()): Int {
        var day = today
        if ((days[key(day)] ?: 0.0) <= 0) day = day.minusDays(1)
        var n = 0
        while ((days[key(day)] ?: 0.0) > 0) {
            n += 1
            day = day.minusDays(1)
        }
        return n
    }

    val streak: Int get() = streak(LocalDate.now())

    companion object {
        /** 2026-11-26 这种写法，和电脑小助手按日用量里的日期一致 */
        fun key(d: LocalDate): String = String.format("%04d-%02d-%02d", d.year, d.monthValue, d.dayOfMonth)
    }
}

/** 成就的奖励。饰品只记 id（和 iOS 的 Accessory.rawValue 一致），界面层自己对上 */
sealed class Reward {
    data class Theme(val id: String) : Reward()
    data class Style(val style: PetStyle) : Reward()
    data class Accessory(val id: String) : Reward()

    val name: String
        get() = when (this) {
            is Theme -> localized(R.string.growth_theme, shortName)
            is Style -> localized(R.string.growth_eyes, shortName)
            is Accessory -> localized(R.string.growth_accessory, shortName)
        }

    /** 不带类别的名字，比如「猫眼」 */
    val shortName: String
        get() = when (this) {
            is Theme -> com.tokenpet.core.Theme.byId(id).name
            is Style -> style.title
            is Accessory -> Growth.accessoryName(id)
        }
}

data class Badge(
    val id: String,
    private val titleText: () -> String,
    private val detailText: () -> String,
    /** iOS 的 SF Symbol 名字，原样带过来，界面层换成自己的图标 */
    val symbol: String,
    val reward: Reward?,
    private val measure: (GrowthStats, LocalDate) -> Double,
) {
    constructor(id: String, title: String, detail: String, symbol: String, reward: Reward?,
                measure: (GrowthStats, LocalDate) -> Double) : this(id, { title }, { detail }, symbol, reward, measure)

    constructor(id: String, title: Int, detail: Int, symbol: String, reward: Reward?,
                measure: (GrowthStats, LocalDate) -> Double) :
        this(id, { localized(title) }, { localized(detail) }, symbol, reward, measure)

    val title: String get() = titleText()
    val detail: String get() = detailText()

    /** 0...1，1 就是达成 */
    fun progress(stats: GrowthStats, today: LocalDate = LocalDate.now()): Double = measure(stats, today)
}

data class Level(val lv: Int, val title: String, val progress: Double, val next: Double?)

/** 喂一次数据的结果：新的成长数据和这次刚解锁的成就 */
data class IngestResult(val stats: GrowthStats, val fresh: List<Badge>)

object Growth {
    /**
     * 门槛按真实重度用户定：Claude Max 用户一天 3～5 亿 token（九成多是缓存读取），一个月一百多亿。
     * 装上时会补进过去 30 天，所以前几级很快；百亿要一个月，千亿要大半年，万亿要好几年。
     */
    private val levelNames: List<Pair<Double, Int>> = listOf(
        0.0 to R.string.growth_just_booted, 1e8 to R.string.growth_token_nibbler, 5e8 to R.string.growth_growing_appetite, 2e9 to R.string.growth_foodie, 5e9 to R.string.growth_gold_guzzler,
        1e10 to R.string.growth_10b_club, 3e10 to R.string.growth_compute_glutton, 1e11 to R.string.growth_100b_legend, 3e11 to R.string.growth_data_black_hole, 1e12 to R.string.growth_trillion_token_club,
    )

    val levels: List<Pair<Double, String>> get() = levelNames.map { (threshold, title) -> threshold to localized(title) }

    fun level(s: GrowthStats): Level {
        val levels = levels
        val t = s.totalTokens
        var i = 0
        while (i + 1 < levels.size && t >= levels[i + 1].first) i += 1
        if (i + 1 >= levels.size) return Level(i + 1, levels[i].second, 1.0, null)
        val lo = levels[i].first
        val hi = levels[i + 1].first
        return Level(i + 1, levels[i].second, (t - lo) / (hi - lo), hi)
    }

    private fun ratio(v: Double, goal: Double): Double = min(1.0, max(0.0, v / goal))

    /** 饰品 id → 名字（和 iOS 的 Accessory.name 一致） */
    fun accessoryName(id: String): String = when (id) {
        "none" -> localized(R.string.growth_none)
        "antenna" -> localized(R.string.growth_antenna)
        "headphones" -> localized(R.string.growth_headphones)
        "halo" -> localized(R.string.growth_halo)
        "crown" -> localized(R.string.growth_crown)
        else -> id
    }

    val badges: List<Badge> = listOf(
        Badge("link", R.string.growth_plugged_in, R.string.growth_connect_to_the_tokenpet_helper_for_the, "link", Reward.Theme("magenta")) { s, _ -> if (s.linked) 1.0 else 0.0 },
        Badge("streak7", R.string.growth_week_streak, R.string.growth_use_ai_7_days_in_a_row, "flame", Reward.Style(PetStyle.Cat)) { s, d -> ratio(s.streak(d).toDouble(), 7.0) },
        Badge("t-1e9", R.string.growth_billion_appetite, R.string.growth_eat_1_billion_tokens_in_total, "fork.knife", Reward.Accessory("antenna")) { s, _ -> ratio(s.totalTokens, 1e9) },
        Badge("v-1k", R.string.growth_1k_club, R.string.growth_use_1_000_worth_at_api_prices, "dollarsign.circle", Reward.Accessory("headphones")) { s, _ -> ratio(s.totalValue, 1_000.0) },
        Badge("x10", R.string.growth_10_payoff, R.string.growth_pay_off_a_plan_10_at_api, "multiply.circle", Reward.Theme("lava")) { s, _ -> ratio(s.peakMultiple, 10.0) },
        Badge("maxed", R.string.growth_pushing_the_limit, R.string.growth_use_over_95_of_a_quota_window, "gauge.with.dots.needle.100percent", Reward.Style(PetStyle.Crt)) { s, _ -> if (s.maxedOut) 1.0 else 0.0 },
        Badge("clean", R.string.growth_every_last_drop, R.string.growth_use_over_90_of_a_quota_before, "drop", Reward.Theme("aurora")) { s, _ -> if (s.cleanFinish) 1.0 else 0.0 },
        Badge("night", R.string.growth_night_owl, R.string.growth_running_ai_between_2_and_5_am, "moon.stars", Reward.Theme("mono")) { s, _ -> if (s.nightOwl) 1.0 else 0.0 },
        Badge("t-1e10", R.string.growth_10b_club, R.string.growth_eat_10_billion_tokens_in_total, "cylinder.split.1x2", Reward.Theme("holo")) { s, _ -> ratio(s.totalTokens, 1e10) },
        Badge("streak30", R.string.growth_month_streak, R.string.growth_use_ai_30_days_in_a_row, "calendar", Reward.Theme("matrix")) { s, d -> ratio(s.streak(d).toDouble(), 30.0) },
        Badge("v-10k", R.string.growth_saved_a_computer, R.string.growth_use_10_000_worth_at_api_prices, "banknote", Reward.Theme("gold")) { s, _ -> ratio(s.totalValue, 10_000.0) },
        Badge("streak100", R.string.growth_100_day_streak, R.string.growth_use_ai_100_days_in_a_row, "flame.circle", Reward.Style(PetStyle.Mecha)) { s, d -> ratio(s.streak(d).toDouble(), 100.0) },
        Badge("t-1e11", R.string.growth_100b_legend, R.string.growth_eat_100_billion_tokens_in_total, "sparkles", Reward.Accessory("crown")) { s, _ -> ratio(s.totalTokens, 1e11) },
        Badge("v-100k", R.string.growth_100k, R.string.growth_use_100_000_worth_at_api_prices, "building.columns", null) { s, _ -> ratio(s.totalValue, 100_000.0) },
        Badge("t-1e12", R.string.growth_trillion_token_club, R.string.growth_eat_1_trillion_tokens_in_total, "infinity", Reward.Accessory("halo")) { s, _ -> ratio(s.totalTokens, 1e12) },
    )

    fun badge(id: String): Badge? = badges.firstOrNull { it.id == id }

    /** 哪个成就奖励这样东西；没有成就奖励它就是一直能用的 */
    fun badgeFor(r: Reward): Badge? = badges.firstOrNull { it.reward == r }

    /** 要成就解锁的主题、眼睛、饰品：完全由成就奖励推出来，不另写清单 */
    val lockedThemes: List<String> get() = com.tokenpet.core.Theme.all.map { it.id }.filter { badgeFor(Reward.Theme(it)) != null }
    val lockedStyles: List<PetStyle> get() = PetStyle.entries.filter { badgeFor(Reward.Style(it)) != null }
    val lockedAccessories: List<String> get() = badges.mapNotNull { (it.reward as? Reward.Accessory)?.id }

    /** 这样东西现在能不能用：没有成就奖励它、买了外观全解锁、或者对应成就已达成 */
    fun isOpen(r: Reward, unlocked: List<String>, skins: Boolean): Boolean {
        if (skins) return true
        val b = badgeFor(r) ?: return true
        return b.id in unlocked
    }

    fun isUnlockedTheme(id: String, unlocked: List<String>, skins: Boolean): Boolean = isOpen(Reward.Theme(id), unlocked, skins)
    fun isUnlockedStyle(style: PetStyle, unlocked: List<String>, skins: Boolean): Boolean = isOpen(Reward.Style(style), unlocked, skins)
    fun isUnlockedAccessory(id: String, unlocked: List<String>, skins: Boolean): Boolean = isOpen(Reward.Accessory(id), unlocked, skins)

    /** 解锁条件，比如 "累计吃掉 10 亿 token" */
    fun requirementTheme(id: String): String? = badgeFor(Reward.Theme(id))?.detail
    fun requirementAccessory(id: String): String? = badgeFor(Reward.Accessory(id))?.detail

    /** 没解锁的东西点一下要说清楚：差什么、到哪了。比如 "「猫眼」要连续 7 天都在用 AI 才解锁，现在到 42%" */
    fun lockedHint(r: Reward, stats: GrowthStats, today: LocalDate = LocalDate.now()): String {
        val b = badgeFor(r) ?: return ""
        val p = floor(min(1.0, max(0.0, b.progress(stats, today))) * 100).toInt()
        val last = b.detail.lastOrNull()
        val gap = if (com.tokenpet.core.AppLanguage.tag == "zh" && last != null && last.code < 128 && last.isLetterOrDigit()) " " else "" // "AI 才解锁"，中英之间留空格
        val head = localized(R.string.growth_unlock_requirement, r.shortName, b.detail, gap)
        return if (p in 1..99) localized(R.string.growth_complete, head, p) else head
    }

    fun lockedHint(accessoryId: String, stats: GrowthStats, today: LocalDate = LocalDate.now()): String =
        lockedHint(Reward.Accessory(accessoryId), stats, today)

    /** 老用户升级到“眼睛、主题跟成就绑定”这版时：正在用、但现在要成就才能用的眼睛和主题，记下来照常保留 */
    fun legacyKeep(theme: String?, style: String?, unlocked: List<String>): Pair<String?, String?> {
        val t = theme?.takeIf { !isOpen(Reward.Theme(it), unlocked, false) }
        val st = PetStyle.entries.firstOrNull { it.raw == style }?.takeIf { !isOpen(Reward.Style(it), unlocked, false) }?.raw
        return t to st
    }

    const val LEGACY_THEME_KEY = "legacyTheme"
    const val LEGACY_STYLE_KEY = "legacyStyle"
    const val LOOK_LOCK_KEY = "lookLockV1"

    /**
     * 眼睛、主题改成跟成就绑定的那一版：升级前正在用的照常保留，记个标记；没在用的照常上锁。
     * 已经换走了的，标记也清掉。get / set 传偏好读写，方便单测
     */
    fun migrateLooks(get: (String) -> String?, migrated: Boolean, unlocked: List<String>, set: (String, String?) -> Unit) {
        if (!migrated) {
            val (t, st) = legacyKeep(get("theme"), get("petStyle"), unlocked)
            if (t != null) set(LEGACY_THEME_KEY, t)
            if (st != null) set(LEGACY_STYLE_KEY, st)
        }
        get(LEGACY_THEME_KEY)?.let { if (get("theme") != it) set(LEGACY_THEME_KEY, null) }
        get(LEGACY_STYLE_KEY)?.let { if (get("petStyle") != it) set(LEGACY_STYLE_KEY, null) }
    }

    /** 解锁弹窗的第二行，比如 "连续 7 天都在用 AI，解锁了眼睛「猫眼」" */
    fun toastLine(b: Badge): String = when (val r = b.reward) {
        null -> b.detail
        is Reward.Accessory -> localized(R.string.growth_unlocked_and_put_it_on, b.detail, r.name)
        else -> localized(R.string.growth_unlocked, b.detail, r.name)
    }

    /** 每次拿到真实数据都喂进来：算出新的成长数据，以及这次新解锁了哪些成就 */
    fun ingest(stats: GrowthStats, s: Snapshot, now: ZonedDateTime = ZonedDateTime.now()): IngestResult {
        val today = now.toLocalDate()
        val todayKey = GrowthStats.key(today)

        // 各家 30 天按日用量合起来，补齐历史；今天以总数为准
        val perDay = mutableMapOf<String, Double>()
        val costDay = mutableMapOf<String, Double>()
        for (p in s.providers) {
            for (d in p.usage?.daily ?: emptyList()) {
                perDay[d.date] = (perDay[d.date] ?: 0.0) + d.tokens
                costDay[d.date] = (costDay[d.date] ?: 0.0) + d.costUSD
            }
        }
        perDay[todayKey] = max(perDay[todayKey] ?: 0.0, s.totals.todayTokens)
        val days = stats.days.toMutableMap()
        for ((k, v) in perDay) days[k] = max(days[k] ?: 0.0, v)
        val cd = (stats.costDays ?: emptyMap()).toMutableMap()
        for ((k, v) in costDay) cd[k] = max(cd[k] ?: 0.0, v)

        var nightOwl = stats.nightOwl
        val prevToday = stats.days[todayKey]
        if (now.hour in 2 until 5 && prevToday != null && s.totals.todayTokens > prevToday) nightOwl = true

        var maxedOut = stats.maxedOut
        var cleanFinish = stats.cleanFinish
        val windows = stats.windows.toMutableMap()
        for (p in s.providers) {
            if (p.isBalance) continue
            for (w in p.windows) {
                if (w.usedPercent >= 95) maxedOut = true
                val k = "${p.id}.${w.id}"
                if (w.resetsAt == null) continue
                val r = ReminderRules.roundId(w) // 按分钟比，小数秒抖动不算新一轮
                val old = windows[k]
                if (old != null && old.resetsAt.all { it.isDigit() } && old.resetsAt != r && old.used >= 90) cleanFinish = true
                windows[k] = WindowMark(r, w.usedPercent)
            }
        }

        // 不认识的成就 id 不算数
        val valid = badges.map { it.id }.toSet()
        val unlocked = stats.unlocked.filter { it in valid }.toMutableList()

        var g = stats.copy(
            days = days, costDays = cd,
            peakSaved = max(stats.peakSaved, s.totals.savedUSD),
            peakMultiple = max(stats.peakMultiple, s.payoffMultiple ?: 0.0),
            linked = true, maxedOut = maxedOut, cleanFinish = cleanFinish, nightOwl = nightOwl,
            windows = windows, unlocked = unlocked,
        )
        val fresh = mutableListOf<Badge>()
        for (b in badges) {
            if (b.id !in unlocked && b.progress(g, today) >= 1) {
                unlocked += b.id
                fresh += b
            }
        }
        g = g.copy(unlocked = unlocked.toList())
        return IngestResult(g, fresh)
    }
}
