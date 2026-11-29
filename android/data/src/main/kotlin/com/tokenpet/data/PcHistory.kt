package com.tokenpet.data

import com.tokenpet.core.localized
import com.tokenpet.core.TokenPetJson
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.decodeFromJsonElement
import java.time.Instant

@Serializable
data class PcHistoryPage(val items: List<ChatItem>, val more: Boolean, val total: Int? = null) {
    /** 刷新保留已经翻出来的旧消息；电脑上的会话被压缩或重写时重新开始。 */
    fun refresh(page: PcHistoryPage): PcHistoryPage {
        val first = page.items.firstOrNull()?.n ?: return page
        val last = items.lastOrNull()?.n ?: return page
        if (first > last + 1 || (page.total ?: page.items.last().n) < (total ?: last)) return page
        val earlier = items.takeWhile { it.n < first }
        return page.copy(items = earlier + page.items, more = if (earlier.isEmpty()) page.more else more)
    }

    fun prepend(page: PcHistoryPage): PcHistoryPage {
        val first = items.firstOrNull()?.n ?: return page
        val earlier = page.items.filter { it.n < first }
        return copy(items = earlier + items, more = earlier.isNotEmpty() && page.more)
    }
}

suspend fun ControlFeed.pcHistory(key: String, title: String, before: Int? = null): PcHistoryPage {
    if (isDemo) {
        val at = Instant.now().minusSeconds(3600).toString()
        val messages = listOf(
            ChatItem(1, at, "user", localized(R.string.pc_history_take_a_look_at_what_s_wrong, title)),
            ChatItem(2, at, "activity", "src/components/LoginForm.tsx", "read", "ok", detail = ChatDemo.readFile, detailKind = "text"),
            ChatItem(3, at, "activity", "onSubmit", "search", "ok", detail = ChatDemo.searchResult, detailKind = "text"),
            ChatItem(4, at, "assistant", localized(R.string.pc_history_found_it_the_sign_in_button_is)),
            ChatItem(5, at, "user", localized(R.string.pc_history_go_ahead_run_the_tests_when_done)),
            ChatItem(6, at, "activity", "src/components/LoginForm.tsx", "edit", "ok", detail = ChatDemo.fixDiff, detailKind = "diff"),
            ChatItem(7, at, "activity", "npm test -- LoginForm", "shell", "ok", detail = ChatDemo.firstRun, detailKind = "output"),
            ChatItem(8, at, "assistant", ChatDemo.firstSummary),
        )
        return PcHistoryPage(messages.filter { before == null || it.n < before }, false, messages.size)
    }
    val query = buildList {
        add("limit" to "40")
        before?.let { add("before" to it.toString()) }
    }
    val page = control.request("GET", "/v1/control/history/${Http.encode(key)}/items", query = query)
    return TokenPetJson.decodeFromJsonElement(page)
}
