package com.tokenpet.data

import com.tokenpet.core.TokenPetJson
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ControlStateTest {
    private val ask = Approval("a", "codex:1", "hook", "codex", "shell", "要运行命令", "npm test", true, "1")
    private class Store : ControlStore() {
        fun open(key: String) { items = mapOf(key to emptyList()) }
    }
    private fun event(raw: String) = TokenPetJson.parseToJsonElement(raw).jsonObject

    @Test fun approvalAddIsIdempotentAndLateSnapshotCannotReviveDecision() {
        val store = Store()
        val add = buildJsonObject {
            put("type", "approval"); put("op", "add"); put("approval", TokenPetJson.encodeToJsonElement(ask))
        }
        store.event(add)
        store.event(add)
        assertEquals(listOf(ask), store.approvals)
        store.removeApproval("a")
        store.replaceApprovals(listOf(ask))
        store.event(add)
        assertTrue(store.approvals.isEmpty())
    }

    @Test fun unknownApprovalActionHasNoEffect() {
        val store = Store()
        store.replaceApprovals(listOf(ask))
        store.event(event("""{"type":"approval","op":"unknown","id":"a"}"""))
        assertEquals(listOf(ask), store.approvals)
    }

    @Test fun streamReplacesInPlaceAndDuplicateEventsDoNotUndoCompletion() {
        val store = Store()
        val key = "codex:1"
        store.open(key)
        store.putChat(ManagedChat(key, "codex", "my-app", "测试", "ask", true, "1"))
        val part = event("""{"seq":2,"type":"chat","key":"codex:1","item":{"n":2,"at":"2","role":"assistant","text":"你","streaming":true}}""")
        store.event(part)
        store.event(event("""{"seq":3,"type":"chat","key":"codex:1","item":{"n":2,"at":"2","role":"assistant","text":"你好"}}"""))
        store.event(part)
        assertEquals("你好", store.items.getValue(key).single().text)
        assertFalse(store.items.getValue(key).single().streaming)
        store.event(event("""{"seq":4,"type":"chatState","key":"codex:1","running":false}"""))
        assertFalse(store.chats.single().running)
    }

    @Test fun failedAcknowledgementReplacesOptimisticMessageAndPreservesReason() {
        val store = Store()
        val key = "codex:1"
        store.open(key)
        val pending = ChatItem(-1, "1", "user", "继续", clientMsgId = "m")
        store.putItem(key, pending)
        store.putItem(key, pending.copy(n = 3, status = "failed", failReason = "locked"))
        assertEquals("locked", store.items.getValue(key).single().failReason)
    }

    @Test fun remembersPerToolAndValidatesAgainstNewCatalog() {
        val prefs = mutableMapOf<String, String?>()
        ChatSelection("claude", "p", "opus", "high").save(prefs::set)
        ChatSelection("codex", "q", "other").save(prefs::set)
        val selected = ChatSelection.saved("claude", prefs::get)
        assertEquals("p", selected.projectId)
        assertEquals("q", ChatSelection.saved("antigravity", prefs::get).projectId)
        val projects = listOf(ControlProject("recent", "项目", "2"), ControlProject("earlier", "项目", "1"))
        assertEquals(ChatSelection("claude", "recent"), selected.resolve(projects, emptyList()))
        val model = ControlModel("opus", "Opus", listOf("low"), "low")
        assertEquals("low", selected.resolve(projects, listOf(model)).effort)
    }

    @Test fun startAndAdoptKeepAskAndOnlySendTheIdentifiersTheRouteNeeds() {
        val choice = ChatSelection("antigravity", "ac3219", "gemini", "high")
        val start = startBody(choice, "继续", "id", null, false)
        assertEquals(setOf("tool", "projectId", "mode", "text", "clientMsgId", "model", "effort"), start.keys)
        assertEquals("ask", start["mode"]!!.jsonPrimitive.content)
        val adopt = startBody(choice.copy(model = null), "继续", "id", "antigravity:123", false)
        assertEquals(setOf("key", "fork", "mode", "text", "clientMsgId"), adopt.keys)
        assertFalse(adopt["fork"]!!.jsonPrimitive.boolean)
    }

    @Test fun catalogUsesPcModelAndCurrentEffort() {
        val data = event("""{"models":[{"id":"old","name":"旧","isDefault":true},{"id":"new","name":"新","efforts":["low","high"],"defaultEffort":"low"}],"default":{"model":"new","effort":"high"}}""")
        val list = catalog(data)
        assertEquals("new", list.single { it.isDefault }.id)
        assertEquals("high", list.last().defaultEffort)
    }

    @Test fun unknownChatRequestsSnapshotAndOutOfOrderPositiveItemsPrecedePending() {
        val store = Store()
        store.open("codex:1")
        store.putItem("codex:1", ChatItem(-1, "0", "user", "排队", clientMsgId = "q"))
        assertTrue(store.event(event("""{"seq":5,"type":"chat","key":"codex:1","item":{"n":3,"at":"3","role":"assistant","text":"再见"}}""")))
        store.putItem("codex:1", ChatItem(1, "1", "system", "前面是电脑上的对话"))
        assertEquals(listOf(1, 3, -1), store.items.getValue("codex:1").map { it.n })
    }

    @Test fun revocationAndResyncAreDistinctFromRegularStateUpdates() {
        val store = Store()
        assertTrue(store.event(event("""{"seq":8,"type":"control","enabled":true,"granted":false}""")))
        assertFalse(store.event(event("""{"seq":7,"type":"control","enabled":true,"granted":true}""")))
        assertTrue(store.event(event("""{"type":"resync","seq":9}""")))
        assertEquals(9L, store.seq)
    }

    @Test fun expiredInvalidOrUnsupportedDecisionsNeverApprove() {
        val deadline = ask.copy(expiresAt = "1970-01-01T00:00:01Z")
        assertTrue(deadline.accepts("allow", 999))
        assertFalse(deadline.accepts("allow", 1000))
        assertFalse(deadline.copy(expiresAt = "未知").accepts("allow", 0))
        assertFalse(deadline.copy(canAllowForSession = false).accepts("allowSession", 0))
        assertFalse(ask.accepts("yes", 0))
    }

    @Test fun helperRestartAcceptsResyncWithLowerCursor() {
        val store = Store()
        store.seq = 100
        assertTrue(store.event(event("""{"type":"resync","seq":10}""")))
        assertEquals(10L, store.seq)
    }

    @Test fun chatModeOptionsAndFallbackRespectBypassCapability() {
        assertEquals(listOf("ask", "edits"), ChatMode.options(emptySet()))
        assertEquals(listOf("ask", "edits", "bypass"), ChatMode.options(setOf("bypassMode")))
        assertEquals("ask", ChatMode.valid("bypass", emptySet()))
        assertEquals("bypass", ChatMode.valid("bypass", setOf("bypassMode")))
        assertEquals("edits", ChatMode.valid("edits", emptySet()))
        assertEquals("ask", ChatMode.valid("other", setOf("bypassMode")))
        assertEquals("ask", ChatMode.valid(null, setOf("bypassMode")))
    }

    @Test fun chatSelectionPersistsModePerToolAndClampsWithoutBypassCap() {
        val prefs = mutableMapOf<String, String?>()
        ChatSelection("claude", "p", "opus", "high", ChatMode.BYPASS).save(prefs::set)
        ChatSelection("codex", "q", mode = ChatMode.EDITS).save(prefs::set)
        val claude = ChatSelection.saved("claude", prefs::get)
        val codex = ChatSelection.saved("codex", prefs::get)
        val fresh = ChatSelection.saved("antigravity", prefs::get)
        assertEquals(ChatMode.BYPASS, claude.mode)
        assertEquals(ChatMode.EDITS, codex.mode)
        assertEquals(ChatMode.ASK, fresh.mode)

        val projects = listOf(ControlProject("p", "项目", "1"))
        assertEquals(ChatMode.ASK, claude.resolve(projects, emptyList(), emptySet()).mode)
        assertEquals(ChatMode.BYPASS, claude.resolve(projects, emptyList(), setOf("bypassMode")).mode)
        assertEquals(ChatMode.EDITS, codex.resolve(projects, emptyList(), emptySet()).mode)

        val body = startBody(claude, "开始", "m1", null, false)
        assertEquals("bypass", body["mode"]!!.jsonPrimitive.content)
        val adopt = startBody(codex, "继续", "m2", "codex:1", false)
        assertEquals("edits", adopt["mode"]!!.jsonPrimitive.content)
    }

    @Test fun chatStateUpdatesModeAndActiveModelWithoutClobberingOmittedFields() {
        val store = Store()
        val key = "claude:1"
        store.putChat(ManagedChat(key, "claude", "my-app", "旧标题", "ask", true, "1"))
        store.event(event("""{"seq":2,"type":"chatState","key":"claude:1","running":true,"mode":"bypass","activeModel":"claude-opus-5-5","activeModelName":"Opus 5.5"}"""))
        val updated = store.chats.single()
        assertEquals("bypass", updated.mode)
        assertEquals("claude-opus-5-5", updated.activeModel)
        assertEquals("Opus 5.5", updated.activeModelName)

        // 后续只带 running 的 chatState 不应把 mode 和 activeModel 冲掉
        store.event(event("""{"seq":3,"type":"chatState","key":"claude:1","running":false}"""))
        val kept = store.chats.single()
        assertFalse(kept.running)
        assertEquals("bypass", kept.mode)
        assertEquals("claude-opus-5-5", kept.activeModel)
        assertEquals("Opus 5.5", kept.activeModelName)
    }

    @Test fun chatStateSetsPreservesAndClearsModelMismatch() {
        val store = Store()
        val key = "claude:1"
        store.putChat(ManagedChat(key, "claude", "my-app", "旧标题", "ask", true, "1"))
        store.event(event("""{"seq":2,"type":"chatState","key":"claude:1","running":true,"activeModel":"claude-opus-5","activeModelName":"Opus 5","modelMismatch":{"pcModel":"claude-opus-5-5","pcModelName":"Opus 5.5","pickId":"opus","oldBin":{"version":"2.1.236","newer":"2.1.332"}}}"""))
        val expected = ModelMismatch("claude-opus-5-5", "Opus 5.5", "opus", ModelMismatch.OldBin("2.1.236", "2.1.332"))
        assertEquals(expected, store.chats.single().modelMismatch)

        // 不带 modelMismatch 字段时保留
        store.event(event("""{"seq":3,"type":"chatState","key":"claude:1","running":false}"""))
        assertEquals(expected, store.chats.single().modelMismatch)

        // 明确带 modelMismatch: null 时清掉
        store.event(event("""{"seq":4,"type":"chatState","key":"claude:1","running":false,"modelMismatch":null}"""))
        assertNull(store.chats.single().modelMismatch)
    }
}
