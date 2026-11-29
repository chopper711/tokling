package com.tokenpet.notify

/** 同一张卡片和会话日志可能先后报到；两条不同的审批仍各提醒一次。 */
internal class ApprovalAlertDedup {
    private class Slot {
        val ids = mutableMapOf<String, Long>()
        val pending = mutableListOf<Long>()
        var event: Long? = null
    }

    private val slots = mutableMapOf<String, Slot>()

    fun claim(key: String, id: String?, now: Long): Boolean {
        slots.entries.removeAll { (_, slot) ->
            slot.ids.entries.removeAll { now - it.value >= 3_600_000 }
            slot.pending.removeAll { now - it >= 30_000 }
            if (slot.event?.let { now - it >= 30_000 } == true) slot.event = null
            slot.ids.isEmpty() && slot.pending.isEmpty() && slot.event == null
        }
        val slot = slots.getOrPut(key, ::Slot)
        if (id != null) {
            if (slot.ids.putIfAbsent(id, now) != null) return false
            if (slot.event != null) {
                slot.event = null
                return false
            }
            slot.pending.add(now)
            return true
        }
        if (slot.pending.isNotEmpty()) {
            slot.pending.removeAt(0)
            return false
        }
        if (slot.event != null) return false
        slot.event = now
        return true
    }

    fun clearEvent(key: String) { slots[key]?.event = null }
}
