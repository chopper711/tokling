import CoreGraphics
import Foundation

enum Mood: String {
    case idle, happy, smug, worried, sleepy, asleep, dizzy, angry, love, thinking, surprised
    // 2026-11-25 加的：点击节奏、位置、拖动方式、摇晃、闲置都会触发不同表情
    case shy, starry, cry, annoyed, squint, dead, suspicious, excited, bored, focused, scared, confused, sad, giggle, pout, blank
    // 2026-11-26 加的：电脑上干活久了吃力出汗；干完活吹口哨磨洋工
    case strain, whistle
}

/// 见过哪些表情：存在本机，成长页的"表情图鉴"读它
enum MoodDex {
    private static let key = "seenMoods"
    static var seen: Set<String> { Set(UserDefaults.standard.stringArray(forKey: key) ?? []) }
    static func saw(_ m: Mood) {
        var s = seen
        guard !s.contains(m.rawValue) else { return }
        s.insert(m.rawValue)
        UserDefaults.standard.set(Array(s), forKey: key)
    }
}

enum ParticleKind { case heart, z, spark, coin, sweat, star, mote, bit, question, confetti, note }

struct Particle {
    var kind: ParticleKind
    var pos: CGPoint // 以宠物中心为原点，单位是宠物半宽
    var vel: CGPoint
    var life: Double
    var maxLife: Double
    var size: Double
    var spin: Double
}

/// 每一帧交给渲染器的状态
struct PetFrame {
    var time: Double
    var mood: Mood
    var gaze: CGPoint // -1...1
    var open: Double // 0 闭眼 ... 1 睁开
    var squash: CGSize // 弹性形变
    var bob: Double // 上下漂浮
    var tiltAngle: Double // 整体歪头（弧度）
    var pupil: Double // 瞳孔大小倍数
    var spin: Double // 头晕转圈角度
    var scan: Double // 思考时扫描线位置 0...1
    var glow: Double // 发光强度
    var particles: [Particle]
    var wink: Double = 0 // <0 左眼闭，>0 右眼闭
    var glitch: Double = 0 // 故障闪烁强度 0...1
    var offline = false // 电脑掉线
    var chew: Double = 0 // 吃 token 时一鼓一鼓
    var satellites: [Satellite] = [] // 每个活跃会话一颗小光点
    var alert: Double = 0 // 需要操作时边框呼吸闪 0...1
    var prevMood: Mood? // 正在从哪个表情过渡过来
    var blend: Double = 1 // 过渡进度 0...1，1 = 已经完全是当前表情
    var squeeze: Double = 1 // 过渡时眼睛被压扁的程度，由渲染器算出来
}

/// 绕着眼睛转的小光点，一颗代表电脑上一个活跃的 AI 会话
struct Satellite: Equatable {
    enum Mode { case working, needs, failed, stalled }
    var color: UInt32
    var mode: Mode
    var count = 1 // 超过 6 颗时最后一颗合并，带数字
}

/// 电脑上 AI 会话的整体情况，决定眼睛的常驻状态
enum PetActivity: Equatable {
    case unknown // 没有会话数据（旧版小助手）：沿用"多久没摸就睡"的老逻辑
    case working(phase: String?, kind: String?, quotaTight: Bool)
    case needsAction(need: String?)
    case failed
    case stalled
    case rest(since: Date?, lastDone: Bool)
}

/// 休息分档（设计文档第 7 节）
enum RestTier: String { case justDone, idle, doze, sleep }

/// 宠物的"脑子"：情绪、视线、眨眼、弹性、粒子、发呆小动作。由画面每帧推进，不参与 SwiftUI 刷新
final class PetBrain {
    // 外部数据决定的基础情绪
    private(set) var baseMood: Mood = .idle
    private(set) var quotaTight = false
    /// 有一家额度用光了：一直哭丧着脸，干活、休息时也一样（只有要你处理、出错、睡着时让位）
    private(set) var quotaOut = false
    private var nextSob = 0.0
    private var transient: Mood?
    /// 表情过渡：屏幕上正在显示的表情、上一个表情、什么时候换的
    private var shownMood: Mood?
    private var prevShown: Mood?
    private var moodChangedAt = -10.0
    static let moodBlendTime = 0.26
    private var transientUntil = 0.0

    private var t = 0.0
    private var lastTick: Double?

    // 视线
    private var gaze = CGPoint.zero
    private var gazeTarget = CGPoint.zero
    private var nextSaccade = 0.0
    private var finger: CGPoint?
    private var lookTarget: CGPoint?
    private var lookUntil = 0.0
    var tilt = CGPoint.zero

    // 眨眼、单眼眨
    private var blinkStart = -10.0
    private var nextBlink = 2.0
    private var doubleBlink = false
    private var winkStart = -10.0
    private var winkSide = 1.0

    // 弹性：scale 偏离 1 的量
    private var sx = 0.0, sy = 0.0, vx = 0.0, vy = 0.0
    private var headTilt = 0.0, headTiltV = 0.0

    private var spin = 0.0
    private var scan = 0.0
    private var pupil = 1.0
    private var glowBoost = 0.0
    private var glitchUntil = 0.0
    private var chew = 0.0

    private(set) var particles: [Particle] = []
    private var nextZ = 0.0
    private var nextSweat = 0.0
    private var nextNote = 0.0
    private var nextMote = 0.0
    private var nextIdle = 8.0
    private var absorbed = 0

    // 交互统计
    private var lastInteraction = 0.0
    private var tapTimes: [Double] = []
    private var dragDir = 0
    private var dragFlips = 0
    private var lastDragX: CGFloat?
    private var dragDistanceSinceTick: CGFloat = 0
    // 更细的交互记录
    private var rhythmTimes: [Double] = [] // 最近 5 秒的点击，用来判断"打拍子"和"一直戳"
    private var touchPos = CGPoint.zero
    private var eyePokes: [Double] = []
    private var headPats: [Double] = []
    private var poutUntil = 0.0 // 生闷气：这段时间点它只会扭头
    private var poutTaps = 0
    private var lastAngryAt = -100.0
    private var wokeAt = -100.0
    private var shakeTimes: [Double] = []
    private var flipTimes: [Double] = []
    private var lastMove: (p: CGPoint, t: Double)?
    private var circleAngle = 0.0
    private var lastAngle: Double?
    private var longPressAt: Double?
    private var lastSeenMood: Mood?
    private var lastFail = -1e9
    private var nextTear = 0.0

    var sleepAfter = 600.0 // 多久没碰就睡着（没有会话数据时）
    var activity: PetActivity = .unknown {
        didSet {
            // 连续干了多久：中间歇不到 5 分钟又接着干，算同一段
            let now = Date()
            if case .working = activity {
                if case .working = oldValue {} else {
                    if busySince == nil || now.timeIntervalSince(busyEnd ?? .distantPast) > 5 * 60 { busySince = now }
                }
            } else if case .working = oldValue {
                busyEnd = now
            }
        }
    }
    /// 这一段连续干活从什么时候开始（干完活后保留，歇够 5 分钟再开工才重新计）
    private(set) var busySince: Date?
    private var busyEnd: Date?
    /// 干活多久算吃力、多久开始犯晕、多久晕乎乎（分钟）
    var workMinutes = (strain: 15.0, dizzyBouts: 45.0, dizzy: 90.0)
    var workedMinutes: Double {
        guard case .working = activity, let b = busySince else { return 0 }
        return Date().timeIntervalSince(b) / 60
    }
    private var nextDizzy = 0.0
    var satellites: [Satellite] = []
    /// 休息分档阈值（分钟）
    var restMinutes = (justDone: 5.0, doze: 30.0, sleep: 120.0)
    /// 单击眼睛时先问外面要不要处理（比如"知道了"），返回 true 就不做普通的点一下反应
    var onTap: (() -> Bool)?
    /// 长按松手
    var onPetted: (() -> Void)?
    private var nextQuestion = 0.0
    private var nextLineRead = 0.0
    private var readX = -0.6
    private var readY = -0.2
    private var nextGlitch = 0.0
    var nightMode = false
    var offline = false
    var ambient = true // 漂浮光点
    var haptics = Haptics.shared

    /// 表情馆里固定显示某个表情
    var lockedMood: Mood?
    /// 是否记进表情图鉴（表情馆里演示用的不算）
    var recordsMoods = true

    var mood: Mood {
        if let l = lockedMood { return l }
        if let m = transient, t < transientUntil { return m }
        switch activity {
        case .unknown:
            if t - lastInteraction > sleepAfter { return .asleep }
            if nightMode && baseMood == .idle { return .sleepy }
            return baseMood
        case .working(let phase, _, _):
            // 刚开工：正常干活；干久了吃力出汗；太久了晕乎乎
            let wm = workedMinutes
            if wm >= workMinutes.dizzy { return .dizzy }
            if wm >= workMinutes.strain { return .strain }
            return phase == "thinking" ? .thinking : phase == "writing" ? .focused : .idle
        case .needsAction(let need):
            return need == "permission" ? .surprised : .idle
        case .failed:
            return .worried
        case .stalled:
            return .sleepy
        case .rest:
            // 碰一下临时叫醒 2 分钟
            if t - lastInteraction < 120 { return baseMood == .idle ? .idle : baseMood }
            switch restTier {
            case .doze: return .sleepy
            case .sleep: return .asleep
            default: return .whistle // 没活干：吹口哨磨洋工
            }
        }
    }

    /// 现在处在哪一档休息；不在休息时返回 nil
    var restTier: RestTier? {
        guard case let .rest(since, lastDone) = activity else { return nil }
        guard let since else { return nightMode ? .sleep : .idle }
        let m = Date().timeIntervalSince(since) / 60
        if m < restMinutes.justDone { return lastDone ? .justDone : .idle }
        if nightMode && m >= 10 { return .sleep }
        if m < restMinutes.doze { return .idle }
        if m < restMinutes.sleep { return .doze }
        return .sleep
    }

    /// 按会话状态安排视线：返回 nil 表示照常随机扫视
    private func scriptedGaze(_ m: Mood) -> CGPoint? {
        guard finger == nil, transient == nil else { return nil }
        if let l = lookTarget, t < lookUntil { return l }
        switch activity {
        case .working(let phase, _, _):
            switch phase {
            case "tool": // 像在读东西：左右规律扫
                return CGPoint(x: sin(t * 4.2) * 0.6, y: 0.12)
            case "writing": // 一行一行从左往右扫
                if t >= nextLineRead {
                    readX += 0.09
                    if readX > 0.6 { readX = -0.6; readY += 0.18; if readY > 0.35 { readY = -0.2 } }
                    nextLineRead = t + 0.08
                }
                return CGPoint(x: readX, y: readY)
            case "subagent":
                return CGPoint(x: cos(t * 1.3) * 0.5, y: sin(t * 1.3) * 0.3)
            default: return nil
            }
        case .needsAction:
            // 盯着你，每隔几秒往电脑那边瞥一眼
            return (t.truncatingRemainder(dividingBy: 4.5)) > 4.0 ? CGPoint(x: -0.85, y: 0.25) : .zero
        case .stalled:
            return CGPoint(x: sin(t * 0.7) * 0.75, y: 0.15)
        default: return nil
        }
    }

    // MARK: 推进一帧

    func step(to now: Double) -> PetFrame {
        let dt = min(1.0 / 20, max(0, now - (lastTick ?? now)))
        lastTick = now
        t += dt
        if lastInteraction == 0 { lastInteraction = t }
        if transient != nil && t >= transientUntil { transient = nil }
        // 一直按着不放：先舒服地眯眼，久了就在手里睡着
        if let lp = longPressAt {
            let held = t - lp
            if held > 9, transient != .asleep { setTransient(.asleep, 999) }
            else if held > 5, held <= 9, transient != .sleepy { setTransient(.sleepy, 999) }
        }
        // 额度用光：不压过干活、休息的表情，隔一分钟左右失落一下（挂着眼泪）
        if quotaOut, transient == nil, t >= nextSob {
            let sleeping: Bool = { if case .rest = activity { return restTier == .sleep && t - lastInteraction >= 120 }; return false }()
            var urgent = false
            if case .needsAction = activity { urgent = true }
            if case .failed = activity { urgent = true }
            if nextSob > 0 && !sleeping && !urgent { setTransient(.sad, 3.5) }
            nextSob = t + Double.random(in: 50...80)
        }
        // 干了 45～90 分钟：吃力之余隔一阵晕一下
        if case .working = activity, transient == nil, workedMinutes >= workMinutes.dizzyBouts, workedMinutes < workMinutes.dizzy, t >= nextDizzy {
            if nextDizzy > 0 { setTransient(.dizzy, 4) }
            nextDizzy = t + Double.random(in: 25...45)
        }
        let m = mood
        if shownMood != m {
            if let s = shownMood { prevShown = s; moodChangedAt = t }
            shownMood = m
        }
        if m != lastSeenMood {
            lastSeenMood = m
            if recordsMoods { MoodDex.saw(m) }
        }

        idleActions(m)

        // 视线：手指 > 指定看某处 > 倾斜 + 随机扫视
        if let f = finger {
            gazeTarget = f
        } else if let l = lookTarget, t < lookUntil {
            gazeTarget = l
        } else if t >= nextSaccade {
            lookTarget = nil
            let r: Double = m == .asleep ? 0 : (m == .sleepy ? 0.25 : 0.7)
            if offline {
                // 掉线：左右来回找
                gazeTarget = CGPoint(x: gaze.x > 0 ? -0.8 : 0.8, y: Double.random(in: -0.2...0.2))
            } else if Double.random(in: 0...1) < 0.35 {
                gazeTarget = .zero
            } else {
                let a = Double.random(in: 0..<(2 * .pi))
                gazeTarget = CGPoint(x: cos(a) * r * Double.random(in: 0.4...1), y: sin(a) * r * 0.6 * Double.random(in: 0.4...1))
            }
            if m == .thinking { gazeTarget = CGPoint(x: 0.55, y: -0.55) }
            if m == .worried { gazeTarget = CGPoint(x: Double.random(in: -0.8...0.8), y: 0.2) }
            if m == .sad { gazeTarget = CGPoint(x: Double.random(in: -0.3...0.3), y: 0.7) }
            if m == .scared { gazeTarget = CGPoint(x: Double.random(in: -0.9...0.9), y: Double.random(in: -0.3...0.3)) }
            if m == .confused { gazeTarget = CGPoint(x: gaze.x > 0 ? -0.6 : 0.6, y: -0.3) }
            nextSaccade = t + (m == .worried || m == .scared || offline ? Double.random(in: 0.25...1.0) : Double.random(in: 0.8...3.6))
        }
        var target = scriptedGaze(m) ?? moodGaze(m) ?? gazeTarget
        if finger == nil { target = CGPoint(x: target.x + tilt.x * 0.8, y: target.y + tilt.y * 0.8) }
        target = clampLen(target, 1)
        let k = 1 - exp(-dt * (finger != nil ? 18 : 14))
        gaze = CGPoint(x: gaze.x + (target.x - gaze.x) * k, y: gaze.y + (target.y - gaze.y) * k)

        // 眨眼
        if t >= nextBlink && ![.asleep, .happy, .dizzy, .love, .starry, .dead, .squint, .giggle, .pout, .shy].contains(m) {
            blinkStart = t
            doubleBlink = Double.random(in: 0...1) < 0.18
            nextBlink = t + Double.random(in: 2.2...6.5)
        }
        let blinkDur = 0.15
        var blink = 0.0
        let bp = (t - blinkStart) / blinkDur
        if bp >= 0 && bp < 1 { blink = sin(bp * .pi) }
        else if doubleBlink && bp >= 1.4 && bp < 2.4 { blink = sin((bp - 1.4) * .pi) }

        var open: Double
        switch m {
        case .sleepy: open = 0.42 + 0.06 * sin(t * 0.9)
        case .asleep: open = 0.0
        case .surprised: open = 1.15
        case .annoyed: open = 0.34
        case .focused: open = 0.3
        case .strain: open = 0.55
        case .whistle: open = 0.62
        case .bored: open = 0.5 + 0.04 * sin(t * 0.7)
        case .sad: open = 0.62
        case .excited: open = 1.1
        case .scared: open = 1.05
        default: open = 1
        }
        if case .working("compacting"?, _, _) = activity, transient == nil, t.truncatingRemainder(dividingBy: 5) < 1.8 { open = 0.05 }
        open *= (1 - blink * 0.95)

        let wp = (t - winkStart) / 0.45
        let wink = wp >= 0 && wp < 1 ? sin(wp * .pi) * winkSide : 0

        // 弹簧
        let kS = 260.0, dS = 14.0
        vx += (-kS * sx - dS * vx) * dt
        vy += (-kS * sy - dS * vy) * dt
        sx += vx * dt
        sy += vy * dt
        headTiltV += (-120 * headTilt - 10 * headTiltV) * dt
        headTilt += headTiltV * dt

        if m == .dizzy { spin += dt * 9 } else { spin *= 0.9 }
        scan = m == .thinking ? (t * 0.9).truncatingRemainder(dividingBy: 1) : 0
        let pupilTarget: Double = m == .love ? 1.25 : m == .surprised ? 0.7 : m == .angry ? 0.8 : m == .scared ? 0.5 : m == .excited || m == .starry ? 1.3 : 1
        pupil += (pupilTarget - pupil) * (1 - exp(-dt * 8))
        glowBoost *= exp(-dt * 2.5)
        chew *= exp(-dt * 5)

        var glitch = 0.0
        if t < glitchUntil { glitch = Double.random(in: 0.3...1) }
        if offline && Double.random(in: 0...1) < 0.012 { glitchUntil = t + 0.12 }

        // 情绪自带的粒子
        if m == .asleep && t >= nextZ {
            emit(.z, at: CGPoint(x: 0.55, y: -0.6), vel: CGPoint(x: 0.12, y: -0.25), life: 2.6, size: Double.random(in: 0.12...0.2))
            nextZ = t + 1.3
        }
        if m == .strain && t >= nextSweat { // 吃力：额头一颗颗冒汗
            emit(.sweat, at: CGPoint(x: Double.random(in: 0.55...0.9), y: -0.55), vel: CGPoint(x: 0.04, y: 0.4), life: 1.3, size: 0.1)
            nextSweat = t + Double.random(in: 0.8...1.5)
        }
        if m == .whistle && t >= nextNote { // 吹口哨：音符从嘴边飘出来
            emit(.note, at: CGPoint(x: 0.35, y: 0.55), vel: CGPoint(x: Double.random(in: 0.12...0.25), y: -0.22), life: 2.2, size: Double.random(in: 0.16...0.22))
            nextNote = t + Double.random(in: 0.9...1.6)
        }
        if m == .worried && t >= nextSweat {
            emit(.sweat, at: CGPoint(x: Double.random(in: 0.7...0.85), y: -0.45), vel: CGPoint(x: 0.02, y: 0.35), life: 1.4, size: 0.11)
            nextSweat = t + Double.random(in: 1.4...2.6)
        }
        if m == .dizzy && Int(t * 6) != Int((t - dt) * 6) {
            let a = spin * 0.6
            emit(.star, at: CGPoint(x: cos(a) * 0.9, y: -0.85 + sin(a) * 0.12), vel: .zero, life: 0.5, size: 0.1)
        }
        if m == .cry && t >= nextTear { // 眼泪从两只眼睛下沿掉下来
            for sx in [-0.46, 0.46] {
                emit(.sweat, at: CGPoint(x: sx + Double.random(in: -0.08...0.08), y: 0.2), vel: CGPoint(x: sx * 0.15, y: 0.5), life: 1.1, size: 0.09)
            }
            nextTear = t + 0.35
        }
        if (m == .starry || m == .excited) && Int(t * 5) != Int((t - dt) * 5) && Double.random(in: 0...1) < 0.6 {
            emit(m == .starry ? .star : .spark, at: CGPoint(x: Double.random(in: -1.2...1.2), y: Double.random(in: -0.9...0.6)),
                 vel: CGPoint(x: 0, y: -0.15), life: 0.7, size: m == .starry ? 0.09 : 0.06)
        }
        if m == .confused && t >= nextQuestion {
            emit(.question, at: CGPoint(x: 0.6, y: -0.8), vel: CGPoint(x: 0.03, y: -0.12), life: 1.4, size: 0.2)
            nextQuestion = t + 1.4
        }
        // 会话状态自带的粒子和故障
        switch activity {
        case .working(let phase, _, let tight):
            if phase == "thinking" && Int(t * 3) != Int((t - dt) * 3) && Double.random(in: 0...1) < 0.5 {
                emit(.spark, at: CGPoint(x: Double.random(in: -0.3...0.5), y: -0.75), vel: CGPoint(x: 0, y: -0.18), life: 1.0, size: 0.04)
            }
            if phase == "retrying" && t >= nextGlitch { glitchUntil = t + 0.18; nextGlitch = t + Double.random(in: 1.2...2.5) }
            if tight && t >= nextSweat {
                emit(.sweat, at: CGPoint(x: Double.random(in: 0.7...0.85), y: -0.45), vel: CGPoint(x: 0.02, y: 0.35), life: 1.4, size: 0.11)
                nextSweat = t + Double.random(in: 2.5...4)
            }
        case .needsAction(let need):
            if need != "permission" && t >= nextQuestion {
                emit(.question, at: CGPoint(x: 0.35, y: -0.8), vel: CGPoint(x: 0.02, y: -0.15), life: 1.6, size: 0.22)
                nextQuestion = t + 1.6
            }
        case .failed:
            if t >= nextGlitch { glitchUntil = t + 0.25; nextGlitch = t + Double.random(in: 1.5...3) }
        default: break
        }

        // 漂浮的像素光点：让画面一直有点东西在动
        if ambient && t >= nextMote && m != .asleep {
            emit(.mote, at: CGPoint(x: Double.random(in: -1.5...1.5), y: Double.random(in: 0.6...1.2)),
                 vel: CGPoint(x: Double.random(in: -0.03...0.03), y: -Double.random(in: 0.08...0.2)),
                 life: Double.random(in: 3...6), size: Double.random(in: 0.015...0.04))
            nextMote = t + Double.random(in: 0.18...0.45)
        }

        // 粒子推进
        var eaten = 0
        particles = particles.compactMap { p in
            var p = p
            p.life -= dt
            if p.life <= 0 { return nil }
            if p.kind == .bit {
                // 数据块被吸进宠物
                let dx = -p.pos.x, dy = -p.pos.y
                let d = max(0.001, sqrt(dx * dx + dy * dy))
                if d < 0.22 {
                    eaten += 1
                    return nil
                }
                let sp = 1.6 + (1 - p.life / p.maxLife) * 2.5
                p.vel = CGPoint(x: p.vel.x * 0.9 + dx / d * sp * 0.1 * 60 * dt, y: p.vel.y * 0.9 + dy / d * sp * 0.1 * 60 * dt)
            }
            p.pos.x += p.vel.x * dt
            p.pos.y += p.vel.y * dt
            if p.kind == .coin { p.vel.y += 1.6 * dt }
            if p.kind == .confetti { p.vel.y += 0.5 * dt; p.vel.x *= 0.99; p.pos.x += sin(t * 4 + p.maxLife * 9) * 0.004 }
            if p.kind == .z { p.pos.x += sin(t * 3 + p.maxLife) * 0.002 }
            p.spin += dt * (p.kind == .coin ? 7 : 1.5)
            return p
        }
        if eaten > 0 {
            absorbed += eaten
            chew = min(1, chew + 0.35)
            vx -= 0.4
            vy += 0.5
            if absorbed % 3 == 0 { haptics.tick() }
        }

        let breath = 0.08 * sin(t * 1.3)
        var bob = m == .asleep ? sin(t * 0.8) * 0.012 : sin(t * 1.6) * 0.022
        var moodTilt = 0.0
        switch m {
        case .excited: bob = -abs(sin(t * 7.5)) * 0.07 // 跟着节拍蹦
        case .giggle: bob = sin(t * 22) * 0.012; moodTilt = sin(t * 11) * 0.05 // 笑得发抖
        case .scared: moodTilt = sin(t * 47) * 0.015
        case .confused: moodTilt = 0.17
        case .pout: moodTilt = -0.14
        case .sad: bob += 0.035
        case .whistle: moodTilt = 0.07 * sin(t * 1.4) // 跟着调子轻轻晃
        case .strain: bob += sin(t * 14) * 0.006 // 用力到发抖
        case .dead: bob = 0.03; moodTilt = 0.22
        case .shy: moodTilt = -0.08
        default: break
        }
        return PetFrame(
            time: t, mood: m, gaze: gaze, open: open,
            squash: CGSize(width: 1 + sx + chew * 0.05, height: 1 + sy - chew * 0.05),
            bob: bob, tiltAngle: headTilt + moodTilt + (m == .worried ? sin(t * 9) * 0.01 : 0) + (activity == .needsAction(need: "choice") || activity == .needsAction(need: "reply") ? 0.12 : 0),
            pupil: pupil, spin: spin, scan: scan,
            glow: (offline ? 0.45 : 1) + glowBoost + breath + (m == .love ? 0.25 * (0.5 + 0.5 * sin(t * 6)) : 0),
            particles: particles, wink: wink, glitch: glitch, offline: offline, chew: chew,
            satellites: satellites, alert: alertPulse,
            prevMood: prevShown, blend: min(1, max(0, (t - moodChangedAt) / Self.moodBlendTime)))
    }

    /// 有些表情自带固定视线：害羞往下躲、无聊看天、生闷气扭头、嫌弃斜眼
    private func moodGaze(_ m: Mood) -> CGPoint? {
        guard finger == nil else { return nil }
        switch m {
        case .shy: return CGPoint(x: 0.55, y: 0.6)
        case .bored: return CGPoint(x: -0.6 + 0.15 * sin(t * 0.4), y: -0.65)
        case .pout: return CGPoint(x: -0.95, y: 0.15)
        case .annoyed: return CGPoint(x: 0.85, y: 0.05)
        case .suspicious: return CGPoint(x: 0.35 * sin(t * 1.2), y: 0)
        case .focused, .blank, .dead, .starry: return .zero
        case .whistle: return CGPoint(x: 0.45 + 0.2 * sin(t * 0.5), y: -0.55) // 望天，事不关己
        default: return nil
        }
    }

    private var alertPulse: Double {
        guard case .needsAction = activity else { return 0 }
        return 0.5 + 0.5 * sin(t * 4)
    }

    /// 发呆时每隔一阵做个小动作，挂机时画面不死板
    private func idleActions(_ m: Mood) {
        guard t >= nextIdle else { return }
        nextIdle = t + Double.random(in: 7...16)
        guard finger == nil, transient == nil, m == .idle, !offline else { return }
        if restTier == .justDone, Bool.random() { // 刚忙完：得意地瞥一眼面板
            setTransient(.smug, 1.6)
            lookAt(CGPoint(x: 0.95, y: 0.1), for: 1.4)
            return
        }
        if case .working = activity { return } // 干活时不做发呆小动作
        // 很久没人理：多半在无聊或者发呆
        if t - lastInteraction > 300, Double.random(in: 0...1) < 0.5 {
            if Bool.random() { setTransient(.bored, 4) } else { setTransient(.blank, 2.2) }
            return
        }
        switch Int.random(in: 0..<12) {
        case 8: // 盯着你看，有点怀疑
            setTransient(.suspicious, 2.2)
        case 9: // 走神
            setTransient(.blank, 1.6)
        case 10: // 无聊地看天
            setTransient(.bored, 3)
        case 11: // 突然自己乐起来
            setTransient(.giggle, 1.2)
            haptics.tick()
        case 0: // 偷看一眼右边的面板
            lookAt(CGPoint(x: 0.95, y: Double.random(in: -0.1...0.3)), for: 1.6)
        case 1: // 眨一只眼
            winkStart = t
            winkSide = Bool.random() ? 1 : -1
        case 2: // 故障闪一下
            glitchUntil = t + 0.22
        case 3: // 歪头
            headTiltV += Double.random(in: 4...6) * (Bool.random() ? 1 : -1)
            punch(0.04, -0.04)
        case 4: // 打个哈欠
            setTransient(.sleepy, 1.6)
            punch(-0.05, 0.1)
        case 5: // 左右张望
            lookAt(CGPoint(x: -0.9, y: 0), for: 0.7)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.lookAt(CGPoint(x: 0.9, y: 0), for: 0.7) }
        case 6: // 自检扫描
            setTransient(.thinking, 1.3)
        default: // 冒点火花
            burst(.spark, 3)
            glowBoost = 0.4
        }
    }

    // MARK: 外部事件

    /// 右边面板正在看的那家服务；nil（"现场"页、没数据）时看所有服务里最紧张的
    private(set) var focusId: String?
    private var lastSnapshot: Snapshot?

    /// 这一家用了多少（0~100）。余额类没有百分比：快没钱算着急，用光算用完
    private static func used(_ p: ProviderSnapshot) -> Double {
        if let b = p.balance { return b.amount <= 0 ? 100 : b.amount < 5 ? 90 : 0 }
        return p.maxUsedPercent
    }

    /// 表情跟着哪个额度走：停在哪张卡就看哪一家
    /// HUD 上的 LOAD：和表情用同一个数（停在哪张卡就是哪一家）
    func moodLoad(_ s: Snapshot) -> Double { moodUsed(s) }

    private func moodUsed(_ s: Snapshot) -> Double {
        if let id = focusId, let p = s.providers.first(where: { $0.id == id }) { return Self.used(p) }
        return s.worstUsedPercent
    }

    private func applyQuotaMood(_ s: Snapshot) {
        let used = moodUsed(s)
        // 额度告急才一直着急；得意只在省的钱变多时露一下（celebrate），平时太嚣张不好看
        baseMood = used >= 99.5 ? .sad : used >= 85 ? .worried : .idle
        quotaTight = used >= 85
        quotaOut = used >= 99.5
    }

    /// 翻到另一张卡：看一眼，表情换成这一家的
    func focus(on id: String?) {
        guard id != focusId else { return }
        focusId = id
        guard let s = lastSnapshot else { return }
        applyQuotaMood(s)
        // 翻过来先按这一家的额度摆 3 秒表情：AI 在干活时干活表情优先，不这样就看不出换了卡
        let used = moodUsed(s)
        if used >= 99.5 { setTransient(.sad, 3) }
        else if used >= 85 { setTransient(.worried, 3) }
        else if used <= 40 { setTransient(.happy, 2.5) }
        if !quotaOut { nextSob = t + 30 }
    }

    func setData(_ s: Snapshot?, previous: Snapshot?) {
        guard let s else { return }
        lastSnapshot = s
        let worst = s.worstUsedPercent
        applyQuotaMood(s)

        if let prev = previous {
            let more = s.totals.todayTokens - prev.totals.todayTokens
            if more > 0 { feed(bits: min(24, 6 + Int(log10(max(10, more)) * 2))) }
            if s.totals.savedUSD > prev.totals.savedUSD + 0.009 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) { [weak self] in self?.celebrate() }
            }
            // 哪家刚用光都算事件，不管右边停在哪张卡：先大哭一场
            if worst >= 99.5, prev.worstUsedPercent < 99.5 {
                haptics.warning()
                setTransient(.cry, 4)
                punch(0.1, -0.08)
                nextSob = t + 30
            } else if worst >= 85, prev.worstUsedPercent < 85 {
                haptics.warning()
                setTransient(.surprised, 1.2)
                punch(0.12, -0.1)
            }
        }
    }

    /// 看向某处一会儿（比如面板翻页时看一眼）
    func lookAt(_ p: CGPoint, for d: Double) {
        lookTarget = p
        lookUntil = t + d
        nextSaccade = t + d
    }

    /// 新的 token 进来了：一串数据块从右边飞进嘴里
    func feed(bits n: Int) {
        lookAt(CGPoint(x: 0.9, y: 0), for: 1.2)
        for i in 0..<n {
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.05) { [weak self] in
                self?.emit(.bit, at: CGPoint(x: Double.random(in: 1.8...2.6), y: Double.random(in: -0.7...0.7)),
                           vel: CGPoint(x: -0.6, y: Double.random(in: -0.3...0.3)), life: 2.2, size: Double.random(in: 0.03...0.06))
            }
        }
    }

    /// 省下的钱变多了：撒金币
    /// 周额度重置了：满屏彩屑往下飘，再撒一把金币
    func confetti() {
        setTransient(.happy, 4)
        glowBoost = 0.9
        punch(-0.12, 0.18)
        for i in 0..<56 {
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * 0.025) { [weak self] in
                self?.emit(.confetti, at: CGPoint(x: Double.random(in: -2.2...2.2), y: Double.random(in: -1.9 ... -1.2)),
                           vel: CGPoint(x: Double.random(in: -0.25...0.25), y: Double.random(in: 0.15...0.45)),
                           life: Double.random(in: 3...4.5), size: Double.random(in: 0.035...0.06))
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in self?.celebrate() }
    }

    /// 故障闪一下：AI 变装换人时用，像是“变身”
    func flashGlitch(_ seconds: Double = 0.4) {
        glitchUntil = t + seconds
    }

    func celebrate() {
        setTransient(.smug, 3)
        glowBoost = 0.8
        punch(-0.08, 0.14)
        for i in 0..<14 {
            let a = Double.random(in: -2.6 ... -0.5)
            let sp = Double.random(in: 0.7...1.4)
            emit(.coin, at: CGPoint(x: Double(i % 2 == 0 ? -1 : 1) * 0.1, y: -0.2), vel: CGPoint(x: cos(a) * sp, y: sin(a) * sp), life: 1.6, size: Double.random(in: 0.08...0.13))
        }
        haptics.kaChing(count: 5)
    }

    func thinkingStarted() {
        setTransient(.thinking, 30)
        haptics.thinking()
    }

    func thinkingEnded() {
        if transient == .thinking { transient = nil }
        punch(-0.05, 0.08)
        burst(.spark, 6)
    }

    /// 电脑上某个会话发生了一次性事件：演 3～5 秒再回到常驻状态（震动由 SessionAlerts 管）
    func sessionEvent(_ type: String, quiet: Bool, durationSec: Double?) {
        switch type {
        case "started":
            let wasAsleep = mood == .asleep || mood == .sleepy
            lastInteraction = max(lastInteraction, t - 110) // 醒着待一会儿
            setTransient(.surprised, wasAsleep ? 1.1 : 0.7)
            punch(wasAsleep ? 0.24 : 0.12, wasAsleep ? -0.2 : -0.1)
            lookAt(.zero, for: 0.8)
            if wasAsleep { glitchUntil = t + 0.2 }
        case "done":
            if quiet {
                punch(-0.05, 0.08)
                burst(.spark, 3)
                return
            }
            // 干了 10 分钟以上的大活：星星眼
            setTransient((durationSec ?? 0) >= 600 ? .starry : .happy, 3.5)
            punch(-0.1, 0.16)
            glowBoost = 0.6
            let n = min(16, 5 + Int((durationSec ?? 60) / 90)) // 干得越久火花越多
            burst(.spark, n)
        case "aborted":
            blinkStart = t
            setTransient(.sleepy, 0.7)
            punch(0.06, 0.06)
        case "failed":
            // 半小时内接连出错：气不起来了，直接哭
            setTransient(t - lastFail < 1800 ? .cry : .angry, t - lastFail < 1800 ? 3 : 1.6)
            lastFail = t
            glitchUntil = t + 0.5
            punch(0.2, -0.16)
        case "needsAction":
            setTransient(.surprised, 1.0)
            punch(0.2, -0.18)
            glowBoost = 0.7
            lookAt(.zero, for: 1.2)
        case "resolved", "resumed":
            punch(-0.06, 0.1)
            setTransient(.happy, 0.6)
        case "stalled":
            setTransient(.confused, 2.4)
            lookAt(CGPoint(x: -0.8, y: 0.1), for: 0.8)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { [weak self] in self?.lookAt(CGPoint(x: 0.8, y: 0.1), for: 0.8) }
        default: break
        }
    }

    func boot() {
        lastInteraction = t
        setTransient(.surprised, 0.7)
        punch(0.18, -0.15)
        glitchUntil = t + 0.3
        haptics.boot()
    }

    // 触摸，坐标都是相对宠物中心、按宠物半宽归一化

    func touchDown(at p: CGPoint) {
        let wasAsleep = mood == .asleep
        let away = t - lastInteraction
        lastInteraction = t
        touchPos = p
        lastDragX = p.x
        dragFlips = 0
        dragDir = 0
        dragDistanceSinceTick = 0
        flipTimes = []
        circleAngle = 0
        lastAngle = nil
        lastMove = nil
        if wasAsleep {
            wokeAt = t
            setTransient(.surprised, 0.9)
            punch(0.22, -0.18)
            haptics.startle()
        } else if away > 1200, transient == nil || [.bored, .blank, .suspicious, .giggle, .sleepy].contains(transient!) {
            // 二十分钟没见：你回来啦
            setTransient(.excited, 2)
            punch(-0.12, 0.18)
            burst(.spark, 6)
            haptics.happy()
        }
    }

    func touchMoved(to p: CGPoint, isDrag: Bool) {
        lastInteraction = t
        guard isDrag else { return }
        finger = clampLen(p, 1.2)

        // 手指移得太快：吓一跳
        if let lm = lastMove, t - lm.t > 0.001 {
            let sp = hypot(p.x - lm.p.x, p.y - lm.p.y) / (t - lm.t)
            if sp > 9, transient != .scared, transient != .love, transient != .giggle {
                setTransient(.scared, 0.9)
                punch(0.15, -0.12)
                haptics.startle()
            }
        }
        lastMove = (p, t)

        // 手指凑到眼睛上：眯起来躲
        let nearEye = [-0.46, 0.46].contains { abs(p.x - $0) < 0.16 && abs(p.y) < 0.22 }
        if nearEye, dragFlips < 2, transient == nil || transient == .squint { setTransient(.squint, 0.3) }

        // 绕着它画圈：看晕了
        let a = atan2(Double(p.y), Double(p.x))
        if let la = lastAngle, hypot(p.x, p.y) > 0.35 {
            var d = a - la
            if d > .pi { d -= 2 * .pi }
            if d < -.pi { d += 2 * .pi }
            circleAngle += d
        }
        lastAngle = a
        if abs(circleAngle) > 4 * .pi, transient != .dizzy {
            circleAngle = 0
            setTransient(.dizzy, 2)
            haptics.dizzy()
            return
        }

        // 来回摸 = 撸宠物；来回得又快又短 = 挠痒痒
        if let lx = lastDragX {
            let dx = p.x - lx
            dragDistanceSinceTick += abs(dx)
            let dir = dx > 0.015 ? 1 : dx < -0.015 ? -1 : 0
            if dir != 0 && dir != dragDir {
                if dragDir != 0 {
                    dragFlips += 1
                    flipTimes = flipTimes.filter { t - $0 < 0.9 } + [t]
                }
                dragDir = dir
            }
        }
        lastDragX = p.x
        if dragDistanceSinceTick > 0.18 {
            dragDistanceSinceTick = 0
            haptics.tick()
        }
        // 正在画圈或者已经被转晕：不算撸
        if abs(circleAngle) > 1.5 * .pi || transient == .dizzy { return }
        if flipTimes.count >= 5 {
            if transient != .giggle { haptics.happy() }
            setTransient(.giggle, 1.2)
            if Int(t * 4) != Int((t - 1.0 / 60) * 4) { burst(.spark, 2) }
            return
        }
        if dragFlips >= 4 && mood != .love {
            // 刚惹它生气又来摸：先害羞，再原谅
            setTransient(t < poutUntil || t - lastAngryAt < 8 ? .shy : .love, 2.5)
            poutUntil = 0
            haptics.heartbeat()
            burst(.heart, 4)
        } else if dragFlips >= 4 && Int(t * 2) != Int((t - 1.0 / 60) * 2) {
            emit(.heart, at: CGPoint(x: Double.random(in: -0.5...0.5), y: -0.5), vel: CGPoint(x: 0, y: -0.4), life: 1.2, size: 0.12)
            if transient != .shy { setTransient(.love, 2) }
        }
    }

    /// 按住超过 0.45 秒没怎么动：被摸舒服
    func longPressBegan() {
        lastInteraction = t
        longPressAt = t
        // 生气时按住它 = 哄：先害羞
        let coaxing = t < poutUntil || t - lastAngryAt < 8
        setTransient(coaxing ? .shy : .happy, 999)
        poutUntil = 0
        punch(0.06, -0.06)
        haptics.purrStart()
    }

    func touchUp(isDrag: Bool, wasLongPress: Bool) {
        finger = nil
        lastInteraction = t
        let held = longPressAt.map { t - $0 } ?? 0
        longPressAt = nil
        if wasLongPress {
            haptics.purrStop()
            if held > 9 {
                // 在手里睡着了，松手后接着睡一会儿
                setTransient(.asleep, 6)
            } else if transient == .shy {
                setTransient(.shy, 1.8)
                burst(.heart, 2)
            } else {
                setTransient(.love, 1.8)
                burst(.heart, 3)
            }
            onPetted?()
            return
        }
        if isDrag {
            if transient == .love { setTransient(.love, 1.5) }
            if transient == .squint || transient == .scared { transient = nil }
            return
        }
        tap()
    }

    private func tap() {
        tapTimes = tapTimes.filter { t - $0 < 1.6 } + [t]
        rhythmTimes = rhythmTimes.filter { t - $0 < 5 } + [t]
        let n = tapTimes.count
        if n == 1, onTap?() == true {
            // "知道了"：点点头
            punch(-0.1, 0.14)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.22) { [weak self] in self?.punch(-0.08, 0.1) }
            haptics.tap()
            return
        }
        // 生闷气：不理你，只把头扭得更开；一直戳就戳哭了
        if t < poutUntil {
            poutTaps += 1
            poutUntil = max(poutUntil, t + 3)
            headTiltV -= 3
            punch(0.05, -0.04)
            haptics.tick()
            if poutTaps >= 6 {
                poutTaps = 0
                poutUntil = t + 3.2
                setTransient(.cry, 3)
                haptics.sob()
            } else {
                setTransient(.pout, poutUntil - t)
            }
            return
        }
        // 刚被叫醒就戳：起床气
        if t - wokeAt < 3 && t - wokeAt > 0.4 {
            setTransient(.annoyed, 1.8)
            punch(0.06, -0.04)
            haptics.tap()
            return
        }
        if n >= 2, t - tapTimes[n - 2] < 0.32, restTier == .justDone {
            // 刚忙完时双击 = 击掌
            celebrate()
            return
        }
        // 5 秒里戳了 12 下以上：先哭，再生闷气
        if rhythmTimes.count >= 12 {
            rhythmTimes.removeAll()
            tapTimes.removeAll()
            setTransient(.cry, 2.6)
            poutUntil = t + 9
            poutTaps = 0
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) { [weak self] in
                guard let self, self.t < self.poutUntil else { return }
                self.setTransient(.pout, self.poutUntil - self.t)
            }
            punch(0.18, -0.12)
            haptics.sob()
            return
        }
        // 匀速打拍子（间隔 0.42～0.9 秒、快慢差不多）：跟着节奏蹦
        if rhythmTimes.count >= 4 {
            let r = Array(rhythmTimes.suffix(4))
            let gaps = zip(r.dropFirst(), r).map { $0 - $1 }
            if let lo = gaps.min(), let hi = gaps.max(), lo > 0.42, hi < 0.9, hi / lo < 1.35 {
                setTransient(.excited, hi * 2.2)
                punch(-0.14, 0.2)
                burst(.spark, 3)
                haptics.happy()
                return
            }
        }
        if n >= 5 {
            setTransient(.angry, 2.2)
            lastAngryAt = t
            punch(0.25, -0.2)
            headTiltV += Double.random(in: -6...6)
            glitchUntil = t + 0.25
            haptics.angry()
            tapTimes.removeAll()
            return
        }
        if n == 4 {
            // 快生气了：先给个嫌弃脸
            setTransient(.annoyed, 1.4)
            punch(0.08, -0.06)
            haptics.warning()
            return
        }
        if n == 3, t - tapTimes[0] < 0.75 {
            setTransient(.starry, 1.6)
            punch(-0.14, 0.18)
            burst(.star, 5)
            glowBoost = 0.6
            haptics.kaChing(count: 2)
            return
        }
        if n >= 2, t - tapTimes[n - 2] < 0.32 {
            setTransient(.happy, 1.6)
            punch(-0.12, 0.16)
            burst(.spark, 5)
            haptics.happy()
            return
        }

        // 单击：看点在哪儿
        let p = touchPos
        if let side = [-1.0, 1.0].first(where: { abs(p.x - $0 * 0.46) < 0.24 && abs(p.y) < 0.36 }) {
            // 戳到眼睛：那只眼眯起来；同一阵子戳了三次就嫌弃
            eyePokes = eyePokes.filter { t - $0 < 4 } + [t]
            winkStart = t
            winkSide = side
            setTransient(eyePokes.count >= 3 ? .annoyed : .squint, eyePokes.count >= 3 ? 1.4 : 0.55)
            if eyePokes.count >= 3 { eyePokes.removeAll() }
            punch(0.08, -0.08)
            haptics.tap()
            return
        }
        if p.y < -0.42 {
            // 拍拍头：开心，连着拍就害羞
            headPats = headPats.filter { t - $0 < 5 } + [t]
            setTransient(headPats.count >= 3 ? .shy : .happy, 1.0)
            punch(-0.04, 0.12)
            haptics.heartbeat()
            if headPats.count >= 3 { burst(.heart, 2) }
            return
        }
        if p.y > 0.42 {
            // 挠下巴：咯咯笑
            setTransient(.giggle, 0.9)
            punch(0.04, -0.1)
            haptics.happy()
            return
        }
        blinkStart = t
        doubleBlink = false
        punch(0.1, -0.12)
        headTiltV += Double.random(in: -3...3)
        if transient == nil || transient == .smug {
            // 单击偶尔给点别的反应，免得每次都一样
            switch Double.random(in: 0...1) {
            case ..<0.12: setTransient(.blank, 0.7)
            case ..<0.22: setTransient(.suspicious, 1.1)
            case ..<0.3: setTransient(.confused, 1.0)
            default: setTransient(.surprised, 0.25)
            }
        }
        haptics.tap()
    }

    func shake() {
        lastInteraction = t
        shakeTimes = shakeTimes.filter { t - $0 < 5 } + [t]
        if mood == .asleep {
            // 睡着被摇醒：吓坏了
            wokeAt = t
            setTransient(.scared, 1.6)
            punch(0.25, -0.2)
            haptics.startle()
            return
        }
        if shakeTimes.count >= 2 {
            // 连摇两次：晕死过去，过一会儿再缓过来
            shakeTimes.removeAll()
            setTransient(.dead, 2.8)
            punch(0.25, 0.25)
            glitchUntil = t + 0.6
            haptics.knockout()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.8) { [weak self] in
                guard let self, self.transient == nil else { return }
                self.setTransient(.dizzy, 1.2)
                self.glitchUntil = self.t + 0.2
            }
            return
        }
        setTransient(.dizzy, 2.4)
        punch(0.2, 0.2)
        headTiltV += 8
        glitchUntil = t + 0.4
        haptics.dizzy()
    }

    /// 主动演一遍某个表情：带上它的粒子、弹跳和震动（表情馆、主屏点播用）
    func perform(_ m: Mood, for dur: Double = 3) {
        lastInteraction = t
        if lockedMood == nil { setTransient(m, dur) }
        switch m {
        case .happy: punch(-0.12, 0.16); burst(.spark, 5); haptics.happy()
        case .smug:
            glowBoost = 0.8; punch(-0.08, 0.14)
            for i in 0..<10 {
                let a = Double.random(in: -2.6 ... -0.5), sp = Double.random(in: 0.7...1.4)
                emit(.coin, at: CGPoint(x: Double(i % 2 == 0 ? -1 : 1) * 0.1, y: -0.2), vel: CGPoint(x: cos(a) * sp, y: sin(a) * sp), life: 1.6, size: 0.1)
            }
            haptics.kaChing(count: 3)
        case .love: burst(.heart, 5); punch(0.06, -0.06); haptics.heartbeat()
        case .shy: burst(.heart, 2); punch(0.04, 0.06); haptics.heartbeat()
        case .giggle, .excited: punch(-0.14, 0.2); burst(.spark, 6); haptics.happy()
        case .starry: punch(-0.14, 0.18); burst(.star, 6); glowBoost = 0.6; haptics.kaChing(count: 2)
        case .surprised: punch(0.2, -0.18); glowBoost = 0.5; haptics.startle()
        case .scared: punch(0.15, -0.12); haptics.startle()
        case .angry: punch(0.25, -0.2); headTiltV += 5; glitchUntil = t + 0.25; haptics.angry()
        case .annoyed, .pout: punch(0.08, -0.06); headTiltV -= 3; haptics.warning()
        case .cry, .sad: punch(0.06, 0.08); haptics.sob()
        case .dead: punch(0.25, 0.25); glitchUntil = t + 0.6; haptics.knockout()
        case .dizzy: punch(0.2, 0.2); headTiltV += 8; glitchUntil = t + 0.3; haptics.dizzy()
        case .thinking, .focused: burst(.spark, 3); haptics.thinking()
        case .confused: headTiltV += 4; haptics.tick()
        case .sleepy, .asleep, .bored: punch(-0.05, 0.1); haptics.tick()
        default: punch(0.1, -0.12); haptics.tap()
        }
    }

    /// 手表的数码表冠：转动时眼睛跟着左右看
    func crown(_ x: Double) {
        lastInteraction = t
        lookAt(CGPoint(x: max(-1, min(1, x)), y: 0), for: 1.2)
    }

    // MARK: 工具

    private func setTransient(_ m: Mood, _ dur: Double) {
        transient = m
        transientUntil = t + dur
    }

    private func punch(_ x: Double, _ y: Double) {
        vx += x * 14
        vy += y * 14
    }

    private func emit(_ k: ParticleKind, at p: CGPoint, vel: CGPoint, life: Double, size: Double) {
        if particles.count > 120 {
            if let i = particles.firstIndex(where: { $0.kind == .mote }) { particles.remove(at: i) } else { particles.removeFirst() }
        }
        particles.append(Particle(kind: k, pos: p, vel: vel, life: life, maxLife: life, size: size, spin: Double.random(in: 0...6)))
    }

    private func burst(_ k: ParticleKind, _ n: Int) {
        for _ in 0..<n {
            let a = Double.random(in: -2.8 ... -0.3)
            let sp = Double.random(in: 0.3...0.7)
            emit(k, at: CGPoint(x: Double.random(in: -0.3...0.3), y: -0.3), vel: CGPoint(x: cos(a) * sp, y: sin(a) * sp), life: 1.2, size: k == .heart ? 0.13 : 0.07)
        }
    }

    private func clampLen(_ p: CGPoint, _ maxLen: Double) -> CGPoint {
        let l = sqrt(p.x * p.x + p.y * p.y)
        return l > maxLen ? CGPoint(x: p.x / l * maxLen, y: p.y / l * maxLen) : p
    }
}
