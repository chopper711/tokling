package com.tokenpet.pet

import android.os.SystemClock
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEvent
import androidx.compose.ui.input.pointer.PointerId
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.tokenpet.core.PetStyle
import com.tokenpet.core.Theme
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.hypot
import kotlin.math.max

/** 按帧推进宠物的脑子，返回最新一帧。fps 是上限，屏幕刷新更快时跳帧；paused 时停在最后一帧，不再重画 */
@Composable
private fun rememberPetFrame(brain: PetBrain, fps: Double, paused: Boolean = false, beforeStep: (() -> Unit)? = null): State<PetFrame?> {
    val frame = remember(brain) { mutableStateOf<PetFrame?>(null) }
    val before by rememberUpdatedState(beforeStep)
    LaunchedEffect(brain, fps, paused) {
        if (paused) {
            // 一开始就停着的（比如设置页里没选中的造型预览）也要画一帧静止画面，不然是空的
            if (frame.value == null) frame.value = brain.step(System.nanoTime() / 1e9)
            return@LaunchedEffect
        }
        // 留 4 毫秒余量，免得刚好卡在刷新间隔上被多跳一帧
        val minGap = (1e9 / fps.coerceAtLeast(1.0)).toLong() - 4_000_000L
        var last = 0L
        while (true) {
            withFrameNanos { now ->
                if (last == 0L || now - last >= minGap) {
                    last = now
                    before?.invoke()
                    frame.value = brain.step(now / 1e9)
                }
            }
        }
    }
    return frame
}

/**
 * 宠物画面 + 触摸识别。单击、双击、连点、长按、拖动、来回摸都在这里分辨，对应的震动由 PetBrain 触发。
 *
 * @param fps 平时的帧率上限；手指碰到宠物后的几秒里提到 60 帧，跟手更顺
 * @param paused 被别的页面盖住时停下，不再重画
 * @param minimal 简洁模式：不画面罩，只剩眼睛
 * @param pure 纯净版：只画两只眼睛本身
 * @param motion 是否接陀螺仪（倾斜时往低处看，摇晃头晕）；页面不在前台时自动停
 * @param onTouch 每次手指按下时通知外面（纯净版用来临时露出返回按钮）
 * @param onTwoFingerTap 两指轻点（静音 30 分钟 / 取消静音）
 */
@Composable
fun PetView(
    brain: PetBrain,
    theme: Theme,
    style: PetStyle,
    accessory: Accessory = Accessory.None,
    modifier: Modifier = Modifier,
    fps: Double = 30.0,
    paused: Boolean = false,
    minimal: Boolean = false,
    pure: Boolean = false,
    motion: Boolean = true,
    onTouch: (() -> Unit)? = null,
    onTwoFingerTap: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val sensor = remember { MotionSensor(context) }
    val lifecycleOwner = LocalLifecycleOwner.current
    DisposableEffect(sensor, lifecycleOwner, brain, motion) {
        if (!motion) return@DisposableEffect onDispose {}
        sensor.onShake = { brain.shake() }
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_RESUME -> sensor.start()
                Lifecycle.Event.ON_PAUSE -> sensor.stop()
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose {
            lifecycleOwner.lifecycle.removeObserver(observer)
            sensor.stop()
            sensor.onShake = null
            brain.tilt = Vec.Zero
        }
    }

    // 正在摸、或者刚摸完 4 秒（宠物的反应还在播）：跑 60 帧
    var touchBoost by remember { mutableStateOf(false) }
    var boostJob by remember { mutableStateOf<Job?>(null) }
    val boostScope = rememberCoroutineScope()
    val liveFps = if (touchBoost && fps >= 30.0) 60.0 else fps
    val frame by rememberPetFrame(brain, liveFps, paused) { if (sensor.isRunning) brain.tilt = sensor.tilt }
    val currentMinimal by rememberUpdatedState(minimal)
    val currentOnTouch by rememberUpdatedState(onTouch)
    val currentOnTwoFingerTap by rememberUpdatedState(onTwoFingerTap)

    Canvas(
        modifier.pointerInput(brain) {
            val dragSlop = 12.dp.toPx()
            val twoFingerSlop = 24.dp.toPx()

            // 把屏幕坐标换成以宠物中心为原点、按宠物半宽归一化的坐标
            fun norm(p: Offset): Vec {
                val w = size.width.toFloat()
                val h = size.height.toFloat()
                val unit = max(1f, PetRenderer.petUnit(w, h, currentMinimal))
                return Vec(((p.x - w / 2) / unit).toDouble(), ((p.y - h / 2) / unit).toDouble())
            }

            awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false)
                val downAt = down.uptimeMillis
                val primary = down.id
                val downPoint = down.position
                var isDrag = false
                var isLongPress = false
                // 这次触摸里落下了第二根手指：单指的点、长按都不算
                var twoFinger = false
                // 两指轻点：两根手指 0.25 秒内先后落下、都没怎么移动、0.6 秒内全部抬起
                var twoFailed = false
                var maxDown = 1
                var lastTime = downAt
                var ended = false
                val starts = HashMap<PointerId, Offset>()
                starts[primary] = downPoint

                currentOnTouch?.invoke()
                boostJob?.cancel()
                touchBoost = true
                brain.touchDown(norm(downPoint))
                down.consume()

                fun finish() {
                    if (ended) return
                    ended = true
                    boostJob?.cancel()
                    boostJob = boostScope.launch { delay(4_000); touchBoost = false }
                    // 两指点的时候第一根手指也会走到这里：当成拖动收尾，不触发单击的反应
                    brain.touchUp(isDrag || twoFinger, isLongPress && !twoFinger)
                }

                try {
                    while (true) {
                        // 按住超过 0.45 秒没怎么动：长按
                        val waiting = !ended && !isDrag && !isLongPress && !twoFinger
                        val event: PointerEvent? = if (waiting) {
                            val remain = 450L - (SystemClock.uptimeMillis() - downAt)
                            if (remain <= 0) null else withTimeoutOrNull(remain) { awaitPointerEvent() }
                        } else {
                            awaitPointerEvent()
                        }
                        if (event == null) {
                            isLongPress = true
                            brain.longPressBegan()
                            continue
                        }
                        for (ch in event.changes) {
                            lastTime = max(lastTime, ch.uptimeMillis)
                            if (ch.changedToDown()) {
                                starts[ch.id] = ch.position
                                maxDown = max(maxDown, event.changes.count { it.pressed })
                                if (!twoFailed) {
                                    if (maxDown > 2 || ch.uptimeMillis - downAt > 250) {
                                        twoFailed = true
                                    } else if (maxDown == 2 && !twoFinger) {
                                        twoFinger = true
                                        if (isLongPress && !ended) {
                                            brain.touchUp(isDrag = true, wasLongPress = false)
                                            isLongPress = false
                                        }
                                    }
                                }
                            } else if (ch.pressed) {
                                val s = starts[ch.id]
                                if (s != null && hypot(ch.position.x - s.x, ch.position.y - s.y) > twoFingerSlop) twoFailed = true
                                if (ch.id == primary && !ended && !twoFinger && ch.position != ch.previousPosition) {
                                    val moved = hypot(ch.position.x - downPoint.x, ch.position.y - downPoint.y)
                                    if (!isDrag && !isLongPress && moved > dragSlop) isDrag = true
                                    brain.touchMoved(norm(ch.position), isDrag || isLongPress)
                                }
                            } else if (ch.id == primary) {
                                finish()
                            }
                            ch.consume()
                        }
                        if (event.changes.none { it.pressed }) break
                    }
                } finally {
                    // 手势被别处抢走时也要收尾，不然手指状态和呼噜会一直挂着
                    finish()
                }
                if (twoFinger && !twoFailed && maxDown == 2 && lastTime - downAt < 600) currentOnTwoFingerTap?.invoke()
            }
        },
    ) {
        frame?.let { drawPet(it, theme, style, minimal, accessory, pure) }
    }
}

/**
 * 一个会动的表情：自带一个固定在该表情上的小脑子，眨眼、视线、粒子、抖动都照常跑。表情馆、表情图鉴用。
 *
 * @param replayEvery 每隔几秒自动再演一遍（爱心、金币这类一次性的粒子）；0 表示不重演
 * @param replayToken 数字一变就再演一遍
 */
@Composable
fun LiveMood(
    mood: Mood,
    theme: Theme,
    style: PetStyle,
    modifier: Modifier = Modifier,
    accessory: Accessory = Accessory.None,
    fps: Double = 24.0,
    minimal: Boolean = true,
    replayEvery: Double = 0.0,
    replayToken: Int = 0,
) {
    // 创建时就关掉记录、锁好表情，免得第一帧被记进图鉴
    val brain = remember {
        PetBrain().apply {
            recordsMoods = false
            ambient = false
            lockedMood = mood
        }
    }
    val first = remember { booleanArrayOf(true) }
    LaunchedEffect(mood, replayToken, replayEvery) {
        brain.lockedMood = mood
        // 刚出现时不演；换了表情、点了重演、或者设了自动重演才演
        if (!first[0] || replayEvery > 0) brain.perform(mood)
        first[0] = false
        if (replayEvery > 0) {
            while (true) {
                delay((replayEvery * 1000).toLong())
                brain.perform(mood)
            }
        }
    }
    val frame by rememberPetFrame(brain, fps)
    Canvas(modifier) {
        frame?.let { drawPet(it, theme, style, minimal, accessory) }
    }
}
