import Foundation

/// 哪些服务显示、按什么顺序显示（参考 CodexBar 的服务开关和拖动排序）。
/// 只管手机这边怎么展示：数据进 App 时统一过一遍，面板、宠物、小组件、灵动岛、手表、提醒都跟着变。
/// 电脑上照样取数，重新打开开关马上就有数据。
enum ProviderPrefs {
    static let hiddenKey = "providers.hidden" // 逗号分隔的服务 id
    static let orderKey = "providers.order"

    static var hidden: Set<String> {
        get { Set(split(UserDefaults.standard.string(forKey: hiddenKey))) }
        set { UserDefaults.standard.set(newValue.sorted().joined(separator: ","), forKey: hiddenKey) }
    }

    static var order: [String] {
        get { split(UserDefaults.standard.string(forKey: orderKey)) }
        set { UserDefaults.standard.set(newValue.joined(separator: ","), forKey: orderKey) }
    }

    private static func split(_ s: String?) -> [String] {
        (s ?? "").split(separator: ",").map(String.init).filter { !$0.isEmpty }
    }

    /// 按用户的顺序排好；顺序里没有的（新接入的服务）排在后面，保持电脑给的顺序
    static func sorted(_ ps: [ProviderSnapshot]) -> [ProviderSnapshot] {
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        return ps.enumerated().sorted { a, b in
            let ra = rank[a.element.id] ?? Int.max, rb = rank[b.element.id] ?? Int.max
            return ra != rb ? ra < rb : a.offset < b.offset
        }.map(\.element)
    }

    /// 隐藏 + 排序；藏了服务时，省钱和今日用量只算还显示的那几家（算法和电脑小助手一致）
    static func apply(_ s: Snapshot) -> Snapshot {
        let hide = hidden
        var out = s
        // 电脑上停用的（status == disabled）也不显示
        out.providers = sorted(s.providers.filter { !hide.contains($0.id) && $0.status != "disabled" })
        guard out.providers.count != s.providers.count else { return out }
        var cost = 0.0, sub = 0.0, todayTokens = 0.0, todayCost = 0.0
        for p in out.providers {
            if let u = p.usage {
                todayTokens += u.today.tokens
                todayCost += u.today.costUSD
            }
            // 知道月费的订阅都算进月费；没有本地日志的（Antigravity）API 折算按 0 算
            if p.kind == "subscription", p.status != "disabled", let m = p.monthlyPriceUSD, m > 0 {
                cost += p.usage?.last30d.costUSD ?? 0
                sub += m
            }
        }
        let r2 = { (n: Double) in (n * 100).rounded() / 100 }
        out.totals.last30dCostUSD = r2(cost)
        out.totals.subscriptionUSD = r2(sub)
        out.totals.savedUSD = r2(cost - sub)
        out.totals.todayTokens = todayTokens
        out.totals.todayCostUSD = r2(todayCost)
        return out
    }
}
