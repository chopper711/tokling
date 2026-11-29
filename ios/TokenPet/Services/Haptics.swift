import CoreHaptics
import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// 所有震动都在这里定义。强度统一乘 `strength`（设置里调）
final class Haptics {
    static let shared = Haptics()

    var enabled = true
    var strength: Float = 1

    private var engine: CHHapticEngine?
    private var purrPlayer: CHHapticAdvancedPatternPlayer?
    private let supported = CHHapticEngine.capabilitiesForHardware().supportsHaptics

    private init() {
        start()
    }

    private func start() {
        guard supported else { return }
        do {
            let e = try CHHapticEngine()
            e.playsHapticsOnly = true
            e.isAutoShutdownEnabled = true
            e.resetHandler = { [weak self] in try? self?.engine?.start() }
            e.stoppedHandler = { _ in }
            try e.start()
            engine = e
        } catch {
            engine = nil
        }
    }

    // MARK: 基础积木

    private func tr(_ t: TimeInterval, _ intensity: Float, _ sharpness: Float) -> CHHapticEvent {
        CHHapticEvent(eventType: .hapticTransient, parameters: [
            .init(parameterID: .hapticIntensity, value: min(1, intensity * strength)),
            .init(parameterID: .hapticSharpness, value: sharpness),
        ], relativeTime: t)
    }

    private func cont(_ t: TimeInterval, _ dur: TimeInterval, _ intensity: Float, _ sharpness: Float) -> CHHapticEvent {
        CHHapticEvent(eventType: .hapticContinuous, parameters: [
            .init(parameterID: .hapticIntensity, value: min(1, intensity * strength)),
            .init(parameterID: .hapticSharpness, value: sharpness),
        ], relativeTime: t, duration: dur)
    }

    private func play(_ events: [CHHapticEvent], curves: [CHHapticParameterCurve] = [], fallback: Fallback = .light) {
        guard enabled else { return }
        guard let engine else { return playFallback(fallback) }
        do {
            let p = try CHHapticPattern(events: events, parameterCurves: curves)
            try engine.makePlayer(with: p).start(atTime: CHHapticTimeImmediate)
        } catch {
            try? engine.start()
        }
    }

    enum Fallback { case light, medium, heavy, success, warning, selection }

    private func playFallback(_ f: Fallback) {
        #if canImport(UIKit)
        switch f {
        case .light: UIImpactFeedbackGenerator(style: .light).impactOccurred()
        case .medium: UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case .heavy: UIImpactFeedbackGenerator(style: .heavy).impactOccurred()
        case .success: UINotificationFeedbackGenerator().notificationOccurred(.success)
        case .warning: UINotificationFeedbackGenerator().notificationOccurred(.warning)
        case .selection: UISelectionFeedbackGenerator().selectionChanged()
        }
        #endif
    }

    // MARK: 宠物

    /// 单击：轻轻"啵"一下
    func tap() { play([tr(0, 0.55, 0.55)], fallback: .light) }

    /// 双击开心：两下往上走
    func happy() { play([tr(0, 0.5, 0.4), tr(0.09, 0.8, 0.7)], fallback: .success) }

    /// 拖动时的细小刻度
    func tick() { play([tr(0, 0.28, 0.9)], fallback: .selection) }

    /// 生气：两下重的
    func angry() { play([tr(0, 1, 0.9), tr(0.11, 1, 1), cont(0.12, 0.18, 0.6, 0.2)], fallback: .heavy) }

    /// 被吓一跳（睡着时被碰）
    func startle() { play([tr(0, 0.9, 0.3), cont(0.02, 0.15, 0.5, 0.1)], fallback: .medium) }

    /// 心跳：咚-咚
    func heartbeat() { play([tr(0, 0.75, 0.15), tr(0.16, 0.5, 0.1)], fallback: .medium) }

    /// 头晕：一阵乱抖，慢慢变弱
    func dizzy() {
        var ev: [CHHapticEvent] = [cont(0, 1.1, 0.8, 0.3)]
        for i in 0..<10 {
            let t = Double(i) * 0.1 + Double.random(in: 0...0.04)
            ev.append(tr(t, Float(1 - Double(i) / 12), Float.random(in: 0.2...0.8)))
        }
        let curve = CHHapticParameterCurve(parameterID: .hapticIntensityControl, controlPoints: [
            .init(relativeTime: 0, value: 1), .init(relativeTime: 1.1, value: 0.1),
        ], relativeTime: 0)
        play(ev, curves: [curve], fallback: .heavy)
    }

    /// 赚钱了："叮叮叮"，一声比一声亮，最后一阵闪光
    func kaChing(count: Int = 4) {
        var ev: [CHHapticEvent] = []
        for i in 0..<count {
            let f = Float(i) / Float(max(count - 1, 1))
            ev.append(tr(Double(i) * 0.085, 0.45 + 0.5 * f, 0.5 + 0.5 * f))
        }
        ev.append(cont(Double(count) * 0.085, 0.25, 0.35, 1))
        play(ev, fallback: .success)
    }

    /// 额度告急
    func warning() { play([tr(0, 0.7, 0.6), tr(0.2, 0.7, 0.6)], fallback: .warning) }

    /// 开机：两下低沉的心跳 + 一段上扬
    func boot() {
        let curve = CHHapticParameterCurve(parameterID: .hapticIntensityControl, controlPoints: [
            .init(relativeTime: 0, value: 0.1), .init(relativeTime: 0.5, value: 1),
        ], relativeTime: 0.35)
        play([tr(0, 0.6, 0.1), tr(0.17, 0.4, 0.1), cont(0.35, 0.5, 0.5, 0.5), tr(0.86, 0.8, 1)], curves: [curve], fallback: .medium)
    }

    /// 开始思考（刷新数据）
    func thinking() { play([tr(0, 0.3, 0.8), tr(0.07, 0.3, 0.8), tr(0.14, 0.3, 0.8)], fallback: .selection) }

    // MARK: 呼噜（长按抚摸），循环播放直到松手

    func purrStart() {
        guard enabled, let engine else { return playFallback(.light) }
        purrStop()
        var ev: [CHHapticEvent] = []
        let n = 24 // 一秒 24 下，像猫打呼噜
        for i in 0..<n {
            let phase = sin(Double(i) / Double(n) * .pi * 2)
            ev.append(tr(Double(i) / Double(n), Float(0.32 + 0.12 * phase), 0.12))
        }
        ev.append(cont(0, 1, 0.18, 0.05))
        do {
            let p = try CHHapticPattern(events: ev, parameters: [])
            let player = try engine.makeAdvancedPlayer(with: p)
            player.loopEnabled = true
            try player.start(atTime: CHHapticTimeImmediate)
            purrPlayer = player
        } catch {}
    }

    func purrStop() {
        try? purrPlayer?.stop(atTime: CHHapticTimeImmediate)
        purrPlayer = nil
    }

    // MARK: AI 会话状态（设计文档 5.1）

    /// 开工：轻点一下
    func taskStarted() { play([tr(0, 0.45, 0.6)], fallback: .light) }

    /// 完成：两下轻震
    func taskDone() { play([tr(0, 0.55, 0.5), tr(0.13, 0.7, 0.7)], fallback: .success) }

    /// 被中断：一下钝的
    func taskAborted() { play([cont(0, 0.12, 0.6, 0.1)], fallback: .medium) }

    /// 等你批准：连续三下
    func taskNeedsPermission() { play([tr(0, 0.9, 0.7), tr(0.16, 0.9, 0.7), tr(0.32, 1, 0.8)], fallback: .warning) }

    /// 在问你问题：两下 + 停顿 + 一下
    func taskNeedsChoice() { play([tr(0, 0.7, 0.6), tr(0.13, 0.7, 0.6), tr(0.5, 0.8, 0.7)], fallback: .warning) }

    /// 可能卡住：一下轻的
    func taskStalled() { play([tr(0, 0.35, 0.3)], fallback: .light) }

    /// 出错：两下重的
    func taskFailed() { play([tr(0, 1, 0.3), cont(0.01, 0.12, 0.7, 0.1), tr(0.22, 1, 0.3), cont(0.23, 0.12, 0.7, 0.1)], fallback: .heavy) }

    // MARK: 面板

    /// 翻页卡位
    func detent() { play([tr(0, 0.6, 0.75)], fallback: .medium) }

    /// 额度环跑起来时的一串刻度，越接近用量越密
    func ringSweep(percent: Double) {
        let steps = max(3, min(14, Int(percent / 8)))
        var ev: [CHHapticEvent] = []
        for i in 0..<steps {
            let f = Double(i) / Double(steps)
            ev.append(tr(0.55 * (1 - pow(1 - f, 2)), Float(0.25 + 0.35 * f), 0.85))
        }
        if percent >= 85 { ev.append(tr(0.62, 0.9, 0.4)) }
        play(ev, fallback: .selection)
    }

    /// 按钮
    /// 哭：三下越来越弱的抽泣
    func sob() { play([cont(0, 0.18, 0.55, 0.15), cont(0.3, 0.16, 0.42, 0.15), cont(0.58, 0.2, 0.3, 0.1)], fallback: .medium) }

    /// 被摇晕：重重一下，再软软地塌下去
    func knockout() { play([tr(0, 1, 0.8), cont(0.08, 0.5, 0.5, 0.05)], fallback: .heavy) }

    func button() { play([tr(0, 0.5, 0.7)], fallback: .light) }
}
