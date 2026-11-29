import WatchKit

/// 手表版震动：和手机的 Haptics 同一套方法名，宠物大脑直接复用。手表只能播系统内置的几种触感，按意思挑最接近的
final class Haptics {
    static let shared = Haptics()
    var enabled = true
    var strength: Float = 1

    private func play(_ t: WKHapticType) {
        guard enabled else { return }
        WKInterfaceDevice.current().play(t)
    }

    private func seq(_ types: [WKHapticType], gap: Double) {
        for (i, t) in types.enumerated() {
            DispatchQueue.main.asyncAfter(deadline: .now() + Double(i) * gap) { self.play(t) }
        }
    }

    func tap() { play(.click) }
    func happy() { play(.success) }
    func tick() { play(.click) }
    func angry() { seq([.retry, .retry], gap: 0.15) }
    func startle() { play(.notification) }
    func heartbeat() { seq([.directionDown, .directionDown], gap: 0.18) }
    func dizzy() { seq([.retry, .click, .retry], gap: 0.12) }
    func kaChing(count: Int = 4) { seq(Array(repeating: WKHapticType.click, count: max(1, count - 1)) + [.success], gap: 0.09) }
    func warning() { play(.failure) }
    func boot() { seq([.start, .click], gap: 0.25) }
    func thinking() { play(.start) }
    func purrStart() { play(.click) }
    func purrStop() { play(.success) }
    func detent() { play(.click) }
    func ringSweep(percent: Double) { seq([.click, .click, .click], gap: 0.08) }
    func button() { play(.click) }
    func sob() { seq([.directionDown, .directionDown, .directionDown], gap: 0.22) }
    func knockout() { seq([.failure, .directionDown], gap: 0.3) }

    // MARK: 电脑上 AI 会话的提醒（设计文档 6.2）。手表只在完成、需要操作、可能卡住、出错时提醒，开关由手机过滤好了

    /// alert：strong 需要操作（连续震），normal 完成 / 出错，light 卡住
    func session(_ type: String, need: String?, alert: String) {
        switch type {
        case "needsAction":
            // 强提醒：连续三下，选择类 "两下 + 停顿 + 一下"
            if need == "permission" { seq([.notification, .retry, .retry, .notification], gap: 0.35) } else { seq([.notification, .retry], gap: 0.3); DispatchQueue.main.asyncAfter(deadline: .now() + 1.1) { self.play(.notification) } }
        case "done": play(.success)
        case "failed": seq([.failure, .failure], gap: 0.4)
        case "stalled": play(.directionUp)
        case "aborted": play(.directionDown)
        case "started": play(.start)
        default: if alert == "strong" { play(.notification) }
        }
    }
}
