#if os(iOS)
import ActivityKit
import Foundation

/// 灵动岛 + 锁屏实时卡片。
/// 只在应用开着时本地更新（不走苹果推送，不需要服务器）。应用切到后台很快就被挂起，
/// 所以 staleDate 只给 3 分钟：过期后卡片提示"打开 Tokling 继续盯着"。应用开着时每分钟续一次。
///
/// 两路数据各管各的字段：`update(_:style:themeId:)` 管额度，`updateSessions(...)` 管 AI 会话，
/// 这里各存一份，推出去前合成一张。
@MainActor
final class PetLiveActivity {
    static let shared = PetLiveActivity()
    static let enabledKey = "liveActivity"
    /// 锁屏和灵动岛的隐私档：tool / project / detail，默认比屏幕低一档（只显示工具）
    static let lockLevelKey = "lock.contentLevel"
    static let staleAfter: TimeInterval = 3 * 60

    var enabled: Bool { UserDefaults.standard.object(forKey: Self.enabledKey) as? Bool ?? true }
    /// 系统设置里有没有允许 Tokling 的实时活动
    static var systemEnabled: Bool { ActivityAuthorizationInfo().areActivitiesEnabled }

    private var current: Activity<PetActivityAttributes>? { Activity<PetActivityAttributes>.activities.first }
    private var lastState: PetActivityAttributes.ContentState?

    // 额度这一路
    private var quota: PetActivityAttributes.ContentState?
    private var style: String?
    private var themeId: String?
    // 会话这一路
    private var session = SessionPart()
    private var heartbeat: Task<Void, Never>?
    private var demoStarted = false

    private struct SessionPart: Equatable {
        var tool: String?
        var project: String?
        var state: String?
        var text: String?
        var start: Date?
        var running = 0
        var waiting = 0
    }

    // MARK: 额度

    func update(_ s: Snapshot, style: String, themeId: String) {
        quota = PetActivityAttributes.ContentState(snapshot: s)
        self.style = style
        self.themeId = themeId
        push(alert: nil, allowStart: true)
    }

    // MARK: AI 会话

    /// 把电脑上 AI 会话的状态合进实时卡片。
    /// - lead：眼睛跟着的主角会话（SessionFeed.lead，已过滤隐藏项目）；nil 表示没有活跃会话
    /// - running / waiting：正在跑的会话数、等你处理的会话数
    /// - event：刚到的一次性事件。完成（超过短任务阈值）、需要操作、出错时带系统提醒，其余不带
    func updateSessions(lead: AISession?, running: Int, waiting: Int, event: SessionEvent?) {
        if Self.demoMode {
            runDemoIfRequested()
            return
        }
        let level = Self.lockLevel
        session = Self.part(lead, running: running, waiting: waiting, level: level)
        let alert = event.flatMap { alertFor($0, level: level) }
        // 有活跃会话才值得为它新开一张卡；没有时只更新已有的卡
        push(alert: alert, allowStart: lead != nil || alert != nil)
    }

    private static func part(_ lead: AISession?, running: Int, waiting: Int, level: String) -> SessionPart {
        var p = SessionPart(running: running, waiting: waiting)
        if let s = lead {
            p.tool = s.tool
            p.project = level == "tool" ? nil : Privacy.project(s.project)
            p.state = s.state
            p.text = text(s, level: level)
            p.start = s.turnStart
        }
        return p
    }

    // MARK: 合成 + 推送

    private func composed() -> PetActivityAttributes.ContentState? {
        guard var st = quota ?? Self.fallbackQuota() else { return nil }
        st.sessionTool = session.tool
        st.sessionProject = session.project
        st.sessionState = session.state
        st.sessionText = session.text
        st.turnStart = session.start
        st.running = session.state == nil && session.running == 0 ? nil : session.running
        st.waiting = session.state == nil && session.waiting == 0 ? nil : session.waiting
        if let m = MiniEyes.mood(sessionState: session.state) { st.mood = m }
        st.cosplay = Entitlements.cosplay ? true : nil // 买了 AI 变装：小眼睛按主角会话那家变
        return st
    }

    private func push(alert: AlertConfiguration?, allowStart: Bool) {
        guard enabled, ActivityAuthorizationInfo().areActivitiesEnabled else { end(); return }
        guard let state = composed() else { return }
        let style = self.style ?? UserDefaults.standard.string(forKey: "petStyle") ?? SharedStore.styleRaw
        let themeId = self.themeId ?? UserDefaults.standard.string(forKey: "theme") ?? SharedStore.themeId
        let content = ActivityContent(state: state, staleDate: Date().addingTimeInterval(Self.staleAfter))
        if let a = current, a.attributes.style == style, a.attributes.themeId == themeId {
            guard state != lastState || alert != nil else { return }
            lastState = state
            Task { await a.update(content, alertConfiguration: alert) }
        } else {
            guard allowStart || current != nil else { return }
            // 换了造型或主题：外观写在 attributes 里，只能重开一张
            end()
            lastState = state
            _ = try? Activity.request(attributes: PetActivityAttributes(style: style, themeId: themeId), content: content, pushType: nil)
        }
        startHeartbeat()
    }

    /// 应用开着时每分钟续一次 staleDate；切到后台被挂起后自然停下，3 分钟后卡片过期
    private func startHeartbeat() {
        guard heartbeat == nil else { return }
        heartbeat = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60 * 1_000_000_000)
                guard let self, let a = self.current, let st = self.lastState else { continue }
                await a.update(ActivityContent(state: st, staleDate: Date().addingTimeInterval(Self.staleAfter)))
            }
        }
    }

    /// 还没拿到过额度（演示模式、刚启动）：用小组件存的那份，再没有就用演示数据
    private static func fallbackQuota() -> PetActivityAttributes.ContentState? {
        PetActivityAttributes.ContentState(snapshot: SharedStore.load() ?? DemoData.snapshot())
    }

    // MARK: 隐私档和文字

    private static let levels = ["tool", "project", "detail"]

    /// 锁屏档不能比屏幕档还详细
    static var lockLevel: String {
        let ud = UserDefaults.standard
        let lock = ud.string(forKey: lockLevelKey) ?? "tool"
        let screen = ud.string(forKey: "session.contentLevel") ?? "project"
        let i = min(levels.firstIndex(of: lock) ?? 0, levels.firstIndex(of: screen) ?? 1)
        return levels[i]
    }

    /// 卡片第二行：细分或当前动作
    static func text(_ s: AISession, level: String) -> String {
        // 低档位去掉命令摘要、文件名，只留动作类别
        var t = s
        if level != "detail" { t.action?.summary = nil }
        switch s.state {
        case "working":
            if level == "tool" && s.phase == "tool" { return String(localized: "用工具", bundle: AppLang.bundle) }
            return clip(SessionText.phase(t))
        case "needsAction":
            let base = SessionText.phase(t)
            if level != "tool", s.need == "permission" || s.need == nil, t.action != nil {
                return clip(String(localized: "\(base)：\(SessionText.action(t.action))", bundle: AppLang.bundle))
            }
            return base
        default:
            return clip(SessionText.phase(t))
        }
    }

    private static func clip(_ s: String, _ n: Int = 40) -> String { s.count > n ? String(s.prefix(n - 1)) + "…" : s }

    /// 提醒：只有完成（超过短任务阈值）、需要操作、出错才带，并且尊重屏蔽设置
    private func alertFor(_ ev: SessionEvent, level: String) -> AlertConfiguration? {
        let s = ev.session
        // isMuted 已包含工具开关、项目静音和临时静音（mutedUntil）
        guard ev.replayed != true, !SessionAlerts.isHidden(s), !SessionAlerts.shared.isMuted(s) else { return nil }
        let ud = UserDefaults.standard
        let urgent = ev.type == "needsAction" || ev.type == "failed"
        if SessionAlerts.shared.isNight && (ud.bool(forKey: SessionAlerts.Key.quietAll) || !urgent) { return nil }
        let name = level == "tool" ? s.toolName : Privacy.project(s.project).map { "\($0) · \(s.toolName)" } ?? s.toolName
        switch ev.type {
        case "done":
            let short = ud.double(forKey: SessionAlerts.Key.shortSec)
            if ev.quiet == true && short > 0 { return nil }
            if short > 0, let d = s.last?.durationSec, d < short { return nil }
            var body = s.last.map { String(localized: "用时 \(SessionText.duration($0.durationSec))", bundle: AppLang.bundle) } ?? String(localized: "这一轮跑完了", bundle: AppLang.bundle)
            if let tk = s.last?.tokens, tk > 0 { body += " · " + Fmt.tokenCount(tk) }
            return AlertConfiguration(title: "\(String(localized: "\(name) 完成了", bundle: AppLang.bundle))", body: "\(body)", sound: .default)
        case "needsAction":
            if s.need == "reply" { return nil } // 低把握的推测只改表情
            var t = s
            if level != "detail" { t.action?.summary = nil }
            let what = level == "tool" ? nil : t.action.map { SessionText.action($0) }
            let title = s.need == "choice" ? String(localized: "\(name) 在问你问题", bundle: AppLang.bundle)
                : s.isGuess ? (what.map { String(localized: "\(name) 可能在等你批准：\($0)", bundle: AppLang.bundle) } ?? String(localized: "\(name) 可能在等你批准", bundle: AppLang.bundle))
                : (what.map { String(localized: "\(name) 等你批准：\($0)", bundle: AppLang.bundle) } ?? String(localized: "\(name) 等你批准", bundle: AppLang.bundle))
            return AlertConfiguration(title: "\(title)", body: "\(String(localized: "回电脑上处理", bundle: AppLang.bundle))", sound: .default)
        case "failed":
            let reason = s.last?.reason ?? ""
            return AlertConfiguration(title: "\(String(localized: "\(name) 停了", bundle: AppLang.bundle))", body: "\(reason.isEmpty ? String(localized: "回电脑上看看", bundle: AppLang.bundle) : reason)", sound: .default)
        default:
            return nil
        }
    }

    // MARK: 演示：启动参数 -demoLiveActivity working|needs|failed|idle

    static var demoMode: Bool { UserDefaults.standard.string(forKey: "demoLiveActivity") != nil }

    /// 不连电脑也能直接看灵动岛和锁屏卡片的样子（截图、拍素材用）
    func runDemoIfRequested() {
        guard let mode = UserDefaults.standard.string(forKey: "demoLiveActivity"), !demoStarted else { return }
        demoStarted = true
        let now = Date()
        let iso = ISO8601DateFormatter()
        var lead: AISession? = AISession(
            key: "claude:demo-live", tool: "claude", entry: "terminal", project: "tokling", title: nil, branch: "main",
            model: "claude-opus-5-5", state: "working", phase: "tool", need: nil, confidence: "high", source: "log",
            action: SessionAction(kind: "shell", name: "Bash", summary: "xcodebuild -scheme Tokling build", startedAt: iso.string(from: now)),
            turn: SessionTurn(startedAt: iso.string(from: now.addingTimeInterval(-192)), tokens: 4.8e4, costUSD: 0.4, toolCalls: 12, subagents: 0, queued: 0),
            last: nil, contextPercent: 34, updatedAt: iso.string(from: now), acked: nil)
        var running = 2, waiting = 0
        switch mode {
        case "needs":
            lead?.state = "needsAction"; lead?.need = "permission"; waiting = 1; running = 1
        case "failed":
            lead?.state = "failed"; lead?.last = SessionLast(outcome: "failed", endedAt: iso.string(from: now), durationSec: 300, tokens: 9e4, reason: String(localized: "额度用完", bundle: AppLang.bundle))
            running = 1
        case "idle":
            lead = nil; running = 0
        default:
            break
        }
        session = Self.part(lead, running: running, waiting: waiting, level: Self.lockLevel)
        quota = Self.fallbackQuota()
        push(alert: nil, allowStart: true)
    }

    /// 实验：几秒后给实时卡片发一条“带提醒”的更新，看手表会不会震。
    /// 手机亮着屏、应用在前台时，苹果没写清楚提醒会不会送到手表，只能真机试。
    /// 返回 nil 表示已排上，返回字符串是失败原因
    func testAlert(_ s: Snapshot, style: String, themeId: String, after secs: Double) -> String? {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return String(localized: "系统里关掉了实时活动：设置 → Tokling → 实时活动", bundle: AppLang.bundle) }
        if current == nil {
            let content = ActivityContent(state: PetActivityAttributes.ContentState(snapshot: s), staleDate: Date().addingTimeInterval(Self.staleAfter))
            do {
                _ = try Activity.request(attributes: PetActivityAttributes(style: style, themeId: themeId), content: content, pushType: nil)
            } catch {
                return String(localized: "实时卡片没开起来，过一会儿再试", bundle: AppLang.bundle)
            }
        }
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(secs * 1_000_000_000))
            guard let a = self.current else { return }
            var state = self.lastState ?? PetActivityAttributes.ContentState(snapshot: s)
            state.todayTokens += 1 // 内容要有变化，系统才当成一次新更新
            let alert = AlertConfiguration(title: "\(String(localized: "video-studio · Claude 完成了", bundle: AppLang.bundle))",
                                           body: "\(String(localized: "用时 3 分 12 秒（测试提醒）", bundle: AppLang.bundle))",
                                           sound: .default)
            await a.update(ActivityContent(state: state, staleDate: Date().addingTimeInterval(Self.staleAfter)), alertConfiguration: alert)
            self.lastState = state
        }
        return nil
    }

    func end() {
        lastState = nil
        heartbeat?.cancel()
        heartbeat = nil
        for a in Activity<PetActivityAttributes>.activities {
            Task { await a.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
#endif
