package com.tokenpet.data

import com.tokenpet.core.Prefs
import java.time.Instant
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

@Serializable
data class Approval(
    val id: String, val sessionKey: String, val source: String, val tool: String,
    val kind: String, val title: String, val detail: String, val canAllowForSession: Boolean,
    val createdAt: String, val project: String? = null, val expiresAt: String? = null,
    val quiet: Boolean = false, val choices: List<Choice>? = null,
) {
    internal fun accepts(decision: String, helperNow: Long): Boolean {
        if (decision !in listOf("allow", "deny") && !(decision == "allowSession" && canAllowForSession)) return false
        val expires = expiresAt ?: return true
        return runCatching { Instant.parse(expires).toEpochMilli() > helperNow }.getOrDefault(false)
    }

    @Serializable data class Choice(val question: String, val options: List<String>)
}

@Serializable
data class ChatItem(
    val n: Int, val at: String, val role: String, val text: String,
    val kind: String? = null, val status: String? = null, val clientMsgId: String? = null,
    val streaming: Boolean = false, val detail: String? = null, val detailKind: String? = null,
    val detailTruncated: Boolean = false, val exitCode: Int? = null, val durationMs: Double? = null,
    val failReason: String? = null,
)

@Serializable
data class ManagedChat(
    val key: String, val tool: String, val project: String, val title: String, val mode: String,
    val running: Boolean, val updatedAt: String, val model: String? = null, val effort: String? = null,
    val origin: String? = null, val forked: Boolean = false, val client: String? = null, val clientName: String? = null,
)

@Serializable data class ControlProject(val id: String, val name: String, val lastUsedAt: String? = null, val tools: List<String>? = null, val manual: Boolean = false)
@Serializable data class ControlModel(val id: String, val name: String, val efforts: List<String> = emptyList(), val defaultEffort: String? = null, val isDefault: Boolean = false, val description: String? = null)
@Serializable data class PCHistoryItem(val key: String, val title: String, val updatedAt: String, val open: Boolean)
@Serializable data class AdoptInfo(val tool: String, val client: String, val clientName: String)

/** 底栏每个工具单独记忆。重新载入清单后只保留电脑上还可用的选择。 */
data class ChatSelection(val tool: String, val projectId: String = "", val model: String? = null, val effort: String? = null) {
    fun save(write: (String, String?) -> Unit = { k, v -> Prefs.set(k, v) }) {
        write("chat.lastTool", tool)
        if (projectId.isNotEmpty()) {
            write("chat.lastProject", projectId)
            write("chat.project.$tool", projectId)
        }
        write("chat.model.$tool", model)
        write("chat.effort.$tool", effort)
    }

    fun resolve(projects: List<ControlProject>, models: List<ControlModel>): ChatSelection {
        val project = projects.find { it.id == projectId } ?: projects.maxByOrNull { it.lastUsedAt.orEmpty() }
        val pick = models.find { it.id == model }
        val strength = effort?.takeIf { pick?.efforts?.contains(it) == true }
            ?: pick?.defaultEffort?.takeIf { it in pick.efforts }
        return copy(projectId = project?.id.orEmpty(), model = pick?.id, effort = strength)
    }

    companion object {
        fun lastTool() = Prefs.string("chat.lastTool") ?: "claude"
        fun saved(tool: String = lastTool(), read: (String) -> String? = { Prefs.string(it) }) =
            ChatSelection(tool, read("chat.project.$tool") ?: read("chat.lastProject").orEmpty(), read("chat.model.$tool"), read("chat.effort.$tool"))
    }
}

internal fun JsonObjectBuilder.putChoice(choice: ChatSelection?) {
    if (choice?.model != null) {
        put("model", choice.model)
        choice.effort?.let { put("effort", it) }
    }
}

/** 新建只传项目标识。接管只传电脑的会话键，明确带上用户选的分支策略。 */
internal fun startBody(choice: ChatSelection, text: String, clientMsgId: String, adoptKey: String?, fork: Boolean) =
    buildJsonObject {
        if (adoptKey == null) {
            put("tool", choice.tool)
            put("projectId", choice.projectId)
        } else {
            put("key", adoptKey)
            put("fork", fork)
        }
        put("mode", "ask")
        put("text", text)
        put("clientMsgId", clientMsgId)
        putChoice(choice)
    }

internal fun catalog(response: JsonObject): List<ControlModel> {
    val list = response.value<List<ControlModel>>("models")
    val pc = response["default"] as? JsonObject ?: return list
    val id = pc["model"]?.jsonPrimitive?.contentOrNull ?: return list
    val level = pc["effort"]?.jsonPrimitive?.contentOrNull
    return list.map { model ->
        if (model.id == id) model.copy(isDefault = true, defaultEffort = level?.takeIf { it in model.efforts } ?: model.defaultEffort)
        else model.copy(isDefault = false)
    }
}
