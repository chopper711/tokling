package com.tokenpet.notify

import com.tokenpet.testing.ChineseResources
import org.junit.Rule
import com.tokenpet.core.AISession
import com.tokenpet.core.SessionAction
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.SessionLast
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SessionAlertRulesTest {
    @get:Rule val language = ChineseResources("notify")

    private val nowMs = 1_800_000_000_000L
    private val cfg = AlertConfig()

    private fun session(
        tool: String = "claude",
        project: String? = "token-pet",
        state: String = "working",
        need: String? = null,
        last: SessionLast? = null,
        action: SessionAction? = null,
        confidence: String = "high",
    ) = AISession(key = "k1", tool = tool, project = project, state = state, need = need, last = last, action = action, confidence = confidence)

    private fun ev(type: String, s: AISession = session(), quiet: Boolean? = null) =
        SessionEvent(seq = 1, at = "", key = s.key, type = type, quiet = quiet, session = s)

    private fun done(sec: Double, outcome: String = "done") = session(state = "idle", last = SessionLast(outcome, "", durationSec = sec, tokens = 12_340_000.0))

    private fun decide(e: SessionEvent, c: AlertConfig = cfg, night: Boolean = false) = SessionAlertRules.decide(e, c, night, nowMs)

    @Test
    fun 默认开关_只有需要操作带声音() {
        assertEquals(AlertResult(true, AlertHaptic.Started, null), decide(ev("started")))
        assertEquals(AlertResult(true, AlertHaptic.Done, null), decide(ev("done", done(300.0))))
        assertEquals(AlertResult(true, AlertHaptic.Aborted, null), decide(ev("aborted", done(300.0, "aborted"))))
        assertEquals(AlertResult(true, AlertHaptic.Stalled, null), decide(ev("stalled")))
        assertEquals(AlertResult(true, AlertHaptic.Failed, null), decide(ev("failed")))
        assertEquals(
            AlertResult(true, AlertHaptic.NeedsPermission, AlertSound.Urgent, repeat = true),
            decide(ev("needsAction", session(state = "needsAction", need = "permission"))),
        )
        assertEquals(AlertHaptic.NeedsChoice, decide(ev("needsAction", session(state = "needsAction", need = "choice"))).haptic)
    }

    @Test
    fun 进行中_继续_恢复_关闭都不震() {
        assertEquals(AlertResult.None, decide(ev("progress")))
        for (t in listOf("resolved", "resumed", "ended")) assertTrue(t, decide(ev(t)).isSilent)
    }

    @Test
    fun 按类型关掉震动或打开声音() {
        val c = cfg.copy(vibrate = cfg.vibrate + ("done" to false), sound = cfg.sound + ("failed" to true))
        val d = decide(ev("done", done(300.0)), c)
        assertTrue(d.passed)
        assertTrue(d.isSilent)
        assertEquals(AlertSound.Normal, decide(ev("failed"), c).sound)
    }

    @Test
    fun 工具开关_项目静音_隐藏_临时静音() {
        assertEquals(AlertResult.None, decide(ev("started"), cfg.copy(tools = mapOf("claude" to false, "codex" to true))))
        // 没登记过开关的工具当作关
        assertEquals(AlertResult.None, decide(ev("started", session(tool = "antigravity"))))
        assertEquals(AlertResult.None, decide(ev("failed"), cfg.copy(mutedProjects = setOf("token-pet"))))
        assertEquals(AlertResult.None, decide(ev("failed"), cfg.copy(hiddenProjects = setOf("token-pet"))))
        assertTrue(decide(ev("failed"), cfg.copy(mutedProjects = setOf("别的项目"))).passed)
        assertEquals(AlertResult.None, decide(ev("failed"), cfg.copy(muteUntilMs = nowMs + 1000)))
        assertTrue(decide(ev("failed"), cfg.copy(muteUntilMs = nowMs - 1000)).passed) // 静音过期了

        assertTrue(SessionAlertRules.isHidden(session(), setOf("token-pet")))
        assertFalse(SessionAlertRules.isHidden(session(project = null), setOf("token-pet")))
        assertFalse(SessionAlertRules.isMuted(session(project = null), cfg, nowMs))
    }

    @Test
    fun 夜间只有需要操作和出错能震_全部静音时都不震() {
        assertTrue(SessionAlertRules.isNightHour(23))
        assertTrue(SessionAlertRules.isNightHour(0))
        assertTrue(SessionAlertRules.isNightHour(6))
        assertFalse(SessionAlertRules.isNightHour(7))
        assertFalse(SessionAlertRules.isNightHour(22))

        val need = ev("needsAction", session(state = "needsAction", need = "permission"))
        assertEquals(AlertResult.None, decide(ev("done", done(300.0)), night = true))
        assertEquals(AlertResult.None, decide(ev("started"), night = true))
        assertEquals(AlertResult.None, decide(ev("stalled"), night = true))
        assertTrue(decide(need, night = true).passed)
        assertTrue(decide(ev("failed"), night = true).passed)
        val quiet = cfg.copy(quietAll = true)
        assertEquals(AlertResult.None, decide(need, quiet, night = true))
        assertEquals(AlertResult.None, decide(ev("failed"), quiet, night = true))
        assertTrue(decide(need, quiet, night = false).passed) // 白天不受影响
    }

    @Test
    fun 短任务不提醒() {
        assertEquals(AlertResult.None, decide(ev("done", done(19.0))))
        assertTrue(decide(ev("done", done(20.0))).passed)
        assertEquals(AlertResult.None, decide(ev("aborted", done(5.0, "aborted"))))
        // 电脑端标了 quiet 的
        assertEquals(AlertResult.None, decide(ev("done", done(300.0), quiet = true)))
        // 阈值关闭：都提醒
        val off = cfg.copy(shortSec = 0.0)
        assertTrue(decide(ev("done", done(1.0)), off).passed)
        assertTrue(decide(ev("done", done(300.0), quiet = true), off).passed)
        // 只管完成和中断，出错再短也提醒
        assertTrue(decide(ev("failed", done(1.0, "failed"))).passed)
        // 没有时长信息的照常提醒
        assertTrue(decide(ev("done")).passed)
    }

    @Test
    fun 等你回复这种推测不震() {
        assertEquals(AlertResult.None, decide(ev("needsAction", session(state = "needsAction", need = "reply"))))
    }

    @Test
    fun 重复提醒() {
        val need = ev("needsAction", session(state = "needsAction", need = "choice"))
        assertTrue(decide(need).repeat)
        assertFalse(decide(need, cfg.copy(repeatCount = 0)).repeat)
        assertTrue(decide(need, cfg.copy(repeatCount = -1)).repeat)
        assertFalse(decide(ev("failed")).repeat)
        assertEquals(120_000L, SessionAlertRules.repeatEveryMs(cfg))
        assertEquals(60_000L, SessionAlertRules.repeatEveryMs(cfg.copy(repeatMin = 0.0))) // 最短一分钟
        assertEquals(300_000L, SessionAlertRules.repeatEveryMs(cfg.copy(repeatMin = 5.0)))

        assertEquals(AlertResult(true, AlertHaptic.NeedsChoice, AlertSound.Urgent), SessionAlertRules.repeatResult("choice", cfg, false, nowMs))
        // 到点时正在临时静音、或者夜里全静音：跳过这一下
        assertEquals(AlertResult.None, SessionAlertRules.repeatResult("choice", cfg.copy(muteUntilMs = nowMs + 1), false, nowMs))
        assertEquals(AlertResult.None, SessionAlertRules.repeatResult("choice", cfg.copy(quietAll = true), true, nowMs))
        assertTrue(SessionAlertRules.repeatResult("choice", cfg, true, nowMs).passed)

        // 状态变了就停
        assertTrue(SessionAlertRules.stopsRepeat("resolved"))
        assertTrue(SessionAlertRules.stopsRepeat("done"))
        assertFalse(SessionAlertRules.stopsRepeat("needsAction"))
        assertFalse(SessionAlertRules.stopsRepeat("progress"))
    }

    @Test
    fun 后台通知的文案() {
        val d = SessionAlertRules.notice(ev("done", done(725.0)), "project", "token-pet")!!
        assertEquals("token-pet · Claude 完成了", d.title)
        assertEquals("用时 12 分 · 1234 万 token", d.body)
        assertFalse(d.urgent)
        assertEquals("Claude 完成了", SessionAlertRules.notice(ev("done", done(725.0)), "tool", "token-pet")!!.title)
        assertEquals("这一轮跑完了", SessionAlertRules.notice(ev("done"), "project", null)!!.body)

        val act = SessionAction("shell", "Bash", "bun test", "")
        val perm = session(state = "needsAction", need = "permission", action = act)
        assertEquals("token-pet · Claude 等你批准：跑命令", SessionAlertRules.notice(ev("needsAction", perm), "project", "token-pet")!!.title)
        assertEquals("token-pet · Claude 等你批准：bun test", SessionAlertRules.notice(ev("needsAction", perm), "detail", "token-pet")!!.title)
        assertEquals("Claude 等你批准", SessionAlertRules.notice(ev("needsAction", perm), "tool", "token-pet")!!.title)
        assertEquals("回电脑上处理", SessionAlertRules.notice(ev("needsAction", perm), "tool", "token-pet")!!.body)
        val guess = perm.copy(confidence = "guess", action = null)
        assertEquals("token-pet · Claude 可能在等你批准", SessionAlertRules.notice(ev("needsAction", guess), "project", "token-pet")!!.title)
        val choice = session(tool = "codex", state = "needsAction", need = "choice")
        assertEquals("token-pet · Codex 在问你问题", SessionAlertRules.notice(ev("needsAction", choice), "project", "token-pet")!!.title)
        assertNull(SessionAlertRules.notice(ev("needsAction", session(need = "reply")), "project", "token-pet"))

        val failed = session(state = "failed", last = SessionLast("failed", "", reason = "额度用完"))
        val f = SessionAlertRules.notice(ev("failed", failed), "project", "token-pet")!!
        assertEquals("token-pet · Claude 停了", f.title)
        assertEquals("额度用完", f.body)
        assertTrue(f.urgent)
        assertEquals("回电脑上看看", SessionAlertRules.notice(ev("failed"), "project", "token-pet")!!.body)

        for (t in listOf("started", "aborted", "stalled", "resolved")) assertNull(SessionAlertRules.notice(ev(t), "project", "token-pet"))
    }
}
