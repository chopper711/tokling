package com.tokenpet.data

import com.tokenpet.core.AISession
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.SessionLast
import com.tokenpet.core.SessionsState
import com.tokenpet.core.SessionsToday
import com.tokenpet.core.TokenPetJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class SessionLogicTest {
    private fun sess(key: String, state: String, need: String? = null, acked: Boolean? = null, updatedAt: String = "", last: SessionLast? = null) =
        AISession(key = key, tool = "claude", state = state, need = need, acked = acked, updatedAt = updatedAt, last = last)

    private fun ev(seq: Int, type: String, s: AISession, at: String = "2026-11-26T10:00:00Z", replayed: Boolean? = null) =
        SessionEvent(seq = seq, at = at, key = s.key, type = type, replayed = replayed, session = s)

    private val base = SessionsState(seq = 10, sessions = listOf(sess("claude:a", "working")), today = SessionsToday(3, 1, 100.0, 60.0))

    // ---- 解析

    @Test fun 解析全量状态_多出来的字段不报错() {
        val json = """
        {"version":1,"now":"2026-11-26T02:00:00.123Z","seq":42,"contentLevel":"project","futureField":{"x":1},
         "sessions":[{"key":"claude:abc","tool":"claude","entry":"terminal","project":"token-pet","state":"needsAction","need":"permission",
           "confidence":"high","source":"log","action":{"kind":"shell","name":"Bash","startedAt":"2026-11-26T01:59:50Z"},
           "turn":{"startedAt":"2026-11-26T01:50:00Z","tokens":52000,"costUSD":0.15,"toolCalls":5,"subagents":0,"queued":0},
           "contextPercent":41,"updatedAt":"2026-11-26T01:59:58Z","extra":true}],
         "today":{"turnsDone":11,"turnsAborted":2,"workSec":9360,"longestTurnSec":1420}}
        """
        val s = TokenPetJson.decodeFromString<SessionsState>(json)
        assertEquals(42, s.seq)
        assertEquals("permission", s.sessions[0].need)
        assertEquals("Bash", s.sessions[0].action?.name)
        assertEquals(11, s.today.turnsDone)
    }

    @Test fun 解析事件_心跳_重新同步() {
        val event = """{"seq":43,"at":"2026-11-26T02:00:01Z","key":"claude:abc","type":"done",
            "session":{"key":"claude:abc","tool":"claude","state":"idle","updatedAt":"2026-11-26T02:00:01Z",
            "last":{"outcome":"done","endedAt":"2026-11-26T02:00:01Z","durationSec":120,"tokens":1000}}}"""
        val p = SessionLogic.parse(event)
        assertTrue(p is SessionLogic.Parsed.Event)
        assertEquals(43, (p as SessionLogic.Parsed.Event).event.seq)
        assertEquals(SessionLogic.Parsed.Ignored, SessionLogic.parse("""{"type":"ping","now":"2026-11-26T02:00:00Z","seq":43}"""))
        assertEquals(SessionLogic.Parsed.Ignored, SessionLogic.parse("""{"type":"bye"}"""))
        assertEquals(SessionLogic.Parsed.Resync, SessionLogic.parse("""{"type":"resync","seq":99}"""))
        assertEquals(SessionLogic.Parsed.Ignored, SessionLogic.parse("不是 JSON"))
    }

    @Test fun 解析长轮询回复() {
        val r = SessionLogic.parsePoll("""{"seq":5,"events":[{"seq":4,"type":"x"},{"seq":5,"type":"y"}]}""")
        assertFalse(r.resync)
        assertEquals(2, r.events.size)
        assertTrue(r.events[0].contains("\"seq\":4"))
        assertTrue(SessionLogic.parsePoll("""{"type":"resync","seq":9}""").resync)
        assertEquals(0, SessionLogic.parsePoll("""{"seq":5,"events":[]}""").events.size)
        assertEquals(1, SessionLogic.parsePoll("""[{"seq":1}]""").events.size)
        assertEquals(0, SessionLogic.parsePoll("坏的").events.size)
    }

    // ---- 合并、去重

    @Test fun 旧序号丢掉_序号0照收() {
        assertNull(SessionLogic.apply(base, ev(10, "progress", sess("claude:a", "working"))))
        assertNull(SessionLogic.apply(base, ev(9, "progress", sess("claude:a", "working"))))
        val s = SessionLogic.apply(base, ev(0, "progress", sess("claude:a", "stalled")))
        assertNotNull(s)
        assertEquals(10, s!!.seq)
        assertEquals("stalled", s.sessions[0].state)
    }

    @Test fun 新会话加进来_结束的拿掉() {
        val s1 = SessionLogic.apply(base, ev(11, "started", sess("codex:b", "working")))!!
        assertEquals(11, s1.seq)
        assertEquals(listOf("claude:a", "codex:b"), s1.sessions.map { it.key })
        val s2 = SessionLogic.apply(s1, ev(12, "ended", sess("codex:b", "idle")))!!
        assertEquals(listOf("claude:a"), s2.sessions.map { it.key })
        val s3 = SessionLogic.apply(s2, ev(13, "progress", sess("claude:a", "gone")))!!
        assertTrue(s3.sessions.isEmpty())
        // 没见过的会话一上来就是 gone：不加
        val s4 = SessionLogic.apply(s3, ev(14, "progress", sess("claude:z", "gone")))!!
        assertTrue(s4.sessions.isEmpty())
    }

    @Test fun 同一个状态里知道了保持住_状态变了就清掉() {
        val st = base.copy(sessions = listOf(sess("claude:a", "failed", acked = true)))
        val same = SessionLogic.apply(st, ev(11, "progress", sess("claude:a", "failed")))!!
        assertEquals(true, same.sessions[0].acked)
        val changed = SessionLogic.apply(st, ev(11, "started", sess("claude:a", "working")))!!
        assertNull(changed.sessions[0].acked)
    }

    @Test fun 今日统计跟着累加_补发的不算() {
        val done = sess("claude:a", "idle", last = SessionLast("done", "2026-11-26T10:00:00Z", durationSec = 90.0))
        val s = SessionLogic.apply(base, ev(11, "done", done))!!
        assertEquals(SessionsToday(4, 1, 190.0, 90.0), s.today)
        val a = SessionLogic.apply(s, ev(12, "aborted", done.copy(last = done.last!!.copy(durationSec = 20.0))))!!
        assertEquals(SessionsToday(4, 2, 210.0, 90.0), a.today)
        val replayed = SessionLogic.apply(base, ev(11, "done", done, replayed = true))!!
        assertEquals(base.today, replayed.today)
        assertEquals(11, replayed.seq)
    }

    @Test fun 最近事件最多十条_进度不记() {
        var recent = emptyList<SessionEvent>()
        recent = SessionLogic.pushRecent(recent, ev(1, "progress", sess("claude:a", "working")))
        assertTrue(recent.isEmpty())
        for (i in 1..12) recent = SessionLogic.pushRecent(recent, ev(i, "started", sess("claude:a", "working")))
        assertEquals(10, recent.size)
        assertEquals(12, recent.first().seq)
        assertEquals(3, recent.last().seq)
    }

    @Test fun 排序_要紧的在前_同级看谁新() {
        val st = SessionsState(sessions = listOf(
            sess("a", "idle", updatedAt = "2026-11-26T10:00:00Z"),
            sess("b", "working", updatedAt = "2026-11-26T09:00:00Z"),
            sess("c", "gone"),
            sess("d", "needsAction"),
            sess("e", "working", updatedAt = "2026-11-26T09:30:00Z"),
            sess("f", "failed", acked = true),
            sess("g", "failed"),
        ))
        assertEquals(listOf("d", "g", "e", "b", "a", "f"), SessionLogic.visible(st).map { it.key })
        assertTrue(SessionLogic.visible(null).isEmpty())
    }

    // ---- 时钟差

    @Test fun 时钟差换算() {
        val phone = Instant.parse("2026-11-26T10:00:30Z")
        val skew = SessionLogic.clockSkew("2026-11-26T10:00:00.000Z", phone)!!
        assertEquals(30.0, skew, 0.001)
        assertNull(SessionLogic.clockSkew("", phone))
        assertEquals(Instant.parse("2026-11-26T09:00:30Z"), SessionLogic.local(Instant.parse("2026-11-26T09:00:00Z"), skew))
        assertNull(SessionLogic.local(null, skew))
        assertEquals(Instant.parse("2026-11-26T08:59:58.500Z"), SessionLogic.local(Instant.parse("2026-11-26T09:00:00Z"), -1.5))
    }

    @Test fun 太旧的和补发的不提醒() {
        val now = Instant.parse("2026-11-26T10:20:00Z")
        val s = sess("claude:a", "idle")
        assertTrue(SessionLogic.shouldNotify(ev(1, "done", s, at = "2026-11-26T10:15:00Z"), now, 0.0))
        assertFalse(SessionLogic.shouldNotify(ev(1, "done", s, at = "2026-11-26T10:05:00Z"), now, 0.0))
        assertFalse(SessionLogic.shouldNotify(ev(1, "done", s, at = "2026-11-26T10:19:00Z", replayed = true), now, 0.0))
        // 电脑的钟慢 14 分钟：电脑上 10:05 的事其实是手机的 10:19，要提醒
        assertTrue(SessionLogic.shouldNotify(ev(1, "done", s, at = "2026-11-26T10:05:00Z"), now, 14 * 60.0))
        // 时间解析不了当成刚发生
        assertTrue(SessionLogic.shouldNotify(ev(1, "done", s, at = "?"), now, 0.0))
    }

    @Test fun 会话地址里的冒号和斜杠要编码() {
        assertEquals("http://10.0.0.2:47615/v1/sessions/claude%3Aabc-1/ack",
            SessionLogic.sessionURL("http://10.0.0.2:47615/v1/sessions", "claude:abc-1", "/ack"))
        assertEquals("http://h/v1/sessions/codex%3Aa%2Fb%20c", SessionLogic.sessionURL("http://h/v1/sessions", "codex:a/b c"))
    }

    // ---- 演示时间线

    @Test fun 演示时间线按状态收尾() {
        val now = Instant.parse("2026-11-26T10:00:00Z")
        val working = SessionDemo.mk(SessionDemo.A, "working", phase = "tool", since = 95.0, now = now)
        val st = SessionsState(sessions = listOf(working, SessionDemo.mk(SessionDemo.B, "idle", now = now)))
        val d = SessionDemo.detail(st, SessionDemo.A, 0.0, now)!!
        assertEquals(6, d.timeline.size) // 95 秒时露出前 6 条
        assertEquals("running", d.timeline.last().status)
        assertNull(d.timeline.last().durationSec)
        assertEquals("denied", d.timeline[2].status)
        assertNull(d.lastReply)
        val idle = SessionDemo.detail(st, SessionDemo.B, 0.0, now)!!
        assertEquals(5, idle.timeline.size)
        assertEquals("ok", idle.timeline.last().status)
        assertNotNull(idle.lastReply)
        assertNull(SessionDemo.detail(st, "没有", 0.0, now))
        assertEquals(5, working.turn!!.toolCalls.let { SessionDemo.mk(SessionDemo.A, "working", tokens = 5.2e4, now = now).turn!!.toolCalls })
    }
}
