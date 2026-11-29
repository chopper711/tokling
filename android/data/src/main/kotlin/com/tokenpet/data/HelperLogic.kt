package com.tokenpet.data

import com.tokenpet.core.AppLanguage
import com.tokenpet.core.Fmt
import com.tokenpet.core.localized
import com.tokenpet.core.Snapshot
import java.net.URI
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** HelperClient 里不碰系统的纯逻辑，单独放着好测 */
internal object HelperLogic {
    /** 手动填的地址补全成 http://主机:端口；没写端口用 47615。格式不对返回 null */
    fun manualURL(address: String): String? {
        var a = address.trim()
        if (a.isEmpty()) return null
        if (!a.startsWith("http")) a = "http://$a"
        val first = runCatching { URI(a) }.getOrNull()
        if (first == null || first.port == -1) a += ":47615"
        val u = runCatching { URI(a) }.getOrNull() ?: return null
        if (u.host.isNullOrEmpty()) return null
        return a
    }

    fun host(url: String): String? = runCatching { URI(url).host }.getOrNull()

    fun describeRefresh(ok: Boolean, before: Snapshot, after: Snapshot, zone: ZoneId = ZoneId.systemDefault()): String {
        val time = before.generatedDate?.let {
            DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(AppLanguage.locale).withZone(zone).format(it)
        } ?: localized(R.string.helper_logic_last_time)
        if (!ok) return localized(R.string.helper_logic_not_connected_showing_data_from, time)
        val r = after.refresh ?: return localized(R.string.helper_logic_updated)
        if (r.stale.isEmpty()) return localized(R.string.helper_logic_updated_6a48c4)
        val names = Fmt.list(r.stale.take(2)) + (if (r.stale.size > 2) localized(R.string.helper_logic_and_more) else "")
        if (r.fresh.isEmpty()) return localized(R.string.helper_logic_no_new_quota_this_time_showing_earlier)
        return localized(R.string.helper_logic_couldn_t_refresh_everything_else_is_updated, names)
    }

    /** 拼接口地址；query 的值做百分号编码 */
    fun endpoint(base: String, path: String, query: List<Pair<String, String>> = emptyList()): String {
        val u = base.trimEnd('/') + "/" + path.trimStart('/')
        if (query.isEmpty()) return u
        return u + "?" + query.joinToString("&") { (k, v) -> "${Http.encode(k)}=${Http.encode(v)}" }
    }
}
