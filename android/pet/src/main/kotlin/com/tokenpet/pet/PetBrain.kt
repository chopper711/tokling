package com.tokenpet.pet

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.Color
import com.tokenpet.core.ProviderSnapshot
import com.tokenpet.core.Snapshot
import java.time.Instant
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

/** 二维点 / 向量。宠物坐标：以宠物中心为原点，单位是宠物半宽，x 往右、y 往下 */
data class Vec(val x: Double, val y: Double) {
    companion object {
        val Zero = Vec(0.0, 0.0)
    }
}

enum class ParticleKind { Heart, Z, Spark, Coin, Sweat, Star, Mote, Bit, Question, Confetti, Note }

class Particle(
    val kind: ParticleKind,
    var x: Double, // 以宠物中心为原点，单位是宠物半宽
    var y: Double,
    var vx: Double,
    var vy: Double,
    var life: Double,
    val maxLife: Double,
    val size: Double,
    var spin: Double,
)

/** 每一帧交给渲染器的状态 */
data class PetFrame(
    val time: Double,
    var mood: Mood,
    val gaze: Vec, // -1...1
    var open: Double, // 0 闭眼 ... 1 睁开
    val squashX: Double, // 弹性形变
    val squashY: Double,
    val bob: Double, // 上下漂浮
    val tiltAngle: Double, // 整体歪头（弧度）
    val pupil: Double, // 瞳孔大小倍数
    val spin: Double, // 头晕转圈角度
    val scan: Double, // 思考时扫描线位置 0...1
    val glow: Double, // 发光强度
    val particles: List<Particle>,
    val wink: Double = 0.0, // <0 左眼闭，>0 右眼闭
    val glitch: Double = 0.0, // 故障闪烁强度 0...1
    val offline: Boolean = false, // 电脑掉线
    val chew: Double = 0.0, // 吃 token 时一鼓一鼓
    val satellites: List<Satellite> = emptyList(), // 每个活跃会话一颗小光点
    val alert: Double = 0.0, // 需要操作时边框呼吸闪 0...1
    val prevMood: Mood? = null, // 正在从哪个表情过渡过来
    val blend: Double = 1.0, // 过渡进度 0...1，1 = 已经完全是当前表情
    var squeeze: Double = 1.0, // 过渡时眼睛被压扁的程度，由渲染器算出来
)

/** 绕着眼睛转的小光点，一颗代表电脑上一个活跃的 AI 会话 */
data class Satellite(
    val color: Color,
    val mode: Mode,
    val count: Int = 1, // 超过 6 颗时最后一颗合并，带数字
) {
    enum class Mode { Working, Needs, Failed, Stalled }
}

/** 电脑上 AI 会话的整体情况，决定眼睛的常驻状态 */
sealed class PetActivity {
    /** 没有会话数据（旧版小助手）：沿用“多久没摸就睡”的老逻辑 */
    data object Unknown : PetActivity()
    data class Working(val phase: String?, val kind: String?, val quotaTight: Boolean) : PetActivity()
    data class NeedsAction(val need: String?) : PetActivity()
    data object Failed : PetActivity()
    data object Stalled : PetActivity()
    data class Rest(val since: Instant?, val lastDone: Boolean) : PetActivity()
}

/** 休息分档（设计文档第 7 节） */
enum class RestTier(val raw: String) { JustDone("justDone"), Idle("idle"), Doze("doze"), Sleep("sleep") }

/** 干活多久算吃力、多久开始犯晕、多久晕乎乎（分钟） */
data class WorkMinutes(val strain: Double = 15.0, val dizzyBouts: Double = 45.0, val dizzy: Double = 90.0)

/** 休息分档阈值（分钟） */
data class RestMinutes(val justDone: Double = 5.0, val doze: Double = 30.0, val sleep: Double = 120.0)

/**
 * 宠物的“脑子”：情绪、视线、眨眼、弹性、粒子、发呆小动作。由画面每帧推进。
 * 所有方法都在主线程调用。
 */
class PetBrain {
    // 外部数据决定的基础情绪
    var baseMood: Mood = Mood.Idle
        private set
    var quotaTight = false
        private set

    /** 有一家额度用光了：一直哭丧着脸，干活、休息时也一样（只有要你处理、出错、睡着时让位） */
    var quotaOut = false
        private set
    private var nextSob = 0.0
    private var transient: Mood? = null

    /** 表情过渡：屏幕上正在显示的表情、上一个表情、什么时候换的 */
    private var shownMood: Mood? = null
    private var prevShown: Mood? = null
    private var moodChangedAt = -10.0
    private var transientUntil = 0.0

    private var t = 0.0
    private var lastTick: Double? = null

    // 视线
    private var gazeX = 0.0
    private var gazeY = 0.0
    private var gazeTarget = Vec.Zero
    private var nextSaccade = 0.0
    private var finger: Vec? = null
    private var lookTarget: Vec? = null
    private var lookUntil = 0.0
    var tilt: Vec = Vec.Zero

    // 眨眼、单眼眨
    private var blinkStart = -10.0
    private var nextBlink = 2.0
    private var doubleBlink = false
    private var winkStart = -10.0
    private var winkSide = 1.0

    // 弹性：scale 偏离 1 的量
    private var sx = 0.0
    private var sy = 0.0
    private var vx = 0.0
    private var vy = 0.0
    private var headTilt = 0.0
    private var headTiltV = 0.0

    private var spin = 0.0
    private var scan = 0.0
    private var pupil = 1.0
    private var glowBoost = 0.0
    private var glitchUntil = 0.0
    private var chew = 0.0

    private val particleList = ArrayList<Particle>()
    val particles: List<Particle> get() = particleList
    private var nextZ = 0.0
    private var nextSweat = 0.0
    private var nextNote = 0.0
    private var nextMote = 0.0
    private var nextIdle = 8.0
    private var absorbed = 0

    // 交互统计
    private var lastInteraction = 0.0
    private var tapTimes = listOf<Double>()
    private var dragDir = 0
    private var dragFlips = 0
    private var lastDragX: Double? = null
    private var dragDistanceSinceTick = 0.0

    // 更细的交互记录
    private var rhythmTimes = listOf<Double>() // 最近 5 秒的点击，用来判断“打拍子”和“一直戳”
    private var touchPos = Vec.Zero
    private var eyePokes = listOf<Double>()
    private var headPats = listOf<Double>()
    private var poutUntil = 0.0 // 生闷气：这段时间点它只会扭头
    private var poutTaps = 0
    private var lastAngryAt = -100.0
    private var wokeAt = -100.0
    private var shakeTimes = listOf<Double>()
    private var flipTimes = listOf<Double>()
    private var lastMoveP: Vec? = null
    private var lastMoveT = 0.0
    private var circleAngle = 0.0
    private var lastAngle: Double? = null
    private var longPressAt: Double? = null
    private var lastSeenMood: Mood? = null
    private var lastFail = -1e9
    private var nextTear = 0.0

    /** 多久没碰就睡着（没有会话数据时） */
    var sleepAfter = 600.0

    var activity: PetActivity = PetActivity.Unknown
        set(value) {
            val old = field
            field = value
            // 连续干了多久：中间歇不到 5 分钟又接着干，算同一段
            val now = Instant.now()
            if (value is PetActivity.Working) {
                if (old !is PetActivity.Working) {
                    val end = busyEnd
                    if (busySince == null || end == null || secondsBetween(end, now) > 5 * 60) busySince = now
                }
            } else if (old is PetActivity.Working) {
                busyEnd = now
            }
        }

    /** 这一段连续干活从什么时候开始（干完活后保留，歇够 5 分钟再开工才重新计） */
    var busySince: Instant? = null
        private set
    private var busyEnd: Instant? = null

    /** 干活多久算吃力、多久开始犯晕、多久晕乎乎（分钟） */
    var workMinutes = WorkMinutes()
    val workedMinutes: Double
        get() {
            if (activity !is PetActivity.Working) return 0.0
            val b = busySince ?: return 0.0
            return secondsBetween(b, Instant.now()) / 60
        }
    private var nextDizzy = 0.0
    var satellites: List<Satellite> = emptyList()

    /** 休息分档阈值（分钟） */
    var restMinutes = RestMinutes()

    /** 单击眼睛时先问外面要不要处理（比如“知道了”），返回 true 就不做普通的点一下反应 */
    var onTap: (() -> Boolean)? = null

    /** 长按松手 */
    var onPetted: (() -> Unit)? = null
    private var nextQuestion = 0.0
    private var nextLineRead = 0.0
    private var readX = -0.6
    private var readY = -0.2
    private var nextGlitch = 0.0
    var nightMode = false
    var offline = false
    var ambient = true // 漂浮光点
    var haptics: Haptics = Haptics

    /** 表情馆里固定显示某个表情 */
    var lockedMood: Mood? = null

    /** 是否记进表情图鉴（表情馆里演示用的不算） */
    var recordsMoods = true

    /** 屏幕上正在显示的表情，界面可以直接观察（每帧推进时更新） */
    var displayedMood by mutableStateOf(Mood.Idle)
        private set

    private val handler = Handler(Looper.getMainLooper())
    private fun after(seconds: Double, block: () -> Unit) {
        handler.postDelayed({ block() }, (seconds * 1000).toLong())
    }

    val mood: Mood
        get() {
            lockedMood?.let { return it }
            val m = transient
            if (m != null && t < transientUntil) return m
            return when (val a = activity) {
                is PetActivity.Unknown -> {
                    if (t - lastInteraction > sleepAfter) Mood.Asleep
                    else if (nightMode && baseMood == Mood.Idle) Mood.Sleepy
                    else baseMood
                }
                is PetActivity.Working -> {
                    // 刚开工：正常干活；干久了吃力出汗；太久了晕乎乎
                    val wm = workedMinutes
                    if (wm >= workMinutes.dizzy) Mood.Dizzy
                    else if (wm >= workMinutes.strain) Mood.Strain
                    else if (a.phase == "thinking") Mood.Thinking
                    else if (a.phase == "writing") Mood.Focused
                    else Mood.Idle
                }
                is PetActivity.NeedsAction -> if (a.need == "permission") Mood.Surprised else Mood.Idle
                is PetActivity.Failed -> Mood.Worried
                is PetActivity.Stalled -> Mood.Sleepy
                is PetActivity.Rest -> {
                    // 碰一下临时叫醒 2 分钟
                    if (t - lastInteraction < 120) baseMood
                    else when (restTier) {
                        RestTier.Doze -> Mood.Sleepy
                        RestTier.Sleep -> Mood.Asleep
                        else -> Mood.Whistle // 没活干：吹口哨磨洋工
                    }
                }
            }
        }

    /** 现在处在哪一档休息；不在休息时返回 null */
    val restTier: RestTier?
        get() {
            val a = activity as? PetActivity.Rest ?: return null
            val since = a.since ?: return if (nightMode) RestTier.Sleep else RestTier.Idle
            val m = secondsBetween(since, Instant.now()) / 60
            if (m < restMinutes.justDone) return if (a.lastDone) RestTier.JustDone else RestTier.Idle
            if (nightMode && m >= 10) return RestTier.Sleep
            if (m < restMinutes.doze) return RestTier.Idle
            if (m < restMinutes.sleep) return RestTier.Doze
            return RestTier.Sleep
        }

    /** 按会话状态安排视线：返回 null 表示照常随机扫视 */
    private fun scriptedGaze(): Vec? {
        if (finger != null || transient != null) return null
        val l = lookTarget
        if (l != null && t < lookUntil) return l
        return when (val a = activity) {
            is PetActivity.Working -> when (a.phase) {
                "tool" -> Vec(sin(t * 4.2) * 0.6, 0.12) // 像在读东西：左右规律扫
                "writing" -> { // 一行一行从左往右扫
                    if (t >= nextLineRead) {
                        readX += 0.09
                        if (readX > 0.6) {
                            readX = -0.6
                            readY += 0.18
                            if (readY > 0.35) readY = -0.2
                        }
                        nextLineRead = t + 0.08
                    }
                    Vec(readX, readY)
                }
                "subagent" -> Vec(cos(t * 1.3) * 0.5, sin(t * 1.3) * 0.3)
                else -> null
            }
            // 盯着你，每隔几秒往电脑那边瞥一眼
            is PetActivity.NeedsAction -> if (t % 4.5 > 4.0) Vec(-0.85, 0.25) else Vec.Zero
            is PetActivity.Stalled -> Vec(sin(t * 0.7) * 0.75, 0.15)
            else -> null
        }
    }

    // ---- 推进一帧

    /** now：单调递增的秒数（比如帧时间 / 1e9） */
    fun step(now: Double): PetFrame {
        val dt = min(1.0 / 20, max(0.0, now - (lastTick ?: now)))
        lastTick = now
        t += dt
        if (lastInteraction == 0.0) lastInteraction = t
        if (transient != null && t >= transientUntil) transient = null
        // 一直按着不放：先舒服地眯眼，久了就在手里睡着
        longPressAt?.let { lp ->
            val held = t - lp
            if (held > 9 && transient != Mood.Asleep) setTransient(Mood.Asleep, 999.0)
            else if (held > 5 && held <= 9 && transient != Mood.Sleepy) setTransient(Mood.Sleepy, 999.0)
        }
        val act = activity
        // 额度用光：不压过干活、休息的表情，隔一分钟左右失落一下（挂着眼泪）
        if (quotaOut && transient == null && t >= nextSob) {
            val sleeping = act is PetActivity.Rest && restTier == RestTier.Sleep && t - lastInteraction >= 120
            val urgent = act is PetActivity.NeedsAction || act is PetActivity.Failed
            if (nextSob > 0 && !sleeping && !urgent) setTransient(Mood.Sad, 3.5)
            nextSob = t + rnd(50.0, 80.0)
        }
        // 干了 45～90 分钟：吃力之余隔一阵晕一下
        if (act is PetActivity.Working && transient == null && t >= nextDizzy) {
            val wm = workedMinutes
            if (wm >= workMinutes.dizzyBouts && wm < workMinutes.dizzy) {
                if (nextDizzy > 0) setTransient(Mood.Dizzy, 4.0)
                nextDizzy = t + rnd(25.0, 45.0)
            }
        }
        val m = mood
        if (shownMood != m) {
            shownMood?.let { prevShown = it; moodChangedAt = t }
            shownMood = m
        }
        if (m != lastSeenMood) {
            lastSeenMood = m
            if (recordsMoods) MoodDex.saw(m)
        }
        if (displayedMood != m) displayedMood = m

        idleActions(m)

        // 视线：手指 > 指定看某处 > 倾斜 + 随机扫视
        val fg = finger
        val lt = lookTarget
        if (fg != null) {
            gazeTarget = fg
        } else if (lt != null && t < lookUntil) {
            gazeTarget = lt
        } else if (t >= nextSaccade) {
            lookTarget = null
            val r = if (m == Mood.Asleep) 0.0 else if (m == Mood.Sleepy) 0.25 else 0.7
            gazeTarget = if (offline) {
                // 掉线：左右来回找
                Vec(if (gazeX > 0) -0.8 else 0.8, rnd(-0.2, 0.2))
            } else if (Random.nextDouble() < 0.35) {
                Vec.Zero
            } else {
                val a = rnd(0.0, 2 * PI)
                Vec(cos(a) * r * rnd(0.4, 1.0), sin(a) * r * 0.6 * rnd(0.4, 1.0))
            }
            if (m == Mood.Thinking) gazeTarget = Vec(0.55, -0.55)
            if (m == Mood.Worried) gazeTarget = Vec(rnd(-0.8, 0.8), 0.2)
            if (m == Mood.Sad) gazeTarget = Vec(rnd(-0.3, 0.3), 0.7)
            if (m == Mood.Scared) gazeTarget = Vec(rnd(-0.9, 0.9), rnd(-0.3, 0.3))
            if (m == Mood.Confused) gazeTarget = Vec(if (gazeX > 0) -0.6 else 0.6, -0.3)
            nextSaccade = t + if (m == Mood.Worried || m == Mood.Scared || offline) rnd(0.25, 1.0) else rnd(0.8, 3.6)
        }
        var target = scriptedGaze() ?: moodGaze(m) ?: gazeTarget
        if (finger == null) target = Vec(target.x + tilt.x * 0.8, target.y + tilt.y * 0.8)
        target = clampLen(target, 1.0)
        val k = 1 - exp(-dt * (if (finger != null) 18 else 14))
        gazeX += (target.x - gazeX) * k
        gazeY += (target.y - gazeY) * k

        // 眨眼
        if (t >= nextBlink && m !in noBlinkMoods) {
            blinkStart = t
            doubleBlink = Random.nextDouble() < 0.18
            nextBlink = t + rnd(2.2, 6.5)
        }
        val blinkDur = 0.15
        var blink = 0.0
        val bp = (t - blinkStart) / blinkDur
        if (bp >= 0 && bp < 1) blink = sin(bp * PI)
        else if (doubleBlink && bp >= 1.4 && bp < 2.4) blink = sin((bp - 1.4) * PI)

        var open = when (m) {
            Mood.Sleepy -> 0.42 + 0.06 * sin(t * 0.9)
            Mood.Asleep -> 0.0
            Mood.Surprised -> 1.15
            Mood.Annoyed -> 0.34
            Mood.Focused -> 0.3
            Mood.Strain -> 0.55
            Mood.Whistle -> 0.62
            Mood.Bored -> 0.5 + 0.04 * sin(t * 0.7)
            Mood.Sad -> 0.62
            Mood.Excited -> 1.1
            Mood.Scared -> 1.05
            else -> 1.0
        }
        if (act is PetActivity.Working && act.phase == "compacting" && transient == null && t % 5 < 1.8) open = 0.05
        open *= (1 - blink * 0.95)

        val wp = (t - winkStart) / 0.45
        val wink = if (wp >= 0 && wp < 1) sin(wp * PI) * winkSide else 0.0

        // 弹簧
        val kS = 260.0
        val dS = 14.0
        vx += (-kS * sx - dS * vx) * dt
        vy += (-kS * sy - dS * vy) * dt
        sx += vx * dt
        sy += vy * dt
        headTiltV += (-120 * headTilt - 10 * headTiltV) * dt
        headTilt += headTiltV * dt

        if (m == Mood.Dizzy) spin += dt * 9 else spin *= 0.9
        scan = if (m == Mood.Thinking) (t * 0.9) % 1.0 else 0.0
        val pupilTarget = when (m) {
            Mood.Love -> 1.25
            Mood.Surprised -> 0.7
            Mood.Angry -> 0.8
            Mood.Scared -> 0.5
            Mood.Excited, Mood.Starry -> 1.3
            else -> 1.0
        }
        pupil += (pupilTarget - pupil) * (1 - exp(-dt * 8))
        glowBoost *= exp(-dt * 2.5)
        chew *= exp(-dt * 5)

        var glitch = 0.0
        if (t < glitchUntil) glitch = rnd(0.3, 1.0)
        if (offline && Random.nextDouble() < 0.012) glitchUntil = t + 0.12

        // 情绪自带的粒子
        if (m == Mood.Asleep && t >= nextZ) {
            emit(ParticleKind.Z, 0.55, -0.6, 0.12, -0.25, 2.6, rnd(0.12, 0.2))
            nextZ = t + 1.3
        }
        if (m == Mood.Strain && t >= nextSweat) { // 吃力：额头一颗颗冒汗
            emit(ParticleKind.Sweat, rnd(0.55, 0.9), -0.55, 0.04, 0.4, 1.3, 0.1)
            nextSweat = t + rnd(0.8, 1.5)
        }
        if (m == Mood.Whistle && t >= nextNote) { // 吹口哨：音符从嘴边飘出来
            emit(ParticleKind.Note, 0.35, 0.55, rnd(0.12, 0.25), -0.22, 2.2, rnd(0.16, 0.22))
            nextNote = t + rnd(0.9, 1.6)
        }
        if (m == Mood.Worried && t >= nextSweat) {
            emit(ParticleKind.Sweat, rnd(0.7, 0.85), -0.45, 0.02, 0.35, 1.4, 0.11)
            nextSweat = t + rnd(1.4, 2.6)
        }
        if (m == Mood.Dizzy && (t * 6).toInt() != ((t - dt) * 6).toInt()) {
            val a = spin * 0.6
            emit(ParticleKind.Star, cos(a) * 0.9, -0.85 + sin(a) * 0.12, 0.0, 0.0, 0.5, 0.1)
        }
        if (m == Mood.Cry && t >= nextTear) { // 眼泪从两只眼睛下沿掉下来
            for (ex in doubleArrayOf(-0.46, 0.46)) {
                emit(ParticleKind.Sweat, ex + rnd(-0.08, 0.08), 0.2, ex * 0.15, 0.5, 1.1, 0.09)
            }
            nextTear = t + 0.35
        }
        if ((m == Mood.Starry || m == Mood.Excited) && (t * 5).toInt() != ((t - dt) * 5).toInt() && Random.nextDouble() < 0.6) {
            emit(
                if (m == Mood.Starry) ParticleKind.Star else ParticleKind.Spark,
                rnd(-1.2, 1.2), rnd(-0.9, 0.6), 0.0, -0.15, 0.7, if (m == Mood.Starry) 0.09 else 0.06,
            )
        }
        if (m == Mood.Confused && t >= nextQuestion) {
            emit(ParticleKind.Question, 0.6, -0.8, 0.03, -0.12, 1.4, 0.2)
            nextQuestion = t + 1.4
        }
        // 会话状态自带的粒子和故障
        when (act) {
            is PetActivity.Working -> {
                if (act.phase == "thinking" && (t * 3).toInt() != ((t - dt) * 3).toInt() && Random.nextDouble() < 0.5) {
                    emit(ParticleKind.Spark, rnd(-0.3, 0.5), -0.75, 0.0, -0.18, 1.0, 0.04)
                }
                if (act.phase == "retrying" && t >= nextGlitch) {
                    glitchUntil = t + 0.18
                    nextGlitch = t + rnd(1.2, 2.5)
                }
                if (act.quotaTight && t >= nextSweat) {
                    emit(ParticleKind.Sweat, rnd(0.7, 0.85), -0.45, 0.02, 0.35, 1.4, 0.11)
                    nextSweat = t + rnd(2.5, 4.0)
                }
            }
            is PetActivity.NeedsAction -> {
                if (act.need != "permission" && t >= nextQuestion) {
                    emit(ParticleKind.Question, 0.35, -0.8, 0.02, -0.15, 1.6, 0.22)
                    nextQuestion = t + 1.6
                }
            }
            is PetActivity.Failed -> {
                if (t >= nextGlitch) {
                    glitchUntil = t + 0.25
                    nextGlitch = t + rnd(1.5, 3.0)
                }
            }
            else -> {}
        }

        // 漂浮的像素光点：让画面一直有点东西在动
        if (ambient && t >= nextMote && m != Mood.Asleep) {
            emit(ParticleKind.Mote, rnd(-1.5, 1.5), rnd(0.6, 1.2), rnd(-0.03, 0.03), -rnd(0.08, 0.2), rnd(3.0, 6.0), rnd(0.015, 0.04))
            nextMote = t + rnd(0.18, 0.45)
        }

        // 粒子推进
        var eaten = 0
        val it = particleList.iterator()
        while (it.hasNext()) {
            val p = it.next()
            p.life -= dt
            if (p.life <= 0) {
                it.remove()
                continue
            }
            if (p.kind == ParticleKind.Bit) {
                // 数据块被吸进宠物
                val dx = -p.x
                val dy = -p.y
                val d = max(0.001, sqrt(dx * dx + dy * dy))
                if (d < 0.22) {
                    eaten += 1
                    it.remove()
                    continue
                }
                val sp = 1.6 + (1 - p.life / p.maxLife) * 2.5
                p.vx = p.vx * 0.9 + dx / d * sp * 0.1 * 60 * dt
                p.vy = p.vy * 0.9 + dy / d * sp * 0.1 * 60 * dt
            }
            p.x += p.vx * dt
            p.y += p.vy * dt
            if (p.kind == ParticleKind.Coin) p.vy += 1.6 * dt
            if (p.kind == ParticleKind.Confetti) {
                p.vy += 0.5 * dt
                p.vx *= 0.99
                p.x += sin(t * 4 + p.maxLife * 9) * 0.004
            }
            if (p.kind == ParticleKind.Z) p.x += sin(t * 3 + p.maxLife) * 0.002
            p.spin += dt * (if (p.kind == ParticleKind.Coin) 7.0 else 1.5)
        }
        if (eaten > 0) {
            absorbed += eaten
            chew = min(1.0, chew + 0.35)
            vx -= 0.4
            vy += 0.5
            if (absorbed % 3 == 0) haptics.tick()
        }

        val breath = 0.08 * sin(t * 1.3)
        var bob = if (m == Mood.Asleep) sin(t * 0.8) * 0.012 else sin(t * 1.6) * 0.022
        var moodTilt = 0.0
        when (m) {
            Mood.Excited -> bob = -abs(sin(t * 7.5)) * 0.07 // 跟着节拍蹦
            Mood.Giggle -> { // 笑得发抖
                bob = sin(t * 22) * 0.012
                moodTilt = sin(t * 11) * 0.05
            }
            Mood.Scared -> moodTilt = sin(t * 47) * 0.015
            Mood.Confused -> moodTilt = 0.17
            Mood.Pout -> moodTilt = -0.14
            Mood.Sad -> bob += 0.035
            Mood.Whistle -> moodTilt = 0.07 * sin(t * 1.4) // 跟着调子轻轻晃
            Mood.Strain -> bob += sin(t * 14) * 0.006 // 用力到发抖
            Mood.Dead -> {
                bob = 0.03
                moodTilt = 0.22
            }
            Mood.Shy -> moodTilt = -0.08
            else -> {}
        }
        val asking = act is PetActivity.NeedsAction && (act.need == "choice" || act.need == "reply")
        return PetFrame(
            time = t, mood = m, gaze = Vec(gazeX, gazeY), open = open,
            squashX = 1 + sx + chew * 0.05, squashY = 1 + sy - chew * 0.05,
            bob = bob,
            tiltAngle = headTilt + moodTilt + (if (m == Mood.Worried) sin(t * 9) * 0.01 else 0.0) + (if (asking) 0.12 else 0.0),
            pupil = pupil, spin = spin, scan = scan,
            glow = (if (offline) 0.45 else 1.0) + glowBoost + breath + (if (m == Mood.Love) 0.25 * (0.5 + 0.5 * sin(t * 6)) else 0.0),
            particles = ArrayList(particleList), wink = wink, glitch = glitch, offline = offline, chew = chew,
            satellites = satellites, alert = alertPulse,
            prevMood = prevShown, blend = min(1.0, max(0.0, (t - moodChangedAt) / MOOD_BLEND_TIME)),
        )
    }

    /** 有些表情自带固定视线：害羞往下躲、无聊看天、生闷气扭头、嫌弃斜眼 */
    private fun moodGaze(m: Mood): Vec? {
        if (finger != null) return null
        return when (m) {
            Mood.Shy -> Vec(0.55, 0.6)
            Mood.Bored -> Vec(-0.6 + 0.15 * sin(t * 0.4), -0.65)
            Mood.Pout -> Vec(-0.95, 0.15)
            Mood.Annoyed -> Vec(0.85, 0.05)
            Mood.Suspicious -> Vec(0.35 * sin(t * 1.2), 0.0)
            Mood.Focused, Mood.Blank, Mood.Dead, Mood.Starry -> Vec.Zero
            Mood.Whistle -> Vec(0.45 + 0.2 * sin(t * 0.5), -0.55) // 望天，事不关己
            else -> null
        }
    }

    private val alertPulse: Double
        get() = if (activity is PetActivity.NeedsAction) 0.5 + 0.5 * sin(t * 4) else 0.0

    /** 发呆时每隔一阵做个小动作，挂机时画面不死板 */
    private fun idleActions(m: Mood) {
        if (t < nextIdle) return
        nextIdle = t + rnd(7.0, 16.0)
        if (finger != null || transient != null || m != Mood.Idle || offline) return
        if (restTier == RestTier.JustDone && Random.nextBoolean()) { // 刚忙完：得意地瞥一眼面板
            setTransient(Mood.Smug, 1.6)
            lookAt(Vec(0.95, 0.1), 1.4)
            return
        }
        if (activity is PetActivity.Working) return // 干活时不做发呆小动作
        // 很久没人理：多半在无聊或者发呆
        if (t - lastInteraction > 300 && Random.nextDouble() < 0.5) {
            if (Random.nextBoolean()) setTransient(Mood.Bored, 4.0) else setTransient(Mood.Blank, 2.2)
            return
        }
        when (Random.nextInt(12)) {
            8 -> setTransient(Mood.Suspicious, 2.2) // 盯着你看，有点怀疑
            9 -> setTransient(Mood.Blank, 1.6) // 走神
            10 -> setTransient(Mood.Bored, 3.0) // 无聊地看天
            11 -> { // 突然自己乐起来
                setTransient(Mood.Giggle, 1.2)
                haptics.tick()
            }
            0 -> lookAt(Vec(0.95, rnd(-0.1, 0.3)), 1.6) // 偷看一眼右边的面板
            1 -> { // 眨一只眼
                winkStart = t
                winkSide = if (Random.nextBoolean()) 1.0 else -1.0
            }
            2 -> glitchUntil = t + 0.22 // 故障闪一下
            3 -> { // 歪头
                headTiltV += rnd(4.0, 6.0) * (if (Random.nextBoolean()) 1 else -1)
                punch(0.04, -0.04)
            }
            4 -> { // 打个哈欠
                setTransient(Mood.Sleepy, 1.6)
                punch(-0.05, 0.1)
            }
            5 -> { // 左右张望
                lookAt(Vec(-0.9, 0.0), 0.7)
                after(0.8) { lookAt(Vec(0.9, 0.0), 0.7) }
            }
            6 -> setTransient(Mood.Thinking, 1.3) // 自检扫描
            else -> { // 冒点火花
                burst(ParticleKind.Spark, 3)
                glowBoost = 0.4
            }
        }
    }

    // ---- 外部事件

    /** 右边面板正在看的那家服务；null（“现场”页、没数据）时看所有服务里最紧张的 */
    var focusId: String? = null
        private set
    private var lastSnapshot: Snapshot? = null

    /** HUD 上的 LOAD：和表情用同一个数（停在哪张卡就是哪一家） */
    fun moodLoad(s: Snapshot): Double = moodUsed(s)

    /** 表情跟着哪个额度走：停在哪张卡就看哪一家 */
    private fun moodUsed(s: Snapshot): Double {
        val id = focusId
        if (id != null) s.providers.firstOrNull { it.id == id }?.let { return used(it) }
        return s.worstUsedPercent
    }

    private fun applyQuotaMood(s: Snapshot) {
        val used = moodUsed(s)
        // 额度告急才一直着急；得意只在省的钱变多时露一下（celebrate），平时太嚣张不好看
        baseMood = if (used >= 99.5) Mood.Sad else if (used >= 85) Mood.Worried else Mood.Idle
        quotaTight = used >= 85
        quotaOut = used >= 99.5
    }

    /** 翻到另一张卡：看一眼，表情换成这一家的 */
    fun focus(id: String?) {
        if (id == focusId) return
        focusId = id
        val s = lastSnapshot ?: return
        applyQuotaMood(s)
        // 翻过来先按这一家的额度摆 3 秒表情：AI 在干活时干活表情优先，不这样就看不出换了卡
        val used = moodUsed(s)
        if (used >= 99.5) setTransient(Mood.Sad, 3.0)
        else if (used >= 85) setTransient(Mood.Worried, 3.0)
        else if (used <= 40) setTransient(Mood.Happy, 2.5)
        if (!quotaOut) nextSob = t + 30
    }

    fun setData(s: Snapshot?, previous: Snapshot?) {
        s ?: return
        lastSnapshot = s
        val worst = s.worstUsedPercent
        applyQuotaMood(s)

        if (previous != null) {
            val more = s.totals.todayTokens - previous.totals.todayTokens
            if (more > 0) feed(min(24, 6 + (log10(max(10.0, more)) * 2).toInt()))
            if (s.totals.savedUSD > previous.totals.savedUSD + 0.009) {
                after(1.4) { celebrate() }
            }
            // 哪家刚用光都算事件，不管右边停在哪张卡：先大哭一场
            if (worst >= 99.5 && previous.worstUsedPercent < 99.5) {
                haptics.warning()
                setTransient(Mood.Cry, 4.0)
                punch(0.1, -0.08)
                nextSob = t + 30
            } else if (worst >= 85 && previous.worstUsedPercent < 85) {
                haptics.warning()
                setTransient(Mood.Surprised, 1.2)
                punch(0.12, -0.1)
            }
        }
    }

    /** 看向某处一会儿（比如面板翻页时看一眼）。duration 单位是秒 */
    fun lookAt(p: Vec, duration: Double) {
        lookTarget = p
        lookUntil = t + duration
        nextSaccade = t + duration
    }

    /** 新的 token 进来了：一串数据块从右边飞进嘴里 */
    fun feed(bits: Int) {
        lookAt(Vec(0.9, 0.0), 1.2)
        for (i in 0 until bits) {
            after(i * 0.05) {
                emit(ParticleKind.Bit, rnd(1.8, 2.6), rnd(-0.7, 0.7), -0.6, rnd(-0.3, 0.3), 2.2, rnd(0.03, 0.06))
            }
        }
    }

    /** 周额度重置了：满屏彩屑往下飘，再撒一把金币 */
    fun confetti() {
        setTransient(Mood.Happy, 4.0)
        glowBoost = 0.9
        punch(-0.12, 0.18)
        for (i in 0 until 56) {
            after(i * 0.025) {
                emit(ParticleKind.Confetti, rnd(-2.2, 2.2), rnd(-1.9, -1.2), rnd(-0.25, 0.25), rnd(0.15, 0.45), rnd(3.0, 4.5), rnd(0.035, 0.06))
            }
        }
        after(0.8) { celebrate() }
    }

    /** 省下的钱变多了：撒金币 */
    fun celebrate() {
        setTransient(Mood.Smug, 3.0)
        glowBoost = 0.8
        punch(-0.08, 0.14)
        for (i in 0 until 14) {
            val a = rnd(-2.6, -0.5)
            val sp = rnd(0.7, 1.4)
            emit(ParticleKind.Coin, (if (i % 2 == 0) -1 else 1) * 0.1, -0.2, cos(a) * sp, sin(a) * sp, 1.6, rnd(0.08, 0.13))
        }
        haptics.kaChing(5)
    }

    fun thinkingStarted() {
        setTransient(Mood.Thinking, 30.0)
        haptics.thinking()
    }

    fun thinkingEnded() {
        if (transient == Mood.Thinking) transient = null
        punch(-0.05, 0.08)
        burst(ParticleKind.Spark, 6)
    }

    /** 电脑上某个会话发生了一次性事件：演 3～5 秒再回到常驻状态（震动由会话提醒那边管） */
    fun sessionEvent(type: String, quiet: Boolean, durationSec: Double?) {
        when (type) {
            "started" -> {
                val wasAsleep = mood == Mood.Asleep || mood == Mood.Sleepy
                lastInteraction = max(lastInteraction, t - 110) // 醒着待一会儿
                setTransient(Mood.Surprised, if (wasAsleep) 1.1 else 0.7)
                punch(if (wasAsleep) 0.24 else 0.12, if (wasAsleep) -0.2 else -0.1)
                lookAt(Vec.Zero, 0.8)
                if (wasAsleep) glitchUntil = t + 0.2
            }
            "done" -> {
                if (quiet) {
                    punch(-0.05, 0.08)
                    burst(ParticleKind.Spark, 3)
                    return
                }
                // 干了 10 分钟以上的大活：星星眼
                setTransient(if ((durationSec ?: 0.0) >= 600) Mood.Starry else Mood.Happy, 3.5)
                punch(-0.1, 0.16)
                glowBoost = 0.6
                val n = min(16, 5 + ((durationSec ?: 60.0) / 90).toInt()) // 干得越久火花越多
                burst(ParticleKind.Spark, n)
            }
            "aborted" -> {
                blinkStart = t
                setTransient(Mood.Sleepy, 0.7)
                punch(0.06, 0.06)
            }
            "failed" -> {
                // 半小时内接连出错：气不起来了，直接哭
                val again = t - lastFail < 1800
                setTransient(if (again) Mood.Cry else Mood.Angry, if (again) 3.0 else 1.6)
                lastFail = t
                glitchUntil = t + 0.5
                punch(0.2, -0.16)
            }
            "needsAction" -> {
                setTransient(Mood.Surprised, 1.0)
                punch(0.2, -0.18)
                glowBoost = 0.7
                lookAt(Vec.Zero, 1.2)
            }
            "resolved", "resumed" -> {
                punch(-0.06, 0.1)
                setTransient(Mood.Happy, 0.6)
            }
            "stalled" -> {
                setTransient(Mood.Confused, 2.4)
                lookAt(Vec(-0.8, 0.1), 0.8)
                after(0.9) { lookAt(Vec(0.8, 0.1), 0.8) }
            }
        }
    }

    fun boot() {
        lastInteraction = t
        setTransient(Mood.Surprised, 0.7)
        punch(0.18, -0.15)
        glitchUntil = t + 0.3
        haptics.boot()
    }

    // ---- 触摸，坐标都是相对宠物中心、按宠物半宽归一化

    fun touchDown(p: Vec) {
        val wasAsleep = mood == Mood.Asleep
        val away = t - lastInteraction
        lastInteraction = t
        touchPos = p
        lastDragX = p.x
        dragFlips = 0
        dragDir = 0
        dragDistanceSinceTick = 0.0
        flipTimes = emptyList()
        circleAngle = 0.0
        lastAngle = null
        lastMoveP = null
        val tr = transient
        if (wasAsleep) {
            wokeAt = t
            setTransient(Mood.Surprised, 0.9)
            punch(0.22, -0.18)
            haptics.startle()
        } else if (away > 1200 && (tr == null || tr in welcomeBackOver)) {
            // 二十分钟没见：你回来啦
            setTransient(Mood.Excited, 2.0)
            punch(-0.12, 0.18)
            burst(ParticleKind.Spark, 6)
            haptics.happy()
        }
    }

    fun touchMoved(p: Vec, isDrag: Boolean) {
        lastInteraction = t
        if (!isDrag) return
        finger = clampLen(p, 1.2)

        // 手指移得太快：吓一跳
        val lm = lastMoveP
        if (lm != null && t - lastMoveT > 0.001) {
            val sp = hypot(p.x - lm.x, p.y - lm.y) / (t - lastMoveT)
            if (sp > 9 && transient != Mood.Scared && transient != Mood.Love && transient != Mood.Giggle) {
                setTransient(Mood.Scared, 0.9)
                punch(0.15, -0.12)
                haptics.startle()
            }
        }
        lastMoveP = p
        lastMoveT = t

        // 手指凑到眼睛上：眯起来躲
        val nearEye = (abs(p.x + 0.46) < 0.16 || abs(p.x - 0.46) < 0.16) && abs(p.y) < 0.22
        if (nearEye && dragFlips < 2 && (transient == null || transient == Mood.Squint)) setTransient(Mood.Squint, 0.3)

        // 绕着它画圈：看晕了
        val a = atan2(p.y, p.x)
        val la = lastAngle
        if (la != null && hypot(p.x, p.y) > 0.35) {
            var d = a - la
            if (d > PI) d -= 2 * PI
            if (d < -PI) d += 2 * PI
            circleAngle += d
        }
        lastAngle = a
        if (abs(circleAngle) > 4 * PI && transient != Mood.Dizzy) {
            circleAngle = 0.0
            setTransient(Mood.Dizzy, 2.0)
            haptics.dizzy()
            return
        }

        // 来回摸 = 撸宠物；来回得又快又短 = 挠痒痒
        lastDragX?.let { lx ->
            val dx = p.x - lx
            dragDistanceSinceTick += abs(dx)
            val dir = if (dx > 0.015) 1 else if (dx < -0.015) -1 else 0
            if (dir != 0 && dir != dragDir) {
                if (dragDir != 0) {
                    dragFlips += 1
                    flipTimes = flipTimes.filter { t - it < 0.9 } + t
                }
                dragDir = dir
            }
        }
        lastDragX = p.x
        if (dragDistanceSinceTick > 0.18) {
            dragDistanceSinceTick = 0.0
            haptics.tick()
        }
        // 正在画圈或者已经被转晕：不算撸
        if (abs(circleAngle) > 1.5 * PI || transient == Mood.Dizzy) return
        if (flipTimes.size >= 5) {
            if (transient != Mood.Giggle) haptics.happy()
            setTransient(Mood.Giggle, 1.2)
            if ((t * 4).toInt() != ((t - 1.0 / 60) * 4).toInt()) burst(ParticleKind.Spark, 2)
            return
        }
        if (dragFlips >= 4 && mood != Mood.Love) {
            // 刚惹它生气又来摸：先害羞，再原谅
            setTransient(if (t < poutUntil || t - lastAngryAt < 8) Mood.Shy else Mood.Love, 2.5)
            poutUntil = 0.0
            haptics.heartbeat()
            burst(ParticleKind.Heart, 4)
        } else if (dragFlips >= 4 && (t * 2).toInt() != ((t - 1.0 / 60) * 2).toInt()) {
            emit(ParticleKind.Heart, rnd(-0.5, 0.5), -0.5, 0.0, -0.4, 1.2, 0.12)
            if (transient != Mood.Shy) setTransient(Mood.Love, 2.0)
        }
    }

    /** 按住超过 0.45 秒没怎么动：被摸舒服 */
    fun longPressBegan() {
        lastInteraction = t
        longPressAt = t
        // 生气时按住它 = 哄：先害羞
        val coaxing = t < poutUntil || t - lastAngryAt < 8
        setTransient(if (coaxing) Mood.Shy else Mood.Happy, 999.0)
        poutUntil = 0.0
        punch(0.06, -0.06)
        haptics.purrStart()
    }

    fun touchUp(isDrag: Boolean, wasLongPress: Boolean) {
        finger = null
        lastInteraction = t
        val held = longPressAt?.let { t - it } ?: 0.0
        longPressAt = null
        if (wasLongPress) {
            haptics.purrStop()
            if (held > 9) {
                // 在手里睡着了，松手后接着睡一会儿
                setTransient(Mood.Asleep, 6.0)
            } else if (transient == Mood.Shy) {
                setTransient(Mood.Shy, 1.8)
                burst(ParticleKind.Heart, 2)
            } else {
                setTransient(Mood.Love, 1.8)
                burst(ParticleKind.Heart, 3)
            }
            onPetted?.invoke()
            return
        }
        if (isDrag) {
            if (transient == Mood.Love) setTransient(Mood.Love, 1.5)
            if (transient == Mood.Squint || transient == Mood.Scared) transient = null
            return
        }
        tap()
    }

    private fun tap() {
        tapTimes = tapTimes.filter { t - it < 1.6 } + t
        rhythmTimes = rhythmTimes.filter { t - it < 5 } + t
        val n = tapTimes.size
        if (n == 1 && onTap?.invoke() == true) {
            // “知道了”：点点头
            punch(-0.1, 0.14)
            after(0.22) { punch(-0.08, 0.1) }
            haptics.tap()
            return
        }
        // 生闷气：不理你，只把头扭得更开；一直戳就戳哭了
        if (t < poutUntil) {
            poutTaps += 1
            poutUntil = max(poutUntil, t + 3)
            headTiltV -= 3
            punch(0.05, -0.04)
            haptics.tick()
            if (poutTaps >= 6) {
                poutTaps = 0
                poutUntil = t + 3.2
                setTransient(Mood.Cry, 3.0)
                haptics.sob()
            } else {
                setTransient(Mood.Pout, poutUntil - t)
            }
            return
        }
        // 刚被叫醒就戳：起床气
        if (t - wokeAt < 3 && t - wokeAt > 0.4) {
            setTransient(Mood.Annoyed, 1.8)
            punch(0.06, -0.04)
            haptics.tap()
            return
        }
        if (n >= 2 && t - tapTimes[n - 2] < 0.32 && restTier == RestTier.JustDone) {
            // 刚忙完时双击 = 击掌
            celebrate()
            return
        }
        // 5 秒里戳了 12 下以上：先哭，再生闷气
        if (rhythmTimes.size >= 12) {
            rhythmTimes = emptyList()
            tapTimes = emptyList()
            setTransient(Mood.Cry, 2.6)
            poutUntil = t + 9
            poutTaps = 0
            after(2.6) {
                if (t < poutUntil) setTransient(Mood.Pout, poutUntil - t)
            }
            punch(0.18, -0.12)
            haptics.sob()
            return
        }
        // 匀速打拍子（间隔 0.42～0.9 秒、快慢差不多）：跟着节奏蹦
        if (rhythmTimes.size >= 4) {
            val r = rhythmTimes.takeLast(4)
            val gaps = (1 until r.size).map { r[it] - r[it - 1] }
            val lo = gaps.min()
            val hi = gaps.max()
            if (lo > 0.42 && hi < 0.9 && hi / lo < 1.35) {
                setTransient(Mood.Excited, hi * 2.2)
                punch(-0.14, 0.2)
                burst(ParticleKind.Spark, 3)
                haptics.happy()
                return
            }
        }
        if (n >= 5) {
            setTransient(Mood.Angry, 2.2)
            lastAngryAt = t
            punch(0.25, -0.2)
            headTiltV += rnd(-6.0, 6.0)
            glitchUntil = t + 0.25
            haptics.angry()
            tapTimes = emptyList()
            return
        }
        if (n == 4) {
            // 快生气了：先给个嫌弃脸
            setTransient(Mood.Annoyed, 1.4)
            punch(0.08, -0.06)
            haptics.warning()
            return
        }
        if (n == 3 && t - tapTimes[0] < 0.75) {
            setTransient(Mood.Starry, 1.6)
            punch(-0.14, 0.18)
            burst(ParticleKind.Star, 5)
            glowBoost = 0.6
            haptics.kaChing(2)
            return
        }
        if (n >= 2 && t - tapTimes[n - 2] < 0.32) {
            setTransient(Mood.Happy, 1.6)
            punch(-0.12, 0.16)
            burst(ParticleKind.Spark, 5)
            haptics.happy()
            return
        }

        // 单击：看点在哪儿
        val p = touchPos
        val side = doubleArrayOf(-1.0, 1.0).firstOrNull { abs(p.x - it * 0.46) < 0.24 && abs(p.y) < 0.36 }
        if (side != null) {
            // 戳到眼睛：那只眼眯起来；同一阵子戳了三次就嫌弃
            eyePokes = eyePokes.filter { t - it < 4 } + t
            winkStart = t
            winkSide = side
            val many = eyePokes.size >= 3
            setTransient(if (many) Mood.Annoyed else Mood.Squint, if (many) 1.4 else 0.55)
            if (many) eyePokes = emptyList()
            punch(0.08, -0.08)
            haptics.tap()
            return
        }
        if (p.y < -0.42) {
            // 拍拍头：开心，连着拍就害羞
            headPats = headPats.filter { t - it < 5 } + t
            setTransient(if (headPats.size >= 3) Mood.Shy else Mood.Happy, 1.0)
            punch(-0.04, 0.12)
            haptics.heartbeat()
            if (headPats.size >= 3) burst(ParticleKind.Heart, 2)
            return
        }
        if (p.y > 0.42) {
            // 挠下巴：咯咯笑
            setTransient(Mood.Giggle, 0.9)
            punch(0.04, -0.1)
            haptics.happy()
            return
        }
        blinkStart = t
        doubleBlink = false
        punch(0.1, -0.12)
        headTiltV += rnd(-3.0, 3.0)
        if (transient == null || transient == Mood.Smug) {
            // 单击偶尔给点别的反应，免得每次都一样
            val r = Random.nextDouble()
            if (r < 0.12) setTransient(Mood.Blank, 0.7)
            else if (r < 0.22) setTransient(Mood.Suspicious, 1.1)
            else if (r < 0.3) setTransient(Mood.Confused, 1.0)
            else setTransient(Mood.Surprised, 0.25)
        }
        haptics.tap()
    }

    fun shake() {
        lastInteraction = t
        shakeTimes = shakeTimes.filter { t - it < 5 } + t
        if (mood == Mood.Asleep) {
            // 睡着被摇醒：吓坏了
            wokeAt = t
            setTransient(Mood.Scared, 1.6)
            punch(0.25, -0.2)
            haptics.startle()
            return
        }
        if (shakeTimes.size >= 2) {
            // 连摇两次：晕死过去，过一会儿再缓过来
            shakeTimes = emptyList()
            setTransient(Mood.Dead, 2.8)
            punch(0.25, 0.25)
            glitchUntil = t + 0.6
            haptics.knockout()
            after(2.8) {
                if (transient == null) {
                    setTransient(Mood.Dizzy, 1.2)
                    glitchUntil = t + 0.2
                }
            }
            return
        }
        setTransient(Mood.Dizzy, 2.4)
        punch(0.2, 0.2)
        headTiltV += 8
        glitchUntil = t + 0.4
        haptics.dizzy()
    }

    /** 主动演一遍某个表情：带上它的粒子、弹跳和震动（表情馆、主屏点播用）。duration 单位是秒 */
    fun perform(m: Mood, duration: Double = 3.0) {
        lastInteraction = t
        if (lockedMood == null) setTransient(m, duration)
        when (m) {
            Mood.Happy -> { punch(-0.12, 0.16); burst(ParticleKind.Spark, 5); haptics.happy() }
            Mood.Smug -> {
                glowBoost = 0.8
                punch(-0.08, 0.14)
                for (i in 0 until 10) {
                    val a = rnd(-2.6, -0.5)
                    val sp = rnd(0.7, 1.4)
                    emit(ParticleKind.Coin, (if (i % 2 == 0) -1 else 1) * 0.1, -0.2, cos(a) * sp, sin(a) * sp, 1.6, 0.1)
                }
                haptics.kaChing(3)
            }
            Mood.Love -> { burst(ParticleKind.Heart, 5); punch(0.06, -0.06); haptics.heartbeat() }
            Mood.Shy -> { burst(ParticleKind.Heart, 2); punch(0.04, 0.06); haptics.heartbeat() }
            Mood.Giggle, Mood.Excited -> { punch(-0.14, 0.2); burst(ParticleKind.Spark, 6); haptics.happy() }
            Mood.Starry -> { punch(-0.14, 0.18); burst(ParticleKind.Star, 6); glowBoost = 0.6; haptics.kaChing(2) }
            Mood.Surprised -> { punch(0.2, -0.18); glowBoost = 0.5; haptics.startle() }
            Mood.Scared -> { punch(0.15, -0.12); haptics.startle() }
            Mood.Angry -> { punch(0.25, -0.2); headTiltV += 5; glitchUntil = t + 0.25; haptics.angry() }
            Mood.Annoyed, Mood.Pout -> { punch(0.08, -0.06); headTiltV -= 3; haptics.warning() }
            Mood.Cry, Mood.Sad -> { punch(0.06, 0.08); haptics.sob() }
            Mood.Dead -> { punch(0.25, 0.25); glitchUntil = t + 0.6; haptics.knockout() }
            Mood.Dizzy -> { punch(0.2, 0.2); headTiltV += 8; glitchUntil = t + 0.3; haptics.dizzy() }
            Mood.Thinking, Mood.Focused -> { burst(ParticleKind.Spark, 3); haptics.thinking() }
            Mood.Confused -> { headTiltV += 4; haptics.tick() }
            Mood.Sleepy, Mood.Asleep, Mood.Bored -> { punch(-0.05, 0.1); haptics.tick() }
            else -> { punch(0.1, -0.12); haptics.tap() }
        }
    }

    /** 外接旋钮之类的输入：转动时眼睛跟着左右看（对应 iOS 手表的数码表冠，安卓端暂时没人调用） */
    fun crown(x: Double) {
        lastInteraction = t
        lookAt(Vec(x.coerceIn(-1.0, 1.0), 0.0), 1.2)
    }

    // ---- 工具

    private fun setTransient(m: Mood, dur: Double) {
        transient = m
        transientUntil = t + dur
    }

    private fun punch(x: Double, y: Double) {
        vx += x * 14
        vy += y * 14
    }

    private fun emit(k: ParticleKind, x: Double, y: Double, vx: Double, vy: Double, life: Double, size: Double) {
        if (particleList.size > 120) {
            val i = particleList.indexOfFirst { it.kind == ParticleKind.Mote }
            particleList.removeAt(if (i >= 0) i else 0)
        }
        particleList.add(Particle(k, x, y, vx, vy, life, life, size, rnd(0.0, 6.0)))
    }

    private fun burst(k: ParticleKind, n: Int) {
        repeat(n) {
            val a = rnd(-2.8, -0.3)
            val sp = rnd(0.3, 0.7)
            emit(k, rnd(-0.3, 0.3), -0.3, cos(a) * sp, sin(a) * sp, 1.2, if (k == ParticleKind.Heart) 0.13 else 0.07)
        }
    }

    private fun clampLen(p: Vec, maxLen: Double): Vec {
        val l = sqrt(p.x * p.x + p.y * p.y)
        return if (l > maxLen) Vec(p.x / l * maxLen, p.y / l * maxLen) else p
    }

    companion object {
        /** 表情过渡用时（秒） */
        const val MOOD_BLEND_TIME = 0.26

        private val noBlinkMoods = setOf(
            Mood.Asleep, Mood.Happy, Mood.Dizzy, Mood.Love, Mood.Starry, Mood.Dead, Mood.Squint, Mood.Giggle, Mood.Pout, Mood.Shy,
        )
        private val welcomeBackOver = setOf(Mood.Bored, Mood.Blank, Mood.Suspicious, Mood.Giggle, Mood.Sleepy)

        private fun rnd(a: Double, b: Double): Double = a + Random.nextDouble() * (b - a)

        private fun secondsBetween(a: Instant, b: Instant): Double = java.time.Duration.between(a, b).toMillis() / 1000.0

        /** 这一家用了多少（0~100）。余额类没有百分比：快没钱算着急，用光算用完 */
        private fun used(p: ProviderSnapshot): Double {
            p.balance?.let { return if (it.amount <= 0) 100.0 else if (it.amount < 5) 90.0 else 0.0 }
            return p.maxUsedPercent
        }
    }
}
