package com.tokenpet.data

import com.tokenpet.testing.ChineseResources
import org.junit.Rule
import com.tokenpet.core.HostInfo
import com.tokenpet.core.Insights
import com.tokenpet.core.QuotaHistory
import com.tokenpet.core.RefreshReport
import com.tokenpet.core.ServiceStatusReport
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class HelperLogicTest {
    @get:Rule val language = ChineseResources("data")

    @Test fun 手动地址补全() {
        assertEquals("http://192.168.1.5:47615", HelperLogic.manualURL(" 192.168.1.5 "))
        assertEquals("http://192.168.1.5:8080", HelperLogic.manualURL("192.168.1.5:8080"))
        assertEquals("http://mac.local:47615", HelperLogic.manualURL("http://mac.local"))
        assertEquals("https://pet.example.com:47615", HelperLogic.manualURL("https://pet.example.com"))
        assertNull(HelperLogic.manualURL(""))
        assertNull(HelperLogic.manualURL("192.168 1.5"))
        assertEquals("192.168.1.5", HelperLogic.host("http://192.168.1.5:47615"))
    }

    @Test fun 接口地址拼接() {
        assertEquals("http://h:1/v1/snapshot", HelperLogic.endpoint("http://h:1", "v1/snapshot"))
        assertEquals("http://h:1/v1/snapshot", HelperLogic.endpoint("http://h:1/", "/v1/snapshot"))
        assertEquals("http://h:1/v1/history/quota?provider=claude&window=five_hour",
            HelperLogic.endpoint("http://h:1", "v1/history/quota", listOf("provider" to "claude", "window" to "five_hour")))
        assertEquals("http://h:1/x?q=a%20b%26c", HelperLogic.endpoint("http://h:1", "x", listOf("q" to "a b&c")))
    }

    @Test fun 发现到的电脑_TXT里有就用TXT() {
        val a = FoundHost.from("Tokling MacBook-Pro-2", mapOf("id" to "1073cb84", "name" to "书房的 Mac", "v" to "1"), "http://10.0.0.2:47615")
        assertEquals(FoundHost("1073cb84", "书房的 Mac", "Tokling MacBook-Pro-2", "http://10.0.0.2:47615"), a)
        val b = FoundHost.from("Tokling MacBook-Pro-2", emptyMap(), null)
        assertEquals("Tokling MacBook-Pro-2", b.id)
        assertEquals("MacBook-Pro-2", b.name)
        assertEquals("MacBook-Pro-2", FoundHost.from("TokenPet MacBook-Pro-2", emptyMap(), null).name) // 老版本小助手
        assertNull(b.url)
    }

    @Test fun 地址拼成URL() {
        assertEquals("http://10.0.0.2:47615", hostURL("10.0.0.2", 47615))
        assertEquals("http://[fe80::1]:47615", hostURL("fe80::1%wlan0", 47615))
    }

    private fun snap(generatedAt: String, refresh: RefreshReport? = null) =
        Snapshot(generatedAt = generatedAt, host = HostInfo("h", "Mac"), refresh = refresh)

    @Test fun 手动刷新后的一句话() {
        val utc = ZoneId.of("UTC")
        val before = snap("2026-11-26T08:05:00Z")
        val failed = HelperLogic.describeRefresh(false, before, before, utc)
        assertTrue(failed, failed.startsWith("没连上电脑，先显示 ") && failed.endsWith(" 的数据") && failed.contains("8"))
        assertEquals("没连上电脑，先显示 上次 的数据", HelperLogic.describeRefresh(false, snap(""), snap(""), utc))
        assertEquals("已更新", HelperLogic.describeRefresh(true, before, snap("x"), utc))
        assertEquals("已更新到最新", HelperLogic.describeRefresh(true, before, snap("x", RefreshReport(listOf("Codex"), emptyList())), utc))
        assertEquals("这次没拉到新额度，显示的还是之前的数据",
            HelperLogic.describeRefresh(true, before, snap("x", RefreshReport(emptyList(), listOf("Codex"))), utc))
        assertEquals("Codex 这次没拉到新额度，其他已更新",
            HelperLogic.describeRefresh(true, before, snap("x", RefreshReport(listOf("Claude"), listOf("Codex"))), utc))
        assertEquals("A、B 等 这次没拉到新额度，其他已更新",
            HelperLogic.describeRefresh(true, before, snap("x", RefreshReport(listOf("Z"), listOf("A", "B", "C"))), utc))
    }

    @Test fun 配对信息存取() {
        val p = PairedHost("id-1", "Mac", "http://10.0.0.2:47615")
        val s = TokenPetJson.encodeToString(PairedHost.serializer(), p)
        assertEquals(p, TokenPetJson.decodeFromString<PairedHost>(s))
        assertEquals(PairedHost("a", "b", null), TokenPetJson.decodeFromString<PairedHost>("""{"id":"a","name":"b"}"""))
    }

    @Test fun 小工具_取JSON字段() {
        val j = jsonObject("""{"token":"abc","n":1,"host":{"id":"h1","name":"Mac"},"status":"allow"}""")
        assertEquals("abc", j.str("token"))
        assertNull(j.str("n"))
        assertNull(j.str("没有"))
        assertEquals("h1", j["host"].asObject()?.str("id"))
        assertTrue(jsonObject("<html>").isEmpty())
        assertTrue(jsonObject("[1]").isEmpty())
    }

    // ---- 小助手的回复（照 helper/src/types.ts 和 server.ts 手写的样例）

    @Test fun 解析快照() {
        val json = """
        {"version":1,"generatedAt":"2026-11-26T02:00:00.000Z","host":{"id":"1073cb84","name":"MacBook-Pro-2"},
         "providers":[
          {"id":"claude","name":"Claude Code","kind":"subscription","status":"ok","plan":"Max 5x","monthlyPriceUSD":100,
           "windows":[{"id":"five_hour","label":"5 小时","usedPercent":62.5,"resetsAt":"2026-11-26T04:00:00Z","windowMinutes":300}],
           "usage":{"today":{"tokens":1000,"inputTokens":1,"outputTokens":2,"cacheReadTokens":3,"cacheWriteTokens":4,"costUSD":0.5},
                    "last30d":{"tokens":9000,"inputTokens":1,"outputTokens":2,"cacheReadTokens":3,"cacheWriteTokens":4,"costUSD":12.5},
                    "daily":[{"date":"2026-11-26","tokens":1000,"costUSD":0.5}],"topModels":[{"model":"claude-opus-5-5","tokens":9000,"costUSD":12.5}],"unpricedModels":[]},
           "updatedAt":"2026-11-26T02:00:00.000Z","quotaUpdatedAt":"2026-11-26T01:58:00.000Z","source":"OAuth 接口"},
          {"id":"deepseek","name":"DeepSeek","kind":"balance","status":"ok","windows":[],
           "balance":{"amount":86.42,"currency":"CNY","detail":"充值 80.00 · 赠送 6.42"},"updatedAt":"2026-11-26T02:00:00.000Z"},
          {"id":"kimi","name":"Kimi 开放平台","kind":"balance","status":"notConfigured","windows":[],"updatedAt":"2026-11-26T02:00:00.000Z","error":"没填 Key"}],
         "refreshMinutes":10,"activeRefreshMinutes":2,
         "serviceStatus":[{"id":"claude","name":"Claude","level":"ok","summary":"正常","components":[{"name":"claude.ai","status":"operational"}],
           "incidents":[],"url":"https://status.claude.com","checkedAt":"2026-11-26T02:00:00.000Z"}],
         "topProjectsToday":[{"name":"token-pet","tokens":1000,"costUSD":0.5}],
         "refresh":{"fresh":["Claude Code"],"stale":["DeepSeek"]},
         "totals":{"last30dCostUSD":12.5,"subscriptionUSD":100,"savedUSD":-87.5,"todayTokens":1000,"todayCostUSD":0.5},
         "以后加的字段":123}
        """
        val s = TokenPetJson.decodeFromString<Snapshot>(json)
        assertEquals("MacBook-Pro-2", s.host.name)
        assertEquals(3, s.providers.size)
        assertEquals(62.5, s.providers[0].windows[0].usedPercent, 0.0)
        assertEquals(86.42, s.providers[1].balance!!.amount, 0.0)
        assertEquals(2, s.activeRefreshMinutes)
        assertEquals(listOf("DeepSeek"), s.refresh!!.stale)
        assertEquals("ok", s.serviceStatus!![0].level)
        assertEquals("Claude Code 这次没拉到新额度，其他已更新".replace("Claude Code", "DeepSeek"),
            HelperLogic.describeRefresh(true, s, s, ZoneId.of("UTC")))
    }

    @Test fun 解析花费分析_额度历史_服务状态() {
        val ins = TokenPetJson.decodeFromString<Insights>("""
            {"days":7,"generatedAt":"2026-11-26T02:00:00Z","totals":{"tokens":100,"costUSD":1.5},
             "projects":[{"name":"token-pet","tokens":80,"costUSD":1.2,"tools":[{"tool":"claude","tokens":80,"costUSD":1.2}],"lastAt":"2026-11-26T01:00:00Z"}],
             "buckets":[{"at":"2026-11-25T16:00:00Z","tokens":100,"costUSD":1.5}],"models":[{"model":"claude-opus-5-5","tokens":100,"costUSD":1.5}]}""")
        assertEquals(7, ins.days)
        assertEquals("claude", ins.projects[0].tools[0].tool)
        val qh = TokenPetJson.decodeFromString<QuotaHistory>("""
            {"provider":"claude","window":{"id":"five_hour","label":"5 小时","windowMinutes":300,"usedPercent":62},
             "samples":[{"at":"2026-11-26T01:00:00Z","usedPercent":40,"resetsAt":"2026-11-26T04:00:00Z"},{"at":"2026-11-26T02:00:00Z","usedPercent":62}]}""")
        assertEquals(2, qh.samples.size)
        assertNull(qh.window.resetsAt)
        val st = TokenPetJson.decodeFromString<ServiceStatusReport>("""
            {"checkedAt":"2026-11-26T02:00:00Z","services":[{"id":"deepseek","name":"DeepSeek","level":"unknown","summary":"查不到",
              "components":[],"incidents":[],"url":"https://status.deepseek.com","checkedAt":"2026-11-26T02:00:00Z","error":"连不上状态页"}]}""")
        assertEquals("unknown", st.services[0].level)
    }
}
