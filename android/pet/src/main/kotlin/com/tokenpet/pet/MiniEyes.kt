package com.tokenpet.pet

import android.os.Build
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlurEffect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.asComposePath
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 小眼睛的表情档位，和 iOS 的 MiniEyes.Mood 对应 */
object MiniEyesMood {
    const val NORMAL = 0 // 平常
    const val HAPPY = 1 // 开心（眯成弧）
    const val WORRIED = 2 // 着急（往下压）
    const val FOCUS = 3 // 专注（半眯、眼珠看右上）
    const val STARE = 4 // 瞪眼（睁圆、瞳孔缩小）
    const val GLITCH = 5 // 故障（一只眼错位闪红）
    const val SLEEP = 6 // 闭眼（一条线）

    /** 按额度紧张程度挑表情 */
    fun forQuota(worstUsed: Double): Int = if (worstUsed >= 85) WORRIED else NORMAL

    /** 按 AI 会话状态挑表情（working / needsAction / failed / stalled / idle） */
    fun forSession(sessionState: String?): Int? = when (sessionState) {
        "working" -> FOCUS
        "needsAction" -> STARE
        "failed" -> GLITCH
        "stalled" -> WORRIED
        else -> null
    }
}

/**
 * 状态条、会话列表、设置页用的静态小眼睛，只用基本图形画。
 * style 是造型的 raw（visor / core / pixel / ring / cat / crt / mecha），mood 取值见 [MiniEyesMood]。
 */
@Composable
fun MiniEyes(
    style: String = "visor",
    color: Color = Color.Cyan,
    mood: Int = MiniEyesMood.NORMAL,
    glow: Boolean = true,
    modifier: Modifier = Modifier,
) {
    Box(modifier) {
        // 发光：同样的眼睛模糊后垫在下面（模糊要 Android 12 以上，老系统不画这层）
        if (glow && Build.VERSION.SDK_INT >= 31) {
            Canvas(
                Modifier.fillMaxSize().graphicsLayer {
                    val r = min(size.width, size.height) * 0.12f
                    renderEffect = if (r > 0.5f) BlurEffect(r, r, TileMode.Decal) else null
                    alpha = if (mood == MiniEyesMood.SLEEP) 0.3f else 0.7f
                    clip = false
                },
            ) { drawMiniEyes(style, color, mood) }
        }
        Canvas(Modifier.fillMaxSize()) { drawMiniEyes(style, color, mood) }
    }
}

private val ghostRed = Color(0xFFFF3B30).copy(alpha = 0.7f)
private val pupilBlack = Color.Black

/** 在当前绘制区域里画一副小眼睛 */
fun DrawScope.drawMiniEyes(style: String, color: Color, mood: Int) {
    val w = size.width
    val h = size.height
    val cx = w / 2
    val cy = h / 2
    if (style == "core") {
        val d = min(w, h) * 0.9f
        if (mood == MiniEyesMood.GLITCH) {
            glitched(cx, cy, d, d, { miniCore(cx, cy, d, ghostRed, mood) }, { miniCore(cx, cy, d, color, mood) })
        } else {
            miniCore(cx, cy, d, color, mood)
        }
        return
    }
    val ew = w * 0.3f
    val ehFull = h * 0.82f
    val spacing = w * 0.18f
    val fw = eyeFrameWidth(style, ew, ehFull, mood)
    val rightW = if (mood == MiniEyesMood.GLITCH) ew else fw
    val total = fw + spacing + rightW
    val lx = cx - total / 2 + fw / 2
    val rx = cx + total / 2 - rightW / 2
    miniEye(style, lx, cy, ew, ehFull, color, mood)
    if (mood == MiniEyesMood.GLITCH) {
        glitched(rx, cy, ew, ehFull, { miniEye(style, rx, cy, ew, ehFull, ghostRed, mood) }, { miniEye(style, rx, cy, ew, ehFull, color, mood) })
    } else {
        miniEye(style, rx, cy, ew, ehFull, color, mood)
    }
}

/** 故障：横切三段错开，后面垫一层偏红的残影 */
private fun DrawScope.glitched(cx: Float, cy: Float, w: Float, h: Float, ghost: DrawScope.() -> Unit, eye: DrawScope.() -> Unit) {
    translate(w * 0.12f, -h * 0.04f) { ghost() }
    val shifts = floatArrayOf(-w * 0.14f, w * 0.08f, -w * 0.04f)
    val top = cy - h / 2
    for (i in 0..2) {
        translate(shifts[i], 0f) {
            clipRect(cx - w, top + h / 3 * i, cx + w, top + h / 3 * (i + 1)) { eye() }
        }
    }
}

// ---- 单眼核心

private fun DrawScope.miniCore(cx: Float, cy0: Float, d: Float, color: Color, mood: Int) {
    val irisH = when (mood) {
        MiniEyesMood.HAPPY -> 0.2f
        MiniEyesMood.WORRIED -> 0.4f
        MiniEyesMood.FOCUS -> 0.42f
        MiniEyesMood.SLEEP -> 0.07f
        else -> 0.62f
    }
    val stare = mood == MiniEyesMood.STARE
    val irisW = if (stare) 0.72f else 0.62f
    val pupil = if (stare) 0.08f else 0.18f
    val cy = cy0 + (if (mood == MiniEyesMood.SLEEP) d * 0.12f else 0f)
    drawCircle(color.copy(alpha = color.alpha * (if (stare) 0.85f else 0.5f)), d / 2, Offset(cx, cy), style = Stroke(d * (if (stare) 0.09f else 0.06f)))
    capsule(cx, cy, d * irisW, d * irisH, color)
    if (mood != MiniEyesMood.HAPPY && mood != MiniEyesMood.SLEEP) {
        val focus = mood == MiniEyesMood.FOCUS
        drawCircle(
            pupilBlack.copy(alpha = 0.85f), d * pupil / 2,
            Offset(cx + (if (focus) d * 0.16f else 0f), cy + (if (focus) -d * 0.04f else 0f)),
        )
    }
}

// ---- 双眼

private fun eyeHeight(h: Float, mood: Int): Float = when (mood) {
    MiniEyesMood.HAPPY -> h * 0.3f
    MiniEyesMood.WORRIED -> h * 0.55f
    MiniEyesMood.FOCUS -> h * 0.6f
    MiniEyesMood.SLEEP -> h * 0.12f
    else -> h
}

private fun pixelRows(mood: Int): Int = when (mood) {
    MiniEyesMood.HAPPY -> 2
    MiniEyesMood.WORRIED -> 3
    MiniEyesMood.FOCUS -> 3
    MiniEyesMood.SLEEP -> 1
    else -> 5
}

/** 这只眼睛在横排里占多宽 */
private fun eyeFrameWidth(style: String, w: Float, h: Float, mood: Int): Float {
    val stare = mood == MiniEyesMood.STARE
    return when (style) {
        "pixel" -> min(w / 4, eyeHeight(h, mood) / pixelRows(mood)) * 3.82f
        "cat" -> w * 1.25f
        "crt" -> if (stare) w * 1.1f else w
        "mecha" -> w * 1.2f
        "ring" -> w
        else -> if (stare) w * 1.08f else w
    }
}

private fun DrawScope.miniEye(style: String, cx: Float, cy0: Float, w: Float, h: Float, color: Color, mood: Int) {
    val eh = eyeHeight(h, mood)
    // 闭眼、专注时贴着下沿，像眼皮压下来
    val drop = if (mood == MiniEyesMood.SLEEP) (h - eh) * 0.45f else if (mood == MiniEyesMood.FOCUS) (h - eh) * 0.3f else 0f
    val cy = cy0 + drop
    when (style) {
        "ring" -> ringEye(cx, cy, w, eh, color, mood)
        "pixel" -> pixelEye(cx, cy, w, eh, color, mood)
        "cat" -> catEye(cx, cy, w, eh, color, mood)
        "crt" -> crtEye(cx, cy, w, eh, color, mood)
        "mecha" -> mechaEye(cx, cy, w, eh, color, mood)
        else -> visorEye(cx, cy, w, eh, color, mood)
    }
}

private fun DrawScope.roundRect(cx: Float, cy: Float, w: Float, h: Float, r: Float, color: Color, stroke: Float = 0f) {
    val rr = min(r, min(w, h) / 2)
    drawRoundRect(
        color, Offset(cx - w / 2, cy - h / 2), Size(w, h), CornerRadius(rr, rr),
        style = if (stroke > 0f) Stroke(stroke) else androidx.compose.ui.graphics.drawscope.Fill,
    )
}

private fun DrawScope.capsule(cx: Float, cy: Float, w: Float, h: Float, color: Color) =
    roundRect(cx, cy, w, h, min(w, h) / 2, color)

private fun DrawScope.visorEye(cx: Float, cy: Float, w: Float, eh: Float, color: Color, mood: Int) {
    when (mood) {
        MiniEyesMood.STARE -> {
            // 睁圆：描边的大眼 + 一个缩小的实心瞳孔
            roundRect(cx, cy, w * 1.08f, eh, w * 0.4f, color, stroke = w * 0.14f)
            drawCircle(color, w * 0.18f, Offset(cx, cy))
        }
        MiniEyesMood.FOCUS -> {
            roundRect(cx, cy, w, eh, w * 0.32f, color)
            drawCircle(pupilBlack.copy(alpha = 0.75f), w * 0.15f, Offset(cx + w / 2 - w * 0.15f - w * 0.1f, cy - eh / 2 + w * 0.15f + w * 0.08f))
        }
        else -> {
            roundRect(cx, cy, w, eh, w * 0.32f, color)
            if (mood != MiniEyesMood.HAPPY && mood != MiniEyesMood.SLEEP) {
                drawCircle(Color.White.copy(alpha = 0.85f), w * 0.1f, Offset(cx + w / 2 - w * 0.1f - w * 0.2f, cy - eh / 2 + w * 0.1f + w * 0.16f))
            }
        }
    }
}

/** 猫眼：杏仁形 + 竖瞳。瞪眼时瞳孔缩成一条细缝 */
private fun DrawScope.catEye(cx: Float, cy: Float, w: Float, eh: Float, color: Color, mood: Int) {
    val closed = mood == MiniEyesMood.HAPPY || mood == MiniEyesMood.SLEEP
    val fw = w * 1.25f
    val fh = if (closed) eh else eh * 0.8f
    if (closed) {
        capsule(cx, cy, fw, fh, color)
        return
    }
    val p = android.graphics.Path()
    p.moveTo(cx - fw / 2, cy)
    p.quadTo(cx, cy - fh / 2 - fh / 2, cx + fw / 2, cy)
    p.quadTo(cx, cy + fh / 2 + fh / 2, cx - fw / 2, cy)
    p.close()
    drawPath(p.asComposePath(), color)
    capsule(
        cx + (if (mood == MiniEyesMood.FOCUS) w * 0.16f else 0f), cy,
        w * (if (mood == MiniEyesMood.STARE) 0.07f else 0.16f), eh * 0.62f, pupilBlack.copy(alpha = 0.8f),
    )
}

/** 扫描线：方一点的眼睛，被横条切开 */
private fun DrawScope.crtEye(cx: Float, cy: Float, w: Float, eh: Float, color: Color, mood: Int) {
    val bars = max(1, (eh / (w * 0.26f)).roundToInt())
    val gap = eh / bars * 0.34f
    val barH = (eh - gap * (bars - 1)) / bars
    val fw = if (mood == MiniEyesMood.STARE) w * 1.1f else w
    val r = min(w * 0.16f, min(fw, eh) / 2)
    val clip = android.graphics.Path().apply {
        addRoundRect(cx - fw / 2, cy - eh / 2, cx + fw / 2, cy + eh / 2, r, r, android.graphics.Path.Direction.CW)
    }
    clipPath(clip.asComposePath()) {
        for (i in 0 until bars) {
            val top = cy - eh / 2 + i * (barH + gap)
            drawRect(
                color.copy(alpha = color.alpha * (if (mood == MiniEyesMood.FOCUS && i == 0) 0.35f else 1f)),
                Offset(cx - fw / 2, top), Size(fw, barH),
            )
        }
    }
}

/** 机甲：右上、左下切角的多边形眼 */
private fun DrawScope.mechaEye(cx: Float, cy: Float, w: Float, eh: Float, color: Color, mood: Int) {
    val fw = w * 1.2f
    val fh = if (mood == MiniEyesMood.STARE) eh * 0.9f else eh * 0.72f
    val l = cx - fw / 2
    val t = cy - fh / 2
    val r = cx + fw / 2
    val b = cy + fh / 2
    val k = min(fw, fh) * 0.36f
    val p = android.graphics.Path()
    p.moveTo(l, t)
    p.lineTo(r - k, t)
    p.lineTo(r, t + k)
    p.lineTo(r, b)
    p.lineTo(l + k, b)
    p.lineTo(l, b - k)
    p.close()
    drawPath(p.asComposePath(), color)
    if (mood != MiniEyesMood.HAPPY && mood != MiniEyesMood.SLEEP) {
        val sx = cx + (if (mood == MiniEyesMood.FOCUS) w * 0.3f else w * 0.18f)
        drawRect(pupilBlack.copy(alpha = 0.8f), Offset(sx - w * 0.05f, t), Size(w * 0.1f, fh))
    }
}

private fun DrawScope.ringEye(cx: Float, cy: Float, w: Float, eh: Float, color: Color, mood: Int) {
    val stare = mood == MiniEyesMood.STARE
    val lw = w * (if (stare) 0.2f else 0.16f)
    val dot = if (stare) w * 0.14f else w * 0.28f
    if (mood == MiniEyesMood.SLEEP) {
        capsule(cx, cy, w, eh, color)
        return
    }
    roundRect(cx, cy, w, eh, w * 0.3f, color, stroke = lw)
    val focus = mood == MiniEyesMood.FOCUS
    drawCircle(color, dot / 2, Offset(cx + (if (focus) w * 0.18f else 0f), cy + (if (focus) -eh * 0.1f else 0f)))
}

private fun DrawScope.pixelEye(cx: Float, cy: Float, w: Float, eh: Float, color: Color, mood: Int) {
    // 4 列的小点阵，每档用不同的行数和空格
    val cols = 4
    val rows = pixelRows(mood)
    val cell = min(w / cols, eh / rows)
    val dot = cell * 0.82f
    val gap = cell * 0.18f
    val totalW = cols * dot + (cols - 1) * gap
    val totalH = rows * dot + (rows - 1) * gap
    for (r in 0 until rows) {
        for (c in 0 until cols) {
            val x = cx - totalW / 2 + c * (dot + gap)
            val y = cy - totalH / 2 + r * (dot + gap)
            drawRoundRect(
                color.copy(alpha = color.alpha * (if (pixelOn(mood, r, c)) 1f else 0.12f)),
                Offset(x, y), Size(dot, dot), CornerRadius(cell * 0.15f, cell * 0.15f),
            )
        }
    }
}

private fun pixelOn(mood: Int, r: Int, c: Int): Boolean = when (mood) {
    MiniEyesMood.FOCUS -> !(r == 0 && c == 2) // 右上缺一格，像眼珠看过去
    MiniEyesMood.STARE -> !(r in 1..3 && c in 1..2) || (r == 2 && c == 1) // 空心大眼 + 一点瞳孔
    else -> true
}
