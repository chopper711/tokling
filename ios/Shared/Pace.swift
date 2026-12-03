import Foundation

/// 额度的使用节奏：按窗口已经过去的时间，算出"均匀用"应该用到多少，以及照现在的速度几点用完
struct Pace: Equatable {
    /// 均匀使用的话，此刻应该用到的百分比
    var expected: Double
    /// 照窗口开始到现在的平均速度，会在重置前用完的时间点；不会用完就是 nil
    var runOut: Date?
    /// 快重置了还剩一大截，提醒去用
    var leftover: Bool

    /// 比均匀节奏快多少个百分点（正数 = 用快了）
    func ahead(_ used: Double) -> Double { used - expected }
}

extension QuotaWindow {
    var windowLength: TimeInterval? { windowMinutes.flatMap { $0 > 0 ? Double($0) * 60 : nil } }

    func pace(now: Date = Date()) -> Pace? {
        guard let reset = resetDate, let len = windowLength else { return nil }
        let remain = reset.timeIntervalSince(now)
        guard remain > 0, remain <= len * 1.01 else { return nil }
        let elapsed = max(0, len - remain)
        let expected = min(100, elapsed / len * 100)
        var runOut: Date?
        // 窗口刚开头几分钟的速度不准，过了 5% 再预测
        if usedPercent > 0, usedPercent < 100, elapsed > len * 0.05 {
            let rate = usedPercent / elapsed // 每秒用掉的百分比
            let left = (100 - usedPercent) / rate
            if left < remain { runOut = now.addingTimeInterval(left) }
        }
        let leftover = remain < len * 0.15 && usedPercent < 60
        return Pace(expected: expected, runOut: runOut, leftover: leftover)
    }

    /// 窗口里最适合放在提醒和小组件里的短名字，比如 "Codex 5 小时"
    func fullName(provider: String) -> String {
        label.hasPrefix(provider) ? label : "\(provider) \(label)"
    }
}

extension Snapshot {
    /// 最紧张的那个额度窗口（订阅类）
    var worstWindow: (ProviderSnapshot, QuotaWindow)? {
        providers.filter { !$0.isBalance }
            .flatMap { p in p.windows.map { (p, $0) } }
            .max { $0.1.usedPercent < $1.1.usedPercent }
    }

    /// 订阅回本倍数：API 价 / 月费
    var payoffMultiple: Double? {
        totals.subscriptionUSD > 0 ? totals.last30dCostUSD / totals.subscriptionUSD : nil
    }

    /// 近 30 天所有 token 里缓存读取占多少
    var cacheReadShare: Double? {
        let u = providers.compactMap(\.usage).map(\.last30d)
        let all = u.map(\.tokens).reduce(0, +)
        guard all > 0 else { return nil }
        return u.map(\.cacheReadTokens).reduce(0, +) / all
    }
}

func shortProviderName(_ p: ProviderSnapshot) -> String {
    switch p.id {
    case "codex": return "Codex"
    case "claude": return "Claude"
    case "antigravity": return "AG"
    case "grok": return "GK"
    case "cursor": return "CU"
    default: return p.name
    }
}
