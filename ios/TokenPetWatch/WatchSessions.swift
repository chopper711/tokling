import SwiftUI

/// 手表 App 和表盘组件共用的会话数据：手机推来的精简会话列表存进 App Group，两边都从这里读
enum WatchSessions {
    static let key = "sessions"
    static let sigKey = "sessionsSig"
    static let widgetKind = "TokenPetSessions"

    static func load() -> SessionsState? {
        guard let data = SharedStore.defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(SessionsState.self, from: data)
    }

    static func save(_ state: SessionsState) {
        guard let data = try? JSONEncoder().encode(state) else { return }
        SharedStore.defaults.set(data, forKey: key)
    }

    static func clear() {
        SharedStore.defaults.removeObject(forKey: key)
        SharedStore.defaults.removeObject(forKey: sigKey)
    }

    /// 列表顺序：需要操作 → 出错 → 卡住 → 进行中 → 空闲，同级按最近动静
    static func sorted(_ s: SessionsState?) -> [AISession] {
        (s?.sessions ?? []).filter { $0.state != "gone" }.sorted { a, b in
            a.rank != b.rank ? a.rank < b.rank : (a.updated ?? .distantPast) > (b.updated ?? .distantPast)
        }
    }

    struct Summary: Equatable {
        var running = 0 // 进行中 + 可能卡住
        var waiting = 0 // 需要操作
        var failed = 0
        var lead: AISession?
        var turnsDone = 0
        var workSec = 0.0

        /// 状态类别：表盘组件只在它变了时刷新
        var category: String { waiting > 0 ? "needs" : failed > 0 ? "failed" : running > 0 ? "working" : "idle" }
        var signature: String { "\(category)|\(running)|\(waiting)|\(lead?.key ?? "")|\(lead?.project ?? "")" }
    }

    static func summary(_ s: SessionsState?) -> Summary {
        let list = sorted(s)
        var m = Summary()
        m.running = list.filter { $0.state == "working" || $0.state == "stalled" }.count
        m.waiting = list.filter { $0.state == "needsAction" }.count
        m.failed = list.filter { $0.state == "failed" && $0.acked != true }.count
        m.lead = list.first { $0.isActive }
        m.turnsDone = s?.today.turnsDone ?? 0
        m.workSec = s?.today.workSec ?? 0
        return m
    }

    /// 表盘 / 列表里的一行文字：手表默认只显示工具名，手机按隐私档已经裁掉了项目名
    static func title(_ s: AISession) -> String { s.project ?? s.toolName }

    /// 计时从哪一刻算：本轮开始，没有就用最近一次动静
    static func since(_ s: AISession) -> Date? { s.turnStart ?? s.updated }

    static func color(_ tool: String) -> Color {
        if tool != "claude", tool != "codex", let hex = AgentToolCache.colorHex(tool) {
            return Color(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
        }
        switch tool {
        case "claude": return Color(red: 1, green: 0.54, blue: 0.24)
        case "codex": return Color(red: 0.18, green: 0.9, blue: 0.79)
        default: return Color(white: 0.72)
        }
    }

    static func satelliteHex(_ tool: String) -> UInt32 {
        if tool != "claude", tool != "codex", let hex = AgentToolCache.colorHex(tool) { return hex }
        switch tool {
        case "claude": return 0xFF8A3D
        case "codex": return 0x2EE6C9
        default: return 0xB0B8C8
        }
    }

    // MARK: 演示数据（启动参数 -demoSessions YES，模拟器截图用）

    static var demoEnabled: Bool { UserDefaults.standard.bool(forKey: "demoSessions") }

    static func demo() -> SessionsState {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: Date().addingTimeInterval(-s)) }
        func mk(_ key: String, _ tool: String, _ project: String?, _ state: String, phase: String? = nil, need: String? = nil,
                action: SessionAction? = nil, since: Double = 0, tokens: Double = 0, last: SessionLast? = nil) -> AISession {
            AISession(key: key, tool: tool, entry: nil, project: project, title: nil, branch: nil,
                      model: tool == "codex" ? "gpt-6.1-terra" : "claude-opus-5-5",
                      state: state, phase: phase, need: need, confidence: "high", source: nil, action: action,
                      turn: state == "idle" ? nil : SessionTurn(startedAt: ago(since), tokens: tokens, costUSD: tokens / 1e6 * 3,
                                                                 toolCalls: Int(tokens / 9000), subagents: phase == "subagent" ? 3 : 0, queued: 0),
                      last: last, contextPercent: nil, updatedAt: ago(since / 10), acked: nil)
        }
        let sessions = [
            mk("claude:a", "claude", "tokling", "needsAction", need: "permission",
               action: SessionAction(kind: "shell", name: "Bash", summary: nil, startedAt: ago(40)), since: 312, tokens: 8.4e4),
            mk("codex:b", "codex", "video-studio", "working", phase: "tool",
               action: SessionAction(kind: "edit", name: "apply_patch", summary: nil, startedAt: ago(5)), since: 754, tokens: 3.1e5),
            mk("claude:c", "claude", "helper", "working", phase: "thinking", since: 42, tokens: 1.2e4),
            mk("claude:d", "claude", "blog", "idle", last: SessionLast(outcome: "done", endedAt: ago(600), durationSec: 1290, tokens: 2.2e5, reason: nil)),
        ]
        return SessionsState(version: 1, now: ago(0), seq: 0, contentLevel: "project", sessions: sessions,
                             today: SessionsToday(turnsDone: 14, turnsAborted: 2, workSec: 3.3 * 3600, longestTurnSec: 1420))
    }
}
