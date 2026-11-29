package com.tokenpet.pet

import android.animation.ValueAnimator
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Region
import android.graphics.Shader
import android.graphics.Typeface
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import com.tokenpet.core.EyeEffect
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Theme
import com.tokenpet.core.hex
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** 眼睛的底形。表情的眼皮、泪滴都在这个底形上切 */
enum class EyeForm { Capsule, Almond, Block, Hex }

val PetStyle.form: EyeForm
    get() = when (this) {
        PetStyle.Cat -> EyeForm.Almond
        PetStyle.Crt -> EyeForm.Block
        PetStyle.Mecha -> EyeForm.Hex
        else -> EyeForm.Capsule
    }

/** 在 Compose 的 Canvas 里画一帧宠物，铺满整个绘制区域 */
fun DrawScope.drawPet(
    f: PetFrame, theme: Theme, style: PetStyle,
    minimal: Boolean = false, accessory: Accessory = Accessory.None, pure: Boolean = false,
) {
    drawIntoCanvas {
        PetRenderer.draw(it.nativeCanvas, size.width, size.height, f, theme, style, minimal, accessory, pure, density)
    }
}

/** 画笔：把填充、描边、发光、文字这些常用画法包一层。只在主线程用 */
internal class Pen(val c: Canvas) {
    private val p = Paint(Paint.ANTI_ALIAS_FLAG)

    /** 整体透明度，后面画的东西都乘上它 */
    var opacity = 1.0

    fun argb(color: Color, a: Double = 1.0): Int =
        color.copy(alpha = (color.alpha * a * opacity).toFloat().coerceIn(0f, 1f)).toArgb()

    private fun prep(style: Paint.Style, argb: Int): Paint {
        p.reset()
        p.isAntiAlias = true
        p.style = style
        p.color = argb
        return p
    }

    fun fill(path: Path, color: Color, a: Double = 1.0, screen: Boolean = false) {
        prep(Paint.Style.FILL, argb(color, a))
        if (screen) p.xfermode = SCREEN
        c.drawPath(path, p)
    }

    fun rect(l: Float, t: Float, r: Float, b: Float, color: Color, a: Double = 1.0) {
        prep(Paint.Style.FILL, argb(color, a))
        c.drawRect(l, t, r, b, p)
    }

    fun oval(cx: Float, cy: Float, rx: Float, ry: Float, color: Color, a: Double = 1.0, blur: Float = 0f) {
        prep(Paint.Style.FILL, argb(color, a))
        if (blur > 0f) p.maskFilter = blurFilter(blur)
        c.drawOval(cx - rx, cy - ry, cx + rx, cy + ry, p)
    }

    fun fillShader(path: Path, shader: Shader) {
        prep(Paint.Style.FILL, -1)
        p.alpha = (255 * opacity).toInt().coerceIn(0, 255)
        p.shader = shader
        c.drawPath(path, p)
    }

    fun fillLinear(path: Path, x0: Float, y0: Float, x1: Float, y1: Float, c0: Int, c1: Int) {
        fillShader(path, LinearGradient(x0, y0, x1, y1, c0, c1, Shader.TileMode.CLAMP))
    }

    fun stroke(path: Path, color: Color, a: Double, width: Float, round: Boolean = false) {
        prep(Paint.Style.STROKE, argb(color, a))
        p.strokeWidth = width
        if (round) {
            p.strokeCap = Paint.Cap.ROUND
            p.strokeJoin = Paint.Join.ROUND
        }
        c.drawPath(path, p)
    }

    fun strokeShader(path: Path, shader: Shader, width: Float) {
        prep(Paint.Style.STROKE, -1)
        p.alpha = (255 * opacity).toInt().coerceIn(0, 255)
        p.shader = shader
        p.strokeWidth = width
        c.drawPath(path, p)
    }

    /** 模糊的填充，垫在实心图形下面当发光 */
    fun glowFill(path: Path, color: Color, a: Double, blur: Float) {
        prep(Paint.Style.FILL, argb(color, a))
        p.maskFilter = blurFilter(blur)
        c.drawPath(path, p)
    }

    fun glowStroke(path: Path, color: Color, a: Double, width: Float, blur: Float) {
        prep(Paint.Style.STROKE, argb(color, a))
        p.strokeWidth = width
        p.maskFilter = blurFilter(blur)
        c.drawPath(path, p)
    }

    /** 一批小方点（LED 点阵的灭灯） */
    fun points(pts: FloatArray, count: Int, size: Float, color: Color, a: Double) {
        if (count <= 0) return
        prep(Paint.Style.STROKE, argb(color, a))
        p.isAntiAlias = false
        p.strokeWidth = size
        p.strokeCap = Paint.Cap.SQUARE
        c.drawPoints(pts, 0, count, p)
    }

    /** 画一行字，(x, y) 是垂直居中的锚点；align 决定 x 是中心、左边还是右边 */
    fun text(
        s: String, x: Float, y: Float, size: Float, color: Color, a: Double = 1.0, bold: Boolean = true, blur: Float = 0f,
        align: Paint.Align = Paint.Align.CENTER, mono: Boolean = false,
    ) {
        prep(Paint.Style.FILL, argb(color, a))
        p.textSize = size
        p.textAlign = align
        p.typeface = if (mono) Typeface.MONOSPACE else if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        if (blur > 0f) p.maskFilter = blurFilter(blur)
        c.drawText(s, x, y - (p.ascent() + p.descent()) / 2, p)
    }

    companion object {
        private val SCREEN = PorterDuffXfermode(PorterDuff.Mode.SCREEN)
        private val filters = HashMap<Int, BlurMaskFilter>()

        /** radius 按 iOS 的高斯模糊半径给，这里换算成 BlurMaskFilter 的半径；按半像素取整后缓存 */
        fun blurFilter(radius: Float): BlurMaskFilter {
            val key = max(1, (radius * 1.7f * 2).toInt())
            return filters.getOrPut(key) { BlurMaskFilter(key / 2f, BlurMaskFilter.Blur.NORMAL) }
        }
    }
}

/** 把 PetFrame 画出来。各种造型共用一套“眼睛形状”，只是底形和上色方式不同 */
object PetRenderer {
    /** 宠物半宽：留出上方给金币、爱心飞 */
    fun petUnit(width: Float, height: Float, minimal: Boolean = false): Float =
        if (minimal) min(width * 0.5f, height * 0.95f) else min(width * 0.36f, height * 0.34f)

    /** 眼里画高光的表情 */
    val sparkleMoods: Set<Mood> = setOf(
        Mood.Idle, Mood.Surprised, Mood.Thinking, Mood.Excited, Mood.Scared, Mood.Confused, Mood.Sad, Mood.Cry, Mood.Suspicious,
    )

    private val ringishMoods = setOf(
        Mood.Idle, Mood.Surprised, Mood.Thinking, Mood.Worried, Mood.Smug, Mood.Sleepy, Mood.Angry, Mood.Annoyed, Mood.Bored,
        Mood.Sad, Mood.Cry, Mood.Excited, Mood.Focused, Mood.Suspicious, Mood.Scared, Mood.Confused,
    )
    private val irisMoods = setOf(
        Mood.Idle, Mood.Surprised, Mood.Thinking, Mood.Worried, Mood.Smug, Mood.Angry, Mood.Sleepy, Mood.Annoyed, Mood.Bored,
        Mood.Sad, Mood.Cry, Mood.Excited, Mood.Focused, Mood.Suspicious, Mood.Confused,
    )
    private val blushMoods = setOf(Mood.Love, Mood.Happy, Mood.Shy, Mood.Giggle, Mood.Excited)

    private val glitchRed = hex(0xFF2D55)
    private val glitchCyan = hex(0x00E5FF)
    private val confettiGreen = hex(0x3DFF8A)
    private val confettiOrange = hex(0xFF8A3D)

    /** LED 灭灯的坐标缓冲，免得每帧重新分配 */
    private var offBuf = FloatArray(4096)
    private var twinkleBuf = FloatArray(256)
    private val strokePaint = Paint(Paint.ANTI_ALIAS_FLAG)

    private fun deg(rad: Double): Float = (rad * 180 / PI).toFloat()

    /**
     * 往原生画布上画一帧，铺满 width × height。
     * pure：纯净版，只画两只眼睛本身——不画点阵底板、粒子、掉线噪点。
     * density：屏幕密度，只有简洁模式的像素点阵用它定最小格子。
     */
    fun draw(
        canvas: Canvas, width: Float, height: Float, frame: PetFrame, theme: Theme, style: PetStyle,
        minimal: Boolean = false, accessory: Accessory = Accessory.None, pure: Boolean = false, density: Float = 1f,
    ) {
        val unit = petUnit(width, height, minimal) // 宠物半宽
        if (unit <= 0f) return
        // 表情过渡：旧表情先合上，再睁成新表情，中间不硬切
        var f = frame
        val pm = f.prevMood
        if (f.blend < 1 && pm != null) {
            val k = f.blend
            val s = if (k < 0.5) 1 - k * 2 else k * 2 - 1
            val e = s * s * (3 - 2 * s)
            f = f.copy(mood = if (k < 0.5) pm else f.mood, squeeze = max(0.05, e), open = min(f.open, max(0.06, e * 1.5)))
        }
        val cx = width / 2
        val cy = height / 2 + (f.bob * unit * (if (minimal) 0.4 else 1.0)).toFloat()
        // 整块画布在宠物坐标系里的范围（简洁模式下像素点阵铺满全屏用）
        val area = RectF(-cx, -cy, width - cx, height - cy)
        val pen = Pen(canvas)

        // 地面光晕
        if (!minimal) {
            val shadowW = (unit * 1.5 * (1 - f.bob * 2)).toFloat()
            if (shadowW > 1f) {
                val oval = Path().apply {
                    addOval(RectF(width / 2 - shadowW / 2, height / 2 + unit * 0.98f, width / 2 + shadowW / 2, height / 2 + unit * 1.14f), Path.Direction.CW)
                }
                pen.fillShader(
                    oval,
                    RadialGradient(
                        width / 2, height / 2 + unit * 1.06f, shadowW / 2,
                        pen.argb(theme.eye, if (theme.isLight) 0.18 else 0.22), pen.argb(theme.eye, 0.0), Shader.TileMode.CLAMP,
                    ),
                )
            }
        }

        canvas.save()
        canvas.translate(cx, cy)
        canvas.rotate(deg(f.tiltAngle))
        canvas.scale(f.squashX.toFloat(), f.squashY.toFloat())

        // 纯净版没有边框，要你处理时让眼睛自己在主色和警示色之间呼吸
        val th = if (pure && f.alert > 0) theme.copy(eye2 = null, effect = EyeEffect.None, eye = if (f.alert > 0.5) theme.warn else theme.eye) else theme
        when (style) {
            PetStyle.Ring -> drawRing(pen, unit, f, th, minimal, pure)
            PetStyle.Core -> drawCore(pen, unit, f, th, pure)
            else -> drawVisor(pen, unit, f, th, style, minimal, area, pure, density)
        }
        // 简洁模式只剩眼睛，不戴饰品
        if (!minimal) pen.drawAccessory(accessory, unit, style, f, theme)

        // 故障闪烁：红青两色错位重影
        if (f.glitch > 0 && style != PetStyle.Core && !pure) {
            val eyes = eyePaths(unit, f, style.form)
            val dy = (((f.time * 97).toInt() % 7) - 3) * unit * 0.004f
            for (i in 0..1) {
                val dx = (unit * 0.05 * f.glitch).toFloat() * (if (i == 0) 1 else -1)
                canvas.save()
                canvas.translate(dx, dy)
                for (e in eyes) pen.fill(e, if (i == 0) glitchRed else glitchCyan, 0.55 * f.glitch, screen = true)
                canvas.restore()
            }
        }
        // 掉线：雪花噪点横线
        if (f.offline && !pure) {
            val r = if (minimal) area else plateRect(unit)
            var seed = (f.time * 20).toLong()
            for (i in 0 until 6) {
                seed = (seed * 1103515245L + 12345L) and 0x7fffffffL
                val y = r.top + (seed % 1000) / 1000f * r.height()
                pen.rect(r.left + unit * 0.1f, y, r.right - unit * 0.1f, y + unit * 0.008f, theme.eye, 0.18)
            }
        }
        canvas.restore()

        if (!pure) drawParticles(pen, cx, cy, unit, f, theme)

        // 需要操作：边框跟着呼吸闪
        if (f.alert > 0 && !pure) {
            val r = if (minimal) RectF(area).apply { inset(unit * 0.04f, unit * 0.04f) } else plateRect(unit).apply { inset(-unit * 0.05f, -unit * 0.05f) }
            val rad = if (minimal) unit * 0.12f else unit * 0.5f
            val border = Path().apply { addRoundRect(r, rad, rad, Path.Direction.CW) }
            canvas.save()
            canvas.translate(cx, cy)
            pen.glowStroke(border, theme.warn, 0.55 * f.alert, unit * 0.05f, unit * 0.06f)
            pen.stroke(border, theme.warn, 0.8 * f.alert, unit * 0.012f)
            canvas.restore()
        }
        if (!pure && f.satellites.isNotEmpty()) drawSatellites(pen, cx, cy, unit, f, theme, minimal)
    }

    /** 卫星：每个活跃会话一颗。颜色 = 工具，动作 = 状态。简洁模式缩成眼睛下方一排小点 */
    private fun drawSatellites(pen: Pen, cx: Float, cy: Float, unit: Float, f: PetFrame, theme: Theme, minimal: Boolean) {
        val n = f.satellites.size
        f.satellites.forEachIndexed { i, s ->
            val px: Float
            val py: Float
            if (minimal) {
                val gap = unit * 0.09f
                px = cx + (i - (n - 1) / 2f) * gap
                py = cy + unit * 0.62f
            } else {
                val speed = if (s.mode == Satellite.Mode.Working) 0.55 else 0.0
                val a = f.time * speed + i.toDouble() / n * 2 * PI - PI / 2
                px = cx + (cos(a) * unit * 1.22).toFloat()
                py = cy + (sin(a) * unit * 0.92).toFloat()
            }
            var color = s.color
            var r = unit * (if (minimal) 0.022f else 0.035f)
            var alpha = 1.0
            when (s.mode) {
                Satellite.Mode.Working -> alpha = 0.75 + 0.25 * sin(f.time * 3 + i)
                Satellite.Mode.Needs -> {
                    alpha = 0.35 + 0.65 * (if (sin(f.time * 12) > 0) 1 else 0)
                    r *= 1.3f
                }
                Satellite.Mode.Failed -> color = theme.warn
                Satellite.Mode.Stalled -> alpha = 0.4
            }
            pen.opacity = alpha
            pen.oval(px, py, r, r, color, 0.8, blur = r * 1.2f)
            pen.oval(px, py, r, r, color)
            if (s.count > 1) pen.text(s.count.toString(), px, py, r * 1.6f, theme.plate)
            pen.opacity = 1.0
        }
    }

    // ---- 面罩 / 像素

    private fun plateRect(unit: Float): RectF = RectF(-unit, -unit * 0.72f, unit, unit * 0.72f)

    /** 面板外形：机甲是切角的，扫描线更方，其余是大圆角 */
    private fun platePath(unit: Float, style: PetStyle): Path {
        val r = plateRect(unit)
        val p = Path()
        when (style) {
            PetStyle.Mecha -> {
                val k = r.height() * 0.24f
                val j = r.height() * 0.08f
                p.moveTo(r.left + k, r.top)
                p.lineTo(r.right - j, r.top)
                p.lineTo(r.right, r.top + j)
                p.lineTo(r.right, r.bottom - k)
                p.lineTo(r.right - k, r.bottom)
                p.lineTo(r.left + j, r.bottom)
                p.lineTo(r.left, r.bottom - j)
                p.lineTo(r.left, r.top + k)
                p.close()
            }
            PetStyle.Crt -> p.addRoundRect(r, unit * 0.2f, unit * 0.2f, Path.Direction.CW)
            else -> p.addRoundRect(r, unit * 0.46f, unit * 0.46f, Path.Direction.CW)
        }
        return p
    }

    private fun drawPlate(pen: Pen, unit: Float, f: PetFrame, theme: Theme, style: PetStyle = PetStyle.Visor): Path {
        val r = plateRect(unit)
        val plate = platePath(unit, style)
        if (style == PetStyle.Cat) { // 猫耳：垫在面板后面
            for (s in floatArrayOf(-1f, 1f)) {
                val ear = Path()
                ear.moveTo(s * unit * 0.84f, -unit * 0.40f)
                ear.lineTo(s * unit * 0.72f, -unit * 1.0f)
                ear.lineTo(s * unit * 0.28f, -unit * 0.66f)
                ear.close()
                pen.fill(ear, theme.plate, 0.96)
                pen.stroke(ear, theme.eye, 0.55, unit * 0.018f, round = true)
            }
        }
        // 外发光
        pen.glowStroke(plate, theme.eye, 0.35 * f.glow, unit * 0.05f, unit * 0.12f)
        pen.fillLinear(plate, 0f, r.top, 0f, r.bottom, pen.argb(theme.plate, 0.98), pen.argb(theme.plate, 0.9))
        // 玻璃高光
        if (style != PetStyle.Mecha) {
            val hr = RectF(r).apply {
                inset(unit * 0.08f, unit * 0.06f)
                offset(0f, -unit * 0.03f)
            }
            val rad = unit * (if (style == PetStyle.Crt) 0.16f else 0.4f)
            val hi = Path().apply { addRoundRect(hr, rad, rad, Path.Direction.CW) }
            pen.strokeShader(
                hi,
                LinearGradient(0f, r.top, 0f, r.centerY(), pen.argb(Color.White, 0.14), pen.argb(Color.White, 0.0), Shader.TileMode.CLAMP),
                unit * 0.015f,
            )
        }
        pen.stroke(plate, theme.eye, 0.55, unit * 0.018f, round = true)
        return plate
    }

    private fun fillEye(pen: Pen, path: Path, unit: Float, f: PetFrame, theme: Theme, alpha: Double = 1.0) {
        val second = requireNotNull(theme.eye2)
        val animated = ValueAnimator.areAnimatorsEnabled()
        val colors = Shader.TileMode.CLAMP
        val primary = pen.argb(theme.eye, alpha)
        val secondary = pen.argb(second, alpha)
        if (theme.effect == EyeEffect.Holo) {
            val m = (0.5 + 0.28 * sin(if (animated) f.time * 1.3 else 0.0)).toFloat()
            pen.fillShader(path, LinearGradient(-unit * 0.8f, -unit * 0.4f, unit * 0.8f, unit * 0.4f,
                intArrayOf(primary, secondary, pen.argb(hex(0xFF7AD9), alpha), secondary, primary),
                floatArrayOf(0f, max(0.05f, m - 0.22f), m, min(0.95f, m + 0.22f), 1f), colors))
        } else {
            pen.fillLinear(path, 0f, -unit * 0.32f, 0f, unit * 0.32f, primary, secondary)
            if (theme.effect == EyeEffect.Shine && animated) {
                val x = (((f.time * 0.45) % 1) * 2.6 - 1.4).toFloat() * unit
                pen.fillShader(path, LinearGradient(x, 0f, x + unit * 0.28f, unit * 0.16f,
                    intArrayOf(0x00ffffff, pen.argb(Color.White, 0.9 * alpha), 0x00ffffff), null, colors))
            }
        }
    }

    private val rainGlyphs = "01ｱｲｳｴｵｶｷｸ<>/{}".map { it.toString() }

    private fun drawAtmosphere(pen: Pen, mask: Path, unit: Float, f: PetFrame, theme: Theme) {
        if (theme.effect != EyeEffect.Rain && theme.effect != EyeEffect.Ember || !ValueAnimator.areAnimatorsEnabled()) return
        pen.c.save()
        pen.c.clipPath(mask)
        if (theme.effect == EyeEffect.Rain) {
            val fontSize = unit * 0.083f
            for (i in 0 until 15) {
                val speed = 0.25 + (i * 37 % 10) / 22.0
                val head = (f.time * speed + (i * 0.37) % 1) % 1.5
                val x = unit * ((i + 0.5f) * 2 / 15 - 1)
                for (j in 0 until 7) {
                    val y = unit * (head * 1.44 - 0.72).toFloat() - j * fontSize * 1.15f
                    if (abs(y) > unit * 0.75f) continue
                    val glyph = rainGlyphs[(i * 8 + j * 3 + (f.time * 6).toInt()) % rainGlyphs.size]
                    pen.text(glyph, x, y, fontSize, theme.eye, (if (j == 0) 0.75 else 0.32) * (1 - j / 7.0), mono = true)
                }
            }
        } else {
            val second = requireNotNull(theme.eye2)
            for (i in 0 until 10) {
                val phase = (f.time * (0.33 + i % 3 * 0.07) + i * 0.37) % 1
                val x = unit * ((i * 7 % 10) * 0.17 - 0.76 + 0.08 * sin(phase * 5 + i)).toFloat()
                val y = unit * (0.65 - phase * 1.25).toFloat()
                val side = unit * (0.014f + i % 3 * 0.006f)
                val spark = rectPath(x, y, side, side)
                pen.glowFill(spark, second, sin(phase * PI), side)
                pen.fill(spark, second, sin(phase * PI))
            }
        }
        pen.c.restore()
    }

    private fun drawVisor(pen: Pen, unit: Float, f: PetFrame, theme: Theme, style: PetStyle, minimal: Boolean, area: RectF, pure: Boolean, density: Float) {
        val c = pen.c
        val pixel = style == PetStyle.Pixel
        // 简洁模式不画面罩，眼睛直接浮在背景上
        val plate = if (minimal) Path().apply { addRect(area, Path.Direction.CW) } else drawPlate(pen, unit, f, theme, style)
        val eyes = eyePaths(unit, f, style.form)
        val color = theme.eye
        val ca = if (f.offline) 0.55 else 1.0
        val time = f.time

        c.save()
        c.clipPath(plate)
        if (!pure && theme.eye2 != null) drawAtmosphere(pen, platePath(unit, style), unit, f, theme)

        if (pixel) {
            val ledArea = if (minimal) area else plateRect(unit).apply { inset(unit * 0.1f, unit * 0.08f) }
            drawLED(pen, unit, eyes, theme, ca, f, ledArea, minimal, pure, density)
        } else {
            for (e in eyes) {
                pen.glowFill(e, color, ca * 0.85 * f.glow, unit * 0.09f)
                val c0 = pen.argb(color, ca)
                val c1 = pen.argb(color, ca * 0.78)
                if (style == PetStyle.Crt) {
                    // 扫描线眼：横条往下滚，两侧带一层重影
                    val per = unit * 0.075f
                    val off = ((time * 1.4) % 1.0).toFloat() * per
                    val b = RectF()
                    e.computeBounds(b, true)
                    val stripes = Path()
                    var y = b.top - per + off
                    while (y < b.bottom) {
                        stripes.addRect(b.left - unit * 0.05f, y, b.right + unit * 0.05f, y + per * 0.36f, Path.Direction.CW)
                        y += per
                    }
                    val jump = if (sin(time * 1.7) > 0.985) unit * 0.06f else 0f // 偶尔错位闪一下
                    for (dx in floatArrayOf(-unit * 0.025f, unit * 0.025f)) {
                        c.save()
                        c.translate(dx + jump, 0f)
                        pen.fill(e, color, ca * 0.26)
                        c.restore()
                    }
                    val cut = Path(e)
                    cut.op(stripes, Path.Op.DIFFERENCE)
                    c.save()
                    c.translate(jump, 0f)
                    if (theme.eye2 != null) fillEye(pen, cut, unit, f, theme, ca)
                    else pen.fillLinear(cut, 0f, -unit * 0.4f, 0f, unit * 0.4f, c0, c1)
                    c.restore()
                } else {
                    if (theme.eye2 != null) fillEye(pen, e, unit, f, theme, ca)
                    else pen.fillLinear(e, 0f, -unit * 0.4f, 0f, unit * 0.4f, c0, c1)
                }
            }
            // 机甲：每只眼外面套一个瞄准框
            if (style == PetStyle.Mecha && !pure) {
                val bw = unit * 0.37f
                val bh = unit * 0.33f
                val q = unit * 0.09f
                val frame = Path()
                for (side in floatArrayOf(-1f, 1f)) {
                    val ccx = side * unit * 0.46f + (f.gaze.x * unit * 0.06).toFloat()
                    val ccy = -unit * 0.02f + (f.gaze.y * unit * 0.05).toFloat()
                    for (k in 0 until 4) {
                        val ax = if (k == 0 || k == 3) -1f else 1f
                        val ay = if (k < 2) -1f else 1f
                        val px = ccx + ax * bw
                        val py = ccy + ay * bh
                        frame.moveTo(px - ax * q, py)
                        frame.lineTo(px, py)
                        frame.lineTo(px, py - ay * q)
                    }
                }
                pen.stroke(frame, theme.eye, 0.5, unit * 0.012f)
            }
            // 眼睛里的小高光，让它更“活”
            if (style == PetStyle.Visor && f.mood in sparkleMoods && f.open > 0.5) {
                for (side in doubleArrayOf(-1.0, 1.0)) {
                    if ((if (side < 0) -f.wink else f.wink) > 0.3) continue // 眨着的那只眼不画高光
                    if (f.mood == Mood.Suspicious && side > 0) continue
                    val ex = eyeCenterX(unit, f, side)
                    val ey = eyeCenterY(unit, f)
                    val s = (unit * 0.07 * f.pupil).toFloat()
                    pen.oval(ex - unit * 0.06f, ey - unit * 0.12f, s / 2, s / 2, Color.White, 0.75)
                    if (f.mood == Mood.Excited || f.mood == Mood.Cry || f.mood == Mood.Sad) { // 水汪汪：再加一颗小高光
                        val s2 = s * 0.55f
                        pen.oval(ex + unit * 0.05f, ey + unit * 0.08f, s2 / 2, s2 / 2, Color.White, 0.6)
                    }
                }
            }
        }
        // 扫描线（思考中）
        if (f.mood == Mood.Thinking && !pure) {
            val r = if (minimal) area else plateRect(unit)
            val x = r.left + r.width() * f.scan.toFloat()
            pen.rect(x - unit * 0.02f, r.top, x + unit * 0.02f, r.bottom, theme.accent, 0.7)
            val band = Path().apply { addRect(x - unit * 0.06f, r.top, x + unit * 0.06f, r.bottom, Path.Direction.CW) }
            pen.glowFill(band, theme.accent, 0.5, unit * 0.08f)
        }
        // CRT 扫描线（琥珀主题自带；扫描线造型在面板上也铺一层）
        if (theme.scanlines || (style == PetStyle.Crt && !minimal)) {
            val r = if (minimal) area else plateRect(unit)
            var y = r.top
            while (y < r.bottom) {
                pen.rect(r.left, y, r.right, y + unit * 0.012f, Color.Black, 0.35)
                y += unit * 0.035f
            }
        }
        // 脸红（被摸/开心）
        if (f.mood in blushMoods && !pure) {
            val blush = if (f.mood == Mood.Shy) 1.0 else 0.7
            for (side in floatArrayOf(-1f, 1f)) {
                pen.oval(side * unit * 0.62f, unit * 0.32f, unit * 0.14f, unit * 0.06f, theme.accent, blush, blur = unit * 0.06f)
            }
        }
        c.restore()
    }

    fun star(cx: Float, cy: Float, outer: Float, inner: Float, rotation: Double): Path {
        val p = Path()
        for (i in 0 until 10) {
            val a = rotation - PI / 2 + i * PI / 5
            val r = if (i % 2 == 0) outer else inner
            val x = cx + (cos(a) * r).toFloat()
            val y = cy + (sin(a) * r).toFloat()
            if (i == 0) p.moveTo(x, y) else p.lineTo(x, y)
        }
        p.close()
        return p
    }

    // ---- 像素 LED

    /** 高密度 LED 点阵：眼睛中心最亮、边缘稍暗，背景的灭灯偶尔闪一下 */
    private fun drawLED(pen: Pen, unit: Float, eyes: List<Path>, theme: Theme, ca: Double, f: PetFrame, area: RectF, minimal: Boolean, pure: Boolean, density: Float) {
        val color = theme.eye
        val step = if (minimal) max(7f * density, area.height() / 44f) else unit * 0.052f
        if (step <= 0.5f) return
        val dot = step * 0.74f
        val bounds = eyes.map { e -> RectF().also { e.computeBounds(it, true) } }
        // 点在不在眼睛里：用 Region 判断
        val regions = eyes.mapIndexed { i, e ->
            val b = bounds[i]
            Region().apply {
                setPath(e, Region(floor(b.left).toInt() - 1, floor(b.top).toInt() - 1, ceil(b.right).toInt() + 1, ceil(b.bottom).toInt() + 1))
            }
        }
        val boxes = bounds.map { RectF(it).apply { inset(-step, -step) } }
        fun inside(i: Int, x: Float, y: Float) = regions[i].contains(floor(x).toInt(), floor(y).toInt())

        val core = Path()
        val mid = Path()
        val edge = Path()
        val cr = dot * 0.22f
        var offN = 0
        var twN = 0
        val tick = (f.time * 3).toLong()
        var row = 0L
        var y = area.top + step / 2
        while (y < area.bottom) {
            var col = 0L
            var x = area.left + step / 2
            while (x < area.right) {
                var hit = -1
                for (i in boxes.indices) {
                    if (boxes[i].contains(x, y) && inside(i, x, y)) {
                        hit = i
                        break
                    }
                }
                if (hit >= 0) {
                    // 四个方向都在眼睛里 = 内部，越靠里越亮
                    val d = step * 1.5f
                    var n = 0
                    if (inside(hit, x + d, y)) n++
                    if (inside(hit, x - d, y)) n++
                    if (inside(hit, x, y + d)) n++
                    if (inside(hit, x, y - d)) n++
                    val target = if (n == 4) core else if (n >= 2) mid else edge
                    target.addRoundRect(x - dot / 2, y - dot / 2, x + dot / 2, y + dot / 2, cr, cr, Path.Direction.CW)
                } else if (!pure) {
                    val h = (row * 73856093L) xor (col * 19349663L) xor (tick * 83492791L)
                    if (abs(h) % 211L == 0L) {
                        if (twN + 2 > twinkleBuf.size) twinkleBuf = twinkleBuf.copyOf(twinkleBuf.size * 2)
                        twinkleBuf[twN++] = x
                        twinkleBuf[twN++] = y
                    } else {
                        if (offN + 2 > offBuf.size) offBuf = offBuf.copyOf(offBuf.size * 2)
                        offBuf[offN++] = x
                        offBuf[offN++] = y
                    }
                }
                x += step
                col++
            }
            y += step
            row++
        }
        if (!pure) { // 纯净版只亮眼睛那几颗灯，其余全黑
            pen.points(offBuf, offN, dot, color, ca * 0.07)
            pen.points(twinkleBuf, twN, dot, color, ca * 0.35)
        }
        pen.glowFill(core, color, ca * 0.9 * f.glow, step * 1.1f)
        pen.glowFill(mid, color, ca * 0.6 * f.glow, step * 1.1f)
        if (theme.eye2 != null) fillEye(pen, edge, unit, f, theme, ca * 0.55)
        else pen.fill(edge, color, ca * 0.55)
        if (theme.eye2 != null) fillEye(pen, mid, unit, f, theme, ca * 0.85)
        else pen.fill(mid, color, ca * 0.85)
        if (theme.eye2 != null) fillEye(pen, core, unit, f, theme, ca)
        else pen.fill(core, color, ca)
        // 点阵上的高光：左上角的一小块更白
        if (f.mood in sparkleMoods && f.open > 0.5) {
            for (b in bounds) {
                val l = b.left + b.width() * 0.18f
                val t = b.top + b.height() * 0.14f
                val hp = Path().apply { addRoundRect(l, t, l + step * 1.7f, t + step * 1.7f, dot * 0.2f, dot * 0.2f, Path.Direction.CW) }
                pen.fill(hp, Color.White, 0.8)
            }
        }
    }

    // ---- 光环眼

    private fun drawRing(pen: Pen, unit: Float, f: PetFrame, theme: Theme, minimal: Boolean, pure: Boolean) {
        if (!minimal) drawPlate(pen, unit, f, theme)
        val eyes = eyePaths(unit, f)
        if (!pure && theme.eye2 != null) drawAtmosphere(pen, platePath(unit, PetStyle.Ring), unit, f, theme)
        val ringish = f.mood in ringishMoods
        eyes.forEachIndexed { i, e ->
            val outline = if (ringish) stroked(e, unit * 0.06f) else e
            pen.glowFill(outline, theme.eye, 0.9 * f.glow, unit * 0.1f)
            if (theme.eye2 != null) fillEye(pen, outline, unit, f, theme)
            else pen.fill(outline, theme.eye)
            if (ringish && f.open > 0.35) {
                // 中间的瞳孔点，比眼眶多跟一点视线
                val d = (unit * 0.16 * f.pupil).toFloat()
                val px = eyeCenterX(unit, f, if (i == 0) -1.0 else 1.0) + (f.gaze.x * unit * 0.07).toFloat()
                val py = eyeCenterY(unit, f) + (f.gaze.y * unit * 0.07).toFloat()
                pen.c.save()
                pen.c.clipPath(e)
                pen.oval(px, py, d / 2, d / 2, theme.accent)
                pen.c.restore()
            }
        }
    }

    // ---- 单眼核心

    private fun drawCore(pen: Pen, unit: Float, f: PetFrame, theme: Theme, pure: Boolean) {
        val c = pen.c
        val bigR = unit * 0.86f
        val body = Path().apply { addOval(RectF(-bigR, -bigR, bigR, bigR), Path.Direction.CW) }
        val eyeR = bigR * 0.62f
        val gx = (f.gaze.x * bigR * 0.22).toFloat()
        val gy = (f.gaze.y * bigR * 0.18).toFloat()
        // 眼睛本体：一只大眼，形状复用 eyeShape
        val eye = squeezed(
            eyeShape(RectF(gx - eyeR, gy - eyeR, gx + eyeR, gy + eyeR), f.mood, f.open, 0.0, f.time, f.spin, round = true),
            gx, gy, f.squeeze,
        )
        if (pure) {
            // 纯净版：不画外壳、刻度和转圈的弧，只剩眼睛本体
            pen.glowFill(eye, theme.eye, 0.8 * f.glow, unit * 0.12f)
            if (theme.eye2 != null) fillEye(pen, eye, unit, f, theme)
            else pen.fill(eye, theme.eye)
            return
        }
        pen.glowStroke(body, theme.eye, 0.4 * f.glow, unit * 0.06f, unit * 0.14f)
        pen.fillShader(body, RadialGradient(0f, 0f, bigR, pen.argb(theme.plate, 0.85), pen.argb(theme.plate, 1.0), Shader.TileMode.CLAMP))
        pen.stroke(body, theme.eye, 0.6, unit * 0.02f)

        drawAtmosphere(pen, body, unit, f, theme)

        // 外圈 HUD 刻度，慢慢转
        c.save()
        c.rotate(deg(f.time * 0.25 + f.spin))
        val shortTicks = Path()
        val longTicks = Path()
        for (i in 0 until 48) {
            val a = i / 48.0 * 2 * PI
            val long = i % 4 == 0
            val r0 = bigR * 1.06f
            val r1 = bigR * (if (long) 1.15f else 1.1f)
            val p = if (long) longTicks else shortTicks
            p.moveTo((cos(a) * r0).toFloat(), (sin(a) * r0).toFloat())
            p.lineTo((cos(a) * r1).toFloat(), (sin(a) * r1).toFloat())
        }
        pen.stroke(shortTicks, theme.eye, 0.3, unit * 0.012f)
        pen.stroke(longTicks, theme.eye, 0.7, unit * 0.012f)
        c.restore()
        val ar = bigR * 1.22f
        val arc = Path().apply { addArc(RectF(-ar, -ar, ar, ar), 0f, deg(1.4)) }
        c.save()
        c.rotate(deg(-f.time * 0.6))
        pen.stroke(arc, theme.accent, 0.8, unit * 0.025f, round = true)
        c.restore()

        c.save()
        c.clipPath(body)
        pen.glowFill(eye, theme.eye, 0.8 * f.glow, unit * 0.12f)
        if (theme.eye2 != null) fillEye(pen, eye, unit, f, theme)
        else pen.fillShader(eye, RadialGradient(gx, gy, eyeR, pen.argb(theme.eye, 0.75), pen.argb(theme.eye, 1.0), Shader.TileMode.CLAMP))
        if (f.mood in irisMoods && f.open > 0.3) {
            // 虹膜环 + 瞳孔
            c.save()
            c.clipPath(eye)
            val ir = (eyeR * 0.62 * f.pupil).toFloat()
            val icx = gx + (f.gaze.x * bigR * 0.08).toFloat()
            val icy = gy + (f.gaze.y * bigR * 0.08).toFloat()
            val ring = Path().apply { addOval(RectF(icx - ir, icy - ir, icx + ir, icy + ir), Path.Direction.CW) }
            pen.stroke(ring, theme.plate, 0.55, unit * 0.03f)
            c.save()
            c.translate(icx, icy)
            c.rotate(deg(f.time * 0.8))
            val spokes = Path()
            for (i in 0 until 6) {
                val a = i / 6.0 * 2 * PI
                spokes.moveTo((cos(a) * ir * 0.55).toFloat(), (sin(a) * ir * 0.55).toFloat())
                spokes.lineTo((cos(a) * ir * 0.9).toFloat(), (sin(a) * ir * 0.9).toFloat())
            }
            pen.stroke(spokes, theme.plate, 0.4, unit * 0.02f)
            c.restore()
            val pr = ir * 0.42f
            pen.oval(icx, icy, pr, pr, theme.plate)
            pen.oval(icx - pr * 0.6f, icy - pr * 0.8f, pr * 0.3f, pr * 0.3f, Color.White, 0.8)
            c.restore()
        }
        if (f.mood == Mood.Thinking) {
            val y = -bigR + 2 * bigR * f.scan.toFloat()
            pen.rect(-bigR, y - unit * 0.015f, bigR, y + unit * 0.015f, theme.accent, 0.75)
        }
        c.restore()
    }

    // ---- 眼睛形状

    private fun eyeCenterX(unit: Float, f: PetFrame, side: Double): Float = (side * unit * 0.46 + f.gaze.x * unit * 0.2).toFloat()
    private fun eyeCenterY(unit: Float, f: PetFrame): Float = (-unit * 0.02 + f.gaze.y * unit * 0.16).toFloat()

    /** 描边转成可填充的轮廓（圆头、圆角） */
    private fun stroked(src: Path, width: Float): Path {
        strokePaint.style = Paint.Style.STROKE
        strokePaint.strokeWidth = width
        strokePaint.strokeCap = Paint.Cap.ROUND
        strokePaint.strokeJoin = Paint.Join.ROUND
        val dst = Path()
        strokePaint.getFillPath(src, dst)
        return dst
    }

    private fun scaledAbout(p: Path, cx: Float, cy: Float, sx: Float, sy: Float): Path {
        val m = Matrix()
        m.setScale(sx, sy, cx, cy)
        p.transform(m)
        return p
    }

    /** 表情过渡时把眼睛压扁（同时略微变宽），s = 1 不变 */
    private fun squeezed(p: Path, cx: Float, cy: Float, s: Double): Path {
        if (s >= 0.999) return p
        return scaledAbout(p, cx, cy, (1 + 0.18 * (1 - s)).toFloat(), max(0.05, s).toFloat())
    }

    /** 两只眼睛，返回可填充的 Path */
    fun eyePaths(unit: Float, f: PetFrame, form: EyeForm = EyeForm.Capsule): List<Path> =
        listOf(-1.0, 1.0).map { side ->
            val cx = eyeCenterX(unit, f, side)
            val cy = eyeCenterY(unit, f)
            // 看向哪边，那边的眼睛稍微大一点，有立体感
            val persp = (1 + 0.12 * f.gaze.x * side).toFloat()
            val w = unit * 0.42f * persp
            val h = unit * 0.62f * persp
            val winkClose = if (side < 0) max(0.0, -f.wink) else max(0.0, f.wink)
            val p = eyeShape(
                RectF(cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2), f.mood, f.open * (1 - winkClose * 0.92),
                side, f.time, f.spin, round = false, form = form, pupil = f.pupil,
            )
            if (form == EyeForm.Almond) { // 猫眼：外眼角往上挑
                val m = Matrix()
                m.setRotate(deg(-side * 0.16), cx, cy)
                p.transform(m)
            }
            squeezed(p, cx, cy, f.squeeze)
        }

    private fun ovalPath(l: Float, t: Float, w: Float, h: Float): Path =
        Path().apply { addOval(RectF(l, t, l + w, t + h), Path.Direction.CW) }

    private fun rectPath(l: Float, t: Float, w: Float, h: Float): Path =
        Path().apply { addRect(l, t, l + w, t + h, Path.Direction.CW) }

    private fun roundRectPath(l: Float, t: Float, w: Float, h: Float, r: Float): Path =
        Path().apply { addRoundRect(l, t, l + w, t + h, r, r, Path.Direction.CW) }

    /** side：-1 左眼，1 右眼，0 单眼。round：单眼核心用圆形底 */
    fun eyeShape(
        rect: RectF, mood: Mood, open: Double, side: Double, time: Double, spin: Double,
        round: Boolean, form: EyeForm = EyeForm.Capsule, pupil: Double = 1.0,
    ): Path {
        val w = rect.width()
        val h = rect.height()
        val cx = rect.centerX()
        val cy = rect.centerY()
        val minX = rect.left
        val maxX = rect.right
        val m = min(w, h)
        val thick = m * 0.24f

        when (mood) {
            Mood.Happy -> {
                // ^ ^
                val p = Path()
                p.moveTo(minX + thick / 2, cy + h * 0.12f)
                p.quadTo(cx, cy - h * 0.42f, maxX - thick / 2, cy + h * 0.12f)
                return stroked(p, thick)
            }
            Mood.Asleep -> {
                // 闭着的 ‿
                val p = Path()
                p.moveTo(minX + thick / 2, cy)
                p.quadTo(cx, cy + h * 0.28f, maxX - thick / 2, cy)
                return stroked(p, thick * 0.7f)
            }
            Mood.Dizzy -> {
                // 转圈的螺旋
                val p = Path()
                val turns = 2.6
                val n = 60
                for (i in 0..n) {
                    val k = i.toDouble() / n
                    val a = k * turns * 2 * PI + spin * (if (side >= 0) 1 else -1)
                    val r = k * m * 0.46
                    val x = cx + (cos(a) * r).toFloat()
                    val y = cy + (sin(a) * r).toFloat()
                    if (i == 0) p.moveTo(x, y) else p.lineTo(x, y)
                }
                return stroked(p, thick * 0.55f)
            }
            Mood.Love -> return heart(cx, cy, m * (1.05 + 0.08 * sin(time * 6)).toFloat())
            Mood.Starry -> {
                // 星星眼：慢慢转、一胀一缩
                val r = m * 0.62f * (1 + 0.08 * sin(time * 7)).toFloat()
                return star(cx, cy, r, r * 0.45f, time * 0.9 * (if (side >= 0) 1 else -1))
            }
            Mood.Dead -> {
                // × ×
                val d = m * 0.36f
                val p = Path()
                p.moveTo(cx - d, cy - d)
                p.lineTo(cx + d, cy + d)
                p.moveTo(cx + d, cy - d)
                p.lineTo(cx - d, cy + d)
                return stroked(p, thick * 0.75f)
            }
            Mood.Squint -> {
                // > <：左眼尖朝右，右眼尖朝左
                val dir = if (side < 0) 1f else -1f
                val d = m * 0.34f
                val p = Path()
                if (side == 0.0) {
                    // 单眼：画成 "><"
                    for (k in floatArrayOf(-1f, 1f)) {
                        val ox = cx + k * d * 0.75f
                        p.moveTo(ox + k * d * 0.45f, cy - d * 0.8f)
                        p.lineTo(ox - k * d * 0.45f, cy)
                        p.lineTo(ox + k * d * 0.45f, cy + d * 0.8f)
                    }
                } else {
                    p.moveTo(cx - d * dir, cy - d)
                    p.lineTo(cx + d * dir, cy)
                    p.lineTo(cx - d * dir, cy + d)
                }
                return stroked(p, thick * 0.8f)
            }
            Mood.Pout -> {
                // 一条横线，外侧往下撇：哼
                val p = Path()
                val tiltY = h * 0.06f * (if (side == 0.0) 0f else 1f)
                p.moveTo(minX + thick / 2, cy + (if (side < 0) tiltY else -tiltY))
                p.lineTo(maxX - thick / 2, cy + (if (side < 0) -tiltY else tiltY))
                return stroked(p, thick * 0.8f)
            }
            Mood.Giggle -> {
                // 笑眯的弯眼，比开心更扁、更粗
                val p = Path()
                p.moveTo(minX + thick / 2, cy + h * 0.06f)
                p.quadTo(cx, cy - h * 0.26f, maxX - thick / 2, cy + h * 0.06f)
                return stroked(p, thick * 1.15f)
            }
            Mood.Shy -> {
                // 害羞：小一圈的月牙眼
                val sw = w * 0.82f
                val sh = h * 0.5f
                val bl = cx - sw / 2
                val bt = cy - sh / 2 + h * 0.08f
                val p = if (round) ovalPath(bl, bt, sw, sh) else roundRectPath(bl, bt, sw, sh, min(sw, sh) * 0.48f)
                p.op(ovalPath(bl - sw * 0.15f, bt + sh * 0.55f, sw * 1.3f, sh), Path.Op.DIFFERENCE)
                return p
            }
            Mood.Blank -> {
                // ・_・ 两个小点
                val d = m * 0.34f
                return ovalPath(cx - d / 2, cy - d / 2, d, d)
            }
            Mood.Scared -> {
                // 缩成一小团，抖
                val jx = (sin(time * 53 + side) * w * 0.03).toFloat()
                val sw = w * 0.62f
                val sh = h * 0.66f
                return roundRectPath(cx - sw / 2 + jx, cy - sh / 2, sw, sh, min(sw, sh) * 0.5f)
            }
            Mood.Confused -> {
                // 一大一小
                val k = if (side < 0) 1.1f else if (side > 0) 0.68f else 1f
                val sw = w * k
                val sh = h * k * open.toFloat()
                val bh = max(sh, 1f)
                return if (round) ovalPath(cx - sw / 2, cy - sh / 2, sw, bh)
                else roundRectPath(cx - sw / 2, cy - sh / 2, sw, bh, max(0f, min(sw, sh) * 0.42f))
            }
            else -> {}
        }

        // 其余情绪：圆角矩形（或圆）+ 眼皮切掉一部分
        val o = max(0.06, open * (if (mood == Mood.Suspicious && side >= 0) 0.38 else 1.0)).toFloat()
        val eh = h * o
        val baseMinY = cy - eh / 2
        val baseMaxY = cy + eh / 2
        val radius = if (round) min(w, eh) / 2
        else min(w, eh) * (if (form == EyeForm.Block) 0.2f else if (mood == Mood.Surprised || mood == Mood.Excited) 0.5f else 0.36f)
        var shape: Path
        // 猫眼和机甲眼先按标准尺寸画、切完眼皮，再整体拉宽压扁，这样眼皮的切口跟着一起变形
        var stretchX = 1f
        var stretchY = 1f
        if (round) {
            shape = ovalPath(minX, baseMinY, w, eh)
        } else {
            when (form) {
                EyeForm.Almond -> {
                    shape = Path()
                    shape.moveTo(minX, cy)
                    shape.quadTo(cx, cy - eh, maxX, cy)
                    shape.quadTo(cx, cy + eh, minX, cy)
                    shape.close()
                    stretchX = 1.5f
                    stretchY = 0.86f
                }
                EyeForm.Hex -> {
                    val a = w / 2
                    val b = eh / 2
                    val k = min(w, eh) * 0.36f
                    val s = if (side < 0) -1f else 1f
                    shape = Path()
                    shape.moveTo(cx - a * s, cy - b)
                    shape.lineTo(cx + (a - k) * s, cy - b)
                    shape.lineTo(cx + a * s, cy - b + k)
                    shape.lineTo(cx + a * s, cy + b)
                    shape.lineTo(cx - (a - k) * s, cy + b)
                    shape.lineTo(cx - a * s, cy + b - k)
                    shape.close()
                    stretchX = 1.3f
                    stretchY = 0.8f
                }
                else -> shape = roundRectPath(minX, baseMinY, w, eh, radius)
            }
        }
        val hasStretch = stretchX != 1f
        if (o <= 0.1f) return if (hasStretch) scaledAbout(shape, cx, cy, stretchX, stretchY) else shape

        // 单眼：眼皮左右对称
        if (side == 0.0) {
            val lid = Path()
            when (mood) {
                Mood.Angry, Mood.Focused, Mood.Strain -> { // V 形眉
                    lid.moveTo(minX - w, baseMinY - h)
                    lid.lineTo(maxX + w, baseMinY - h)
                    lid.lineTo(maxX + w * 0.1f, baseMinY + eh * 0.08f)
                    lid.lineTo(cx, baseMinY + eh * 0.42f)
                    lid.lineTo(minX - w * 0.1f, baseMinY + eh * 0.08f)
                }
                Mood.Worried, Mood.Sad, Mood.Cry -> { // 倒 V
                    lid.moveTo(minX - w, baseMinY - h)
                    lid.lineTo(maxX + w, baseMinY - h)
                    lid.lineTo(maxX + w * 0.1f, baseMinY + eh * 0.4f)
                    lid.lineTo(cx, baseMinY + eh * 0.04f)
                    lid.lineTo(minX - w * 0.1f, baseMinY + eh * 0.4f)
                }
                Mood.Smug, Mood.Sleepy, Mood.Bored, Mood.Annoyed, Mood.Whistle -> {
                    val k = when (mood) {
                        Mood.Smug -> 0.4f
                        Mood.Bored -> 0.45f
                        Mood.Whistle -> 0.3f
                        else -> 0.2f
                    }
                    lid.addRect(minX - w, baseMinY - h, minX + w * 2, baseMinY + eh * k, Path.Direction.CW)
                }
                else -> {}
            }
            if (!lid.isEmpty) {
                lid.close()
                shape.op(lid, Path.Op.DIFFERENCE)
            }
            if (mood == Mood.Smug) {
                shape.op(ovalPath(minX - w * 0.2f, baseMaxY - eh * 0.14f, w * 1.4f, eh * 0.6f), Path.Op.DIFFERENCE)
            }
        }

        // 内侧：两眼之间那一边
        val inner = if (side < 0) 1f else -1f
        if (side != 0.0) {
            val ix = if (inner > 0) maxX else minX // 内侧的边
            val ox = if (inner > 0) minX else maxX // 外侧的边
            when (mood) {
                Mood.Angry, Mood.Focused, Mood.Strain -> {
                    // 内上角往下压：怒视（专注时压得浅一点）
                    val cut = Path()
                    cut.moveTo(ox - w, baseMinY - h)
                    cut.lineTo(ix + w * 0.1f * inner, baseMinY - h)
                    cut.lineTo(ix + w * 0.1f * inner, baseMinY + eh * (if (mood == Mood.Angry) 0.55f else 0.3f))
                    cut.lineTo(ox, baseMinY + eh * 0.02f)
                    cut.lineTo(ox - w * inner, baseMinY + eh * 0.02f)
                    cut.close()
                    shape.op(cut, Path.Op.DIFFERENCE)
                }
                Mood.Worried, Mood.Sad, Mood.Cry -> {
                    // 外上角往下垂：委屈
                    val cut = Path()
                    cut.moveTo(ix, baseMinY - h)
                    cut.lineTo(ix, baseMinY + eh * 0.05f)
                    cut.lineTo(ox - w * 0.1f * inner, baseMinY + eh * 0.45f)
                    cut.lineTo(ox - w * 0.1f * inner, baseMinY - h)
                    cut.close()
                    shape.op(cut, Path.Op.DIFFERENCE)
                }
                Mood.Smug -> {
                    // 得意：上眼皮斜着压下来一半（外高内低），像斜眼笑
                    val lid = Path()
                    lid.moveTo(ox - w * inner, baseMinY - h)
                    lid.lineTo(ix + w * inner, baseMinY - h)
                    lid.lineTo(ix + w * 0.1f * inner, baseMinY + eh * 0.52f)
                    lid.lineTo(ox - w * 0.1f * inner, baseMinY + eh * 0.38f)
                    lid.close()
                    shape.op(lid, Path.Op.DIFFERENCE)
                    // 下沿微微上弯
                    shape.op(ovalPath(minX - w * 0.2f, baseMaxY - eh * 0.12f, w * 1.4f, eh * 0.6f), Path.Op.DIFFERENCE)
                }
                Mood.Sleepy -> shape.op(rectPath(minX - w, baseMinY - h, w * 3, h + eh * 0.15f), Path.Op.DIFFERENCE)
                Mood.Whistle -> {
                    // 磨洋工：上眼皮懒懒地压下来三成，下沿微微上弯，像在哼小曲
                    shape.op(rectPath(minX - w, baseMinY - h, w * 3, h + eh * 0.3f), Path.Op.DIFFERENCE)
                    shape.op(ovalPath(minX - w * 0.2f, baseMaxY - eh * 0.1f, w * 1.4f, eh * 0.5f), Path.Op.DIFFERENCE)
                }
                Mood.Bored -> {
                    // 无聊：两只眼皮一高一低，提不起劲
                    shape.op(rectPath(minX - w, baseMinY - h, w * 3, h + eh * (if (side < 0) 0.1f else 0.42f)), Path.Op.DIFFERENCE)
                }
                Mood.Annoyed -> {
                    // 嫌弃：上下都是平的，像一条缝
                    shape = rectPath(minX, baseMinY + eh * 0.08f, w, eh * 0.84f)
                }
                Mood.Suspicious -> if (side < 0) {
                    // 怀疑：没眯的那只眼上沿也压平一点
                    shape.op(rectPath(minX - w, baseMinY - h, w * 3, h + eh * 0.18f), Path.Op.DIFFERENCE)
                }
                else -> {}
            }
        }
        if (mood == Mood.Excited) {
            // 兴奋：眼里一颗四角星闪光
            val r = w * 0.3f * (1 + 0.12 * sin(time * 9)).toFloat()
            shape.op(sparkle(minX + w * 0.4f, baseMinY + eh * 0.36f, r), Path.Op.DIFFERENCE)
        }
        if (hasStretch) scaledAbout(shape, cx, cy, stretchX, stretchY)
        if (form == EyeForm.Almond && !round && o > 0.35f && mood != Mood.Excited) {
            // 竖瞳：瞳孔越小越细
            val sw = w * 0.2f * min(1.4, max(0.35, pupil)).toFloat()
            val sh = eh * 0.7f
            shape.op(ovalPath(cx - sw / 2, cy - sh / 2, sw, sh), Path.Op.DIFFERENCE)
        }
        if (form == EyeForm.Hex && !round) {
            // 分段缝
            val s = if (side < 0) -1f else 1f
            shape.op(rectPath(cx + s * w * 0.2f - w * 0.04f, cy - h, w * 0.08f, h * 2), Path.Op.DIFFERENCE)
        }
        if (mood == Mood.Strain && (side == 0.0 || inner < 0)) {
            // 吃力：右眼外上角挂一颗汗（纯净版不画粒子，汗得画在眼睛上）
            val bob = ((time * 0.8) % 1.0).toFloat() * h * 0.08f
            shape.op(teardrop(maxX + w * 0.32f, baseMinY + eh * 0.05f + bob, w * 0.38f), Path.Op.UNION)
        }
        if (mood == Mood.Sad) {
            // 失落：眼角挂着一滴不动的泪
            val tx = if (side == 0.0) cx + w * 0.25f else cx + w * 0.2f * inner
            shape.op(teardrop(tx, baseMaxY + h * 0.22f, w * 0.42f), Path.Op.UNION)
        }
        if (mood == Mood.Cry) {
            // 哭：眼角挂一滴泪
            val tx = if (side == 0.0) cx + w * 0.25f else cx + w * 0.2f * inner
            val ty = baseMaxY + h * 0.2f + ((time * 0.6) % 1.0).toFloat() * h * 0.12f
            shape.op(teardrop(tx, ty, w * 0.5f), Path.Op.UNION)
        }
        return shape
    }

    fun sparkle(cx: Float, cy: Float, r: Float): Path {
        val p = Path()
        val k = r * 0.22f // 控制点离中心远一点，星更胖
        p.moveTo(cx, cy - r)
        p.quadTo(cx + k, cy - k, cx + r, cy)
        p.quadTo(cx + k, cy + k, cx, cy + r)
        p.quadTo(cx - k, cy + k, cx - r, cy)
        p.quadTo(cx - k, cy - k, cx, cy - r)
        p.close()
        return p
    }

    fun teardrop(cx: Float, cy: Float, s: Float): Path {
        val p = Path()
        p.moveTo(cx, cy - s * 0.6f)
        p.quadTo(cx + s * 0.3f, cy - s * 0.2f, cx + s * 0.36f, cy + s * 0.12f)
        val r = s * 0.36f
        p.arcTo(RectF(cx - r, cy + s * 0.12f - r, cx + r, cy + s * 0.12f + r), 0f, 180f, false)
        p.quadTo(cx - s * 0.3f, cy - s * 0.2f, cx, cy - s * 0.6f)
        p.close()
        return p
    }

    fun heart(cx: Float, cy: Float, s: Float): Path {
        val p = Path()
        val w = s
        val h = s * 0.92f
        p.moveTo(cx, cy + h * 0.42f)
        p.cubicTo(cx - w * 0.12f, cy + h * 0.28f, cx - w * 0.5f, cy + h * 0.12f, cx - w * 0.5f, cy - h * 0.1f)
        val r = w * 0.26f
        val ay = cy - h * 0.16f
        p.arcTo(RectF(cx - w * 0.25f - r, ay - r, cx - w * 0.25f + r, ay + r), 166f, 174f, false)
        p.arcTo(RectF(cx + w * 0.25f - r, ay - r, cx + w * 0.25f + r, ay + r), 200f, 174f, false)
        p.cubicTo(cx + w * 0.5f, cy + h * 0.12f, cx + w * 0.12f, cy + h * 0.28f, cx, cy + h * 0.42f)
        p.close()
        return p
    }

    // ---- 粒子

    private fun drawParticles(pen: Pen, cx: Float, cy: Float, unit: Float, f: PetFrame, theme: Theme) {
        val c = pen.c
        for (p in f.particles) {
            val a = min(1.0, p.life / p.maxLife * 2)
            val x = cx + (p.x * unit).toFloat()
            val y = cy + (p.y * unit).toFloat()
            val s = (p.size * unit).toFloat()
            pen.opacity = a
            when (p.kind) {
                ParticleKind.Heart -> {
                    val hp = heart(x, y, s)
                    pen.glowFill(hp, theme.accent, 1.0, s * 0.3f)
                    pen.fill(hp, theme.accent)
                }
                ParticleKind.Z -> pen.text("Z", x, y, s, theme.eye)
                ParticleKind.Spark -> {
                    val sp = Path()
                    for (i in 0 until 8) {
                        val ang = i / 8.0 * 2 * PI + p.spin
                        val r = if (i % 2 == 0) s else s * 0.3f
                        val px = x + (cos(ang) * r).toFloat()
                        val py = y + (sin(ang) * r).toFloat()
                        if (i == 0) sp.moveTo(px, py) else sp.lineTo(px, py)
                    }
                    sp.close()
                    pen.fill(sp, theme.eye)
                }
                // 四角星：系统字体不一定带 ✦ 这个字，直接画出来
                ParticleKind.Star -> pen.fill(sparkle(x, y, s * 0.6f), theme.gold)
                ParticleKind.Coin -> {
                    // 翻转的金币：宽度随旋转变化
                    val ws = abs(cos(p.spin)).toFloat()
                    val rx = max(0.5f, s * ws)
                    pen.oval(x, y, rx, s, theme.gold, 0.7, blur = s * 0.5f)
                    pen.oval(x, y, rx, s, theme.gold)
                    if (ws > 0.5f) pen.text("$", x, y, s * 1.2f, theme.plate, 0.75)
                }
                ParticleKind.Mote -> {
                    pen.opacity = a * 0.5
                    pen.rect(x - s / 2, y - s / 2, x + s / 2, y + s / 2, theme.eye)
                }
                ParticleKind.Bit -> {
                    val r = rectPath(x - s / 2, y - s / 2, s, s)
                    pen.glowFill(r, theme.dataColor, 1.0, s * 0.8f)
                    pen.fill(r, theme.dataColor)
                }
                ParticleKind.Note -> pen.text(if (p.maxLife > 2.1) "♪" else "♫", x, y, s, theme.eye)
                ParticleKind.Question -> {
                    pen.text("?", x, y, s, theme.accent, blur = s * 0.2f)
                    pen.text("?", x, y, s, theme.accent)
                }
                ParticleKind.Confetti -> {
                    // 彩屑：小长条，翻转时宽度变化，颜色按粒子寿命挑
                    val col = when ((p.maxLife * 97).toInt() % 5) {
                        0 -> theme.eye
                        1 -> theme.accent
                        2 -> theme.gold
                        3 -> confettiGreen
                        else -> confettiOrange
                    }
                    val w = s * 0.6f * max(0.2, abs(cos(p.spin * 2))).toFloat()
                    c.save()
                    c.translate(x, y)
                    c.rotate(deg(p.spin))
                    pen.rect(-w / 2, -s / 2, w / 2, s / 2, col)
                    c.restore()
                }
                ParticleKind.Sweat -> {
                    val d = Path()
                    d.moveTo(x, y - s)
                    d.quadTo(x + s * 1.1f, y + s * 0.4f, x, y + s * 0.6f)
                    d.quadTo(x - s * 1.1f, y + s * 0.4f, x, y - s)
                    pen.fill(d, theme.accent, 0.9)
                }
            }
        }
        pen.opacity = 1.0
    }
}
