package com.tokenpet.data

import com.tokenpet.testing.ChineseResources
import org.junit.Rule
import com.tokenpet.core.HostInfo
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class HelperVersionTest {
    @get:Rule val language = ChineseResources("data")

    private fun snap(json: String) = TokenPetJson.decodeFromString<Snapshot>(json)

    @Test fun 版本比较按数字() {
        assertTrue(Snapshot.compareVersions("0.10.0", "0.9.9") > 0)
        assertEquals(0, Snapshot.compareVersions("v1.0", "1.0.0"))
        assertTrue(Snapshot.compareVersions("0.1.0", "0.2.0") < 0)
    }

    @Test fun 旧版小助手没有版本号要提示() {
        val s = snap("""{"version":1,"generatedAt":"","host":{"id":"h","name":"Mac"},"providers":[]}""")
        assertNull(s.helperVersion)
        assertTrue(s.helperNotice!!.contains("太旧"))
        assertTrue(Snapshot(host = HostInfo("h", "Mac"), helperVersion = "0.1.9").helperNotice!!.contains("太旧"))
    }

    @Test fun 版本够新且没有新版本不提示() {
        val s = snap("""{"version":1,"generatedAt":"","host":{"id":"h","name":"Mac"},"helperVersion":"0.2.0"}""")
        assertNull(s.helperNotice)
    }

    @Test fun 小助手查到新版本要提示() {
        val s = snap("""{"version":1,"generatedAt":"","host":{"id":"h","name":"Mac"},"helperVersion":"0.2.0","helperUpdate":{"version":"0.3.0","url":"https://x.example/"}}""")
        assertEquals("0.3.0", s.helperUpdate?.version)
        assertTrue(s.helperNotice!!.contains("0.3.0"))
    }
}
