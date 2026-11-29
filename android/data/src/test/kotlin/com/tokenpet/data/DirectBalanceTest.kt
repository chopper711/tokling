package com.tokenpet.data

import com.tokenpet.testing.ChineseResources
import org.junit.Rule
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class DirectBalanceTest {
    @get:Rule val language = ChineseResources("data")

    @Test fun DeepSeek_优先人民币_数字写成字符串也认() {
        val j = jsonObject("""{"is_available":true,"balance_infos":[
            {"currency":"USD","total_balance":"1.00","granted_balance":"0.00","topped_up_balance":"1.00"},
            {"currency":"CNY","total_balance":"86.42","granted_balance":"6.42","topped_up_balance":"80.00"}]}""")
        val b = DirectBalance.parseDeepseek(j)
        assertEquals(86.42, b.amount, 0.0)
        assertEquals("CNY", b.currency)
        assertEquals("充值 80.0 · 赠送 6.42", b.detail)
    }

    @Test fun DeepSeek_没有人民币就用第一个_没余额报错() {
        val b = DirectBalance.parseDeepseek(jsonObject("""{"balance_infos":[{"currency":"USD","total_balance":3.5}]}"""))
        assertEquals("USD", b.currency)
        assertEquals("充值 0.0 · 赠送 0.0", b.detail)
        val e = assertThrows(DirectBalance.Failure::class.java) { DirectBalance.parseDeepseek(jsonObject("""{"balance_infos":[]}""")) }
        assertEquals("接口没返回余额", e.message)
    }

    @Test fun Kimi_国内站人民币_国际站美元() {
        val j = jsonObject("""{"code":0,"data":{"available_balance":23.1,"voucher_balance":8.1,"cash_balance":15},"status":true}""")
        val cn = DirectBalance.parseKimi(j, "https://api.moonshot.cn")
        assertEquals(23.1, cn.amount, 0.0)
        assertEquals("CNY", cn.currency)
        assertEquals("现金 15.0 · 代金券 8.1", cn.detail)
        assertEquals("USD", DirectBalance.parseKimi(j, "https://api.moonshot.ai").currency)
        // 没有 data 这一层也认
        assertEquals(5.0, DirectBalance.parseKimi(jsonObject("""{"available_balance":"5"}"""), "https://api.moonshot.cn").amount, 0.0)
        assertThrows(DirectBalance.Failure::class.java) { DirectBalance.parseKimi(jsonObject("""{"data":{}}"""), "https://api.moonshot.cn") }
    }

    @Test fun 数字解析() {
        assertNull(DirectBalance.num(null))
        assertNull(DirectBalance.num(jsonObject("""{"a":null}""")["a"]))
        assertNull(DirectBalance.num(jsonObject("""{"a":"abc"}""")["a"]))
        assertEquals(2.0, DirectBalance.num(jsonObject("""{"a":2}""")["a"])!!, 0.0)
    }
}
