package com.tokenpet.data

import com.tokenpet.core.localized
import com.tokenpet.core.Balance
import com.tokenpet.core.HostInfo
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import com.tokenpet.core.Totals
import com.tokenpet.core.isoString
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant

/**
 * 不装电脑端时的轻量模式：在手机上填 API Key，直接调官方余额接口。
 * 只做按 Key 计费、官方提供余额接口的服务；Claude、Codex 的订阅额度要靠电脑端读
 */
object DirectBalance {
    data class Service(val id: String, val name: String, val hint: String)

    val services: List<Service> get() = listOf(
        Service("deepseek", "DeepSeek", "platform.deepseek.com → API keys"),
        Service("kimi", localized(R.string.direct_balance_kimi_open_platform), localized(R.string.direct_balance_platform_moonshot_cn_api_key_management)),
    )

    private fun account(id: String) = "direct.$id"

    fun key(id: String): String? = TokenStore.get(account(id))

    fun setKey(id: String, key: String?) {
        if (!key.isNullOrEmpty()) TokenStore.set(key, account(id)) else TokenStore.delete(account(id))
    }

    val hasAnyKey: Boolean get() = services.any { key(it.id) != null }

    class Failure(message: String) : Exception(message)

    private suspend fun getJSON(url: String, key: String): JsonObject {
        val req = HttpRequest(url, timeoutSec = 15, helper = false)
        req.headers["Authorization"] = "Bearer $key"
        req.headers["Accept"] = "application/json"
        val resp = Http.send(req)
        if (resp.code == 401 || resp.code == 403) throw Failure(localized(R.string.direct_balance_invalid_api_key_or_no_permission))
        if (resp.code == 429) throw Failure(localized(R.string.direct_balance_too_many_requests_try_again_in_a))
        val j = runCatching { TokenPetJson.parseToJsonElement(resp.body) as? JsonObject }.getOrNull()
        if (resp.code != 200 || j == null) throw Failure(localized(R.string.direct_balance_the_api_returned, resp.code))
        return j
    }

    private fun displayAmount(value: Double): String = com.tokenpet.core.Fmt.decimal(value, 10, 1)

    /** 数字或者写成字符串的数字 */
    internal fun num(v: JsonElement?): Double? =
        if (v is JsonPrimitive && v !is JsonNull) v.content.toDoubleOrNull() else null

    /** https://api-docs.deepseek.com/zh-cn/api/get-user-balance */
    internal fun parseDeepseek(j: JsonObject): Balance {
        val infos = (j["balance_infos"] as? JsonArray)?.mapNotNull { it as? JsonObject } ?: emptyList()
        val b = infos.firstOrNull { it.str("currency") == "CNY" } ?: infos.firstOrNull()
        val amount = num(b?.get("total_balance")) ?: throw Failure(localized(R.string.direct_balance_the_api_didn_t_return_a_balance))
        return Balance(
            amount = amount, currency = b?.str("currency") ?: "CNY",
            detail = localized(R.string.direct_balance_top_up_bonus, displayAmount(num(b?.get("topped_up_balance")) ?: 0.0), displayAmount(num(b?.get("granted_balance")) ?: 0.0)),
        )
    }

    /** 国内站（.cn）是人民币，国际站是美元 */
    internal fun parseKimi(j: JsonObject, host: String): Balance {
        val d = j["data"] as? JsonObject ?: j
        val amount = num(d["available_balance"]) ?: throw Failure(localized(R.string.direct_balance_the_api_didn_t_return_a_balance))
        return Balance(
            amount = amount, currency = if (host.endsWith(".cn")) "CNY" else "USD",
            detail = localized(R.string.direct_balance_cash_voucher, displayAmount(num(d["cash_balance"]) ?: 0.0), displayAmount(num(d["voucher_balance"]) ?: 0.0)),
        )
    }

    suspend fun fetch(id: String): ProviderSnapshot {
        val name = services.firstOrNull { it.id == id }?.name ?: id
        val now = isoString(Instant.now())
        val p = ProviderSnapshot(id = id, name = name, kind = "balance", status = "notConfigured", windows = emptyList(), updatedAt = now)
        val k = key(id) ?: return p.copy(error = localized(R.string.direct_balance_no_api_key_yet))
        return try {
            when (id) {
                "deepseek" -> p.copy(
                    balance = parseDeepseek(getJSON("https://api.deepseek.com/user/balance", k)),
                    source = localized(R.string.direct_balance_deepseek_official_balance_api_direct_from_phone), status = "ok",
                )
                "kimi" -> {
                    var last: Exception = Failure(localized(R.string.direct_balance_can_t_connect))
                    var balance: Balance? = null
                    for (host in listOf("https://api.moonshot.cn", "https://api.moonshot.ai")) {
                        try {
                            balance = parseKimi(getJSON("$host/v1/users/me/balance", k), host)
                            break
                        } catch (e: CancellationException) {
                            throw e
                        } catch (e: Exception) {
                            last = e
                        }
                    }
                    p.copy(balance = balance ?: throw last, source = localized(R.string.direct_balance_kimi_official_balance_api_direct_from_phone), status = "ok")
                }
                else -> throw Failure(localized(R.string.direct_balance_not_supported))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            p.copy(status = "error", error = (e as? Failure)?.message ?: e.message ?: localized(R.string.direct_balance_can_t_connect))
        }
    }

    /** 只含填了 Key 的服务 */
    suspend fun snapshot(): Snapshot {
        val list = services.filter { key(it.id) != null }.map { fetch(it.id) }
        return Snapshot(
            version = 1, generatedAt = isoString(Instant.now()),
            host = HostInfo(id = "phone", name = localized(R.string.direct_balance_this_phone)), providers = list,
            totals = Totals(last30dCostUSD = 0.0, subscriptionUSD = 0.0, savedUSD = 0.0, todayTokens = 0.0, todayCostUSD = 0.0),
        )
    }
}
