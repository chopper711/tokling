package com.tokenpet.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tokenpet.core.AISession
import com.tokenpet.core.SessionDetailData
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.SessionsState
import com.tokenpet.core.SessionsToday
import com.tokenpet.core.TokenPetJson
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.firstOrNull
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.IOException
import java.time.Instant

/** 电脑上 AI 会话的实时状态：先拉全量，再挂 SSE 收事件；SSE 断了退到长轮询。没配对时跑演示剧本 */
class SessionFeed(private val client: HelperClient) {
    private val main = Dispatchers.Main.immediate
    private val scope = CoroutineScope(SupervisorJob() + main)
    private var job: Job? = null

    var state: SessionsState? by mutableStateOf(null)
        private set

    /** 小助手是否支持会话（旧版小助手没有这个接口） */
    var supported: Boolean by mutableStateOf(false)
        private set

    /** 最近十条事件，“现场”列表用 */
    var recent: List<SessionEvent> by mutableStateOf(emptyList())
        private set

    /** 新事件（重建出来的、补发太旧的都不会走到这里）。在主线程上调 */
    var onEvent: ((SessionEvent) -> Unit)? = null

    /** 手机时间 - 电脑时间（秒） */
    var clockSkew: Double = 0.0
        private set

    /** 已配对的设备也跑演示剧本（截图用），对应 iOS 的启动参数 -demoSessions */
    var forceDemo: Boolean = false

    val sessions: List<AISession> get() = SessionLogic.visible(state)

    /** 今日战绩；还没数据时全是 0 */
    val today: SessionsToday get() = state?.today ?: SessionsToday.zero

    /** 眼睛跟着的那个会话 */
    val lead: AISession? get() = sessions.firstOrNull { it.isActive }

    /** 跑演示剧本：没配对，或者打开了 forceDemo */
    val isDemo: Boolean get() = client.isDemo || forceDemo

    /** 电脑时间换成手机时间 */
    fun local(d: Instant?): Instant? = SessionLogic.local(d, clockSkew)

    fun start() {
        job?.cancel()
        job = scope.launch { run() }
    }

    fun stop() {
        job?.cancel()
        job = null
    }

    fun restart() {
        state = null
        recent = emptyList()
        start()
    }

    /** 点“知道了”：本地先记上，再告诉电脑 */
    fun ack(key: String) {
        val s = state ?: return
        val i = s.sessions.indexOfFirst { it.key == key }
        if (i < 0) return
        state = s.copy(sessions = s.sessions.toMutableList().also { it[i] = it[i].copy(acked = true) })
        if (isDemo) return
        val req = sessionRequest(key, "/ack") ?: return
        req.method = "POST"
        scope.launch {
            try {
                Http.send(req)
            } catch (_: IOException) {
            }
        }
    }

    /** 一个会话本轮的时间线和最后一条回复。旧版小助手没有这个接口（404）或者连不上时返回 null */
    suspend fun detail(key: String): SessionDetailData? = withContext(main) {
        if (isDemo) return@withContext SessionDemo.detail(state, key, clockSkew)
        val req = sessionRequest(key) ?: return@withContext null
        val resp = try {
            Http.send(req)
        } catch (e: IOException) {
            return@withContext null
        }
        if (resp.code != 200) return@withContext null
        runCatching { TokenPetJson.decodeFromString<SessionDetailData>(resp.body) }.getOrNull()
    }

    private fun request(path: String, query: List<Pair<String, String>> = emptyList()): HttpRequest? =
        client.authorizedRequest(path, query)?.also { it.timeoutSec = 40 }

    private fun sessionRequest(key: String, suffix: String = ""): HttpRequest? =
        request("v1/sessions")?.also { it.url = SessionLogic.sessionURL(it.url, key, suffix) }

    // ---- 主循环

    private suspend fun run() {
        while (currentCoroutineContext().isActive) {
            // 轻量模式：没有电脑，就没有会话可看，也不放演示剧本
            if (client.lightMode && !forceDemo) {
                supported = false
                state = null
                delay(2000)
                continue
            }
            if (isDemo) {
                supported = true
                runDemo()
                continue
            }
            if (!fetchAll()) {
                delay(5000)
                continue
            }
            var sseFailures = 0
            while (currentCoroutineContext().isActive && !isDemo) {
                val end = stream()
                if (end == StreamEnd.Resync) {
                    if (!fetchAll()) break
                    continue
                }
                if (end == StreamEnd.Failed) sseFailures += 1
                if (sseFailures >= 3) {
                    // SSE 老断（路由器掐长连接）：退到长轮询
                    if (!poll()) break
                } else {
                    delay(2000)
                }
            }
            delay(3000)
        }
    }

    private suspend fun fetchAll(): Boolean {
        val req = request("v1/sessions") ?: return false
        val resp = try {
            Http.send(req)
        } catch (e: IOException) {
            return false
        }
        if (resp.code == 404) {
            supported = false
            state = null
            delay(60_000) // 旧版小助手，过一分钟再看是不是升级了
            return false
        }
        if (resp.code != 200) return false
        val s = runCatching { TokenPetJson.decodeFromString<SessionsState>(resp.body) }.getOrNull() ?: return false
        supported = true
        SessionLogic.clockSkew(s.now, Instant.now())?.let { clockSkew = it }
        state = s // 重建出来的状态不提醒
        return true
    }

    private enum class StreamEnd { Closed, Failed, Resync }

    private suspend fun stream(): StreamEnd {
        val seq = state?.seq ?: return StreamEnd.Failed
        val req = request("v1/events", listOf("since" to "$seq")) ?: return StreamEnd.Failed
        req.headers["Accept"] = "text/event-stream"
        req.timeoutSec = 60 // 15 秒一个心跳，60 秒没字节就算断了
        return try {
            // 每个 data 行就是一条完整的消息
            val hit = Http.lines(req).firstOrNull { line ->
                line.startsWith("data:") && handle(line.substring(5).trim()) == Handled.Resync
            }
            if (hit != null) StreamEnd.Resync else StreamEnd.Closed
        } catch (e: IOException) {
            StreamEnd.Failed
        }
    }

    private suspend fun poll(): Boolean {
        val seq = state?.seq ?: return false
        val req = request("v1/events/poll", listOf("since" to "$seq", "wait" to "25")) ?: return false
        req.timeoutSec = 40
        val resp = try {
            Http.send(req)
        } catch (e: IOException) {
            return false
        }
        if (resp.code != 200) return false
        val r = SessionLogic.parsePoll(resp.body)
        if (r.resync) return fetchAll()
        for (e in r.events) {
            if (handle(e) == Handled.Resync) return fetchAll()
        }
        return true
    }

    private enum class Handled { Ok, Resync, Ignored }

    private fun handle(json: String): Handled = when (val p = SessionLogic.parse(json)) {
        is SessionLogic.Parsed.Event -> {
            apply(p.event)
            Handled.Ok
        }
        SessionLogic.Parsed.Resync -> Handled.Resync
        SessionLogic.Parsed.Ignored -> Handled.Ignored
    }

    private fun apply(ev: SessionEvent) {
        val s = state ?: return
        state = SessionLogic.apply(s, ev) ?: return
        recent = SessionLogic.pushRecent(recent, ev)
        // 太旧的事件（电脑休眠后补读的）只记录不提醒
        if (SessionLogic.shouldNotify(ev, Instant.now(), clockSkew)) onEvent?.invoke(ev)
    }

    // ---- 演示剧本：把所有状态演一遍（设计文档第 11 节）

    /**
     * 剧本走一遍约 150 秒：开工 → 思考 → 跑命令 → 等批准 → 继续 → 完成 → 刚忙完 → 第二个会话并发 → 子任务
     * → 问你问题 → 继续 → 被中断 → 可能卡住 → 恢复 → 出错 → 待机 → 打瞌睡 → 惊醒 → 短任务完成。
     * 打瞌睡要离上次碰屏幕 2 分钟以上才显出来（碰一下会醒 2 分钟），所以放在剧本后段
     */
    private suspend fun runDemo() {
        val a = SessionDemo.A
        val b = SessionDemo.B
        var seq = 0
        val t0 = Instant.now()
        var sa = SessionDemo.mk(a, "idle")
        var sb = SessionDemo.mk(b, "idle")
        recent = emptyList()
        state = SessionsState(
            version = 1, now = SessionDemo.ago(0.0), seq = 0, contentLevel = "detail", sessions = listOf(sa, sb),
            today = SessionsToday(turnsDone = 11, turnsAborted = 2, workSec = 2.6 * 3600, longestTurnSec = 1420.0),
        )
        fun emit(type: String, s: AISession, quiet: Boolean = false) {
            seq += 1
            apply(SessionEvent(seq = seq, at = SessionDemo.ago(0.0), key = s.key, type = type, replayed = null,
                quiet = if (quiet) true else null, session = s))
        }
        fun ended(outcome: String, dur: Double, tokens: Double, reason: String? = null, ago: Double = 0.0) =
            SessionDemo.ended(outcome, dur, tokens, reason, ago)
        // (秒, 动作)
        val script: List<Pair<Double, () -> Unit>> = listOf(
            // 开工 → 思考 → 跑命令 → 等批准 → 继续写回复 → 完成 → 刚忙完
            3.0 to { sa = SessionDemo.mk(a, "working", phase = "thinking", since = 0.0, tokens = 2e3); emit("started", sa) },
            8.0 to { sa = SessionDemo.mk(a, "working", phase = "tool", action = "shell" to "Bash", since = 95.0, tokens = 4.1e4); emit("progress", sa) },
            13.0 to { sa = SessionDemo.mk(a, "needsAction", need = "permission", action = "shell" to "Bash", since = 100.0, tokens = 5.2e4); emit("needsAction", sa) },
            21.0 to { sa = SessionDemo.mk(a, "working", phase = "writing", since = 108.0, tokens = 8.8e4); emit("resolved", sa) },
            26.0 to { sa = SessionDemo.mk(a, "idle", last = ended("done", 754.0, 3.1e5)); emit("done", sa) },
            // 第二个会话并发：两颗卫星，状态条可以左右滑
            36.0 to { sb = SessionDemo.mk(b, "working", phase = "tool", action = "edit" to "apply_patch", since = 0.0, tokens = 1e4); emit("started", sb) },
            40.0 to { sa = SessionDemo.mk(a, "working", phase = "thinking", since = 0.0, tokens = 3e3); emit("started", sa) },
            46.0 to { sa = SessionDemo.mk(a, "working", phase = "subagent", since = 6.0, tokens = 6e4); emit("progress", sa) },
            // 等你选择 → 继续 → 被中断
            51.0 to { sb = SessionDemo.mk(b, "needsAction", need = "choice", since = 15.0, tokens = 3e4); emit("needsAction", sb) },
            58.0 to { sb = SessionDemo.mk(b, "working", phase = "thinking", since = 22.0, tokens = 4.2e4); emit("resolved", sb) },
            63.0 to { sb = SessionDemo.mk(b, "idle", last = ended("aborted", 190.0, 7e4, reason = "interrupted")); emit("aborted", sb) },
            // 可能卡住 → 恢复 → 出错
            68.0 to { sa = SessionDemo.mk(a, "stalled", since = 600.0, tokens = 1.2e5); emit("stalled", sa) },
            76.0 to { sa = SessionDemo.mk(a, "working", phase = "tool", action = "read" to "Read", since = 608.0, tokens = 1.3e5); emit("resumed", sa) },
            82.0 to { sa = SessionDemo.mk(a, "failed", since = 614.0, tokens = 1.4e5, last = ended("failed", 614.0, 1.4e5, reason = demoText("额度用完", "Quota used up"))); emit("failed", sa) },
            // 待机：没有活跃会话，状态条显示今日战绩
            92.0 to { sa = SessionDemo.mk(a, "idle", last = ended("failed", 614.0, 1.4e5, reason = demoText("额度用完", "Quota used up"))); emit("progress", sa) },
            // 打瞌睡：假装最后一次活动在 45 分钟前
            104.0 to {
                sa = SessionDemo.mk(a, "idle", last = ended("done", 754.0, 3.1e5, ago = 2700.0))
                sb = SessionDemo.mk(b, "idle", last = ended("aborted", 190.0, 7e4, reason = "interrupted", ago = 2900.0))
                emit("progress", sb); emit("progress", sa)
            },
            // 惊醒 → 一个短任务完成（不震，只动一下）
            140.0 to { sa = SessionDemo.mk(a, "working", phase = "thinking", since = 0.0, tokens = 2e3); emit("started", sa) },
            146.0 to { sa = SessionDemo.mk(a, "idle", last = ended("done", 6.0, 9e3)); emit("done", sa, quiet = true) },
            155.0 to {},
        )
        for ((at, step) in script) {
            val wait = at - SessionLogic.seconds(t0, Instant.now())
            if (wait > 0) delay((wait * 1000).toLong())
            if (!isDemo || (client.lightMode && !forceDemo)) return
            step()
        }
    }
}
