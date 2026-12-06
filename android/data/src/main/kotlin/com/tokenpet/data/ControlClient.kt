package com.tokenpet.data

import com.tokenpet.core.localized
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tokenpet.core.TokenPetJson
import com.tokenpet.data.ControlEnrollment.Result
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.serialization.json.*
import java.io.IOException

class ControlException(val code: String, message: String) : IOException(message)

/** 页面在主线程调用；配对切换和密钥更新后，旧的网络回复不可再改变界面。 */
class ControlClient(private val helper: HelperClient, private val forceDemo: Boolean = false) {
    val hostId get() = helper.paired?.id
    val helperState get() = helper.state
    val isDemo get() = forceDemo || (helper.isDemo && !helper.lightMode)
    val capabilities: Set<String> get() = if (isDemo) demoCapabilities else helper.paired?.capabilities.orEmpty()
    val controlReady get() = isDemo || (helper.capabilitiesLive && "control" in capabilities)
    val waitingForHelper get() = !isDemo && !helper.capabilitiesLive && "control" in capabilities
    var state by mutableStateOf(if (isDemo) "granted" else "unsupported")
        private set
    var scope by mutableStateOf<String?>(if (isDemo) "full" else null)
        private set
    var tools by mutableStateOf(if (isDemo) demoTools else empty)
        private set
    var code by mutableStateOf<String?>(null)
        private set
    var lastError by mutableStateOf<String?>(null)
        private set
    var resumeScope by mutableStateOf<String?>(null)
        private set
    var cooldownUntil by mutableStateOf(0L)
        private set
    var clockSkewMillis = 0L
        private set
    private var host = helper.paired?.id
    private var statusSequence = 0L
    private var generation = 0L
    private var enrolling: Job? = null
    private var previousState = "notGranted"

    private fun requireHost() = helper.paired?.id?.takeIf { it == host } ?: throw IOException(localized(R.string.control_client_not_connected_to_a_computer_yet))
    private fun checkCurrent(id: String, gen: Long) {
        if (id != helper.paired?.id || gen != generation) throw CancellationException(localized(R.string.control_client_connection_changed))
    }

    private fun makeRequest(path: String, method: String, query: List<Pair<String, String>> = emptyList()): HttpRequest {
        if (!controlReady || isDemo) throw IOException(localized(R.string.control_client_not_connected_to_a_computer_yet))
        require(path == "/v1/control" || path.startsWith("/v1/control/"))
        return (helper.authorizedRequest(path, query) ?: throw IOException(localized(R.string.control_client_not_connected_to_a_computer_yet))).apply {
            this.method = method
            followRedirects = false
            timeoutSec = 60
            headers["Content-Type"] = "application/json"
        }
    }

    private fun response(r: HttpResponse): JsonObject {
        if (r.serverDate > 0) clockSkewMillis = System.currentTimeMillis() - r.serverDate
        if (r.code != 200) {
            val error = jsonObject(r.body)
            throw ControlException(error.str("code") ?: "http${r.code}", error.str("error") ?: localized(R.string.control_client_the_computer_returned_an_error, r.code))
        }
        return TokenPetJson.parseToJsonElement(r.body).jsonObject
    }

    suspend fun refreshStatus() {
        val sequence = ++statusSequence
        val id = helper.paired?.id
        if (id != host) {
            cancelEnroll()
            generation++
            host = id
            resumeScope = null
            scope = null
            tools = empty
            lastError = null
            cooldownUntil = 0
            state = "unsupported"
        }
        if (id == null || isDemo) {
            scope = if (isDemo) "full" else null
            tools = if (isDemo) demoTools else empty
            state = if (isDemo) "granted" else "unsupported"
            return
        }
        if (!controlReady) {
            cancelEnroll()
            state = "unsupported"
            scope = null
            tools = empty
            return
        }
        val gen = generation
        fun current() = id == hostId && gen == generation && sequence == statusSequence && controlReady
        try {
            val r = Http.send(makeRequest("/v1/control", "GET"))
            if (!current()) return
            val s = response(r)
            val enabled = s.getValue("enabled").jsonPrimitive.boolean
            val granted = s.getValue("granted").jsonPrimitive.boolean
            tools = s["tools"] as? JsonObject ?: buildJsonObject { s["claude"]?.let { put("claude", it) } }
            if (enrolling != null) return
            if (!granted && ControlKeys.load(id) != null) {
                ControlKeys.delete(id)
                generation++
            }
            scope = null
            state = when {
                !enabled -> "off"
                !granted || ControlKeys.load(id) == null -> "notGranted"
                else -> {
                    resumeScope = null
                    scope = if (s.str("scope") == "full") "full" else "approve"
                    "granted"
                }
            }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            if (!current()) return
            if (e is ControlException && e.code in listOf("unpaired", "notFound", "http404")) {
                state = "unsupported"
                scope = null
            }
            lastError = e.message
        }
    }

    suspend fun enroll(scope: String) {
        require(scope == "full" || scope == "approve")
        if (enrolling != null || isDemo || cooldownUntil > System.currentTimeMillis()) return
        if (!controlReady) return
        val id = helper.paired?.id ?: return
        val gen = generation
        val job = currentCoroutineContext()[Job] ?: return
        enrolling = job
        resumeScope = null
        previousState = state
        val button = if (this.scope == "approve") localized(R.string.control_client_upgrade_to_chat) else localized(R.string.control_client_set_up)
        lastError = null
        try {
            val priv = ControlCrypto.privateKey()
            val req = makeRequest("/v1/control/enroll", "POST").apply {
                body = buildJsonObject { put("pub", ControlCrypto.encode(ControlCrypto.publicKey(priv))); put("scope", scope) }.toString()
            }
            val initial = Http.send(req)
            checkCurrent(id, gen)
            val entry = response(initial)
            val secret = ControlCrypto.derive(priv, ControlCrypto.decode(entry.getValue("pub").jsonPrimitive.content))
            val path = "/v1/control/enroll/${Http.encode(entry.getValue("id").jsonPrimitive.content)}"
            state = "enrolling"
            code = secret.code
            val deadline = android.os.SystemClock.elapsedRealtime() + 11 * 60_000
            var failures = 0
            var result = Result.Pending
            while (result == Result.Pending && android.os.SystemClock.elapsedRealtime() < deadline) {
                delay(1000)
                checkCurrent(id, gen)
                val r = try { Http.send(makeRequest(path, "GET")) }
                catch (e: IOException) {
                    if (++failures >= 10) result = Result.Disconnected
                    continue
                }
                checkCurrent(id, gen)
                failures = 0
                result = ControlEnrollment.poll(r.code, jsonObject(r.body))
            }
            checkCurrent(id, gen)
            if (result == Result.Allowed) {
                try {
                    ControlKeys.save(id, secret.key)
                } catch (_: Exception) {
                    ControlKeys.delete(id)
                    generation++
                    this.scope = null
                    state = "notGranted"
                    lastError = localized(R.string.control_client_your_phone_couldn_t_save_the_remote)
                    return
                }
                generation++
                this.scope = scope
                state = "granted"
                cooldownUntil = 0
            } else {
                if (result != Result.Disconnected) cooldownUntil = System.currentTimeMillis() + 60_000
                lastError = ControlEnrollment.failure(result, button)
            }
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) {
            checkCurrent(id, gen)
            if (e is ControlException && e.code == "notEnabled") {
                state = "off"
                resumeScope = scope
                lastError = null
                return
            }
            if (e is ControlException && e.code == "cooldown") cooldownUntil = System.currentTimeMillis() + 60_000
            lastError = ControlEnrollment.rejected(e, button)
        } finally {
            if (enrolling === job) {
                enrolling = null
                code = null
                if (state == "enrolling") state = previousState
            }
        }
    }

    fun clearResume() { resumeScope = null }

    suspend fun retryConnection() {
        if (!isDemo && hostId != null && !controlReady) helper.retryConnection()
        refreshStatus()
    }

    fun cancelEnroll() {
        val old = enrolling ?: return
        enrolling = null
        old.cancel()
        code = null
        if (state == "enrolling") state = previousState
    }

    /** 仅由解密成功的事件流调用。允许事件只触发重新查状态，不能直接在手机上授权。 */
    fun applyControlEvent(enabled: Boolean, granted: Boolean) {
        if (isDemo || host != hostId) return
        statusSequence++
        if (!granted) {
            revoke()
            lastError = localized(R.string.control_client_remote_control_for_this_phone_was_revoked)
        }
        if (!enabled) {
            if (enrolling == null) state = "off" else previousState = "off"
            lastError = localized(R.string.control_client_your_computer_turned_off_remote_control_to)
        }
    }

    fun revoke() {
        if (isDemo) return
        clearResume()
        cancelEnroll()
        helper.paired?.id?.let(ControlKeys::delete)
        generation++
        lastError = null
        scope = null
        state = if (helper.paired == null) "unsupported" else "notGranted"
    }

    private fun encrypted(path: String, method: String, key: ByteArray, body: JsonObject, query: List<Pair<String,String>>): HttpRequest {
        val req = makeRequest(path, method, query)
        val env = ControlCrypto.seal(body.toString().toByteArray(), key, "req", method, path, System.currentTimeMillis() - clockSkewMillis)
        val encoded = TokenPetJson.encodeToString(ControlEnvelope.serializer(), env)
        if (method == "GET") req.headers["x-tp-env"] = ControlCrypto.encode(encoded.toByteArray()) else req.body = encoded
        return req
    }

    private fun decrypt(obj: JsonObject, key: ByteArray, dir: String, method: String, path: String): JsonObject {
        val env = TokenPetJson.decodeFromJsonElement(ControlEnvelope.serializer(), obj)
        val plain = ControlCrypto.open(env, key, dir, method, path)
        return TokenPetJson.parseToJsonElement(plain.toString(Charsets.UTF_8)).jsonObject
    }

    suspend fun request(method: String, path: String, body: JsonObject = empty,
                        query: List<Pair<String,String>> = emptyList(), verifying: Boolean = false): JsonObject {
        val id = requireHost()
        val gen = generation
        val key = ControlKeys.load(id) ?: throw IOException(localized(R.string.control_client_remote_control_hasn_t_been_approved_yet))
        var retried = false
        while (true) {
            val r = Http.send(encrypted(path, method, key, body, query))
            checkCurrent(id, gen)
            try {
                return decrypt(response(r), key, "res", method, path)
            } catch (e: ControlException) {
                // 这两种错误都在小助手执行业务前返回，只重新封一次，不重发已受理的操作。
                if (!retried && e.code in setOf("expired", "replay")) {
                    retried = true
                    if (e.code == "expired" && r.serverDate <= 0) {
                        val status = Http.send(makeRequest("/v1/control", "GET"))
                        checkCurrent(id, gen)
                        response(status)
                    }
                    continue
                }
                // 错误回复是明文、没签名的：回 badEnvelope 先用同一把密钥复核一次，复核也不认才删密钥（同 iOS）
                if (e.code == "badEnvelope" && !verifying && verifyKeyStillGood()) {
                    lastError = NOT_ACCEPTED
                    throw ControlException(e.code, NOT_ACCEPTED)
                }
                when (e.code) {
                    "badEnvelope", "notGranted" -> {
                        ControlKeys.delete(id)
                        scope = null
                        if (enrolling != null) previousState = "notGranted" else {
                            generation++
                            state = "notGranted"
                        }
                    }
                    "unpaired" -> {
                        revoke()
                        state = "unsupported"
                    }
                    "notEnabled" -> if (enrolling == null) state = "off"
                    "scopeTooLow" -> if (enrolling == null) scope = "approve"
                }
                lastError = e.message
                throw e
            }
        }
    }

    /** 复核成功 → 密钥没坏；复核也回 badEnvelope / notGranted → 坏了（request 里已删）；连不上之类说明不了问题 → 当没坏 */
    private suspend fun verifyKeyStillGood(): Boolean = try {
        request("GET", "/v1/control/approvals", verifying = true)
        true
    } catch (e: ControlException) {
        e.code != "badEnvelope" && e.code != "notGranted"
    } catch (e: kotlinx.coroutines.CancellationException) {
        throw e
    } catch (_: Exception) {
        true
    }

    fun events(since: Long?): Flow<JsonObject> = flow {
        val id = requireHost()
        val gen = generation
        val key = ControlKeys.load(id) ?: throw IOException(localized(R.string.control_client_remote_control_hasn_t_been_approved_yet))
        val path = "/v1/control/events"
        val query = since?.let { listOf("since" to it.toString()) }.orEmpty()
        val req = encrypted(path, "GET", key, empty, query)
        req.headers["Accept"] = "text/event-stream"
        var bad = 0
        Http.lines(req).collect { line ->
            checkCurrent(id, gen)
            if (line.startsWith("data:")) {
                // 单条解不开或格式不对就跳过，连着坏 3 条才断开重连（同 iOS）
                val event = try {
                    decrypt(TokenPetJson.parseToJsonElement(line.substringAfter(':').trim()).jsonObject, key, "evt", "GET", path)
                } catch (e: Exception) {
                    if (++bad >= 3) throw e
                    null
                }
                if (event != null) { bad = 0; emit(event) }
            }
        }
    }

    companion object {
        private val demoCapabilities = setOf("control", "chatStream", "chatPicker", "chatAdopt", "chatHistory", "adoptChoice", "bypassMode")
        private val empty = JsonObject(emptyMap())
        val NOT_ACCEPTED get() = localized(R.string.control_client_your_computer_didn_t_accept_it_this)
        private val demoTools = buildJsonObject {
            for (tool in listOf("claude", "codex", "antigravity")) putJsonObject(tool) { put("installed", true) }
        }
    }
}
