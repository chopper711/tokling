import Foundation
import SwiftUI

/// 成长：宠物"吃掉"的 token 越多等级越高；每个成就对应一样外观奖励（眼睛、主题或饰品）。
/// 一直能用的只有前四种眼睛和霓虹青、琥珀终端两套主题，其余都要靠成就解锁（买了外观全解锁就全开）。
struct GrowthStats: Codable, Equatable {
    var days: [String: Double] = [:] // 日期 → 那天所有服务加起来的 token
    var costDays: [String: Double]? // 日期 → 那天按 API 标价算的钱（可选：旧数据里没有这个字段）
    var peakSaved: Double = 0 // 见过的最高"近 30 天省下"
    var peakMultiple: Double = 0 // 见过的最高回本倍数
    var linked = false
    var maxedOut = false // 有一轮额度用到 95% 以上
    var cleanFinish = false // 重置前把额度用到 90% 以上
    var nightOwl = false // 凌晨 2～5 点还在用
    var windows: [String: WindowMark] = [:] // 每个额度窗口上一轮的状态，用来判断"用到见底才重置"
    var unlocked: [String] = [] // 已解锁的成就 id，按解锁顺序

    struct WindowMark: Codable, Equatable { var resetsAt: String; var used: Double }

    var totalTokens: Double { days.values.reduce(0, +) }
    /// 累计按 API 标价算值多少钱。比"近 30 天省下"稳：重度用户第一天就能到的数，不拿来当成就
    var totalValue: Double { (costDays ?? [:]).values.reduce(0, +) }

    /// 截至今天（今天没用就截至昨天）连续有用量的天数
    var streak: Int {
        let cal = Calendar.current
        var day = Date()
        if (days[Self.key(day)] ?? 0) <= 0 { day = cal.date(byAdding: .day, value: -1, to: day)! }
        var n = 0
        while (days[Self.key(day)] ?? 0) > 0 {
            n += 1
            day = cal.date(byAdding: .day, value: -1, to: day)!
        }
        return n
    }

    static func key(_ d: Date) -> String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", c.year!, c.month!, c.day!)
    }
}

enum Reward: Equatable {
    case theme(String)
    case style(PetStyle)
    case accessory(Accessory)

    var name: String {
        switch self {
        case let .theme(id): return String(localized: "主题「\(Theme.byId(id).name)」", bundle: AppLang.bundle)
        case let .style(s): return String(localized: "眼睛「\(s.name)」", bundle: AppLang.bundle)
        case let .accessory(a): return String(localized: "饰品「\(a.name)」", bundle: AppLang.bundle)
        }
    }

    /// 不带类别的名字，比如「猫眼」
    var shortName: String {
        switch self {
        case let .theme(id): return Theme.byId(id).name
        case let .style(s): return s.name
        case let .accessory(a): return a.name
        }
    }
}

struct Badge: Identifiable {
    let id: String
    let title: String
    let detail: String
    let symbol: String
    let reward: Reward?
    let progress: (GrowthStats) -> Double // 0...1，1 就是达成
}

enum Growth {
    /// 门槛按真实重度用户定：Claude Max 用户一天 3～5 亿 token（九成多是缓存读取），一个月一百多亿。
    /// 装上时会补进过去 30 天，所以前几级很快；百亿要一个月，千亿要大半年，万亿要好几年。
    static let levels: [(Double, String)] = [
        (0, String(localized: "刚开机", bundle: AppLang.bundle)), (1e8, String(localized: "会吃 token 了", bundle: AppLang.bundle)), (5e8, String(localized: "小有胃口", bundle: AppLang.bundle)), (2e9, String(localized: "老饕", bundle: AppLang.bundle)), (5e9, String(localized: "吞金兽", bundle: AppLang.bundle)),
        (1e10, String(localized: "百亿俱乐部", bundle: AppLang.bundle)), (3e10, String(localized: "算力饕餮", bundle: AppLang.bundle)), (1e11, String(localized: "千亿传说", bundle: AppLang.bundle)), (3e11, String(localized: "数据黑洞", bundle: AppLang.bundle)), (1e12, String(localized: "万亿 Token 俱乐部", bundle: AppLang.bundle)),
    ]

    static func level(_ s: GrowthStats) -> (lv: Int, title: String, progress: Double, next: Double?) {
        let t = s.totalTokens
        var i = 0
        while i + 1 < levels.count && t >= levels[i + 1].0 { i += 1 }
        guard i + 1 < levels.count else { return (i + 1, levels[i].1, 1, nil) }
        let lo = levels[i].0, hi = levels[i + 1].0
        return (i + 1, levels[i].1, (t - lo) / (hi - lo), hi)
    }

    private static func ratio(_ v: Double, _ goal: Double) -> Double { min(1, max(0, v / goal)) }

    // id 换了新的：旧版本的 tok1e8/tok1e9/tok1e10/save* 门槛太低，不沿用
    static let badges: [Badge] = [
        Badge(id: "link", title: String(localized: "接上电脑", bundle: AppLang.bundle), detail: String(localized: "第一次连上 Tokling 小助手", bundle: AppLang.bundle), symbol: "link", reward: .theme("magenta"),
              progress: { $0.linked ? 1 : 0 }),
        Badge(id: "streak7", title: String(localized: "一周不停", bundle: AppLang.bundle), detail: String(localized: "连续 7 天都在用 AI", bundle: AppLang.bundle), symbol: "flame", reward: .style(.cat),
              progress: { ratio(Double($0.streak), 7) }),
        Badge(id: "t-1e9", title: String(localized: "十亿胃口", bundle: AppLang.bundle), detail: String(localized: "累计吃掉 10 亿 token", bundle: AppLang.bundle), symbol: "fork.knife", reward: .accessory(.antenna),
              progress: { ratio($0.totalTokens, 1e9) }),
        Badge(id: "v-1k", title: String(localized: "千刀", bundle: AppLang.bundle), detail: String(localized: "累计用掉的按 API 价值 $1,000", bundle: AppLang.bundle), symbol: "dollarsign.circle", reward: .accessory(.headphones),
              progress: { ratio($0.totalValue, 1_000) }),
        Badge(id: "x10", title: String(localized: "十倍回本", bundle: AppLang.bundle), detail: String(localized: "按 API 价算，订阅回本 10 倍", bundle: AppLang.bundle), symbol: "multiply.circle", reward: .theme("lava"),
              progress: { ratio($0.peakMultiple, 10) }),
        Badge(id: "maxed", title: String(localized: "极限操作", bundle: AppLang.bundle), detail: String(localized: "有一轮额度用到 95% 以上", bundle: AppLang.bundle), symbol: "gauge.with.dots.needle.100percent", reward: .style(.crt),
              progress: { $0.maxedOut ? 1 : 0 }),
        Badge(id: "clean", title: String(localized: "一滴不剩", bundle: AppLang.bundle), detail: String(localized: "重置之前把额度用到 90% 以上", bundle: AppLang.bundle), symbol: "drop", reward: .theme("aurora"),
              progress: { $0.cleanFinish ? 1 : 0 }),
        Badge(id: "night", title: String(localized: "夜猫子", bundle: AppLang.bundle), detail: String(localized: "凌晨 2 点到 5 点还在跑 AI", bundle: AppLang.bundle), symbol: "moon.stars", reward: .theme("mono"),
              progress: { $0.nightOwl ? 1 : 0 }),
        Badge(id: "t-1e10", title: String(localized: "百亿俱乐部", bundle: AppLang.bundle), detail: String(localized: "累计吃掉 100 亿 token", bundle: AppLang.bundle), symbol: "cylinder.split.1x2", reward: .theme("holo"),
              progress: { ratio($0.totalTokens, 1e10) }),
        Badge(id: "streak30", title: String(localized: "一个月不停", bundle: AppLang.bundle), detail: String(localized: "连续 30 天都在用 AI", bundle: AppLang.bundle), symbol: "calendar", reward: .theme("matrix"),
              progress: { ratio(Double($0.streak), 30) }),
        Badge(id: "v-10k", title: String(localized: "省出一台电脑", bundle: AppLang.bundle), detail: String(localized: "累计用掉的按 API 价值 $10,000", bundle: AppLang.bundle), symbol: "banknote", reward: .theme("gold"),
              progress: { ratio($0.totalValue, 10_000) }),
        Badge(id: "streak100", title: String(localized: "百日不停", bundle: AppLang.bundle), detail: String(localized: "连续 100 天都在用 AI", bundle: AppLang.bundle), symbol: "flame.circle", reward: .style(.mecha),
              progress: { ratio(Double($0.streak), 100) }),
        Badge(id: "t-1e11", title: String(localized: "千亿传说", bundle: AppLang.bundle), detail: String(localized: "累计吃掉 1000 亿 token", bundle: AppLang.bundle), symbol: "sparkles", reward: .accessory(.crown),
              progress: { ratio($0.totalTokens, 1e11) }),
        Badge(id: "v-100k", title: String(localized: "十万美元", bundle: AppLang.bundle), detail: String(localized: "累计用掉的按 API 价值 $100,000", bundle: AppLang.bundle), symbol: "building.columns", reward: nil,
              progress: { ratio($0.totalValue, 100_000) }),
        Badge(id: "t-1e12", title: String(localized: "万亿 Token 俱乐部", bundle: AppLang.bundle), detail: String(localized: "累计吃掉 1 万亿 token", bundle: AppLang.bundle), symbol: "infinity", reward: .accessory(.halo),
              progress: { ratio($0.totalTokens, 1e12) }),
    ]

    /// 哪个成就奖励这样东西；没有成就奖励它就是一直能用的
    static func badge(for r: Reward) -> Badge? { badges.first { $0.reward == r } }

    /// 要成就解锁的主题、眼睛：完全由成就奖励推出来，不另写清单
    static var lockedThemes: [String] { Theme.all.map(\.id).filter { badge(for: .theme($0)) != nil } }
    static var lockedStyles: [PetStyle] { PetStyle.allCases.filter { badge(for: .style($0)) != nil } }
    static var lockedAccessories: [Accessory] { Accessory.allCases.filter { badge(for: .accessory($0)) != nil } }

    /// 这样东西现在能不能用：没有成就奖励它、买了外观全解锁、或者对应成就已达成
    static func isOpen(_ r: Reward, unlocked: [String], skins: Bool) -> Bool {
        guard !skins, let b = badge(for: r) else { return true }
        return unlocked.contains(b.id)
    }

    /// 老用户升级到"眼睛、主题跟成就绑定"这版时：正在用、但现在要成就才能用的眼睛和主题，记下来照常保留
    static func legacyKeep(theme: String?, style: String?, unlocked: [String]) -> (theme: String?, style: String?) {
        let t = theme.flatMap { isOpen(.theme($0), unlocked: unlocked, skins: false) ? nil : $0 }
        let st = style.flatMap(PetStyle.init(rawValue:)).flatMap { isOpen(.style($0), unlocked: unlocked, skins: false) ? nil : $0.rawValue }
        return (t, st)
    }

    /// 没解锁的东西点一下要说清楚：差什么、到哪了。比如 "「猫眼」要连续 7 天都在用 AI 才解锁，现在到 43%"
    static func lockedHint(_ r: Reward, stats: GrowthStats) -> String {
        guard let b = badge(for: r) else { return "" }
        let p = Int((min(1, max(0, b.progress(stats))) * 100).rounded(.down))
        let gap = b.detail.last.map { $0.isASCII && ($0.isLetter || $0.isNumber) } == true ? " " : "" // "AI 才解锁"，中英之间留空格
        let head = String(localized: "「\(r.shortName)」要\(b.detail)\(gap)才解锁", bundle: AppLang.bundle)
        return p > 0 && p < 100 ? String(localized: "\(head)，现在到 \(p)%", bundle: AppLang.bundle) : head
    }
}

/// 成长数据的读写和"刚解锁了什么"
@MainActor
final class GrowthStore: ObservableObject {
    static let shared = GrowthStore()
    @Published private(set) var stats: GrowthStats
    /// 刚解锁、等着弹出来给用户看的成就
    @Published var announce: [Badge] = []

    private let key = "growth.v1"
    /// 老用户保留的眼睛、主题（升级前正在用、这版起要成就解锁的）。只在还在用时算数，换走就按成就来
    static let legacyThemeKey = "legacyTheme"
    static let legacyStyleKey = "legacyStyle"
    private static let lookLockKey = "lookLockV1"

    private init() {
        if let d = UserDefaults.standard.data(forKey: key), let s = try? JSONDecoder().decode(GrowthStats.self, from: d) {
            stats = s
        } else {
            stats = GrowthStats()
        }
        // 老用户：饰品解锁了却一直没找到入口，第一次升级到这版时帮他戴上最新解锁的那个
        let d = UserDefaults.standard
        if !d.bool(forKey: "accessoryAutoV1") {
            d.set(true, forKey: "accessoryAutoV1")
            if !isUnlocked(Accessory(rawValue: d.string(forKey: "accessory") ?? "none") ?? .none) || d.string(forKey: "accessory") ?? "none" == "none",
               let a = stats.unlocked.compactMap({ id -> Accessory? in
                   if case let .accessory(a)? = Growth.badges.first(where: { $0.id == id })?.reward { return a }; return nil
               }).last {
                d.set(a.rawValue, forKey: "accessory")
            }
        }
        Self.migrateLooks(d, unlocked: stats.unlocked)
    }

    /// 眼睛、主题改成跟成就绑定的那一版：升级前正在用的照常保留，记个标记；没在用的照常上锁
    static func migrateLooks(_ d: UserDefaults, unlocked: [String]) {
        if !d.bool(forKey: lookLockKey) {
            d.set(true, forKey: lookLockKey)
            let keep = Growth.legacyKeep(theme: d.string(forKey: "theme"), style: d.string(forKey: "petStyle"), unlocked: unlocked)
            if let t = keep.theme { d.set(t, forKey: legacyThemeKey) }
            if let st = keep.style { d.set(st, forKey: legacyStyleKey) }
        }
        // 已经换走了的，标记也没用了
        if let t = d.string(forKey: legacyThemeKey), d.string(forKey: "theme") != t { d.removeObject(forKey: legacyThemeKey) }
        if let st = d.string(forKey: legacyStyleKey), d.string(forKey: "petStyle") != st { d.removeObject(forKey: legacyStyleKey) }
    }

    /// 老用户保留、而且还在用的主题 / 眼睛
    func isLegacy(theme id: String) -> Bool {
        let d = UserDefaults.standard
        return d.string(forKey: Self.legacyThemeKey) == id && d.string(forKey: "theme") == id
    }
    func isLegacy(_ s: PetStyle) -> Bool {
        let d = UserDefaults.standard
        return d.string(forKey: Self.legacyStyleKey) == s.rawValue && d.string(forKey: "petStyle") == s.rawValue
    }

    func isUnlocked(_ r: Reward) -> Bool { Growth.isOpen(r, unlocked: stats.unlocked, skins: Entitlements.skins) }
    func isUnlocked(theme id: String) -> Bool { isUnlocked(.theme(id)) || isLegacy(theme: id) }
    func isUnlocked(_ s: PetStyle) -> Bool { isUnlocked(.style(s)) || isLegacy(s) }
    func isUnlocked(_ a: Accessory) -> Bool { isUnlocked(.accessory(a)) }

    /// 没解锁的东西点一下要说清楚：差什么、到哪了
    func lockedHint(_ r: Reward) -> String { Growth.lockedHint(r, stats: stats) }
    func lockedHint(_ a: Accessory) -> String { lockedHint(.accessory(a)) }

    /// 每次拿到真实数据都喂进来
    func ingest(_ s: Snapshot, now: Date = Date()) {
        var g = stats
        g.linked = true
        // 各家 30 天按日用量合起来，补齐历史；今天以总数为准
        var perDay: [String: Double] = [:]
        var costDay: [String: Double] = [:]
        for p in s.providers {
            for d in p.usage?.daily ?? [] {
                perDay[d.date, default: 0] += d.tokens
                costDay[d.date, default: 0] += d.costUSD
            }
        }
        perDay[GrowthStats.key(now)] = max(perDay[GrowthStats.key(now)] ?? 0, s.totals.todayTokens)
        for (k, v) in perDay { g.days[k] = max(g.days[k] ?? 0, v) }
        var cd = g.costDays ?? [:]
        for (k, v) in costDay { cd[k] = max(cd[k] ?? 0, v) }
        g.costDays = cd

        g.peakSaved = max(g.peakSaved, s.totals.savedUSD)
        g.peakMultiple = max(g.peakMultiple, s.payoffMultiple ?? 0)

        let hour = Calendar.current.component(.hour, from: now)
        if (2..<5).contains(hour), let prevToday = stats.days[GrowthStats.key(now)], s.totals.todayTokens > prevToday {
            g.nightOwl = true
        }

        for p in s.providers where !p.isBalance {
            for w in p.windows {
                if w.usedPercent >= 95 { g.maxedOut = true }
                let k = "\(p.id).\(w.id)"
                guard w.resetsAt != nil else { continue }
                let r = Reminders.roundId(w) // 按分钟比，小数秒抖动不算新一轮
                if let old = g.windows[k], old.resetsAt.allSatisfy(\.isNumber), old.resetsAt != r, old.used >= 90 { g.cleanFinish = true } // 旧版存的是原始时间字符串，升级后头一次不算
                g.windows[k] = .init(resetsAt: r, used: w.usedPercent)
            }
        }

        // 旧版本的成就 id（门槛太低那一套）不再算数
        let valid = Set(Growth.badges.map(\.id))
        g.unlocked.removeAll { !valid.contains($0) }

        var fresh: [Badge] = []
        for b in Growth.badges where !g.unlocked.contains(b.id) && b.progress(g) >= 1 {
            g.unlocked.append(b.id)
            fresh.append(b)
        }
        if g != stats {
            stats = g
            if let d = try? JSONEncoder().encode(g) { UserDefaults.standard.set(d, forKey: key) }
        }
        SharedStore.level = Growth.level(g).lv
        // 新到手的饰品直接戴上，不然用户不知道它在哪
        if let a = fresh.compactMap({ b -> Accessory? in if case let .accessory(a) = b.reward { return a }; return nil }).last {
            UserDefaults.standard.set(a.rawValue, forKey: "accessory")
        }
        if !fresh.isEmpty { announce.append(contentsOf: fresh) }
    }
}
