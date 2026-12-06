package com.tokenpet.notify

import com.tokenpet.testing.ChineseResources
import org.junit.Rule
import com.tokenpet.core.DailyUsage
import com.tokenpet.core.HostInfo
import com.tokenpet.core.PetStyle
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import com.tokenpet.core.TokenTotals
import com.tokenpet.core.Totals
import com.tokenpet.core.UsageSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

class GrowthTest {
    @get:Rule val language = ChineseResources("notify")

    private val zone = ZoneId.of("Asia/Shanghai")
    private fun at(hour: Int, day: Int = 26) = ZonedDateTime.of(2026, 11, day, hour, 0, 0, 0, zone)

    private fun provider(
        id: String = "claude",
        kind: String = "subscription",
        windows: List<QuotaWindow> = emptyList(),
        daily: List<DailyUsage> = emptyList(),
    ) = ProviderSnapshot(
        id = id, name = id, kind = kind, status = "ok", windows = windows,
        usage = UsageSummary(TokenTotals.zero, TokenTotals.zero, daily = daily),
    )

    private fun snap(vararg ps: ProviderSnapshot, totals: Totals = Totals()) =
        Snapshot(host = HostInfo("h", "电脑"), providers = ps.toList(), totals = totals)

    @Test
    fun 等级按累计token定() {
        fun lv(t: Double) = Growth.level(GrowthStats(days = mapOf("2026-11-26" to t)))
        assertEquals(Level(1, "刚开机", 0.0, 1e8), lv(0.0))
        assertEquals(1, lv(9.9e7).lv)
        assertEquals(2, lv(1e8).lv)
        assertEquals("会吃 token 了", lv(1e8).title)
        val mid = lv(3e8) // 1 亿到 5 亿的正中间
        assertEquals(2, mid.lv)
        assertEquals(0.5, mid.progress, 1e-9)
        assertEquals(5e8, mid.next!!, 0.0)
        assertEquals(6, lv(1e10).lv)
        val top = lv(5e12)
        assertEquals(10, top.lv)
        assertEquals("万亿 Token 俱乐部", top.title)
        assertEquals(1.0, top.progress, 0.0)
        assertNull(top.next)
        assertEquals(10, Growth.levels.size)
    }

    @Test
    fun 连续天数_今天没用就从昨天算() {
        val today = LocalDate.of(2026, 11, 26)
        val s = GrowthStats(days = mapOf("2026-11-25" to 5.0, "2026-11-24" to 5.0, "2026-11-22" to 5.0))
        assertEquals(2, s.streak(today))
        assertEquals(3, s.copy(days = s.days + ("2026-11-26" to 1.0)).streak(today))
        assertEquals(0, GrowthStats().streak(today))
        // 前天断了
        assertEquals(0, GrowthStats(days = mapOf("2026-11-24" to 5.0)).streak(today))
    }

    @Test
    fun 成就清单和奖励() {
        assertEquals(15, Growth.badges.size)
        assertEquals(Growth.badges.size, Growth.badges.map { it.id }.toSet().size)
        assertEquals(Reward.Accessory("antenna"), Growth.badge("t-1e9")!!.reward)
        assertEquals(Reward.Theme("holo"), Growth.badge("t-1e10")!!.reward)
        // 除了“十万美元”，每个成就都对应一样外观，一样外观只对应一个成就
        assertEquals(listOf("v-100k"), Growth.badges.filter { it.reward == null }.map { it.id })
        val rewards = Growth.badges.mapNotNull { it.reward }
        assertEquals(rewards.size, rewards.toSet().size)
        assertEquals(Reward.Theme("magenta"), Growth.badge("link")!!.reward)
        assertEquals(Reward.Style(PetStyle.Cat), Growth.badge("streak7")!!.reward)
        assertEquals(Reward.Style(PetStyle.Crt), Growth.badge("maxed")!!.reward)
        assertEquals(Reward.Theme("aurora"), Growth.badge("clean")!!.reward)
        assertEquals(Reward.Theme("mono"), Growth.badge("night")!!.reward)
        assertEquals(Reward.Style(PetStyle.Mecha), Growth.badge("streak100")!!.reward)
        assertEquals(
            setOf("magenta", "aurora", "mono", "lava", "holo", "matrix", "gold"),
            Growth.badges.mapNotNull { (it.reward as? Reward.Theme)?.id }.toSet(),
        )
        assertEquals(setOf("antenna", "headphones", "crown", "halo"), Growth.badges.mapNotNull { (it.reward as? Reward.Accessory)?.id }.toSet())
        assertEquals("饰品「天线」", Reward.Accessory("antenna").name)
        assertEquals("主题「全息紫」", Reward.Theme("holo").name)
        assertEquals("眼睛「猫眼」", Reward.Style(PetStyle.Cat).name)
    }

    @Test
    fun 第一次喂数据_补历史并解锁() {
        val daily = (1..7).map { DailyUsage("2026-11-%02d".format(19 + it), 2e8, 100.0) } // 20 号到 26 号
        val r = Growth.ingest(GrowthStats(), snap(provider(daily = daily), totals = Totals(todayTokens = 3e8)), at(10))
        val g = r.stats
        assertTrue(g.linked)
        assertEquals(3e8, g.days["2026-11-26"]!!, 0.0) // 今天以总数为准
        assertEquals(6 * 2e8 + 3e8, g.totalTokens, 1.0)
        assertEquals(700.0, g.totalValue, 1e-9)
        assertEquals(listOf("link", "streak7", "t-1e9"), r.fresh.map { it.id })
        assertEquals(listOf("link", "streak7", "t-1e9"), g.unlocked)
        // 再喂同样的数据：不重复解锁，数据不变
        val again = Growth.ingest(g, snap(provider(daily = daily), totals = Totals(todayTokens = 3e8)), at(11))
        assertTrue(again.fresh.isEmpty())
        assertEquals(g, again.stats)
    }

    @Test
    fun 按日用量只增不减_多家相加() {
        val a = provider("claude", daily = listOf(DailyUsage("2026-11-25", 100.0, 1.0)))
        val b = provider("codex", daily = listOf(DailyUsage("2026-11-25", 50.0, 2.0)))
        val g1 = Growth.ingest(GrowthStats(), snap(a, b), at(10)).stats
        assertEquals(150.0, g1.days["2026-11-25"]!!, 0.0)
        assertEquals(3.0, g1.costDays!!["2026-11-25"]!!, 0.0)
        val g2 = Growth.ingest(g1, snap(provider("claude", daily = listOf(DailyUsage("2026-11-25", 10.0, 0.1)))), at(10)).stats
        assertEquals(150.0, g2.days["2026-11-25"]!!, 0.0)
    }

    @Test
    fun 回本倍数和省下取见过的最高() {
        val g1 = Growth.ingest(GrowthStats(), snap(totals = Totals(last30dCostUSD = 2400.0, subscriptionUSD = 200.0, savedUSD = 2200.0)), at(10))
        assertEquals(12.0, g1.stats.peakMultiple, 1e-9)
        assertTrue("x10" in g1.fresh.map { it.id })
        val g2 = Growth.ingest(g1.stats, snap(totals = Totals(last30dCostUSD = 200.0, subscriptionUSD = 200.0, savedUSD = 0.0)), at(10))
        assertEquals(12.0, g2.stats.peakMultiple, 1e-9)
        assertEquals(2200.0, g2.stats.peakSaved, 1e-9)
    }

    @Test
    fun 夜猫子_凌晨两点到五点用量有增长才算() {
        val base = Growth.ingest(GrowthStats(), snap(totals = Totals(todayTokens = 100.0)), at(1)).stats
        assertFalse(base.nightOwl)
        // 3 点但用量没变
        assertFalse(Growth.ingest(base, snap(totals = Totals(todayTokens = 100.0)), at(3)).stats.nightOwl)
        // 5 点整不算
        assertFalse(Growth.ingest(base, snap(totals = Totals(todayTokens = 200.0)), at(5)).stats.nightOwl)
        val r = Growth.ingest(base, snap(totals = Totals(todayTokens = 200.0)), at(3))
        assertTrue(r.stats.nightOwl)
        assertEquals(listOf("night"), r.fresh.map { it.id })
        // 当天第一次拿到数据（之前没有今天的记录）不算
        assertFalse(Growth.ingest(GrowthStats(), snap(totals = Totals(todayTokens = 200.0)), at(3)).stats.nightOwl)
    }

    @Test
    fun 极限操作和一滴不剩() {
        fun w(used: Double, reset: String?) = QuotaWindow("5h", "5 小时", used, reset, 300)
        val r1 = Growth.ingest(GrowthStats(), snap(provider(windows = listOf(w(96.0, "2026-11-26T05:00:00Z")))), at(10))
        assertTrue(r1.stats.maxedOut)
        assertFalse(r1.stats.cleanFinish)
        // 同一轮，小数秒抖动不算新一轮
        val r2 = Growth.ingest(r1.stats, snap(provider(windows = listOf(w(97.0, "2026-11-26T05:00:00.412Z")))), at(10))
        assertFalse(r2.stats.cleanFinish)
        // 重置时间变了、上一轮用到 90% 以上
        val r3 = Growth.ingest(r2.stats, snap(provider(windows = listOf(w(2.0, "2026-11-26T10:00:00Z")))), at(10))
        assertTrue(r3.stats.cleanFinish)
        assertTrue("clean" in r3.fresh.map { it.id })
        // 上一轮只用了 2% 就重置：不算
        val low = Growth.ingest(GrowthStats(), snap(provider(windows = listOf(w(2.0, "2026-11-26T05:00:00Z")))), at(10)).stats
        assertFalse(Growth.ingest(low, snap(provider(windows = listOf(w(0.0, "2026-11-26T10:00:00Z")))), at(10)).stats.cleanFinish)
        // 余额类的服务不参与
        val bal = Growth.ingest(GrowthStats(), snap(provider(kind = "balance", windows = listOf(w(99.0, null)))), at(10)).stats
        assertFalse(bal.maxedOut)
    }

    @Test
    fun 不认识的旧成就id会被清掉() {
        val g = Growth.ingest(GrowthStats(unlocked = listOf("tok1e8", "link")), snap(), at(10)).stats
        assertEquals(listOf("link"), g.unlocked)
    }

    @Test
    fun 主题和饰品的锁() {
        // 一直能用的：霓虹青、琥珀终端两套主题
        assertTrue(Growth.isUnlockedTheme("neon", emptyList(), skins = false))
        assertTrue(Growth.isUnlockedTheme("amber", emptyList(), skins = false))
        assertFalse(Growth.isUnlockedTheme("magenta", emptyList(), skins = false))
        assertTrue(Growth.isUnlockedTheme("magenta", listOf("link"), skins = false))
        assertFalse(Growth.isUnlockedTheme("holo", emptyList(), skins = false))
        assertTrue(Growth.isUnlockedTheme("holo", listOf("t-1e10"), skins = false))
        assertTrue(Growth.isUnlockedTheme("holo", emptyList(), skins = true)) // 买了外观包全开
        assertTrue(Growth.isUnlockedAccessory("none", emptyList(), skins = false))
        assertFalse(Growth.isUnlockedAccessory("crown", emptyList(), skins = false))
        assertTrue(Growth.isUnlockedAccessory("crown", listOf("t-1e11"), skins = false))
        assertTrue(Growth.isUnlockedAccessory("crown", emptyList(), skins = true))
        assertEquals("累计吃掉 100 亿 token", Growth.requirementTheme("holo"))
        assertEquals("累计吃掉 10 亿 token", Growth.requirementAccessory("antenna"))
        assertNull(Growth.requirementTheme("neon"))
        val half = GrowthStats(days = mapOf("2026-11-26" to 5.5e8))
        assertEquals("「天线」要累计吃掉 10 亿 token 才解锁，现在到 55%", Growth.lockedHint("antenna", half))
        assertEquals("", Growth.lockedHint("none", half))
    }

    @Test
    fun 单眼核心下线后换成面罩双眼() {
        assertEquals(6, PetStyle.entries.size)
        assertEquals(PetStyle.Visor, PetStyle.byRaw("core"))
        assertEquals("visor", PetStyle.migrateRaw("core"))
        assertEquals(null, PetStyle.migrateRaw("cat"))
        assertEquals(null, PetStyle.migrateRaw(null))
    }

    @Test
    fun 眼睛的锁() {
        assertEquals(listOf(PetStyle.Cat, PetStyle.Crt, PetStyle.Mecha), Growth.lockedStyles)
        assertEquals(listOf("magenta", "aurora", "mono", "holo", "matrix", "lava", "gold"), Growth.lockedThemes)
        for (st in listOf(PetStyle.Visor, PetStyle.Pixel, PetStyle.Ring)) {
            assertTrue(Growth.isUnlockedStyle(st, emptyList(), skins = false))
        }
        assertFalse(Growth.isUnlockedStyle(PetStyle.Cat, emptyList(), skins = false))
        assertTrue(Growth.isUnlockedStyle(PetStyle.Cat, listOf("streak7"), skins = false))
        assertFalse(Growth.isUnlockedStyle(PetStyle.Mecha, listOf("streak7", "streak30"), skins = false))
        for (st in PetStyle.entries) assertTrue(Growth.isUnlockedStyle(st, emptyList(), skins = true))
        // 连续 3 天：3/7 = 42%
        val today = LocalDate.of(2026, 11, 26)
        val s = GrowthStats(days = (0L until 3L).associate { GrowthStats.key(today.minusDays(it)) to 1.0 })
        assertEquals("「猫眼」要连续 7 天都在用 AI 才解锁，现在到 42%", Growth.lockedHint(Reward.Style(PetStyle.Cat), s, today))
        assertEquals("「白色极简」要凌晨 2 点到 5 点还在跑 AI 才解锁", Growth.lockedHint(Reward.Theme("mono"), GrowthStats(), today))
    }

    @Test
    fun 老用户保留正在用的眼睛和主题() {
        assertEquals("magenta" to "cat", Growth.legacyKeep("magenta", "cat", emptyList()))
        assertEquals(null to null, Growth.legacyKeep("magenta", "cat", listOf("link", "streak7"))) // 已经解锁的不用记
        assertEquals(null to null, Growth.legacyKeep("neon", "ring", emptyList())) // 一直能用的不记
        assertEquals(null to null, Growth.legacyKeep(null, null, emptyList()))

        val prefs = mutableMapOf<String, String?>("theme" to "aurora", "petStyle" to "mecha")
        val set: (String, String?) -> Unit = { k, v -> if (v == null) prefs.remove(k) else prefs[k] = v }
        Growth.migrateLooks(prefs::get, migrated = false, unlocked = emptyList(), set = set)
        assertEquals("aurora", prefs[Growth.LEGACY_THEME_KEY])
        assertEquals("mecha", prefs[Growth.LEGACY_STYLE_KEY])
        // 换走了：标记清掉，之后按成就来；迁过一次就不再记新的
        prefs["petStyle"] = "crt"
        Growth.migrateLooks(prefs::get, migrated = true, unlocked = emptyList(), set = set)
        assertNull(prefs[Growth.LEGACY_STYLE_KEY])
        assertEquals("aurora", prefs[Growth.LEGACY_THEME_KEY])
    }

    @Test
    fun 解锁横幅的文案() {
        assertEquals("连续 7 天都在用 AI，解锁了眼睛「猫眼」", Growth.toastLine(Growth.badge("streak7")!!))
        assertEquals("累计吃掉 10 亿 token，解锁了饰品「天线」，已经戴上了", Growth.toastLine(Growth.badge("t-1e9")!!))
        assertEquals("累计用掉的按 API 价值 \$100,000", Growth.toastLine(Growth.badge("v-100k")!!))
    }

    @Test
    fun 成长数据能存能读() {
        val g = Growth.ingest(
            GrowthStats(),
            snap(provider(windows = listOf(QuotaWindow("5h", "5 小时", 50.0, "2026-11-26T05:00:00Z", 300))), totals = Totals(todayTokens = 5.0)),
            at(10),
        ).stats
        val json = TokenPetJson.encodeToString(GrowthStats.serializer(), g)
        assertEquals(g, TokenPetJson.decodeFromString(GrowthStats.serializer(), json))
        // 旧数据缺字段也读得出来
        assertEquals(GrowthStats(), TokenPetJson.decodeFromString(GrowthStats.serializer(), "{}"))
    }
}
