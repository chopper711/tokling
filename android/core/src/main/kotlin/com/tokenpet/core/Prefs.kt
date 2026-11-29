package com.tokenpet.core

import android.content.Context
import android.content.SharedPreferences

/**
 * 偏好设置。键名和 iOS 端一致，方便两边对照。
 * 应用启动时先调 Prefs.init(context)。
 */
object Prefs {
    private lateinit var sp: SharedPreferences

    fun init(context: Context) {
        if (!::sp.isInitialized) sp = context.applicationContext.getSharedPreferences("tokenpet", Context.MODE_PRIVATE)
    }

    val raw: SharedPreferences get() = sp

    fun bool(key: String, def: Boolean = false): Boolean = sp.getBoolean(key, def)
    fun string(key: String, def: String? = null): String? = sp.getString(key, def)
    fun int(key: String, def: Int = 0): Int = sp.getInt(key, def)
    fun double(key: String, def: Double = 0.0): Double = sp.getFloat(key, def.toFloat()).toDouble()
    fun has(key: String): Boolean = sp.contains(key)

    fun set(key: String, v: Boolean) = sp.edit().putBoolean(key, v).apply()
    fun set(key: String, v: String?) = sp.edit().putString(key, v).apply()
    fun set(key: String, v: Int) = sp.edit().putInt(key, v).apply()
    fun set(key: String, v: Double) = sp.edit().putFloat(key, v.toFloat()).apply()
    fun remove(key: String) = sp.edit().remove(key).apply()
}

/**
 * 买了什么（和 iOS 的 Shared/Entitlements.swift 对应）。功能全部免费，唯一的买断商品是“外观全解锁”。
 * 由内购模块写入，其他地方只读，默认没买。
 */
object Entitlements {
    const val SKINS_KEY = "skins"

    /** 付费入口开关，和 iOS 的 Entitlements.storeEnabled 一致。首发不卖（安卓也不上 Google Play），外观只靠成就解锁 */
    const val STORE_ENABLED = false

    /** 外观全解锁：眼睛、主题和饰品不用做成就直接全开 */
    val skins: Boolean get() = Prefs.bool(SKINS_KEY)
}

/**
 * 录屏模式：拍视频、截图时把项目名、电脑名换成代号。
 * 项目按第一次出现的先后叫“项目 A、项目 B……”，同一个项目每次都是同一个代号。
 */
object Privacy {
    const val KEY = "recordingMode"
    private const val ALIAS_KEY = "recordingAliases"

    val on: Boolean get() = Prefs.bool(KEY)

    fun project(name: String?): String? {
        if (!on || name.isNullOrEmpty()) return name
        val map = (Prefs.string(ALIAS_KEY) ?: "").split('\n').filter { it.contains('\t') }
            .associate { it.substringBefore('\t') to it.substringAfter('\t') }.toMutableMap()
        // 只存字母，前缀按当前语言加；旧版存的是“项目 A”这种带前缀的，读的时候去掉
        val prefix = localized(R.string.prefs_project)
        map[name]?.let { return prefix + letterOf(it) }
        val a = letters(map.size)
        map[name] = a
        Prefs.set(ALIAS_KEY, map.entries.joinToString("\n") { "${it.key}\t${it.value}" })
        return prefix + a
    }

    private fun letterOf(stored: String): String = stored.substringAfterLast(' ')

    fun host(name: String): String = if (on) localized(R.string.prefs_my_computer) else name

    /** 0 → A，25 → Z，26 → AA */
    private fun letters(n: Int): String {
        val s = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
        return if (n < 26) s[n].toString() else "${s[n / 26 - 1]}${s[n % 26]}"
    }
}

/** 显示偏好：额度显示剩余还是已用；重置时间写倒计时还是钟点 */
object DisplayPrefs {
    const val SHOW_USED_KEY = "display.showUsed"
    const val RESET_CLOCK_KEY = "display.resetClock"

    val showUsed: Boolean get() = Prefs.bool(SHOW_USED_KEY)
    val resetClock: Boolean get() = Prefs.bool(RESET_CLOCK_KEY)

    /** 额度要显示的数字：剩余或已用 */
    fun number(usedPercent: Double): Int {
        val u = usedPercent.coerceIn(0.0, 100.0)
        return (if (showUsed) u else 100 - u).toInt()
    }

    val unit: String get() = if (showUsed) localized(R.string.prefs_used) else localized(R.string.prefs_left)

    /** 重置时间："2 小时 31 分后重置" 或 "15:20 重置" */
    fun reset(date: java.time.Instant?, now: java.time.Instant = java.time.Instant.now(), short: Boolean = false): String {
        date ?: return ""
        if (resetClock) return if (!date.isAfter(now)) localized(R.string.fmt_resetting_soon) else localized(R.string.prefs_resets, Fmt.clock(date, now))
        return if (short) Fmt.resetShort(date, now) else Fmt.resetIn(date, now)
    }
}

/**
 * 哪些服务显示、按什么顺序显示。只管手机这边怎么展示：数据进应用时统一过一遍。
 * 电脑上照样取数，重新打开开关马上就有数据。
 */
object ProviderPrefs {
    const val HIDDEN_KEY = "providers.hidden" // 逗号分隔的服务 id
    const val ORDER_KEY = "providers.order"

    var hidden: Set<String>
        get() = split(Prefs.string(HIDDEN_KEY)).toSet()
        set(v) = Prefs.set(HIDDEN_KEY, v.sorted().joinToString(","))

    var order: List<String>
        get() = split(Prefs.string(ORDER_KEY))
        set(v) = Prefs.set(ORDER_KEY, v.joinToString(","))

    private fun split(s: String?): List<String> = (s ?: "").split(',').filter { it.isNotEmpty() }

    /** 按用户的顺序排好；顺序里没有的（新接入的服务）排在后面，保持电脑给的顺序 */
    fun sorted(ps: List<ProviderSnapshot>): List<ProviderSnapshot> {
        val rank = order.withIndex().associate { it.value to it.index }
        return ps.withIndex().sortedWith(compareBy({ rank[it.value.id] ?: Int.MAX_VALUE }, { it.index })).map { it.value }
    }

    /** 隐藏 + 排序；藏了服务时，省钱和今日用量只算还显示的那几家（算法和电脑小助手一致） */
    fun apply(s: Snapshot): Snapshot {
        val hide = hidden
        val shown = sorted(s.providers.filter { it.id !in hide && it.status != "disabled" })
        if (shown.size == s.providers.size) return s.copy(providers = shown)
        var cost = 0.0; var sub = 0.0; var todayTokens = 0.0; var todayCost = 0.0
        for (p in shown) {
            p.usage?.let { todayTokens += it.today.tokens; todayCost += it.today.costUSD }
            val m = p.monthlyPriceUSD
            if (p.kind == "subscription" && m != null && m > 0) {
                cost += p.usage?.last30d?.costUSD ?: 0.0
                sub += m
            }
        }
        fun r2(n: Double) = Math.round(n * 100) / 100.0
        return s.copy(
            providers = shown,
            totals = s.totals.copy(
                last30dCostUSD = r2(cost), subscriptionUSD = r2(sub), savedUSD = r2(cost - sub),
                todayTokens = todayTokens, todayCostUSD = r2(todayCost),
            ),
        )
    }
}
