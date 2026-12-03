import Combine
import Foundation

/// 电脑上 AI 会话的实时状态：先拉全量，再挂 SSE 收事件；SSE 断了退到长轮询。没配对时跑演示剧本
@MainActor
final class SessionFeed: ObservableObject {
    @Published private(set) var state: SessionsState?
    /// 小助手是否支持会话（旧版小助手没有这个接口）
    @Published private(set) var supported = false
    /// 最近十条事件，"现场"列表用
    @Published private(set) var recent: [SessionEvent] = []

    /// 新事件（重建出来的、补发太旧的都不会走到这里）
    var onEvent: ((SessionEvent) -> Void)?

    private weak var client: HelperClient?
    private var task: Task<Void, Never>?
    private var routeSub: AnyCancellable?
    private(set) var clockSkew: TimeInterval = 0 // 手机时间 - 电脑时间
    /// 语言改了会换成带新 Accept-Language 的会话
    private let langSession = AppLang.Session { c in
        c.timeoutIntervalForRequest = 40
        c.timeoutIntervalForResource = 24 * 3600
    }
    private var session: URLSession { langSession.current }

    var sessions: [AISession] {
        (state?.sessions ?? []).filter { $0.state != "gone" }.sorted { a, b in
            a.rank != b.rank ? a.rank < b.rank : (a.updated ?? .distantPast) > (b.updated ?? .distantPast)
        }
    }

    /// 眼睛跟着的那个会话
    var lead: AISession? { sessions.first { $0.isActive } }

    /// 跑演示剧本：没配对，或者启动参数带 -demoSessions（已配对的设备截图用）
    var isDemo: Bool {
        (client?.isDemo ?? true) || ProcessInfo.processInfo.arguments.contains("-demoSessions")
    }

    /// 电脑时间换成手机时间
    func local(_ d: Date?) -> Date? { d.map { $0.addingTimeInterval(clockSkew) } }

    func start(client: HelperClient) {
        if self.client !== client {
            // 局域网和中转之间切换：旧的事件流还挂在原来的地址上，按新地址重连
            routeSub = client.$viaRelay.dropFirst().removeDuplicates().sink { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, let c = self.client else { return }
                    self.start(client: c)
                }
            }
        }
        self.client = client
        task?.cancel()
        task = Task { [weak self] in await self?.run() }
    }

    /// 界面重建（换语言）时旧的这份停掉，免得还在后台连着事件流
    func stop() {
        task?.cancel()
        task = nil
    }

    func restart() {
        guard let c = client else { return }
        state = nil
        recent = []
        start(client: c)
    }

    func ack(_ key: String) {
        guard var s = state, let i = s.sessions.firstIndex(where: { $0.key == key }) else { return }
        s.sessions[i].acked = true
        state = s
        guard !isDemo, var req = sessionRequest(key, suffix: "/ack") else { return }
        req.httpMethod = "POST"
        Task { _ = try? await session.data(for: req) }
    }

    /// 一个会话本轮的时间线和最后一条回复。旧版小助手没有这个接口（404）或者连不上时返回 nil
    func detail(_ key: String) async -> SessionDetailData? {
        if isDemo { return demoDetail(key) }
        guard let req = sessionRequest(key) else { return nil }
        guard let (data, resp) = try? await session.data(for: req),
              (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(SessionDetailData.self, from: data)
    }

    /// v1/sessions/<key>：key 里有冒号，要编码成 %3A；appendingPathComponent 不编码冒号，所以自己拼
    private func sessionRequest(_ key: String, suffix: String = "") -> URLRequest? {
        guard var req = client?.authorizedRequest("v1/sessions"), let base = req.url?.absoluteString else { return nil }
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: ":/?#")
        guard let enc = key.addingPercentEncoding(withAllowedCharacters: allowed),
              let url = URL(string: base + "/" + enc + suffix) else { return nil }
        req.url = url
        return req
    }

    // MARK: 主循环

    private func run() async {
        while !Task.isCancelled {
            guard let client else { return }
            // 轻量模式：没有电脑，就没有会话可看，也不放演示剧本
            if client.lightMode, !ProcessInfo.processInfo.arguments.contains("-demoSessions") {
                supported = false
                state = nil
                try? await Task.sleep(nanoseconds: 2_000_000_000)
                continue
            }
            if isDemo {
                supported = true
                await runDemo()
                continue
            }
            guard await fetchAll() else {
                try? await Task.sleep(nanoseconds: 5_000_000_000)
                continue
            }
            var sseFailures = 0
            while !Task.isCancelled, !isDemo {
                let ok = await stream()
                if Task.isCancelled { return }
                if ok == .resync { if await !fetchAll() { break }; continue }
                sseFailures += ok == .failed ? 1 : 0
                if sseFailures >= 3 {
                    // SSE 老断（路由器掐长连接）：退到长轮询
                    if await !poll() { break }
                } else {
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                }
            }
            try? await Task.sleep(nanoseconds: 3_000_000_000)
        }
    }

    private func fetchAll() async -> Bool {
        guard let req = client?.authorizedRequest("v1/sessions") else { return false }
        guard let (data, resp) = try? await session.data(for: req) else { return false }
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 404 {
            supported = false
            state = nil
            try? await Task.sleep(nanoseconds: 60_000_000_000) // 旧版小助手，过一分钟再看是不是升级了
            return false
        }
        guard code == 200, let s = try? JSONDecoder().decode(SessionsState.self, from: data) else { return false }
        supported = true
        if let now = parseISODate(s.now) { clockSkew = Date().timeIntervalSince(now) }
        state = s // 重建出来的状态不提醒
        return true
    }

    private enum StreamEnd { case closed, failed, resync }

    private func stream() async -> StreamEnd {
        guard let seq = state?.seq,
              var req = client?.authorizedRequest("v1/events", query: [URLQueryItem(name: "since", value: "\(seq)")]) else { return .failed }
        req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        req.timeoutInterval = 60 // 15 秒一个心跳，60 秒没字节就算断了
        do {
            let (bytes, resp) = try await session.bytes(for: req)
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else { return .failed }
            var buf = ""
            for try await line in bytes.lines {
                if Task.isCancelled { return .closed }
                if line.hasPrefix("data:") {
                    buf += line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                    // bytes.lines 会吞掉空行，所以每个 data 行单独当一条消息处理
                    if handle(buf) == .resync { return .resync }
                    buf = ""
                }
            }
            return .closed
        } catch {
            return .failed
        }
    }

    private func poll() async -> Bool {
        guard let seq = state?.seq,
              var req = client?.authorizedRequest("v1/events/poll", query: [URLQueryItem(name: "since", value: "\(seq)"), URLQueryItem(name: "wait", value: "25")]) else { return false }
        req.timeoutInterval = 40
        guard let (data, resp) = try? await session.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return false }
        let obj = try? JSONSerialization.jsonObject(with: data)
        let list: [Any] = (obj as? [Any]) ?? ((obj as? [String: Any])?["events"] as? [Any]) ?? []
        if (obj as? [String: Any])?["type"] as? String == "resync" { return await fetchAll() }
        for e in list {
            guard let d = try? JSONSerialization.data(withJSONObject: e), let s = String(data: d, encoding: .utf8) else { continue }
            if handle(s) == .resync { return await fetchAll() }
        }
        return true
    }

    private enum Handled { case ok, resync, ignored }

    private func handle(_ json: String) -> Handled {
        guard let data = json.data(using: .utf8) else { return .ignored }
        if let ev = try? JSONDecoder().decode(SessionEvent.self, from: data) {
            apply(ev)
            return .ok
        }
        if let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], obj["type"] as? String == "resync" {
            return .resync
        }
        return .ignored
    }

    private func apply(_ ev: SessionEvent) {
        guard var s = state else { return }
        if ev.seq <= s.seq, ev.seq != 0 { return }
        s.seq = max(s.seq, ev.seq)
        var sess = ev.session
        if let old = s.sessions.first(where: { $0.key == ev.key }), old.state == sess.state, old.need == sess.need {
            sess.acked = sess.acked ?? old.acked // 同一个状态里"知道了"要保持住
        }
        if let i = s.sessions.firstIndex(where: { $0.key == ev.key }) {
            if ev.type == "ended" || sess.state == "gone" { s.sessions.remove(at: i) } else { s.sessions[i] = sess }
        } else if sess.state != "gone" {
            s.sessions.append(sess)
        }
        // 今日统计在本地跟着累加，下次全量时以电脑为准
        if ev.replayed != true {
            if ev.type == "done" { s.today.turnsDone += 1 }
            if ev.type == "aborted" { s.today.turnsAborted += 1 }
            if ["done", "aborted", "failed"].contains(ev.type), let d = sess.last?.durationSec {
                s.today.workSec += d
                s.today.longestTurnSec = max(s.today.longestTurnSec, d)
            }
        }
        state = s
        if ev.type != "progress" {
            recent.insert(ev, at: 0)
            if recent.count > 10 { recent.removeLast() }
        }
        // 太旧的事件（电脑休眠后补读的）只记录不提醒
        let age = Date().timeIntervalSince(local(parseISODate(ev.at)) ?? Date())
        if ev.replayed != true && age < 600 { onEvent?(ev) }
    }

    // MARK: 演示剧本：把所有状态演一遍（设计文档第 11 节）

    /// 剧本走一遍约 150 秒：开工 → 思考 → 跑命令 → 等批准 → 继续 → 完成 → 刚忙完 → 第二个会话并发 → 子任务
    /// → 问你问题 → 继续 → 被中断 → 可能卡住 → 恢复 → 出错 → 待机 → 打瞌睡 → 惊醒 → 短任务完成
    /// 打瞌睡要离上次碰屏幕 2 分钟以上才显出来（碰一下会醒 2 分钟），所以放在剧本后段
    private func runDemo() async {
        let iso = ISO8601DateFormatter()
        var seq = 0
        let t0 = Date()
        func ago(_ s: Double) -> String { iso.string(from: Date().addingTimeInterval(-s)) }
        func mk(_ key: String, state st: String, phase: String? = nil, need: String? = nil, guess: Bool = false,
                action: (String, String)? = nil, since: Double = 0, tokens: Double = 0, last: SessionLast? = nil) -> AISession {
            let tool = key.hasPrefix("codex") ? "codex" : "claude"
            return AISession(key: key, tool: tool, entry: "terminal", project: tool == "codex" ? "video-studio" : "tokling",
                             title: tool == "codex" ? String(localized: "修字幕换行", bundle: AppLang.bundle) : String(localized: "补现场页", bundle: AppLang.bundle), branch: tool == "codex" ? "main" : "feat/session-phone",
                             model: tool == "codex" ? "gpt-6.1-terra" : "claude-opus-5-5",
                             state: st, phase: phase, need: need, confidence: guess ? "guess" : "high", source: guess ? "infer" : "log",
                             action: action.map { SessionAction(kind: $0.0, name: $0.1, summary: nil, startedAt: ago(3)) },
                             turn: st == "idle" ? nil : SessionTurn(startedAt: ago(since), tokens: tokens, costUSD: tokens / 1e6 * 3, toolCalls: Int(tokens / 9000),
                                                                   subagents: phase == "subagent" ? 3 : 0, queued: 0),
                             last: last, contextPercent: tool == "codex" ? 22 : 41, updatedAt: ago(0), acked: nil)
        }
        func ended(_ outcome: String, _ dur: Double, _ tokens: Double, reason: String? = nil, ago a: Double = 0) -> SessionLast {
            SessionLast(outcome: outcome, endedAt: ago(a), durationSec: dur, tokens: tokens, reason: reason)
        }
        let a = "claude:demo-a", b = "codex:demo-b"
        var sa = mk(a, state: "idle")
        var sb = mk(b, state: "idle")
        recent = []
        state = SessionsState(version: 1, now: ago(0), seq: 0, contentLevel: "detail", sessions: [sa, sb],
                              today: SessionsToday(turnsDone: 11, turnsAborted: 2, workSec: 2.6 * 3600, longestTurnSec: 1420))
        func emit(_ type: String, _ s: AISession, quiet: Bool = false) {
            seq += 1
            apply(SessionEvent(seq: seq, at: ago(0), key: s.key, type: type, replayed: nil, quiet: quiet ? true : nil, session: s))
        }
        // 遥控的待批准卡片跟着"等批准"那一段出现和消失；每一轮用新的 id（本地点过同意的 id 不会再被加回来）
        var approvalId: String?
        func askApproval() {
            let id = "demo-approval-\(UUID().uuidString.prefix(8))"
            approvalId = id
            ControlFeed.demoTarget?.demoAddApproval(ControlDemo.approval(id: id, sessionKey: a))
        }
        func clearApproval() {
            if let id = approvalId { ControlFeed.demoTarget?.demoRemoveApproval(id) }
            approvalId = nil
        }
        defer { clearApproval() }
        // (秒, 动作)
        let script: [(Double, () -> Void)] = [
            // 开工 → 思考 → 跑命令 → 等批准 → 继续写回复 → 完成 → 刚忙完
            (3, { sa = mk(a, state: "working", phase: "thinking", since: 0, tokens: 2e3); emit("started", sa) }),
            (8, { sa = mk(a, state: "working", phase: "tool", action: ("shell", "Bash"), since: 95, tokens: 4.1e4); emit("progress", sa) }),
            (13, { sa = mk(a, state: "needsAction", need: "permission", action: ("shell", "Bash"), since: 100, tokens: 5.2e4); emit("needsAction", sa); askApproval() }),
            (21, { clearApproval(); sa = mk(a, state: "working", phase: "writing", since: 108, tokens: 8.8e4); emit("resolved", sa) }),
            (26, { sa = mk(a, state: "idle", last: ended("done", 754, 3.1e5)); emit("done", sa) }),
            // 第二个会话并发：两颗卫星，状态条可以左右滑
            (36, { sb = mk(b, state: "working", phase: "tool", action: ("edit", "apply_patch"), since: 0, tokens: 1e4); emit("started", sb) }),
            (40, { sa = mk(a, state: "working", phase: "thinking", since: 0, tokens: 3e3); emit("started", sa) }),
            (46, { sa = mk(a, state: "working", phase: "subagent", since: 6, tokens: 6e4); emit("progress", sa) }),
            // 等你选择 → 继续 → 被中断
            (51, { sb = mk(b, state: "needsAction", need: "choice", since: 15, tokens: 3e4); emit("needsAction", sb) }),
            (58, { sb = mk(b, state: "working", phase: "thinking", since: 22, tokens: 4.2e4); emit("resolved", sb) }),
            (63, { sb = mk(b, state: "idle", last: ended("aborted", 190, 7e4, reason: "interrupted")); emit("aborted", sb) }),
            // 可能卡住 → 恢复 → 出错
            (68, { sa = mk(a, state: "stalled", since: 600, tokens: 1.2e5); emit("stalled", sa) }),
            (76, { sa = mk(a, state: "working", phase: "tool", action: ("read", "Read"), since: 608, tokens: 1.3e5); emit("resumed", sa) }),
            (82, { sa = mk(a, state: "failed", since: 614, tokens: 1.4e5, last: ended("failed", 614, 1.4e5, reason: String(localized: "额度用完", bundle: AppLang.bundle))); emit("failed", sa) }),
            // 待机：没有活跃会话，状态条显示今日战绩
            (92, { sa = mk(a, state: "idle", last: ended("failed", 614, 1.4e5, reason: String(localized: "额度用完", bundle: AppLang.bundle))); emit("progress", sa) }),
            // 打瞌睡：假装最后一次活动在 45 分钟前
            (104, {
                sa = mk(a, state: "idle", last: ended("done", 754, 3.1e5, ago: 2700))
                sb = mk(b, state: "idle", last: ended("aborted", 190, 7e4, reason: "interrupted", ago: 2900))
                emit("progress", sb); emit("progress", sa)
            }),
            // 惊醒 → 一个短任务完成（不震，只动一下）
            (140, { sa = mk(a, state: "working", phase: "thinking", since: 0, tokens: 2e3); emit("started", sa) }),
            (146, { sa = mk(a, state: "idle", last: ended("done", 6, 9e3)); emit("done", sa, quiet: true) }),
            (155, {}),
        ]
        for (at, step) in script {
            let wait = at - Date().timeIntervalSince(t0)
            if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1e9)) }
            guard !Task.isCancelled, isDemo, client?.lightMode != true || ProcessInfo.processInfo.arguments.contains("-demoSessions") else { return }
            step()
        }
    }

    /// 演示用的时间线：按会话本轮已经跑了多久，露出前面几条
    private func demoDetail(_ key: String) -> SessionDetailData? {
        guard let s = state?.sessions.first(where: { $0.key == key }) else { return nil }
        let iso = ISO8601DateFormatter()
        let codex = s.tool == "codex"
        let steps: [(Double, String, String, String, Double)] = codex ? [
            (0, "read", "read_file", String(localized: "读 studio/neon/core.js", bundle: AppLang.bundle), 0.3),
            (3, "search", "rg", String(localized: "搜索 “wrapText”", bundle: AppLang.bundle), 0.6),
            (6, "edit", "apply_patch", String(localized: "改 studio/neon/core.js", bundle: AppLang.bundle), 0.4),
            (11, "shell", "shell", "node studio/neon/record.mjs --still 3", 14),
            (40, "edit", "apply_patch", String(localized: "改 studio/neon/engine.js", bundle: AppLang.bundle), 0.3),
        ] : [
            (0, "read", "Read", String(localized: "读 SessionFeed.swift", bundle: AppLang.bundle), 0.4),
            (3, "search", "Grep", String(localized: "搜索 “runDemo”", bundle: AppLang.bundle), 0.8),
            (6, "shell", "Bash", "xcodegen generate", 2.1),
            (10, "edit", "Edit", String(localized: "改 SessionViews.swift", bundle: AppLang.bundle), 0.3),
            (14, "shell", "Bash", "xcodebuild build", 48),
            (90, "agent", "Task", String(localized: "子任务：检查横屏截图", bundle: AppLang.bundle), 95),
            (200, "web", "WebFetch", String(localized: "查 SwiftUI 手势文档", bundle: AppLang.bundle), 3.2),
            (240, "edit", "Edit", String(localized: "改 DashboardView.swift", bundle: AppLang.bundle), 0.2),
            (300, "shell", "Bash", "xcrun simctl io booted screenshot", 1.4),
        ]
        let start = local(s.turnStart) ?? Date().addingTimeInterval(-(s.last?.durationSec ?? 600))
        let elapsed = s.state == "idle" ? .infinity : Date().timeIntervalSince(start)
        var shown = steps.filter { $0.0 <= elapsed }
        if shown.count < 3 { shown = Array(steps.prefix(3)) }
        var items = shown.map { st in
            SessionTimelineItem(at: iso.string(from: start.addingTimeInterval(st.0)), kind: st.1, name: st.2, summary: st.3,
                                durationSec: st.4, status: "ok")
        }
        if !items.isEmpty {
            let i = items.count - 1
            switch s.state {
            case "working", "stalled": items[i].status = "running"; items[i].durationSec = nil
            case "needsAction": items[i] = SessionTimelineItem(at: iso.string(from: Date().addingTimeInterval(-8)), kind: "shell", name: "Bash",
                                                                summary: "rm -rf build/ && xcodebuild clean", durationSec: nil, status: "running")
            case "failed": items[i].status = "error"
            default: break
            }
            if !codex && items.count > 4 { items[2].status = "denied" } // 演示一条被拒绝的
        }
        let reply: String? = s.state == "working" ? nil : codex
            ? String(localized: "字幕换行改成按标点断：长句先在逗号处断开，还放不下再按字数切。静帧 3 秒处已经截好，放在 build/still_3.png。", bundle: AppLang.bundle)
            : String(localized: "改好了：现场页放在各服务商页前面，状态条可以左右滑切换会话，两指点屏幕静音 30 分钟。编译通过，横屏截图存在 build/ 里。", bundle: AppLang.bundle)
        return SessionDetailData(session: s, timeline: items, lastReply: reply)
    }
}
