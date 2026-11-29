package com.tokenpet.data

import com.tokenpet.core.localized
import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import java.net.Inet4Address
import java.net.InetAddress
import kotlin.coroutines.resume

/** 局域网里找到的一台装了小助手的电脑 */
data class FoundHost(
    /** 小助手的 hostId（TXT 里带），没有就用服务名 */
    val id: String,
    val name: String,
    /** Bonjour 服务名，重新解析地址时用 */
    val serviceName: String,
    /** 解析出来的 http://IP:端口；还没解析完是 null */
    val url: String? = null,
) {
    companion object {
        fun from(serviceName: String, txt: Map<String, String>, url: String?): FoundHost = FoundHost(
            id = txt["id"]?.takeIf { it.isNotEmpty() } ?: serviceName,
            name = txt["name"]?.takeIf { it.isNotEmpty() } ?: serviceName.removePrefix("Tokling ").removePrefix("TokenPet "), // 老版本小助手的服务名前缀是 TokenPet
            serviceName = serviceName,
            url = url,
        )
    }
}

/** 拼成 http://IP:端口。IPv6 去掉网卡后缀、加方括号 */
internal fun hostURL(address: String, port: Int): String {
    var h = address.substringBefore('%')
    if (h.contains(':')) h = "[$h]"
    return "http://$h:$port"
}

/**
 * 用 NsdManager 找 `_tokenpet._tcp`。所有状态只在主线程上动；系统回调先转到主线程。
 * 老系统上同时只能解析一个服务，所以解析排队做。
 */
internal class Discovery(
    context: Context,
    private val onChange: (List<FoundHost>) -> Unit,
    private val onError: (String) -> Unit,
) {
    private val app = context.applicationContext
    private val nsd = app.getSystemService(Context.NSD_SERVICE) as? NsdManager
    private val main = Handler(Looper.getMainLooper())
    private var lock: WifiManager.MulticastLock? = null
    private var listener: NsdManager.DiscoveryListener? = null

    private val hosts = LinkedHashMap<String, FoundHost>() // 服务名 → 电脑
    private val infos = HashMap<String, NsdServiceInfo>()
    private val queue = ArrayDeque<Pair<NsdServiceInfo, (NsdServiceInfo?) -> Unit>>()
    private var resolving = false
    private var ticket = 0

    val active: Boolean get() = listener != null

    fun start() {
        if (listener != null) return
        val nsd = nsd ?: run {
            onError(localized(R.string.discovery_this_phone_doesn_t_support_local_network))
            return
        }
        // 有些机型不拿组播锁收不到 mDNS 回包
        runCatching {
            val wifi = app.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            lock = wifi?.createMulticastLock("tokenpet.discovery")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        }
        val l = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(serviceType: String) {}
            override fun onDiscoveryStopped(serviceType: String) {}
            override fun onStopDiscoveryFailed(serviceType: String, errorCode: Int) {}
            override fun onStartDiscoveryFailed(serviceType: String, errorCode: Int) {
                main.post {
                    if (listener !== this) return@post
                    listener = null
                    releaseLock()
                    onError(localized(R.string.discovery_local_network_discovery_failed_error, errorCode))
                }
            }

            override fun onServiceFound(info: NsdServiceInfo) {
                main.post {
                    if (listener !== this) return@post
                    val name = info.serviceName ?: return@post
                    infos[name] = info
                    if (name !in hosts) {
                        hosts[name] = FoundHost.from(name, emptyMap(), null)
                        publish()
                    }
                    enqueue(info) { r ->
                        if (listener === this && r != null && name in hosts) {
                            hosts[name] = FoundHost.from(name, txt(r), urlOf(r))
                            publish()
                        }
                    }
                }
            }

            override fun onServiceLost(info: NsdServiceInfo) {
                main.post {
                    if (listener !== this) return@post
                    val name = info.serviceName ?: return@post
                    infos.remove(name)
                    if (hosts.remove(name) != null) publish()
                }
            }
        }
        listener = l
        try {
            nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, l)
        } catch (e: Exception) {
            listener = null
            releaseLock()
            onError(localized(R.string.discovery_local_network_discovery_failed, e.message ?: e.javaClass.simpleName))
        }
    }

    fun stop() {
        val l = listener ?: return
        listener = null
        runCatching { nsd?.stopServiceDiscovery(l) }
        releaseLock()
        hosts.clear()
        infos.clear()
        publish()
    }

    /** 重新解析一台电脑的地址（DHCP 换了 IP 时用）。8 秒没结果算失败 */
    suspend fun resolve(serviceName: String): String? = withTimeoutOrNull(8000) {
        suspendCancellableCoroutine { cont ->
            val info = infos[serviceName] ?: NsdServiceInfo().apply {
                this.serviceName = serviceName
                serviceType = TYPE
            }
            enqueue(info) { r -> if (cont.isActive) cont.resume(r?.let(::urlOf)) }
        }
    }

    private fun publish() = onChange(hosts.values.toList())

    private fun releaseLock() {
        runCatching { lock?.takeIf { it.isHeld }?.release() }
        lock = null
    }

    private fun enqueue(info: NsdServiceInfo, done: (NsdServiceInfo?) -> Unit) {
        queue.addLast(info to done)
        next()
    }

    @Suppress("DEPRECATION")
    private fun next() {
        if (resolving) return
        val (info, done) = queue.removeFirstOrNull() ?: return
        val nsd = nsd ?: run {
            done(null)
            return
        }
        resolving = true
        val mine = ++ticket
        fun finish(r: NsdServiceInfo?) {
            if (ticket != mine || !resolving) return
            resolving = false
            done(r)
            next()
        }
        try {
            nsd.resolveService(info, object : NsdManager.ResolveListener {
                override fun onResolveFailed(serviceInfo: NsdServiceInfo, errorCode: Int) { main.post { finish(null) } }
                override fun onServiceResolved(serviceInfo: NsdServiceInfo) { main.post { finish(serviceInfo) } }
            })
        } catch (e: Exception) {
            finish(null)
            return
        }
        // 系统一直不回话也不能把队伍堵死
        main.postDelayed({ finish(null) }, 10_000)
    }

    private fun txt(info: NsdServiceInfo): Map<String, String> =
        runCatching { info.attributes.mapValues { it.value?.toString(Charsets.UTF_8) ?: "" } }.getOrDefault(emptyMap())

    /** 只要 IPv4 优先，免得拿到带网卡后缀的 IPv6 地址 */
    @Suppress("DEPRECATION")
    private fun urlOf(info: NsdServiceInfo): String? {
        val addrs: List<InetAddress> =
            if (Build.VERSION.SDK_INT >= 34) info.hostAddresses else listOfNotNull(info.host)
        val a = addrs.firstOrNull { it is Inet4Address } ?: addrs.firstOrNull() ?: return null
        val host = a.hostAddress ?: return null
        if (info.port <= 0) return null
        return hostURL(host, info.port)
    }

    companion object {
        const val TYPE = "_tokenpet._tcp."
    }
}
