package com.tokenpet.notify

import com.tokenpet.testing.ChineseResources
import org.junit.Rule
import com.tokenpet.core.HostInfo
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class ReminderRulesTest {
    @get:Rule val language = ChineseResources("notify")

    private val now = Instant.parse("2026-11-26T02:00:00Z")

    /** 模拟“已经提醒过”的记录 */
    private class Store {
        val ints = mutableMapOf<String, Int>()
        val flags = mutableSetOf<String>()
        fun apply(p: ReminderPlan) {
            ints += p.setInts
            flags += p.setFlags
            flags -= p.clearFlags
        }
    }

    private fun provider(
        vararg ws: QuotaWindow,
        id: String = "claude",
        name: String = "Claude",
        kind: String = "subscription",
        status: String = "ok",
        error: String? = null,
        note: String? = null,
    ) = ProviderSnapshot(id = id, name = name, kind = kind, status = status, error = error, note = note, windows = ws.toList())

    private fun snap(vararg ps: ProviderSnapshot) = Snapshot(host = HostInfo("h", "电脑"), providers = ps.toList())

    private fun plan(s: Snapshot, store: Store = Store(), settings: ReminderSettings = ReminderSettings(), at: Instant = now): ReminderPlan =
        ReminderRules.plan(s, at, settings, { store.ints[it] ?: 0 }, { it in store.flags }).also { store.apply(it) }

    private fun fiveHour(used: Double, resetInMin: Long = 150, reset: String? = null) =
        QuotaWindow("5h", "5 小时", used, reset ?: now.plusSeconds(resetInMin * 60).toString(), 300)

    @Test
    fun 阈值档位_按设置来() {
        assertEquals(listOf(50), ReminderRules.thresholds(raw = "50"))
        assertEquals(listOf(50, 90), ReminderRules.thresholds(raw = "90,50"))
        assertEquals(listOf(80, 95, 100), ReminderRules.thresholds(raw = null))
        assertEquals(emptyList<Int>(), ReminderRules.thresholds(raw = "")) // 空字符串是关掉
        assertEquals(listOf(50, 80, 90, 95, 100), ReminderRules.thresholdChoices)
    }

    @Test
    fun 这一轮的标识取整到分钟() {
        val a = ReminderRules.roundId(fiveHour(1.0, reset = "2026-11-26T05:00:00Z"))
        val b = ReminderRules.roundId(fiveHour(1.0, reset = "2026-11-26T05:00:00.731Z"))
        val c = ReminderRules.roundId(fiveHour(1.0, reset = "2026-11-26T05:01:00Z"))
        assertEquals(a, b)
        assertTrue(a != c)
        assertTrue(a.all { it.isDigit() })
        assertEquals("", ReminderRules.roundId(QuotaWindow("w", "周", 1.0)))
    }

    @Test
    fun 阈值_同一轮每档只说一次_跨几档只说最高() {
        val store = Store()
        fun levels(used: Double, reset: String = "2026-11-26T05:00:00Z") =
            plan(snap(provider(fiveHour(used, reset = reset))), store, ReminderSettings(reset = false, leftover = false, runOut = false))
                .notices.filter { it.id.startsWith("level.") }

        assertTrue(levels(79.0).isEmpty())
        val first = levels(96.4) // 一下跨过 80 和 95
        assertEquals(1, first.size)
        assertNull(first[0].at)
        assertEquals("Claude 5 小时 已经用到 96%", first[0].title)
        assertEquals("还剩 4%，3 小时 0 分后重置。", first[0].body)
        assertTrue(levels(97.0).isEmpty()) // 同一档不再说
        val full = levels(100.0)
        assertEquals("Claude 5 小时 用光了", full[0].title)
        assertEquals("3 小时 0 分后重置，这之前先换一家用。", full[0].body)
        assertTrue(levels(100.0).isEmpty())
        // 新一轮重新算
        assertEquals(1, levels(81.0, reset = "2026-11-26T10:00:00Z").size)
    }

    @Test
    fun 阈值_关掉或余额类或停用的不提醒() {
        val off = ReminderSettings(reset = false, leftover = false, runOut = false, thresholds = emptyList())
        assertTrue(plan(snap(provider(fiveHour(99.0))), settings = off).notices.isEmpty())
        val on = off.copy(thresholds = listOf(80))
        assertTrue(plan(snap(provider(fiveHour(99.0), kind = "balance")), settings = on).notices.isEmpty())
        assertTrue(plan(snap(provider(fiveHour(99.0), status = "disabled")), settings = on).notices.isEmpty())
        // 没有重置时间的窗口
        val n = plan(snap(provider(QuotaWindow("w", "周", 85.0))), settings = on).notices.single()
        assertEquals("还剩 15%。", n.body)
    }

    @Test
    fun 重置提醒_用掉三成以上才说() {
        val only = ReminderSettings(leftover = false, runOut = false, thresholds = emptyList())
        assertTrue(plan(snap(provider(fiveHour(29.0))), settings = only).notices.isEmpty())
        val n = plan(snap(provider(fiveHour(45.9))), settings = only).notices.single()
        assertEquals("reset.claude.5h", n.id)
        assertEquals(now.plusSeconds(150 * 60), n.at)
        assertEquals("Claude 5 小时 额度重置了", n.title)
        assertEquals("上一轮用掉 45%，现在满血，可以接着干活了。", n.body)
        // 已经过了重置时间的不排
        assertTrue(plan(snap(provider(fiveHour(45.0, resetInMin = -1))), settings = only).notices.isEmpty())
        assertTrue(plan(snap(provider(fiveHour(45.0))), settings = only.copy(reset = false)).notices.isEmpty())
    }

    @Test
    fun 快重置还剩很多_提前窗口长度的百分之十二() {
        val only = ReminderSettings(reset = false, runOut = false, thresholds = emptyList())
        val n = plan(snap(provider(fiveHour(20.0))), settings = only).notices.single()
        assertEquals("leftover.claude.5h", n.id)
        assertEquals(now.plusSeconds(150 * 60).minusSeconds(36 * 60), n.at) // 5 小时的 12% 是 36 分钟
        assertEquals("Claude 5 小时 还剩 80% 没用", n.title)
        assertEquals("36 分钟后重置，到时候没用完的就清零了。", n.body)
        // 剩得不到四成不说
        assertTrue(plan(snap(provider(fiveHour(61.0))), settings = only).notices.isEmpty())
        // 提醒时间已经过了（离重置只剩 30 分钟）不说
        assertTrue(plan(snap(provider(fiveHour(20.0, resetInMin = 30))), settings = only).notices.isEmpty())
        // 不知道窗口多长不说
        val noLen = QuotaWindow("w", "周", 20.0, now.plusSeconds(9000).toString())
        assertTrue(plan(snap(provider(noLen)), settings = only).notices.isEmpty())
    }

    @Test
    fun 撑不到重置_提前半小时_来不及就马上说且一轮一次() {
        val only = ReminderSettings(reset = false, leftover = false, thresholds = emptyList())
        // 过了 100 分钟用了 50%：再 100 分钟用完，离重置还有 200 分钟
        val early = plan(snap(provider(fiveHour(50.0, resetInMin = 200))), settings = only)
        val n = early.notices.single()
        assertEquals("runout.claude.5h", n.id)
        assertEquals(now.plusSeconds(70 * 60), n.at) // 用完前半小时
        assertTrue(n.title.startsWith("Claude 5 小时 照这个速度约 "))
        assertTrue(n.title.endsWith(" 用完"))
        assertEquals("已经用掉 50%，离重置还有 3 小时 20 分。省着点，或者换一家先用。", n.body)
        assertNotNull(n.onceKey)
        assertTrue(early.setFlags.isEmpty()) // 还没真发，不记

        // 过了 100 分钟用了 90%：11 分钟后就用完，来不及提前半小时
        val store = Store()
        val late = plan(snap(provider(fiveHour(90.0, resetInMin = 200))), store, only)
        assertEquals(now.plusSeconds(5), late.notices.single().at)
        assertEquals(setOf(late.notices.single().onceKey), late.setFlags)
        // 同一轮不再说
        assertTrue(plan(snap(provider(fiveHour(92.0, resetInMin = 200))), store, only).notices.isEmpty())
        // 用得慢、撑得到重置的不说
        assertTrue(plan(snap(provider(fiveHour(10.0, resetInMin = 200))), settings = only).notices.isEmpty())
        assertTrue(plan(snap(provider(fiveHour(90.0, resetInMin = 200))), settings = only.copy(runOut = false)).notices.isEmpty())
    }

    @Test
    fun 登录过期_出一次问题说一次_恢复后再出问题再说() {
        assertTrue(ReminderRules.isAuthProblem("登录已过期，请重新登录"))
        assertTrue(ReminderRules.isAuthProblem("HTTP 401"))
        assertTrue(ReminderRules.isAuthProblem("Key 无效"))
        assertTrue(ReminderRules.isAuthProblem("Codex sign-in expired. Open Codex once to renew it."))
        assertTrue(ReminderRules.isAuthProblem("Claude Code isn’t signed in on this computer"))
        assertTrue(ReminderRules.isAuthProblem("Invalid API key or no permission"))
        assertFalse(ReminderRules.isAuthProblem(""))
        assertFalse(ReminderRules.isAuthProblem("被限流了，HTTP 429"))
        assertFalse(ReminderRules.isAuthProblem("耗时 4013 毫秒"))

        val store = Store()
        val only = ReminderSettings(reset = false, leftover = false, runOut = false, thresholds = emptyList())
        val bad = snap(provider(status = "error", error = "登录已过期"))
        val n = plan(bad, store, only).notices.single()
        assertEquals("auth.claude", n.id)
        assertEquals("Claude 读不到额度了", n.title)
        assertEquals("登录过期或 Key 失效，额度数字会停在上一次。在电脑上打开一次 Claude、重新登录就好。", n.body)
        assertTrue(plan(bad, store, only).notices.isEmpty())
        // 限流不算恢复（状态不是 ok），也不提醒
        assertTrue(plan(snap(provider(status = "error", error = "HTTP 429")), store, only).notices.isEmpty())
        assertTrue(plan(bad, store, only).notices.isEmpty())
        // 恢复之后再出问题
        plan(snap(provider()), store, only)
        assertEquals(1, plan(bad, store, only).notices.size)
        // 余额类的说法不一样；关了开关就不说
        val key = plan(snap(provider(id = "deepseek", name = "DeepSeek", kind = "balance", status = "error", error = "Key 无效")), settings = only).notices.single()
        assertEquals("登录过期或 Key 失效，额度数字会停在上一次。在电脑上重新设一下 Key：tokenpet key deepseek <新 Key>。", key.body)
        assertTrue(plan(bad, settings = only.copy(auth = false)).notices.isEmpty())
    }
}
