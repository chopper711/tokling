package com.tokenpet.data

import com.tokenpet.core.AppLanguage
import com.tokenpet.core.TokenPetJson
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.channels.trySendBlocking
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.Executors
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** 一次请求。超时按秒算，连接和读取用同一个值（和 iOS 的 timeoutIntervalForRequest 对应） */
internal class HttpRequest(
    var url: String, var method: String = "GET", var timeoutSec: Int = 15, val helper: Boolean = true,
) {
    val headers = LinkedHashMap<String, String>()
    var followRedirects = true
    var body: String? = null
}

internal class HttpResponse(val code: Int, val body: String, val serverDate: Long = 0)

/** HttpURLConnection 的薄封装：协程取消时断开连接，读流不会一直挂着 */
internal object Http {
    private val pool = Executors.newCachedThreadPool { r -> Thread(r, "tokenpet-http").apply { isDaemon = true } }

    private fun open(req: HttpRequest): HttpURLConnection {
        val c = URL(req.url).openConnection() as HttpURLConnection
        c.requestMethod = req.method
        c.connectTimeout = req.timeoutSec * 1000
        c.readTimeout = req.timeoutSec * 1000
        c.useCaches = false
        c.instanceFollowRedirects = req.followRedirects
        for ((k, v) in req.headers) c.setRequestProperty(k, v)
        if (req.helper) c.setRequestProperty("Accept-Language", AppLanguage.tag)
        return c
    }

    private fun disconnectLater(c: HttpURLConnection) {
        // 主线程上不能碰网络，交给线程池去断
        pool.execute { runCatching { c.disconnect() } }
    }

    /** 发请求、读完整个回复。连不上或中途断了抛 IOException；非 200 不抛，看 code */
    suspend fun send(req: HttpRequest): HttpResponse = suspendCancellableCoroutine { cont ->
        val conn = try {
            open(req)
        } catch (e: Exception) {
            cont.resumeWithException(e as? IOException ?: IOException(e))
            return@suspendCancellableCoroutine
        }
        cont.invokeOnCancellation { disconnectLater(conn) }
        pool.execute {
            try {
                if (req.method != "GET") {
                    val bytes = (req.body ?: "").toByteArray(Charsets.UTF_8)
                    conn.doOutput = true
                    conn.setFixedLengthStreamingMode(bytes.size)
                    conn.outputStream.use { it.write(bytes) }
                }
                val code = conn.responseCode
                val stream = if (code >= 400) conn.errorStream else conn.inputStream
                val text = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                cont.resume(HttpResponse(code, text, conn.date))
            } catch (e: Exception) {
                cont.resumeWithException(e as? IOException ?: IOException(e))
            } finally {
                runCatching { conn.disconnect() }
            }
        }
    }

    /** 长连接按行读（SSE）。回复不是 200、连不上、读超时都让流以 IOException 结束；对面正常关掉则正常结束 */
    fun lines(req: HttpRequest): Flow<String> = callbackFlow {
        val conn = open(req)
        pool.execute {
            try {
                val code = conn.responseCode
                if (code != 200) {
                    close(IOException("HTTP $code"))
                    return@execute
                }
                conn.inputStream.bufferedReader(Charsets.UTF_8).use { r ->
                    while (true) {
                        val line = r.readLine() ?: break
                        if (trySendBlocking(line).isFailure) return@execute
                    }
                }
                close()
            } catch (e: Exception) {
                close(e as? IOException ?: IOException(e))
            } finally {
                runCatching { conn.disconnect() }
            }
        }
        awaitClose { disconnectLater(conn) }
    }

    fun encode(s: String): String = URLEncoder.encode(s, "UTF-8").replace("+", "%20")
}

/** 解析成 JSON 对象；不是对象或解析不了就给个空的 */
internal fun jsonObject(text: String): JsonObject =
    runCatching { TokenPetJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())

/** 取字符串字段（数字、布尔不算） */
internal fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content

internal fun JsonElement?.asObject(): JsonObject? = this as? JsonObject
