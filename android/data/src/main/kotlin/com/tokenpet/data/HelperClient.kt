package com.tokenpet.data

import com.tokenpet.core.localized
import android.content.Context
import android.os.Build
import android.provider.Settings
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tokenpet.core.DemoData
import com.tokenpet.core.Insights
import com.tokenpet.core.Prefs
import com.tokenpet.core.Privacy
import com.tokenpet.core.ProviderPrefs
import com.tokenpet.core.QuotaHistory
import com.tokenpet.core.QuotaWindow
import com.tokenpet.core.ServiceStatusReport
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import com.tokenpet.core.isoString
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.io.IOException
import java.time.Instant

/** 已配对的电脑，存在偏好里；令牌存 TokenStore */
@Serializable
data class PairedHost(
    val id: String,
    val name: String,
    /** 上次连通的地址，局域网搜索找不到时先试它 */
    val lastURL: String? = null,
    /** 上次连接时电脑声明的能力，离线时供入口展示。 */
    val capabilities: Set<String> = emptySet(),
)

sealed class ConnectionState {
    /** 没配对，演示数据 */
    data object Demo : ConnectionState()
    /** 已配对，正在找电脑 */
    data object Searching : ConnectionState()
    data object Connected : ConnectionState()
    data class Offline(val message: String) : ConnectionState()
}

/**
 * 连电脑上的小助手：找电脑、配对、每 60 秒拉一次快照。
 * 公开的状态都是 Compose 状态，只在主线程上改；挂起函数从哪个线程调都行，内部会切回主线程。
 */
class HelperClient(context: Context) {
    private val app: Context = context.applicationContext

    init {
        // 下面的初始值就要用到偏好（服务显示和顺序），所以放最前面
        Prefs.init(app)
        TokenStore.init(app)
    }

    private val main = Dispatchers.Main.immediate
    private val scope = CoroutineScope(SupervisorJob() + main)

    private var rawState by mutableStateOf(DemoData.snapshot())

    /** 电脑发来的原始数据（全部服务） */
    var raw: Snapshot
        get() = rawState
        private set(v) {
            rawState = v
            snapshot = ProviderPrefs.apply(v)
        }

    /** 按“服务显示和顺序”过滤排好的数据，界面都用这个 */
    var snapshot: Snapshot by mutableStateOf(ProviderPrefs.apply(rawState))
        private set

    /** 改了服务开关或顺序后重新套一遍 */
    fun reapplyProviderPrefs() {
        snapshot = ProviderPrefs.apply(raw)
    }

    var state: ConnectionState by mutableStateOf(ConnectionState.Demo)
        private set
    var found: List<FoundHost> by mutableStateOf(emptyList())
        private set
    var paired: PairedHost? by mutableStateOf(null)
        private set

    /** 没连电脑、但在手机上填了 API Key：只显示真实的余额，不放演示数据 */
    var lightMode: Boolean by mutableStateOf(false)
        private set
    var refreshing: Boolean by mutableStateOf(false)
        private set
    var lastError: String? by mutableStateOf(null)

    /** 手动刷新后的一句话结果：拉到新的就说已更新，没拉到就说先显示旧的 */
    var refreshNote: String? by mutableStateOf(null)

    private var discovery: Discovery? = null
    private var baseURL: String? = null
    private var pollJob: Job? = null
    private var helloJob: Job? = null
    private var verifiedURL by mutableStateOf<String?>(null)

    internal val capabilitiesLive: Boolean
        get() = state == ConnectionState.Connected && verifiedURL != null && verifiedURL == baseURL

    /** 首次连接或地址变化时询问能力。只有本次确实读到 hello 才能发遥控请求。 */
    private fun fetchCapabilities(id: String, base: String) {
        helloJob?.cancel()
        verifiedURL = null
        helloJob = scope.launch {
            repeat(4) { attempt ->
                if (attempt > 0) delay(3000)
                val result = try {
                    Http.send(HttpRequest(HelperLogic.endpoint(base, "v1/hello"), timeoutSec = 10).apply { followRedirects = false })
                } catch (_: IOException) { return@repeat }
                val p = paired ?: return@launch
                if (p.id != id || baseURL != base || state != ConnectionState.Connected) return@launch
                val hello = jsonObject(result.body)
                val caps = ControlEnrollment.capabilities(result.code, hello, id) ?: return@launch
                if (caps != p.capabilities) savePaired(p.copy(capabilities = caps))
                verifiedURL = base
                return@launch
            }
        }
    }

    init {
        val p = Prefs.string(PAIRED_KEY)?.let { runCatching { TokenPetJson.decodeFromString<PairedHost>(it) }.getOrNull() }
        if (p != null && TokenStore.get(p.id) != null) {
            paired = p
            state = ConnectionState.Searching
            baseURL = p.lastURL
        }
    }

    val isDemo: Boolean get() = paired == null

    /** 没连电脑时取数：填了 Key 就直连官方余额接口，否则放演示数据 */
    suspend fun loadUnpaired(): Unit = withContext(main) {
        if (DirectBalance.hasAnyKey) {
            val s = DirectBalance.snapshot()
            if (paired != null) return@withContext
            lightMode = true
            raw = s
        } else {
            lightMode = false
            raw = DemoData.snapshot()
        }
    }

    /** 带令牌的请求，给会话事件流用；还没找到电脑时返回 null */
    internal fun authorizedRequest(path: String, query: List<Pair<String, String>> = emptyList()): HttpRequest? {
        val p = paired ?: return null
        val token = TokenStore.get(p.id) ?: return null
        val base = baseURL ?: return null
        return HttpRequest(HelperLogic.endpoint(base, path, query)).apply { headers["Authorization"] = "Bearer $token" }
    }

    // ---- 发现

    fun startBrowsing() {
        val d = discovery ?: Discovery(
            app,
            onChange = { foundChanged(it) },
            onError = { lastError = it },
        ).also { discovery = it }
        if (!d.active) d.start()
    }

    private fun foundChanged(hosts: List<FoundHost>) {
        found = hosts
        val p = paired ?: return
        val h = hosts.firstOrNull { it.id == p.id } ?: return
        if (state != ConnectionState.Connected) scope.launch { connect(h) }
    }

    /** 把找到的电脑解析成 http://IP:端口：先让系统重新解析一次，不行就用发现时解析到的 */
    private suspend fun resolve(host: FoundHost): String? = discovery?.resolve(host.serviceName) ?: host.url

    private suspend fun connect(host: FoundHost) {
        val url = resolve(host) ?: return
        if (paired?.id != host.id) return
        baseURL = url
        fetchSnapshot(refresh = false)
    }

    // ---- 配对

    /** 用配对码配对。返回 null 表示成功，否则是给用户看的原因 */
    suspend fun pair(host: FoundHost, code: String): String? = withContext(main) {
        val url = resolve(host) ?: return@withContext localized(R.string.helper_client_couldn_t_connect_to_this_computer)
        pair(url, code, host.name)
    }

    /** 手动输入地址配对（局域网搜索被路由器挡住时用） */
    suspend fun pair(address: String, code: String): String? = withContext(main) {
        val url = manualURL(address) ?: return@withContext localized(R.string.helper_client_enter_a_valid_address)
        pair(url, code, HelperLogic.host(url) ?: localized(R.string.helper_client_computer))
    }

    private suspend fun pair(url: String, code: String, fallbackName: String): String? {
        val req = HttpRequest(HelperLogic.endpoint(url, "v1/pair"), "POST").apply {
            headers["Content-Type"] = "application/json"
            body = buildJsonObject {
                put("code", code)
                put("deviceName", deviceName)
                put("installId", installId)
            }.toString()
        }
        return try {
            val resp = Http.send(req)
            val j = jsonObject(resp.body)
            val token = j.str("token")
            if (resp.code != 200 || token == null) return j.str("error") ?: localized(R.string.helper_client_pairing_failed)
            finishPair(url, token, j["host"].asObject(), fallbackName)
            null
        } catch (e: IOException) {
            localized(R.string.helper_client_couldn_t_connect, e.message ?: localized(R.string.helper_client_network_unavailable))
        }
    }

    // ---- 点一下确认

    /** 点一下电脑：电脑上弹“允许 / 拒绝”，点允许就连上。返回 null 表示成功，否则是给用户看的原因 */
    suspend fun requestPair(host: FoundHost): String? = withContext(main) {
        val url = resolve(host) ?: return@withContext localized(R.string.helper_client_couldn_t_connect_to_this_computer)
        requestPair(url, host.name)
    }

    suspend fun requestPair(address: String): String? = withContext(main) {
        val url = manualURL(address) ?: return@withContext localized(R.string.helper_client_enter_a_valid_address)
        requestPair(url, HelperLogic.host(url) ?: localized(R.string.helper_client_computer))
    }

    private suspend fun requestPair(url: String, fallbackName: String): String? {
        val req = HttpRequest(HelperLogic.endpoint(url, "v1/pair/request"), "POST").apply {
            headers["Content-Type"] = "application/json"
            body = buildJsonObject {
                put("deviceName", deviceName)
                put("installId", installId)
            }.toString()
        }
        val id: String
        try {
            val resp = Http.send(req)
            val j = jsonObject(resp.body)
            if (resp.code == 404) return localized(R.string.helper_client_this_computer_s_helper_is_out_of)
            val rid = j.str("id")
            if (resp.code != 200 || rid == null) return j.str("error") ?: localized(R.string.helper_client_the_computer_didn_t_respond)
            id = rid
        } catch (e: IOException) {
            return localized(R.string.helper_client_couldn_t_connect, e.message ?: localized(R.string.helper_client_network_unavailable))
        }
        // 每秒问一次电脑：点了没有。电脑那边的框 60 秒后自己消失
        val statusURL = HelperLogic.endpoint(url, "v1/pair/request/$id")
        repeat(70) {
            delay(1000)
            val j = try {
                jsonObject(Http.send(HttpRequest(statusURL)).body)
            } catch (e: IOException) {
                return@repeat
            }
            when (j.str("status") ?: return@repeat) {
                "pending" -> return@repeat
                "allow" -> {
                    val token = j.str("token") ?: return localized(R.string.helper_client_pairing_failed)
                    finishPair(url, token, j["host"].asObject(), fallbackName)
                    return null
                }
                "deny" -> return localized(R.string.helper_client_pairing_was_denied_on_your_computer)
                "timeout" -> return localized(R.string.helper_client_pairing_timed_out_waiting_for_approval_on)
                else -> return localized(R.string.helper_client_this_request_expired_tap_the_computer_again)
            }
        }
        return localized(R.string.helper_client_the_request_took_too_long_tap_the)
    }

    private suspend fun finishPair(url: String, token: String, host: JsonObject?, fallbackName: String) {
        val p = PairedHost(id = host?.str("id") ?: fallbackName, name = host?.str("name") ?: fallbackName, lastURL = url)
        helloJob?.cancel()
        verifiedURL = null
        TokenStore.set(token, p.id)
        savePaired(p)
        baseURL = url
        state = ConnectionState.Searching
        // 取电脑上缓存好的那份，立刻有数据；完整刷新要几十秒，交给后面的轮询
        fetchSnapshot(refresh = false)
        startPolling()
    }

    fun unpair() {
        helloJob?.cancel()
        verifiedURL = null
        paired?.let {
            TokenStore.delete(it.id)
            ControlKeys.delete(it.id)
        }
        Prefs.remove(PAIRED_KEY)
        paired = null
        baseURL = null
        state = ConnectionState.Demo
        raw = DemoData.snapshot()
        scope.launch { loadUnpaired() }
    }

    private fun savePaired(p: PairedHost) {
        paired = p
        lightMode = false
        Prefs.set(PAIRED_KEY, TokenPetJson.encodeToString(PairedHost.serializer(), p))
    }

    /** 这台手机上 TokenPet 的固定编号：重复配对同一台电脑时，电脑靠它认出是同一台手机，替换旧记录而不是再加一条 */
    private val installId: String
        get() = Prefs.string("pair.installId")?.takeIf { it.isNotBlank() }
            ?: java.util.UUID.randomUUID().toString().also { Prefs.set("pair.installId", it) }

    /** 手机的名字，配对时电脑上显示它 */
    private val deviceName: String
        get() = runCatching { Settings.Global.getString(app.contentResolver, "device_name") }.getOrNull()
            ?.takeIf { it.isNotBlank() }
            ?: Build.MODEL ?: "Android"

    // ---- 取数据

    /** 开始找电脑，并且每 60 秒拉一次数据 */
    fun startPolling() {
        startBrowsing()
        pollJob?.cancel()
        pollJob = scope.launch {
            while (isActive) {
                if (paired == null) {
                    // 演示模式也让数字慢慢动一动；轻量模式按 Key 直连拉余额
                    loadUnpaired()
                } else {
                    fetchSnapshot(refresh = false)
                }
                delay(60_000)
            }
        }
    }

    fun start() = startPolling()

    /** 停掉轮询和局域网搜索（应用退到后台时调）；再调 start() 接着来 */
    fun stop() {
        pollJob?.cancel()
        pollJob = null
        discovery?.stop()
        helloJob?.cancel()
        verifiedURL = null
    }

    /** 让电脑立刻刷新一次再取回来 */
    suspend fun refreshNow(): Unit = withContext(main) {
        if (paired == null) {
            refreshing = true
            try {
                delay(300)
                loadUnpaired()
            } finally {
                refreshing = false
            }
            return@withContext
        }
        val before = snapshot
        val ok = fetchSnapshot(refresh = true)
        refreshNote = describeRefresh(ok, before, snapshot)
    }

    /** 不想自己起协程时用：后台跑一次 refreshNow() */
    fun refresh() {
        scope.launch { refreshNow() }
    }

    private suspend fun postSettings(body: JsonObject): HttpResponse? {
        val req = authorizedRequest("v1/settings") ?: return null
        req.method = "POST"
        req.headers["Content-Type"] = "application/json"
        req.body = body.toString()
        return Http.send(req)
    }

    /** 改设置的共同流程：返回 null 表示改好了。fallback 按状态码给一句兜底的话 */
    private suspend fun changeSetting(body: JsonObject, fallback: (Int) -> String): String? {
        if (authorizedRequest("v1/settings") == null) return localized(R.string.control_client_not_connected_to_a_computer_yet)
        val resp = try {
            postSettings(body) ?: return localized(R.string.control_client_not_connected_to_a_computer_yet)
        } catch (e: IOException) {
            return localized(R.string.helper_client_can_t_reach_your_computer)
        }
        if (resp.code != 200) return jsonObject(resp.body).str("error") ?: fallback(resp.code)
        return null
    }

    /** 改电脑多久自动拉一次额度 */
    suspend fun setRefreshMinutes(m: Int): String? = withContext(main) {
        changeSetting(buildJsonObject { put("refreshMinutes", m) }) { code ->
            if (code == 404) localized(R.string.helper_client_the_helper_on_your_computer_is_outdated) else localized(R.string.helper_client_couldn_t_change_it)
        }?.let { return@withContext it }
        raw = raw.copy(refreshMinutes = m)
        null
    }

    /** 让电脑把各家官方状态页查一遍（force 时不用 5 分钟缓存）。旧版小助手返回 null */
    suspend fun fetchStatus(force: Boolean): ServiceStatusReport? = withContext(main) {
        if (isDemo) {
            delay(600)
            return@withContext ServiceStatusReport(isoString(Instant.now()), DemoData.serviceStatus())
        }
        val r = get<ServiceStatusReport>("v1/status", if (force) listOf("refresh" to "1") else emptyList(), 30)
            ?: return@withContext null
        raw = raw.copy(serviceStatus = r.services)
        r
    }

    /** 花费分析：最近 days 天（1 = 今天）按项目、按时间、按模型。旧版小助手返回 null */
    suspend fun fetchInsights(days: Int): Insights? = withContext(main) {
        if (isDemo) return@withContext DemoData.insights(days)
        get<Insights>("v1/insights", listOf("days" to "$days"), 30)
    }

    /** 某个额度窗口的历史采样，画消耗曲线用 */
    suspend fun fetchQuotaHistory(provider: String, window: QuotaWindow): QuotaHistory? = withContext(main) {
        if (isDemo) return@withContext DemoData.quotaHistory(provider, window)
        get<QuotaHistory>("v1/history/quota", listOf("provider" to provider, "window" to window.id), 20)
    }

    private suspend inline fun <reified T> get(path: String, query: List<Pair<String, String>>, timeoutSec: Int): T? {
        val req = authorizedRequest(path, query) ?: return null
        req.timeoutSec = timeoutSec
        val resp = try {
            Http.send(req)
        } catch (e: IOException) {
            return null
        }
        if (resp.code != 200) return null
        return runCatching { TokenPetJson.decodeFromString<T>(resp.body) }.getOrNull()
    }

    /**
     * 开关某家服务：关掉后电脑不再取它的数（省请求、少被限流），打开马上刷一次。
     * 返回 null 表示电脑上也改好了；旧版小助手不认这个设置时返回原因，手机这边照样隐藏
     */
    suspend fun setProviderEnabled(id: String, on: Boolean): String? = withContext(main) {
        changeSetting(buildJsonObject { putJsonObject("enabled") { put(id, on) } }) { localized(R.string.helper_client_the_helper_on_your_computer_is_outdated_d93032) }
            ?.let { return@withContext it }
        refreshNow()
        null
    }

    /** 改电脑上的会话内容档位：tool / project / detail */
    suspend fun setContentLevel(level: String): String? = withContext(main) {
        changeSetting(buildJsonObject { put("contentLevel", level) }) { localized(R.string.helper_client_the_helper_on_your_computer_is_outdated) }
    }

    /** 接口拿不到档位的订阅（Antigravity）由用户选档位，电脑按档位算月费；改完马上拉一次新数据 */
    suspend fun setPlan(provider: String, plan: String?): String? = withContext(main) {
        val body = buildJsonObject { putJsonObject("plans") { put(provider, plan?.let { JsonPrimitive(it) } ?: JsonNull) } }
        changeSetting(body) { localized(R.string.helper_client_the_helper_on_your_computer_is_outdated) }?.let { return@withContext it }
        fetchSnapshot(refresh = false)
        null
    }

    internal suspend fun retryConnection() = withContext(main) {
        startBrowsing()
        fetchSnapshot(refresh = false)
    }

    private suspend fun fetchSnapshot(refresh: Boolean): Boolean {
        val p = paired ?: return false
        val token = TokenStore.get(p.id) ?: return false
        val base = baseURL ?: run {
            state = ConnectionState.Searching
            return false
        }
        val req = HttpRequest(HelperLogic.endpoint(base, if (refresh) "v1/refresh" else "v1/snapshot"), if (refresh) "POST" else "GET")
        req.headers["Authorization"] = "Bearer $token"
        if (refresh) req.timeoutSec = 60
        if (refresh) refreshing = true
        try {
            val resp = Http.send(req)
            if (paired?.id != p.id || baseURL != base) return false
            if (resp.code == 401) {
                state = ConnectionState.Offline(localized(R.string.helper_client_pairing_expired_on_your_computer_pair_again))
                return false
            }
            if (resp.code != 200) {
                state = ConnectionState.Offline(localized(R.string.helper_client_the_computer_returned, resp.code))
                return false
            }
            val s = TokenPetJson.decodeFromString<Snapshot>(resp.body)
            // 等回复的这会儿用户可能已经取消配对或换了电脑，旧数据就不要了
            if (paired?.id != p.id) return false
            val justConnected = state != ConnectionState.Connected
            raw = s
            state = ConnectionState.Connected
            lastError = null
            val current = paired ?: return false
            if (current.lastURL != base || current.name != s.host.name) savePaired(current.copy(name = s.host.name, lastURL = base))
            if (justConnected || verifiedURL != base) fetchCapabilities(p.id, base)
            return true
        } catch (e: CancellationException) {
            throw e
        } catch (e: SerializationException) {
            state = ConnectionState.Offline(localized(R.string.helper_client_the_data_format_doesn_t_match_this))
            return false
        } catch (e: IllegalArgumentException) {
            state = ConnectionState.Offline(localized(R.string.helper_client_the_data_format_doesn_t_match_this))
            return false
        } catch (e: IOException) {
            if (paired?.id != p.id) return false
            state = ConnectionState.Offline(localized(R.string.helper_client_couldn_t_connect_to, Privacy.host(p.name)))
            // 地址可能变了（DHCP），让系统重新解析；地址真变了才再试，免得电脑关着的时候原地打转
            found.firstOrNull { it.id == p.id }?.let { h ->
                scope.launch {
                    val url = resolve(h) ?: return@launch
                    if (url != baseURL && paired?.id == p.id) {
                        baseURL = url
                        fetchSnapshot(refresh = false)
                    }
                }
            }
            return false
        } finally {
            if (refresh) refreshing = false
        }
    }

    companion object {
        private const val PAIRED_KEY = "tokenpet.paired"

        /** 手动填的地址补全成 http://主机:端口（默认 47615）；格式不对返回 null */
        fun manualURL(address: String): String? = HelperLogic.manualURL(address)

        fun describeRefresh(ok: Boolean, before: Snapshot, after: Snapshot): String =
            HelperLogic.describeRefresh(ok, before, after)
    }
}
