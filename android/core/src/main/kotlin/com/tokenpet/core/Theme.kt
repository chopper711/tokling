package com.tokenpet.core

import androidx.compose.ui.graphics.Color

/** 0xRRGGBB → Color */
fun hex(rgb: Long, alpha: Float = 1f): Color = Color(
    red = ((rgb shr 16) and 0xFF) / 255f,
    green = ((rgb shr 8) and 0xFF) / 255f,
    blue = (rgb and 0xFF) / 255f,
    alpha = alpha,
)

enum class EyeEffect { None, Holo, Rain, Ember, Shine }

data class Theme(
    val id: String,
    private val nameRes: Int,
    val bgTop: Color,
    val bgBottom: Color,
    val plate: Color, // 宠物面罩
    val eye: Color, // 眼睛主色
    val accent: Color, // 第二色：额度环、按钮
    val gold: Color, // 钱
    val warn: Color,
    val text: Color,
    val dim: Color, // 次要文字
    val card: Color,
    val data: Color? = null, // 面板里额度环、柱状图的颜色，默认同眼睛色
    val isLight: Boolean = false,
    val scanlines: Boolean = false, // 琥珀主题加 CRT 扫描线
    val eye2: Color? = null,
    val effect: EyeEffect = EyeEffect.None,
) {
    val name: String get() = localized(nameRes)
    val dataColor: Color get() = data ?: eye

    companion object {
        val neon = Theme("neon", R.string.theme_neon_cyan, hex(0x060A14), hex(0x0B1226), hex(0x070B16), hex(0x3CF2FF), hex(0xFF3CAC),
            hex(0xFFD84A), hex(0xFF5A5A), Color.White, hex(0x8A97B8), hex(0x111A33, 0.72f))
        val magenta = Theme("magenta", R.string.theme_cyber_magenta, hex(0x0E0614), hex(0x1A0826), hex(0x0B0510), hex(0xFF4FD8), hex(0x8C6BFF),
            hex(0xFFD84A), hex(0xFF5A5A), Color.White, hex(0xA38BB8), hex(0x24103A, 0.7f))
        val amber = Theme("amber", R.string.theme_amber_terminal, hex(0x0A0700), hex(0x140D02), hex(0x080500), hex(0xFFB000), hex(0xFF6A00),
            hex(0xFFE08A), hex(0xFF4A2A), hex(0xFFE3A8), hex(0xA2814A), hex(0x1F1505, 0.75f), scanlines = true)
        val aurora = Theme("aurora", R.string.theme_aurora_green, hex(0x02100F), hex(0x05201E), hex(0x020B0A), hex(0x3DFFA2), hex(0x3CB7FF),
            hex(0xE8FF5A), hex(0xFF6464), Color.White, hex(0x7FA8A0), hex(0x0B2B28, 0.7f))
        val mono = Theme("mono", R.string.theme_mono_white, hex(0xF3F5F8), hex(0xDDE3EA), hex(0x14161C), hex(0xF5F7FA), hex(0x2563EB),
            hex(0xD97706), hex(0xDC2626), hex(0x111827), hex(0x6B7280), Color.White.copy(alpha = 0.75f),
            data = hex(0x2563EB), isLight = true)
        val holo = Theme("holo", R.string.theme_holo_purple, hex(0x07041A), hex(0x120A33), hex(0x060316), hex(0xB79CFF), hex(0x4FF2FF),
            hex(0xFFD84A), hex(0xFF5A7A), Color.White, hex(0x9A8CC8), hex(0x1A1240, 0.72f),
            eye2 = hex(0x5EF2FF), effect = EyeEffect.Holo)
        val matrix = Theme("matrix", R.string.theme_code_rain, hex(0x000400), hex(0x021006), hex(0x000300), hex(0x00FF41), hex(0xB6FF00),
            hex(0xE9FF70), hex(0xFF4A4A), hex(0xC8FFD4), hex(0x4FA066), hex(0x03160A, 0.78f), scanlines = true,
            eye2 = hex(0xB6FFC9), effect = EyeEffect.Rain)
        val lava = Theme("lava", R.string.theme_lava_red, hex(0x120303), hex(0x220806), hex(0x0D0202), hex(0xFF5A2A), hex(0xFFB020),
            hex(0xFFD84A), hex(0xFFFFFF), hex(0xFFE6DC), hex(0xB8857A), hex(0x2A0D08, 0.74f),
            eye2 = hex(0xFFC23D), effect = EyeEffect.Ember)
        val gold = Theme("gold", R.string.theme_bling_gold, hex(0x0C0902), hex(0x1C1404), hex(0x0A0702), hex(0xFFD45A), hex(0xFF8A3C),
            hex(0xFFF1B0), hex(0xFF5A5A), hex(0xFFF4D6), hex(0xB39A62), hex(0x261C07, 0.75f),
            eye2 = hex(0xFF9D1A), effect = EyeEffect.Shine)

        /** 哪几套要靠成就解锁由成就奖励决定（见 notify 的 Growth.lockedThemes），这里不另写清单 */
        val all: List<Theme> = listOf(neon, magenta, amber, aurora, mono, holo, matrix, lava, gold)

        fun byId(id: String?): Theme = all.firstOrNull { it.id == id } ?: neon
    }
}

/** 宠物造型（眼睛）。raw 和 iOS 端的 rawValue 一致；后三种靠成就解锁（见 notify 的 Growth）。
 * 单眼核心（core）1.2 起下线：存的 core 启动时改成 visor，读到不认识的值也按 visor 画 */
enum class PetStyle(val raw: String, private val titleRes: Int) {
    Visor("visor", R.string.theme_visor),
    Pixel("pixel", R.string.theme_pixel_led),
    Ring("ring", R.string.theme_ring_eyes),
    Cat("cat", R.string.theme_cat_eyes),
    Crt("crt", R.string.theme_scanlines),
    Mecha("mecha", R.string.theme_mecha);

    val title: String get() = localized(titleRes)

    companion object {
        fun byRaw(raw: String?): PetStyle = entries.firstOrNull { it.raw == raw } ?: Visor

        /** 存的造型要改成什么：下线的 core 改成 visor，其他不用改（返回 null） */
        fun migrateRaw(raw: String?): String? = if (raw == "core") Visor.raw else null
    }
}
