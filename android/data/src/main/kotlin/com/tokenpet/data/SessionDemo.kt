package com.tokenpet.data

import com.tokenpet.core.AISession
import com.tokenpet.core.AppLanguage
import com.tokenpet.core.SessionAction
import com.tokenpet.core.SessionDetailData
import com.tokenpet.core.SessionLast
import com.tokenpet.core.SessionTimelineItem
import com.tokenpet.core.SessionTurn
import com.tokenpet.core.SessionsState
import com.tokenpet.core.isoString
import java.time.Instant

internal fun demoText(zh: String, en: String) = if (AppLanguage.tag == "zh") zh else en

/** 演示剧本用的假会话和假时间线，内容和 iOS 端一致 */
internal object SessionDemo {
    const val A = "claude:demo-a"
    const val B = "codex:demo-b"

    fun ago(sec: Double, now: Instant = Instant.now()): String = isoString(now.minusMillis((sec * 1000).toLong()))

    fun mk(
        key: String, state: String, phase: String? = null, need: String? = null, guess: Boolean = false,
        action: Pair<String, String>? = null, since: Double = 0.0, tokens: Double = 0.0, last: SessionLast? = null,
        now: Instant = Instant.now(),
    ): AISession {
        val tool = if (key.startsWith("codex")) "codex" else "claude"
        val codex = tool == "codex"
        return AISession(
            key = key, tool = tool, entry = "terminal", project = if (codex) "video-studio" else "token-pet",
            title = if (codex) {
                demoText("霓虹字幕换行修一下", "Fix neon caption wrapping")
            } else {
                demoText("手机端补现场页和时间线", "Add Live page and timeline on the phone")
            },
            branch = if (codex) "main" else "feat/session-phone",
            model = if (codex) "gpt-6.1-terra" else "claude-opus-5-5",
            state = state, phase = phase, need = need,
            confidence = if (guess) "guess" else "high", source = if (guess) "infer" else "log",
            action = action?.let { SessionAction(kind = it.first, name = it.second, summary = null, startedAt = ago(3.0, now)) },
            turn = if (state == "idle") null else SessionTurn(
                startedAt = ago(since, now), tokens = tokens, costUSD = tokens / 1e6 * 3, toolCalls = (tokens / 9000).toInt(),
                subagents = if (phase == "subagent") 3 else 0, queued = 0,
            ),
            last = last, contextPercent = if (codex) 22.0 else 41.0, updatedAt = ago(0.0, now), acked = null,
        )
    }

    fun ended(outcome: String, dur: Double, tokens: Double, reason: String? = null, ago: Double = 0.0, now: Instant = Instant.now()) =
        SessionLast(outcome = outcome, endedAt = ago(ago, now), durationSec = dur, tokens = tokens, reason = reason)

    private class Step(val at: Double, val kind: String, val name: String, val summary: String, val dur: Double)

    /** 演示用的时间线：按会话本轮已经跑了多久，露出前面几条 */
    fun detail(state: SessionsState?, key: String, clockSkew: Double, now: Instant = Instant.now()): SessionDetailData? {
        val s = state?.sessions?.firstOrNull { it.key == key } ?: return null
        val codex = s.tool == "codex"
        val steps = if (codex) listOf(
            Step(0.0, "read", "read_file", demoText("读 studio/neon/core.js", "Read studio/neon/core.js"), 0.3),
            Step(3.0, "search", "rg", demoText("搜索 “wrapText”", "Search “wrapText”"), 0.6),
            Step(6.0, "edit", "apply_patch", demoText("改 studio/neon/core.js", "Edit studio/neon/core.js"), 0.4),
            Step(11.0, "shell", "shell", "node studio/neon/record.mjs --still 3", 14.0),
            Step(40.0, "edit", "apply_patch", demoText("改 studio/neon/engine.js", "Edit studio/neon/engine.js"), 0.3),
        ) else listOf(
            Step(0.0, "read", "Read", demoText("读 SessionFeed.swift", "Read SessionFeed.swift"), 0.4),
            Step(3.0, "search", "Grep", demoText("搜索 “runDemo”", "Search “runDemo”"), 0.8),
            Step(6.0, "shell", "Bash", "xcodegen generate", 2.1),
            Step(10.0, "edit", "Edit", demoText("改 SessionViews.swift", "Edit SessionViews.swift"), 0.3),
            Step(14.0, "shell", "Bash", "xcodebuild build", 48.0),
            Step(90.0, "agent", "Task", demoText("子任务：检查横屏截图", "Subtask: check landscape screenshots"), 95.0),
            Step(200.0, "web", "WebFetch", demoText("查 SwiftUI 手势文档", "Look up SwiftUI gesture docs"), 3.2),
            Step(240.0, "edit", "Edit", demoText("改 DashboardView.swift", "Edit DashboardView.swift"), 0.2),
            Step(300.0, "shell", "Bash", "xcrun simctl io booted screenshot", 1.4),
        )
        val start = SessionLogic.local(s.turnStart, clockSkew)
            ?: now.minusMillis(((s.last?.durationSec ?: 600.0) * 1000).toLong())
        val elapsed = if (s.state == "idle") Double.POSITIVE_INFINITY else SessionLogic.seconds(start, now)
        var shown = steps.filter { it.at <= elapsed }
        if (shown.size < 3) shown = steps.take(3)
        val items = shown.map {
            SessionTimelineItem(at = isoString(start.plusMillis((it.at * 1000).toLong())), kind = it.kind, name = it.name,
                summary = it.summary, durationSec = it.dur, status = "ok")
        }.toMutableList()
        if (items.isNotEmpty()) {
            val i = items.size - 1
            when (s.state) {
                "working", "stalled" -> items[i] = items[i].copy(status = "running", durationSec = null)
                "needsAction" -> items[i] = SessionTimelineItem(at = ago(8.0, now), kind = "shell", name = "Bash",
                    summary = "rm -rf build/ && xcodebuild clean", durationSec = null, status = "running")
                "failed" -> items[i] = items[i].copy(status = "error")
            }
            if (!codex && items.size > 4) items[2] = items[2].copy(status = "denied") // 演示一条被拒绝的
        }
        val reply = when {
            s.state == "working" -> null
            codex -> demoText(
                "字幕换行改成按标点断：长句先在逗号处断开，还放不下再按字数切。静帧 3 秒处已经截好，放在 build/still_3.png。",
                "Captions now wrap at punctuation: long lines break at commas first, then by length if they still don't fit. The still at 3s is saved at build/still_3.png.",
            )
            else -> demoText(
                "改好了：现场页放在各服务商页前面，状态条可以左右滑切换会话，两指点屏幕静音 30 分钟。编译通过，横屏截图存在 build/ 里。",
                "Done: the Live page now comes before the provider pages, you can swipe the status bar to switch sessions, and a two-finger tap mutes for 30 minutes. It builds, and landscape screenshots are in build/.",
            )
        }
        return SessionDetailData(session = s, timeline = items, lastReply = reply)
    }
}
