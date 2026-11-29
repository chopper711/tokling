package com.tokenpet.pet

import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import com.tokenpet.core.Fmt
import com.tokenpet.core.Snapshot
import com.tokenpet.core.Theme
import com.tokenpet.core.hex
import java.util.Locale
import kotlinx.coroutines.delay
import kotlin.math.PI
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * 按帧走的时钟（秒）。fps 是上限；paused 时停住不走。
 * 给了 period/active 时只在每个周期开头的 active 秒里出帧（扫描线），其余时间一帧都不画，省电
 */
@Composable
private fun rememberClock(fps: Double, paused: Boolean = false, period: Double = 0.0, active: Double = 0.0): Double {
    var t by remember { mutableDoubleStateOf(System.currentTimeMillis() / 1000.0) }
    LaunchedEffect(fps, paused, period, active) {
        if (paused) return@LaunchedEffect
        val gap = (1e9 / fps).toLong() - 4_000_000L
        var last = 0L
        while (true) {
            if (period > 0) {
                val now = System.currentTimeMillis() / 1000.0
                val inCycle = now % period
                if (inCycle > active + 1 / fps) {
                    // 这个周期扫完了：先补一帧把画面清掉，再睡到下个周期开头
                    t = now
                    delay(((period - inCycle) * 1000).toLong().coerceAtLeast(1))
                    continue
                }
            }
            withFrameNanos { now ->
                if (now - last >= gap) {
                    last = now
                    t = System.currentTimeMillis() / 1000.0
                }
            }
        }
    }
    return t
}

/**
 * 宠物周围的科技感装饰：四角取景框、状态文字、示波器波形。只画，不接收触摸。
 *
 * @param showToday 有会话状态条时，底部那行今日 token 让给状态条
 */
@Composable
fun PetHUD(
    brain: PetBrain,
    theme: Theme,
    snapshot: Snapshot,
    linkText: String,
    online: Boolean,
    modifier: Modifier = Modifier,
    level: Int = 1,
    showToday: Boolean = true,
    paused: Boolean = false,
) {
    // 取景框呼吸、示波器波形都是慢动作，15 帧足够；帧数越低越省电
    val t = rememberClock(15.0, paused)
    Canvas(modifier) {
        val d = density
        drawIntoCanvas { cv ->
            val pen = Pen(cv.nativeCanvas)
            val c = theme.eye
            val inset = 14 * d
            val left = inset
            val top = inset
            val right = size.width - inset
            val bottom = size.height - inset

            // 四角取景框，长度随呼吸变化
            val len = ((18 + 4 * sin(t * 1.3)) * d).toFloat()
            val br = Path()
            for (k in 0 until 4) {
                val px = if (k % 2 == 0) left else right
                val py = if (k < 2) top else bottom
                val dx = if (k % 2 == 0) 1f else -1f
                val dy = if (k < 2) 1f else -1f
                br.moveTo(px + dx * len, py)
                br.lineTo(px, py)
                br.lineTo(px, py + dy * len)
            }
            pen.stroke(br, c, 0.4, 1.5f * d, round = true)

            // 左上：系统名 + 闪烁光标
            val cursor = if ((t * 2).toLong() % 2 == 0L) "▍" else " "
            pen.text("TOKLING·OS v0.3  LV.$level$cursor", left + 8 * d, top + 10 * d, 9.5f * d, c, 0.5, align = Paint.Align.LEFT, mono = true)
            pen.text(
                (if (online) "● LINK " else "○ ") + linkText, left + 8 * d, top + 24 * d, 8.5f * d,
                if (online) hex(0x3DFF8A) else theme.dim, 0.6, align = Paint.Align.LEFT, mono = true,
            )

            // 右上：情绪
            pen.text("MOOD:" + brain.mood.raw.uppercase(Locale.US), right - 8 * d, top + 10 * d, 8.5f * d, c, 0.45, align = Paint.Align.RIGHT, mono = true)
            // 右上第二行：当前卡片的额度（现场页是最紧张的那个）
            val worst = brain.moodLoad(snapshot)
            pen.text(
                String.format(Locale.US, "LOAD %3.0f%%", worst), right - 8 * d, top + 24 * d, 8.5f * d,
                if (worst >= 85) theme.warn else c, if (worst >= 85) 0.8 else 0.45, align = Paint.Align.RIGHT, mono = true,
            )

            // 底部：示波器波形，活跃度越高起伏越大
            val activity = min(1.0, log10(max(10.0, snapshot.totals.todayTokens)) / 9)
            val baseY = bottom - 26 * d
            val w = (right - left) - 16 * d
            val wave = Path()
            val n = 90
            for (i in 0..n) {
                val x = left + 8 * d + w * i / n
                val k = i.toDouble() / n
                val env = sin(k * PI) // 两端收住
                val y = baseY - (env * (3 + 9 * activity) * (sin(k * 22 - t * 5) * 0.6 + sin(k * 51 + t * 3.1) * 0.3 + sin(k * 7 - t * 1.7) * 0.4) * d).toFloat()
                if (i == 0) wave.moveTo(x, y) else wave.lineTo(x, y)
            }
            pen.glowStroke(wave, c, 0.35, 2 * d, 3 * d)
            pen.stroke(wave, c, 0.6, 1 * d)

            // 波形下：今日 token 计数
            if (showToday) {
                pen.text(
                    "TODAY " + Fmt.tokens(snapshot.totals.todayTokens) + " TOKENS", left + 8 * d, bottom - 8 * d, 8.5f * d,
                    theme.dim, align = Paint.Align.LEFT, mono = true,
                )
                pen.text(
                    String.format(Locale.US, "≈ $%.2f", snapshot.totals.todayCostUSD), right - 8 * d, bottom - 8 * d, 8.5f * d,
                    theme.dim, align = Paint.Align.RIGHT, mono = true,
                )
            }
        }
    }
}

/** 整屏扫描线：每隔一阵从左扫到右，像屏幕在自检。period 单位是秒 */
@Composable
fun ScanSweep(theme: Theme, modifier: Modifier = Modifier, period: Double = 24.0, paused: Boolean = false) {
    val dur = 2.2
    // 只在扫的那 2.2 秒里按 30 帧刷新，其余时间不画
    val now = rememberClock(30.0, paused, period, dur)
    Canvas(modifier) {
        val t = now % period
        if (t >= dur) return@Canvas
        val d = density
        val k = t / dur
        val x = (size.width * (k * 1.2 - 0.1)).toFloat()
        drawIntoCanvas { cv ->
            val pen = Pen(cv.nativeCanvas)
            val band = Path().apply { addRect(x - 40 * d, 0f, x + 40 * d, size.height, Path.Direction.CW) }
            val clear = pen.argb(theme.eye, 0.0)
            pen.fillShader(
                band,
                LinearGradient(
                    x - 40 * d, 0f, x + 40 * d, 0f,
                    intArrayOf(clear, pen.argb(theme.eye, 0.07), clear), null, Shader.TileMode.CLAMP,
                ),
            )
            pen.rect(x, 0f, x + 1 * d, size.height, theme.eye, 0.25)
        }
    }
}
