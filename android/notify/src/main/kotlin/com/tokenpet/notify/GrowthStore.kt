package com.tokenpet.notify

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.SnapshotStateList
import com.tokenpet.core.Prefs
import com.tokenpet.core.Entitlements
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Snapshot
import com.tokenpet.core.TokenPetJson
import java.time.ZonedDateTime

/** 成长数据的读写和“刚解锁了什么”。用之前要先 Prefs.init(context) */
object GrowthStore {
    private const val KEY = "growth.v1"

    /** 现在戴着哪个饰品（存饰品 id），和 iOS 的键一致 */
    const val ACCESSORY_KEY = "accessory"

    var stats: GrowthStats by mutableStateOf(load())
        private set

    /** 刚解锁、等着弹出来给用户看的成就；界面展示完自己移掉 */
    val announce: SnapshotStateList<Badge> = mutableStateListOf()

    private fun load(): GrowthStats =
        Prefs.string(KEY)?.let { runCatching { TokenPetJson.decodeFromString<GrowthStats>(it) }.getOrNull() } ?: GrowthStats()

    init {
        Growth.migrateLooks(Prefs::string, Prefs.bool(Growth.LOOK_LOCK_KEY), stats.unlocked) { k, v ->
            if (v == null) Prefs.remove(k) else Prefs.set(k, v)
        }
        Prefs.set(Growth.LOOK_LOCK_KEY, true)
    }

    val level: Level get() = Growth.level(stats)

    /** 老用户保留、而且还在用的主题 / 眼睛（升级前就在用、这版起要成就解锁的）。换走后就按成就来 */
    fun isLegacyTheme(id: String, current: String?): Boolean = Prefs.string(Growth.LEGACY_THEME_KEY) == id && current == id
    fun isLegacyStyle(style: PetStyle, current: String?): Boolean = Prefs.string(Growth.LEGACY_STYLE_KEY) == style.raw && current == style.raw

    fun isUnlockedTheme(id: String): Boolean =
        Growth.isUnlockedTheme(id, stats.unlocked, Entitlements.skins) || isLegacyTheme(id, Prefs.string("theme"))
    fun isUnlockedStyle(style: PetStyle): Boolean =
        Growth.isUnlockedStyle(style, stats.unlocked, Entitlements.skins) || isLegacyStyle(style, Prefs.string("petStyle"))
    fun isUnlockedAccessory(id: String): Boolean = Growth.isUnlockedAccessory(id, stats.unlocked, Entitlements.skins)

    /** 解锁条件，比如 "累计吃掉 10 亿 token" */
    fun requirementTheme(id: String): String? = Growth.requirementTheme(id)
    fun requirementAccessory(id: String): String? = Growth.requirementAccessory(id)

    /** 没解锁的东西点一下要说清楚：差什么、到哪了 */
    fun lockedHint(accessoryId: String): String = Growth.lockedHint(accessoryId, stats)
    fun lockedHint(r: Reward): String = Growth.lockedHint(r, stats)

    /** 每次拿到真实数据都喂进来，返回这次新解锁的成就（同时也追加进 announce） */
    fun ingest(s: Snapshot, now: ZonedDateTime = ZonedDateTime.now()): List<Badge> {
        val r = Growth.ingest(stats, s, now)
        if (r.stats != stats) {
            stats = r.stats
            Prefs.set(KEY, TokenPetJson.encodeToString(GrowthStats.serializer(), r.stats))
        }
        // 新到手的饰品直接戴上，不然用户不知道它在哪
        r.fresh.mapNotNull { (it.reward as? Reward.Accessory)?.id }.lastOrNull()?.let { Prefs.set(ACCESSORY_KEY, it) }
        if (r.fresh.isNotEmpty()) announce.addAll(r.fresh)
        return r.fresh
    }
}
