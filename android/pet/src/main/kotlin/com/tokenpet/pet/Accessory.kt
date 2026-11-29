package com.tokenpet.pet

import com.tokenpet.core.localized
import android.graphics.Path
import android.graphics.RectF
import kotlin.math.abs
import kotlin.math.sin

/**
 * 成长解锁的饰品，画在宠物头顶 / 两侧，跟着宠物一起歪头、弹跳。
 * raw 和 iOS 端的 rawValue 一致；icon 是 Material 图标名，界面那边按名字取图标，也可以直接用 [drawAccessoryIcon] 自己画。
 */
enum class Accessory(val raw: String, private val titleRes: Int, val icon: String) {
    None("none", R.string.accessory_none, "Block"),
    Antenna("antenna", R.string.accessory_antenna, "SettingsInputAntenna"),
    Headphones("headphones", R.string.accessory_headphones, "Headphones"),
    Halo("halo", R.string.accessory_halo, "TripOrigin"),
    Crown("crown", R.string.accessory_crown, "EmojiEvents");

    val title: String get() = localized(titleRes)

    /** 和 iOS 的 name 对应（Kotlin 枚举的 name 是常量名，所以另起一个） */
    val displayName: String get() = title

    companion object {
        fun byRaw(raw: String?): Accessory = entries.firstOrNull { it.raw == raw } ?: None
    }
}

/** 画布已经平移到宠物中心并带上歪头、形变；top 是头顶的 y，half 是半宽 */
internal fun Pen.drawAccessory(a: Accessory, unit: Float, style: com.tokenpet.core.PetStyle, f: PetFrame, theme: com.tokenpet.core.Theme) {
    if (a == Accessory.None) return
    val core = style == com.tokenpet.core.PetStyle.Core
    val top = if (core) -unit * 0.86f else -unit * 0.72f
    val half = if (core) unit * 0.86f else unit
    val gold = theme.gold
    val time = f.time
    when (a) {
        Accessory.None -> {}
        Accessory.Antenna -> {
            // 一根弯弯的天线，顶上的灯一闪一闪
            val bx = unit * 0.28f
            val sway = (sin(time * 2.2) * unit * 0.04 + f.gaze.x * unit * 0.05).toFloat()
            val tx = bx + unit * 0.1f + sway
            val ty = top - unit * 0.34f
            val stem = Path()
            stem.moveTo(bx, top)
            stem.quadTo(bx - unit * 0.06f, top - unit * 0.2f, tx, ty)
            stroke(stem, theme.dim, 0.9, unit * 0.025f, round = true)
            val blink = 0.55 + 0.45 * (if (sin(time * 3.4) > 0.2) 1.0 else 0.3)
            val r = unit * 0.06f
            val ball = Path().apply { addOval(RectF(tx - r, ty - r, tx + r, ty + r), Path.Direction.CW) }
            glowFill(ball, theme.accent, blink, unit * 0.06f)
            fill(ball, theme.accent, 0.4 + 0.6 * blink)
        }
        Accessory.Headphones -> {
            // 头梁 + 两边耳罩，耳罩上一圈小灯跟着“音乐”跳
            // 头梁压扁成椭圆弧，别顶到上面的 HUD 文字
            val rad = half * 1.02f
            val band = Path()
            band.addArc(RectF(-rad, -rad, rad, rad), 200f, 140f)
            val m = android.graphics.Matrix()
            m.setScale(1f, 0.62f)
            m.postTranslate(0f, top + unit * 0.42f)
            band.transform(m)
            stroke(band, theme.dim, 0.85, unit * 0.07f, round = true)
            for (side in floatArrayOf(-1f, 1f)) {
                val cup = RectF(side * half * 1.02f - unit * 0.1f, -unit * 0.26f, side * half * 1.02f + unit * 0.1f, unit * 0.24f)
                val cupPath = Path().apply { addRoundRect(cup, unit * 0.08f, unit * 0.08f, Path.Direction.CW) }
                fill(cupPath, theme.plate)
                stroke(cupPath, theme.eye, 0.6, unit * 0.02f)
                val beat = (0.3 + 0.7 * abs(sin(time * 4 + side))).toFloat()
                val cx = cup.centerX()
                val cy = cup.centerY()
                val led = RectF(cx - unit * 0.025f, cy - unit * 0.12f * beat, cx + unit * 0.025f, cy + unit * 0.12f * beat)
                fill(Path().apply { addRoundRect(led, unit * 0.02f, unit * 0.02f, Path.Direction.CW) }, theme.eye, 0.9)
            }
        }
        Accessory.Halo -> {
            val bob = (sin(time * 1.6) * unit * 0.025).toFloat()
            val y = top - unit * 0.3f + bob
            val ring = Path().apply { addOval(RectF(-unit * 0.5f, y, unit * 0.5f, y + unit * 0.2f), Path.Direction.CW) }
            glowStroke(ring, gold, 0.9, unit * 0.06f, unit * 0.07f)
            stroke(ring, gold, 1.0, unit * 0.035f)
        }
        Accessory.Crown -> {
            val w = unit * 0.62f
            val h = unit * 0.3f
            val y0 = top + unit * 0.02f
            val c = Path()
            c.moveTo(-w / 2, y0)
            c.lineTo(-w / 2, y0 - h * 0.75f)
            c.lineTo(-w / 4, y0 - h * 0.35f)
            c.lineTo(0f, y0 - h)
            c.lineTo(w / 4, y0 - h * 0.35f)
            c.lineTo(w / 2, y0 - h * 0.75f)
            c.lineTo(w / 2, y0)
            c.close()
            glowFill(c, gold, 0.6 + 0.2 * sin(time * 2), unit * 0.08f)
            fillLinear(c, 0f, y0 - h, 0f, y0, argb(gold, 1.0), argb(gold, 0.7))
            val gem = unit * 0.05f
            val gy = y0 - h * 0.42f
            fill(Path().apply { addOval(RectF(-gem, gy - gem, gem, gy + gem), Path.Direction.CW) }, theme.accent)
        }
    }
}
