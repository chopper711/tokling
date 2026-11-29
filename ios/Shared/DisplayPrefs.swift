import Foundation

/// 显示偏好（参考 CodexBar 的 Display 设置）：额度显示剩余还是已用；重置时间写倒计时还是钟点。
/// 存在 App Group 里，面板、小组件、灵动岛读同一份
enum DisplayPrefs {
    static let showUsedKey = "display.showUsed"
    static let resetClockKey = "display.resetClock"

    static var showUsed: Bool { SharedStore.defaults.bool(forKey: showUsedKey) }
    static var resetClock: Bool { SharedStore.defaults.bool(forKey: resetClockKey) }

    /// 额度要显示的数字：剩余或已用
    static func number(_ usedPercent: Double) -> Int {
        let u = min(100, max(0, usedPercent))
        return Int(showUsed ? u : 100 - u)
    }

    static var unit: String { showUsed ? String(localized: "% 已用", bundle: AppLang.bundle) : String(localized: "% 剩余", bundle: AppLang.bundle) }

    /// 重置时间："2 小时 31 分后重置" 或 "15:20 重置"（不是今天带上明天 / 周几）
    static func reset(_ date: Date?, now: Date = Date(), short: Bool = false) -> String {
        guard let date else { return "" }
        if resetClock { return date <= now ? String(localized: "即将重置", bundle: AppLang.bundle) : String(localized: "\(Fmt.clock(date, now: now)) 重置", bundle: AppLang.bundle) }
        return short ? Fmt.resetShort(date, now: now) : Fmt.resetIn(date, now: now)
    }
}
