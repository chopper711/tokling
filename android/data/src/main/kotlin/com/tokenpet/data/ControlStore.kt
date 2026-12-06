package com.tokenpet.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.tokenpet.core.TokenPetJson
import kotlinx.serialization.json.*

/** 网络事件和回补消息都按序号覆盖，自己刚发出的消息按 clientMsgId 去重。 */
open class ControlStore {
    var approvals by mutableStateOf(emptyList<Approval>())
        protected set
    var chats by mutableStateOf(emptyList<ManagedChat>())
        protected set
    var items by mutableStateOf(emptyMap<String, List<ChatItem>>())
        protected set
    private val decided = linkedSetOf<String>()
    internal var seq: Long? = null

    internal fun clear() {
        seq = null
        approvals = emptyList()
        chats = emptyList()
        items = emptyMap()
        decided.clear()
    }

    internal fun replaceApprovals(list: List<Approval>) {
        approvals = list.filterNot { it.id in decided }.distinctBy { it.id }.sortedBy { it.createdAt }
    }

    internal fun removeApproval(id: String) {
        decided.add(id)
        if (decided.size > 200) decided.remove(decided.first())
        approvals = approvals.filterNot { it.id == id }
    }

    internal fun putChat(chat: ManagedChat) {
        chats = (chats.filterNot { it.key == chat.key } + chat).sortedByDescending { it.updatedAt }
    }

    internal fun putItem(key: String, item: ChatItem) {
        val previous = items[key] ?: return
        val list = previous.filterNot {
            it.n == item.n || (it.n < 0 && item.role == "user" && item.clientMsgId != null && it.clientMsgId == item.clientMsgId)
        }
        items = items + (key to (list + item).sortedWith(compareBy<ChatItem> { it.n < 0 }.thenBy { if (it.n < 0) -it.n else it.n }))
    }

    /** 返回需要重拉全量的情况。重复的事件不让界面倒退。 */
    internal fun event(e: JsonObject): Boolean {
        val n = e["seq"]?.jsonPrimitive?.longOrNull
        // 小助手重启后游标可以回退，resync 必须先于旧序号判断。
        if (e["type"]?.jsonPrimitive?.content == "resync") {
            seq = n?.takeIf { it > 0 }
            return true
        }
        if (n != null && n > 0 && n <= (seq ?: -1)) return false
        val key = e["key"]?.jsonPrimitive?.content
        val refresh = when (e["type"]?.jsonPrimitive?.content) {
            "approval" -> {
                when (e["op"]?.jsonPrimitive?.content) {
                    "add" -> {
                        val a = e.value<Approval>("approval")
                        replaceApprovals(approvals.filterNot { it.id == a.id } + a)
                    }
                    "remove" -> removeApproval(e.getValue("id").jsonPrimitive.content)
                }
                false
            }
            "chat" -> {
                val item = e.value<ChatItem>("item")
                if (key != null) putItem(key, item)
                val chat = chats.find { it.key == key }
                if (chat != null && item.at > chat.updatedAt) putChat(chat.copy(updatedAt = item.at))
                chat == null
            }
            "chatState" -> {
                val chat = chats.find { it.key == key }
                // mode、activeModel、activeModelName、modelMismatch 都是可选字段，带了哪个就更新哪个；modelMismatch 为 null 表示清掉
                fun text(name: String) = e[name]?.jsonPrimitive?.contentOrNull
                if (chat != null) {
                    val mismatch = if ("modelMismatch" in e) {
                        e["modelMismatch"]?.takeUnless { it is JsonNull }?.let { runCatching { TokenPetJson.decodeFromJsonElement<ModelMismatch>(it) }.getOrNull() }
                    } else chat.modelMismatch
                    putChat(chat.copy(running = e.getValue("running").jsonPrimitive.boolean, title = text("title") ?: chat.title,
                        mode = text("mode") ?: chat.mode, activeModel = text("activeModel") ?: chat.activeModel,
                        activeModelName = text("activeModelName") ?: chat.activeModelName, modelMismatch = mismatch))
                }
                chat == null
            }
            "control" -> true
            else -> false
        }
        if (n != null && n > 0) seq = n
        return refresh
    }
}

internal inline fun <reified T> JsonObject.value(key: String): T =
    TokenPetJson.decodeFromJsonElement(getValue(key))
