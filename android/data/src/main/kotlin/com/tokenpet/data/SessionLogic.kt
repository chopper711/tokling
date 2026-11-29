package com.tokenpet.data

import com.tokenpet.core.AISession
import com.tokenpet.core.SessionEvent
import com.tokenpet.core.SessionsState
import com.tokenpet.core.TokenPetJson
import com.tokenpet.core.parseIsoDate
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import java.time.Duration
import java.time.Instant
import kotlin.math.max

/** 会话事件流里不碰网络的纯逻辑：解析、合并、去重、时钟差 */
internal object SessionLogic {
    sealed interface Parsed {
        data class Event(val event: SessionEvent) : Parsed
        /** 序号对不上了，要重新拉全量 */
        data object Resync : Parsed
        /** 心跳、bye、看不懂的 */
        data object Ignored : Parsed
    }

    fun parse(json: String): Parsed {
        runCatching { TokenPetJson.decodeFromString<SessionEvent>(json) }.getOrNull()?.let { return Parsed.Event(it) }
        val obj = runCatching { TokenPetJson.parseToJsonElement(json) as? JsonObject }.getOrNull()
        return if (obj?.str("type") == "resync") Parsed.Resync else Parsed.Ignored
    }

    /** 长轮询的回复：{seq, events:[…]}、{type:"resync"}，也认直接一个数组 */
    class PollResult(val resync: Boolean, val events: List<String>)

    fun parsePoll(body: String): PollResult {
        val el = runCatching { TokenPetJson.parseToJsonElement(body) }.getOrNull()
        val list = (el as? JsonArray) ?: ((el as? JsonObject)?.get("events") as? JsonArray) ?: JsonArray(emptyList())
        val resync = (el as? JsonObject)?.str("type") == "resync"
        return PollResult(resync, list.map { it.toString() })
    }

    /** 界面上要显示的会话：去掉已经没了的，最要紧的排前面，同样要紧的看谁最近有动静 */
    fun visible(state: SessionsState?): List<AISession> =
        (state?.sessions ?: emptyList()).filter { it.state != "gone" }
            .sortedWith(compareBy<AISession> { it.rank }.thenByDescending { it.updated ?: Instant.MIN })

    /** 把一条事件并进状态。序号不比现有的新（重复收到的）返回 null；序号 0 的总是收 */
    fun apply(state: SessionsState, ev: SessionEvent): SessionsState? {
        if (ev.seq <= state.seq && ev.seq != 0) return null
        var sess = ev.session
        val sessions = state.sessions.toMutableList()
        val i = sessions.indexOfFirst { it.key == ev.key }
        if (i >= 0) {
            val old = sessions[i]
            // 同一个状态里“知道了”要保持住
            if (old.state == sess.state && old.need == sess.need) sess = sess.copy(acked = sess.acked ?: old.acked)
            if (ev.type == "ended" || sess.state == "gone") sessions.removeAt(i) else sessions[i] = sess
        } else if (sess.state != "gone") {
            sessions.add(sess)
        }
        // 今日统计在本地跟着累加，下次全量时以电脑为准
        var today = state.today
        if (ev.replayed != true) {
            if (ev.type == "done") today = today.copy(turnsDone = today.turnsDone + 1)
            if (ev.type == "aborted") today = today.copy(turnsAborted = today.turnsAborted + 1)
            val d = sess.last?.durationSec
            if (ev.type in setOf("done", "aborted", "failed") && d != null) {
                today = today.copy(workSec = today.workSec + d, longestTurnSec = max(today.longestTurnSec, d))
            }
        }
        return state.copy(seq = max(state.seq, ev.seq), sessions = sessions, today = today)
    }

    /** 最近十条事件，新的在前；进度事件不记 */
    fun pushRecent(recent: List<SessionEvent>, ev: SessionEvent): List<SessionEvent> =
        if (ev.type == "progress") recent else (listOf(ev) + recent).take(10)

    /** 手机时间 - 电脑时间（秒） */
    fun clockSkew(serverNow: String, phoneNow: Instant): Double? =
        parseIsoDate(serverNow)?.let { seconds(it, phoneNow) }

    /** 电脑时间换成手机时间 */
    fun local(d: Instant?, clockSkew: Double): Instant? = d?.plusMillis(Math.round(clockSkew * 1000))

    /** 要不要提醒：补发的不提醒，太旧的（电脑休眠后补读的，10 分钟以上）只记录不提醒 */
    fun shouldNotify(ev: SessionEvent, now: Instant, clockSkew: Double): Boolean {
        val at = local(parseIsoDate(ev.at), clockSkew) ?: now
        return ev.replayed != true && seconds(at, now) < 600
    }

    fun seconds(from: Instant, to: Instant): Double = Duration.between(from, to).toMillis() / 1000.0

    /** v1/sessions/<key>：key 里有冒号、斜杠，整个做百分号编码 */
    fun sessionURL(sessionsURL: String, key: String, suffix: String = ""): String =
        sessionsURL + "/" + Http.encode(key) + suffix
}
