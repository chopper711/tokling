import Foundation

// 与 helper/src/types.ts 一一对应，改字段要两边一起改

struct QuotaWindow: Codable, Equatable, Identifiable, Hashable {
    var id: String
    var label: String
    var usedPercent: Double
    var resetsAt: String?
    var windowMinutes: Int?

    var resetDate: Date? { resetsAt.flatMap(parseISODate) }
}

struct TokenTotals: Codable, Equatable, Hashable {
    var tokens: Double
    var inputTokens: Double
    var outputTokens: Double
    var cacheReadTokens: Double
    var cacheWriteTokens: Double
    var costUSD: Double

    static let zero = TokenTotals(tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUSD: 0)
}

struct DailyUsage: Codable, Equatable, Hashable {
    var date: String
    var tokens: Double
    var costUSD: Double
}

struct ModelUsage: Codable, Equatable, Hashable {
    var model: String
    var tokens: Double
    var costUSD: Double
}

struct UsageSummary: Codable, Equatable, Hashable {
    var today: TokenTotals
    var last30d: TokenTotals
    var daily: [DailyUsage]
    var topModels: [ModelUsage]
    var unpricedModels: [String]
}

struct Balance: Codable, Equatable, Hashable {
    var amount: Double
    var currency: String
    var detail: String?
    var spentToday: Double?
    var spent30d: Double?
    var trackedDays: Double?
}

struct ProviderSnapshot: Codable, Equatable, Identifiable, Hashable {
    var id: String
    var name: String
    var kind: String // subscription / balance
    var status: String // ok / error / notConfigured
    var error: String?
    var note: String? // 额度不是刚取的时候的说明
    var plan: String?
    var monthlyPriceUSD: Double?
    var windows: [QuotaWindow]
    var balance: Balance?
    var usage: UsageSummary?
    var updatedAt: String
    var quotaUpdatedAt: String? // 额度最后一次真正拉到的时间；没拉到时沿用旧数据，这个时间不变
    var source: String? // 数据从哪来：哪个官方接口、Key 来自哪里

    var isBalance: Bool { kind == "balance" }
    var maxUsedPercent: Double { windows.map(\.usedPercent).max() ?? 0 }
}

struct Totals: Codable, Equatable, Hashable {
    var last30dCostUSD: Double
    var subscriptionUSD: Double
    var savedUSD: Double
    var todayTokens: Double
    var todayCostUSD: Double
}

struct RefreshReport: Codable, Equatable, Hashable {
    var fresh: [String]
    var stale: [String]
}

struct HostInfo: Codable, Equatable, Hashable {
    var id: String
    var name: String
}

struct Snapshot: Codable, Equatable, Hashable {
    var version: Int
    var generatedAt: String
    var host: HostInfo
    var providers: [ProviderSnapshot]
    var refreshMinutes: Int? // 电脑多久自动拉一次
    var activeRefreshMinutes: Int? // 现在实际的间隔：电脑上有 AI 在干活时更短
    var serviceStatus: [ServiceStatus]? // 各家官方状态页
    var topProjectsToday: [TopProject]? // 今天最费的 3 个项目
    var refresh: RefreshReport? // 只在手动刷新的回复里有
    var helperVersion: String? // 电脑上小助手的版本，旧版小助手没有
    var helperUpdate: HelperUpdate? // 小助手有新版本时才有
    var totals: Totals

    var generatedDate: Date? { parseISODate(generatedAt) }
    /// 所有订阅里最紧张的那个额度
    var worstUsedPercent: Double { providers.filter { !$0.isBalance }.map(\.maxUsedPercent).max() ?? 0 }

    /// 这一版手机要求的最低小助手版本。手机用到小助手新加的接口时调高它
    static let minHelperVersion = "0.2.0"

    /// 电脑上的小助手该不该更新：太旧了用不了新功能，或者小助手自己查到了新版本。不用提示时为空
    var helperNotice: String? {
        guard let v = helperVersion, Self.compareVersions(v, Self.minHelperVersion) >= 0 else {
            return String(localized: "电脑上的小助手版本太旧，有些功能用不了。请在电脑上装新版小助手。", bundle: AppLang.bundle)
        }
        if let u = helperUpdate {
            return String(localized: "小助手有新版本 \(u.version)，在电脑的菜单栏（Windows 在右下角托盘）打开小助手，点“下载”。", bundle: AppLang.bundle)
        }
        return nil
    }

    /// 比较 "0.2.0" 这种版本号，a 新返回正数
    static func compareVersions(_ a: String, _ b: String) -> Int {
        func parts(_ v: String) -> [Int] {
            let s = v.trimmingCharacters(in: .whitespaces)
            return (s.hasPrefix("v") ? String(s.dropFirst()) : s)
                .split(whereSeparator: { $0 == "." || $0 == "-" }).prefix(3).map { Int($0) ?? 0 }
        }
        let x = parts(a), y = parts(b)
        for i in 0..<3 {
            let d = (i < x.count ? x[i] : 0) - (i < y.count ? y[i] : 0)
            if d != 0 { return d }
        }
        return 0
    }
}

/// 小助手的新版本
struct HelperUpdate: Codable, Equatable, Hashable {
    var version: String
    var notes: String?
    var url: String?
}

// MARK: - 解析与格式化

private let isoFrac: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
}()

private let isoPlain: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
}()

func parseISODate(_ s: String) -> Date? {
    if let d = isoFrac.date(from: s) ?? isoPlain.date(from: s) { return d }
    // Python 风格的 6 位小数："2026-11-25T12:10:00.292564+00:00"
    if let r = s.range(of: #"\.\d+"#, options: .regularExpression) {
        var t = s
        let frac = String(s[r].prefix(4))
        t.replaceSubrange(r, with: frac)
        return isoFrac.date(from: t)
    }
    return nil
}

enum Fmt {
    /// 7769 万、140.2 亿
    static func tokens(_ n: Double) -> String {
        if !AppLang.isChinese {
            // 英文按千、百万、十亿：77.7M、14B
            if n >= 1e9 { return String(format: n >= 1e11 ? "%.0fB" : "%.1fB", n / 1e9) }
            if n >= 1e6 { return String(format: n >= 1e8 ? "%.0fM" : "%.1fM", n / 1e6) }
            if n >= 1e3 { return String(format: n >= 1e5 ? "%.0fK" : "%.1fK", n / 1e3) }
            return String(format: "%.0f", n)
        }
        if n >= 1e8 { return String(format: n >= 1e10 ? "%.0f 亿" : "%.1f 亿", n / 1e8) }
        if n >= 1e4 { return String(format: n >= 1e7 ? "%.0f 万" : "%.1f 万", n / 1e4) }
        return String(format: "%.0f", n)
    }

    /// 日志里的模型 id 换成好认的名字：claude-opus-5-5 → Claude Opus 5.5，gemini-4-neon → Gemini 4 Neon，
    /// gpt-oss-120b → GPT-OSS 120B。认不出来的原样显示
    static func modelName(_ id: String) -> String {
        let raw = id.split(separator: "/").last.map(String.init) ?? id
        let m = raw.lowercased()
        guard !m.isEmpty, m != "unknown" else { return String(localized: "未知模型", bundle: AppLang.bundle) }
        let parts = m.split(separator: "-").map(String.init)
        func cap(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }
        if parts.first == "claude" {
            // claude-opus-5-5 → Claude Opus 5.5；去掉末尾日期
            var words: [String] = ["Claude"], nums: [String] = []
            for p in parts.dropFirst() where !(p.count == 8 && Int(p) != nil) {
                if Int(p) != nil { nums.append(p) } else { words.append(cap(p)) }
            }
            return (words + (nums.isEmpty ? [] : [nums.joined(separator: ".")])).joined(separator: " ")
        }
        if parts.first == "gemini" || parts.first == "gemma" {
            return parts.map(cap).joined(separator: " ")
        }
        if parts.first == "gpt" {
            if parts.count > 1 && parts[1] == "oss" { return "GPT-OSS" + (parts.count > 2 ? " " + parts[2...].joined(separator: " ").uppercased() : "") }
            return (["GPT-" + (parts.count > 1 ? parts[1] : "")] + parts.dropFirst(2).map(cap)).joined(separator: " ")
        }
        if parts.first == "deepseek" { return "DeepSeek " + parts.dropFirst().map(cap).joined(separator: " ") }
        if parts.first == "kimi" { return "Kimi " + parts.dropFirst().map(cap).joined(separator: " ") }
        return raw
    }

    /// "7769 万 token" / "77.7M tokens"
    static func tokenCount(_ n: Double) -> String { String(localized: "\(tokens(n)) token", bundle: AppLang.bundle) }

    /// 月费：整数不带小数（$20、$100），有零头才带（$19.99）
    static func price(_ n: Double) -> String {
        n == n.rounded() ? "$\(Int(n))" : String(format: "$%.2f", n)
    }

    static func usd(_ n: Double, decimals: Bool = false) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.maximumFractionDigits = decimals || abs(n) < 100 ? 2 : 0
        f.minimumFractionDigits = decimals || abs(n) < 100 ? 2 : 0
        return "$" + (f.string(from: NSNumber(value: n)) ?? "\(n)")
    }

    static func money(_ n: Double, currency: String) -> String {
        let sym = currency == "CNY" ? "¥" : currency == "USD" ? "$" : currency + " "
        return sym + String(format: "%.2f", n)
    }

    /// "2 小时 31 分后重置" / "3 天 4 小时后重置"
    static func resetIn(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let s = Int(date.timeIntervalSince(now))
        if s <= 0 { return String(localized: "即将重置", bundle: AppLang.bundle) }
        let d = s / 86400, h = (s % 86400) / 3600, m = (s % 3600) / 60
        if d > 0 { return h > 0 ? String(localized: "\(d) 天 \(h) 小时后重置", bundle: AppLang.bundle) : String(localized: "\(d) 天后重置", bundle: AppLang.bundle) }
        if h > 0 { return String(localized: "\(h) 小时 \(m) 分后重置", bundle: AppLang.bundle) }
        return String(localized: "\(max(m, 1)) 分钟后重置", bundle: AppLang.bundle)
    }

    /// 离某个时间还有多久："2 小时 31 分" / "3 天 4 小时"
    static func remaining(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let s = Int(date.timeIntervalSince(now))
        if s <= 0 { return String(localized: "即将重置", bundle: AppLang.bundle) }
        let d = s / 86400, h = (s % 86400) / 3600, m = (s % 3600) / 60
        if d > 0 { return h > 0 ? String(localized: "\(d) 天 \(h) 小时", bundle: AppLang.bundle) : String(localized: "\(d) 天", bundle: AppLang.bundle) }
        if h > 0 { return String(localized: "\(h) 小时 \(m) 分", bundle: AppLang.bundle) }
        return String(localized: "\(max(m, 1)) 分钟", bundle: AppLang.bundle)
    }

    /// 紧凑版："2时31分" / "3天4时"
    static func resetShort(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let s = Int(date.timeIntervalSince(now))
        if s <= 0 { return String(localized: "即将重置", bundle: AppLang.bundle) }
        let d = s / 86400, h = (s % 86400) / 3600, m = (s % 3600) / 60
        if d > 0 { return String(localized: "\(d)天\(h)时后", bundle: AppLang.bundle) }
        if h > 0 { return String(localized: "\(h)时\(m)分后", bundle: AppLang.bundle) }
        return String(localized: "\(max(m, 1))分后", bundle: AppLang.bundle)
    }

    /// "15:20"，不是今天就带上"明天"/"周三"
    static func clock(_ date: Date, now: Date = Date()) -> String {
        let cal = Calendar.current
        let hm = String(format: "%d:%02d", cal.component(.hour, from: date), cal.component(.minute, from: date))
        if cal.isDate(date, inSameDayAs: now) { return hm }
        if let t = cal.date(byAdding: .day, value: 1, to: now), cal.isDate(date, inSameDayAs: t) { return String(localized: "明天 \(hm)", bundle: AppLang.bundle) }
        let wd = [String(localized: "周日", bundle: AppLang.bundle), String(localized: "周一", bundle: AppLang.bundle), String(localized: "周二", bundle: AppLang.bundle), String(localized: "周三", bundle: AppLang.bundle),
                  String(localized: "周四", bundle: AppLang.bundle), String(localized: "周五", bundle: AppLang.bundle), String(localized: "周六", bundle: AppLang.bundle)][cal.component(.weekday, from: date) - 1]
        return wd + " " + hm
    }

    static func ago(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "" }
        let s = Int(now.timeIntervalSince(date))
        if s < 60 { return String(localized: "刚刚", bundle: AppLang.bundle) }
        if s < 3600 { return String(localized: "\(s / 60) 分钟前", bundle: AppLang.bundle) }
        return String(localized: "\(s / 3600) 小时前", bundle: AppLang.bundle)
    }
}


// MARK: - 各家官方状态页（helper/src/status.ts）

struct StatusIncident: Codable, Equatable, Hashable {
    var name: String
    var impact: String
    var status: String
    var updatedAt: String
    var update: String?
}

struct ServiceComponent: Codable, Equatable, Hashable {
    var name: String
    var status: String
}

struct ServiceStatus: Codable, Equatable, Hashable, Identifiable {
    var id: String
    var name: String
    var level: String // ok / minor / major / critical / maintenance / unknown
    var summary: String
    var components: [ServiceComponent]
    var incidents: [StatusIncident]
    var url: String
    var checkedAt: String
    var error: String?

    /// 数字越大越严重，用来挑最坏的那个
    var rank: Int { ["ok": 0, "unknown": 1, "maintenance": 1, "minor": 2, "major": 3, "critical": 4][level] ?? 1 }
}

struct ServiceStatusReport: Codable, Equatable {
    var checkedAt: String
    var services: [ServiceStatus]
}

// MARK: - 花费分析（helper /v1/insights）和额度历史（/v1/history/quota）

struct InsightsTool: Codable, Equatable, Hashable {
    var tool: String
    var tokens: Double
    var costUSD: Double
}

struct InsightsProject: Codable, Equatable, Hashable, Identifiable {
    var name: String
    var tokens: Double
    var costUSD: Double
    var tools: [InsightsTool]
    var lastAt: String
    var id: String { name }
}

struct InsightsBucket: Codable, Equatable, Hashable {
    var at: String
    var tokens: Double
    var costUSD: Double
    var date: Date? { parseISODate(at) }
}

struct Insights: Codable, Equatable {
    var days: Int
    var generatedAt: String
    var totals: TokenCost
    var projects: [InsightsProject]
    var buckets: [InsightsBucket]
    var models: [ModelUsage]

    struct TokenCost: Codable, Equatable, Hashable {
        var tokens: Double
        var costUSD: Double
    }
}

struct TopProject: Codable, Equatable, Hashable {
    var name: String
    var tokens: Double
    var costUSD: Double
}

struct QuotaSample: Codable, Equatable, Hashable {
    var at: String
    var usedPercent: Double
    var resetsAt: String?
    var date: Date? { parseISODate(at) }
}

struct QuotaHistory: Codable, Equatable {
    var provider: String
    var window: Win
    var samples: [QuotaSample]

    struct Win: Codable, Equatable {
        var id: String
        var label: String
        var windowMinutes: Int?
        var resetsAt: String?
        var usedPercent: Double
    }
}
