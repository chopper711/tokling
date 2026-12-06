#if os(iOS)
import ActivityKit
import Foundation

/// 灵动岛 / 锁屏实时卡片：一对小眼睛 + 最紧张的额度 + 省了多少；有 AI 会话时加上主角会话的状态和计时
struct PetActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        var label: String // "Codex 5 小时"
        var remain: Double // 剩余百分比
        var resetsAt: Date?
        var runOut: Date? // 照现在速度会在这个时间用完
        var savedUSD: Double
        var todayTokens: Double
        var mood: Int // 见 MiniEyes.Mood

        // 第二期：主角会话。没有活跃会话时都是 nil；字段都可选，旧版本存下的状态照样能解出来
        var sessionTool: String? // claude / codex
        var sessionProject: String? // 已按锁屏隐私档处理，"只显示工具"档是 nil
        var sessionState: String? // working / needsAction / failed / stalled
        var sessionText: String? // 细分或当前动作，已按隐私档处理："跑命令"、"等你批准"
        var turnStart: Date? // 本轮开始时间，卡片上自己走的计时
        var running: Int? // 正在跑的会话数
        var waiting: Int? // 等你处理的会话数
        // 1.2：买了 AI 变装。旧版本存下的状态没有这个字段，按没买处理
        var cosplay: Bool?
    }

    var style: String
    var themeId: String
}

extension PetActivityAttributes.ContentState {
    init(snapshot s: Snapshot, now: Date = Date()) {
        let w = s.worstWindow
        label = w.map { $0.1.fullName(provider: shortProviderName($0.0)) } ?? "Tokling"
        remain = 100 - min(100, max(0, w?.1.usedPercent ?? 0))
        resetsAt = w?.1.resetDate
        runOut = w?.1.pace(now: now)?.runOut
        savedUSD = s.totals.savedUSD
        todayTokens = s.totals.todayTokens
        mood = MiniEyes.mood(worstUsed: s.worstUsedPercent)
    }

    var hasSession: Bool { sessionState != nil }

    /// 小眼睛要变成哪家：买了、主角会话在干活或等你时才变，出错不变
    var costume: String? {
        guard cosplay == true, let t = sessionTool, ["working", "needsAction", "stalled"].contains(sessionState ?? "") else { return nil }
        return t
    }

    var sessionToolName: String {
        switch sessionTool {
        case "claude": return "Claude"
        case "codex": return "Codex"
        case let t?: return AgentToolCache.shortName(t) ?? t.capitalized
        default: return "AI"
        }
    }

    /// 卡片标题：项目名，没有（隐私档低）就用工具名
    var sessionTitle: String { sessionProject ?? sessionToolName }

    var sessionStateName: String {
        switch sessionState {
        case "working": return String(localized: "进行中", bundle: AppLang.bundle)
        case "needsAction": return String(localized: "等你处理", bundle: AppLang.bundle)
        case "failed": return String(localized: "出错停了", bundle: AppLang.bundle)
        case "stalled": return String(localized: "可能卡住", bundle: AppLang.bundle)
        default: return String(localized: "空闲", bundle: AppLang.bundle)
        }
    }

    /// 计时有没有意义：在跑、卡住时才走
    var timerRunning: Bool { ["working", "stalled"].contains(sessionState ?? "") && turnStart != nil }
}
#endif
