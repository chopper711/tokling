import Foundation

// 与 helper/src/types.ts 的会话部分一一对应（设计文档 10.3），改字段要两边一起改

struct SessionAction: Codable, Equatable, Hashable {
    var kind: String // read / edit / shell / search / web / agent / other
    var name: String
    var summary: String?
    var startedAt: String
}

struct SessionTurn: Codable, Equatable, Hashable {
    var startedAt: String
    var tokens: Double
    var costUSD: Double
    var toolCalls: Int
    var subagents: Int
    var queued: Int
}

struct SessionLast: Codable, Equatable, Hashable {
    var outcome: String // done / aborted / failed
    var endedAt: String
    var durationSec: Double
    var tokens: Double
    var reason: String?
}

struct AISession: Codable, Equatable, Hashable, Identifiable {
    var key: String
    var tool: String // claude / codex
    var entry: String?
    var project: String?
    var title: String?
    var branch: String?
    var model: String?
    var state: String // working / needsAction / failed / stalled / idle / gone
    var phase: String? // thinking / tool / writing / compacting / retrying / subagent
    var need: String? // permission / choice / reply
    var confidence: String // high / guess
    var source: String? // log / infer
    var action: SessionAction?
    var turn: SessionTurn?
    var last: SessionLast?
    var contextPercent: Double?
    var updatedAt: String
    var acked: Bool?

    var id: String { key }
    var isGuess: Bool { confidence == "guess" }
    var toolName: String { tool == "codex" ? "Codex" : tool == "claude" ? "Claude" : AgentToolCache.shortName(tool) ?? tool.capitalized }
    var turnStart: Date? { turn.flatMap { parseISODate($0.startedAt) } }
    var updated: Date? { parseISODate(updatedAt) }

    /// 排序和眼睛聚合用的优先级：数字越小越紧急
    var rank: Int {
        switch state {
        case "needsAction": return 0
        case "failed": return acked == true ? 5 : 1
        case "stalled": return 2
        case "working": return 3
        case "idle": return 4
        default: return 9
        }
    }

    var isActive: Bool { ["working", "needsAction", "stalled"].contains(state) || (state == "failed" && acked != true) }
}

struct SessionsToday: Codable, Equatable, Hashable {
    var turnsDone: Int
    var turnsAborted: Int
    var workSec: Double
    var longestTurnSec: Double

    static let zero = SessionsToday(turnsDone: 0, turnsAborted: 0, workSec: 0, longestTurnSec: 0)
}

struct SessionsState: Codable, Equatable {
    var version: Int
    var now: String
    var seq: Int
    var contentLevel: String
    var sessions: [AISession]
    var today: SessionsToday
}

struct SessionEvent: Codable, Equatable {
    var seq: Int
    var at: String
    var key: String
    var type: String // started / progress / needsAction / resolved / done / aborted / failed / stalled / resumed / ended
    var replayed: Bool?
    var quiet: Bool?
    var session: AISession
}

/// GET /v1/sessions/:key 的返回：本轮每个工具调用一条（设计文档 5.3 会话详情）
struct SessionTimelineItem: Codable, Equatable, Hashable {
    var at: String
    var kind: String // read / edit / shell / search / web / agent / other
    var name: String
    var summary: String?
    var durationSec: Double?
    var status: String // running / ok / error / denied
}

struct SessionDetailData: Codable, Equatable {
    var session: AISession
    var timeline: [SessionTimelineItem]
    var lastReply: String?
}

// MARK: - 给界面用的文字

enum SessionText {
    static func phase(_ s: AISession) -> String {
        switch s.state {
        case "needsAction":
            switch s.need {
            case "choice": return String(localized: "在问你问题", bundle: AppLang.bundle)
            case "reply": return String(localized: "可能在等你回复", bundle: AppLang.bundle)
            default: return s.isGuess ? String(localized: "可能在等你批准", bundle: AppLang.bundle) : String(localized: "等你批准", bundle: AppLang.bundle)
            }
        case "failed": return s.last?.reason.map { String(localized: "停了：\($0)", bundle: AppLang.bundle) } ?? String(localized: "停了", bundle: AppLang.bundle)
        case "stalled": return String(localized: "很久没动静，可能卡住了", bundle: AppLang.bundle)
        case "idle":
            switch s.last?.outcome {
            case "done": return String(localized: "完成", bundle: AppLang.bundle)
            case "aborted": return String(localized: "被中断", bundle: AppLang.bundle)
            case "failed": return String(localized: "出错停了", bundle: AppLang.bundle)
            default: return String(localized: "空闲", bundle: AppLang.bundle)
            }
        case "gone": return String(localized: "已关闭", bundle: AppLang.bundle)
        default:
            switch s.phase {
            case "thinking": return String(localized: "思考中", bundle: AppLang.bundle)
            case "writing": return String(localized: "写回复", bundle: AppLang.bundle)
            case "compacting": return String(localized: "整理记忆", bundle: AppLang.bundle)
            case "retrying": return String(localized: "接口报错，重试中", bundle: AppLang.bundle)
            case "subagent": return String(localized: "子任务在跑", bundle: AppLang.bundle)
            case "tool": return action(s.action)
            default: return String(localized: "进行中", bundle: AppLang.bundle)
            }
        }
    }

    static func action(_ a: SessionAction?) -> String {
        guard let a else { return String(localized: "用工具", bundle: AppLang.bundle) }
        if let s = a.summary, !s.isEmpty { return s }
        switch a.kind {
        case "shell": return String(localized: "跑命令", bundle: AppLang.bundle)
        case "edit": return String(localized: "改文件", bundle: AppLang.bundle)
        case "read": return String(localized: "读文件", bundle: AppLang.bundle)
        case "search": return String(localized: "搜索", bundle: AppLang.bundle)
        case "web": return String(localized: "查网页", bundle: AppLang.bundle)
        case "agent": return String(localized: "派子任务", bundle: AppLang.bundle)
        default: return a.name.hasPrefix("mcp") || a.name.count > 16 ? String(localized: "用工具", bundle: AppLang.bundle) : a.name
        }
    }

    static func duration(_ sec: Double) -> String {
        let s = Int(max(0, sec))
        if s < 60 { return String(localized: "\(s) 秒", bundle: AppLang.bundle) }
        if s < 3600 { return s % 60 >= 10 && s < 600 ? String(localized: "\(s / 60) 分 \(s % 60) 秒", bundle: AppLang.bundle) : String(localized: "\(s / 60) 分", bundle: AppLang.bundle) }
        return String(localized: "\(s / 3600) 小时 \(s % 3600 / 60) 分", bundle: AppLang.bundle)
    }

    static func clock(_ sec: Double) -> String {
        let s = Int(max(0, sec))
        return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s % 3600 / 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
    }

    static func name(_ s: AISession) -> String { Privacy.project(s.project) ?? s.toolName }

    /// 首页会话条用：“项目 · 会话名称”。会话名称太长就截断；录屏模式不显示（名称常带着在做的事）
    static func titled(_ s: AISession, max n: Int = 14) -> String {
        let base = name(s)
        guard !Privacy.on, let t = s.title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return base }
        return "\(base) · \(t.count > n ? String(t.prefix(n - 1)) + "…" : t)"
    }

    /// 事件流水里的短名
    static func event(_ t: String) -> String {
        switch t {
        case "started": return String(localized: "开工", bundle: AppLang.bundle)
        case "done": return String(localized: "完成", bundle: AppLang.bundle)
        case "aborted": return String(localized: "中断", bundle: AppLang.bundle)
        case "failed": return String(localized: "出错", bundle: AppLang.bundle)
        case "needsAction": return String(localized: "等你", bundle: AppLang.bundle)
        case "resolved": return String(localized: "继续", bundle: AppLang.bundle)
        case "stalled": return String(localized: "卡住?", bundle: AppLang.bundle)
        case "resumed": return String(localized: "event.resumed", defaultValue: "恢复", bundle: AppLang.bundle) // 和按钮“恢复”分开翻译
        case "ended": return String(localized: "event.ended", defaultValue: "关闭", bundle: AppLang.bundle) // 和按钮“关闭”分开翻译
        default: return t
        }
    }

    /// 事件后面跟的一点细节：完成用了多久、等你干什么、为什么停
    static func eventDetail(_ e: SessionEvent) -> String? {
        let s = e.session
        switch e.type {
        case "done", "aborted": return s.last.map { String(localized: "用时 \(duration($0.durationSec))", bundle: AppLang.bundle) }
        case "failed": return s.last?.reason
        case "needsAction": return s.need == "permission" ? String(localized: "批准：\(action(s.action))", bundle: AppLang.bundle) : phase(s)
        case "started", "resolved", "resumed": return s.state == "working" ? phase(s) : nil
        default: return nil
        }
    }

    /// 工具调用类别的图标
    static func kindIcon(_ kind: String) -> String {
        switch kind {
        case "read": return "doc.text"
        case "edit": return "pencil"
        case "shell": return "terminal"
        case "search": return "magnifyingglass"
        case "web": return "globe"
        case "agent": return "person.2"
        default: return "wrench.and.screwdriver"
        }
    }

    static func kindName(_ kind: String) -> String {
        switch kind {
        case "read": return String(localized: "读文件", bundle: AppLang.bundle)
        case "edit": return String(localized: "改文件", bundle: AppLang.bundle)
        case "shell": return String(localized: "跑命令", bundle: AppLang.bundle)
        case "search": return String(localized: "搜索", bundle: AppLang.bundle)
        case "web": return String(localized: "查网页", bundle: AppLang.bundle)
        case "agent": return String(localized: "子任务", bundle: AppLang.bundle)
        default: return String(localized: "工具", bundle: AppLang.bundle)
        }
    }
}
