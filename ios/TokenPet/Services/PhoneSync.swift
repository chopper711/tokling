import Foundation
#if canImport(WatchConnectivity)
import WatchConnectivity
#endif

/// 手表上的内容隐私档。手表比屏幕更容易被别人看到，默认只显示工具名（设计文档第 9 节）
enum WatchPrivacy {
    static let key = "watch.contentLevel" // tool / project / detail
    static let levels = ["tool", "project", "detail"]

    /// 电脑给的档和手表设的档取更严的那个
    static func effective(computer: String, watch: String) -> String {
        let c = levels.firstIndex(of: computer) ?? 1
        let w = levels.firstIndex(of: watch) ?? 0
        return levels[min(c, w)]
    }

    /// 按档裁掉不该上手表的字段，顺便去掉手表用不上的
    static func slim(_ s: AISession, level: String) -> AISession {
        var s = s
        s.entry = nil
        s.source = nil
        s.contextPercent = nil
        if level != "detail" {
            s.title = nil
            s.branch = nil
            s.action?.summary = nil
        }
        if level == "tool" { s.project = nil } else { s.project = Privacy.project(s.project) } // 录屏模式下手表也只看到代号
        return s
    }
}

/// 手表提醒开关（设计文档第 8 节"手表提醒"一列）。设置页以后用 @AppStorage 读写同一批键
enum WatchAlertKey {
    static func on(_ type: String) -> String { "alert.watch.\(type)" }
    static let defaults: [String: Bool] = ["started": false, "done": true, "aborted": false, "needsAction": true, "stalled": true, "failed": true]
}

/// 手机 → 手表：每次快照更新就推一份给手表；手表要刷新时让手机去问电脑
final class PhoneSync: NSObject {
    static let shared = PhoneSync()

    /// 手表请求刷新时调用，返回最新快照
    var onRefreshRequest: (() async -> Snapshot?)?

    #if canImport(WatchConnectivity) && os(iOS)
    private var session: WCSession? { WCSession.isSupported() ? WCSession.default : nil }
    private var ready: WCSession? {
        guard let s = session, s.activationState == .activated, s.isPaired, s.isWatchAppInstalled else { return nil }
        return s
    }
    #endif

    /// applicationContext 每次都是整份替换，所以快照和会话各留一份，谁更新都一起发
    /// 变装从一开始就带着：App 重启后第一次推快照也会告诉手表“现在没变装”，手表不会停在上次的装扮
    private var context: [String: Any] = ["cosplay": CosplayPair.none.payload]
    private var lastSessions: Data?
    private let lock = NSLock()

    /// 下一次要发给手表的整份内容（测试用）
    var pendingContext: [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        return context
    }

    func start() {
        #if canImport(WatchConnectivity) && os(iOS)
        guard let s = session else { return }
        s.delegate = self
        s.activate()
        #endif
    }

    func push(_ snap: Snapshot, themeId: String, style: String) {
        guard let data = try? JSONEncoder().encode(snap) else { return }
        send(["snapshot": data, "theme": themeId, "style": style, "lang": AppLang.resolved,
              "showUsed": DisplayPrefs.showUsed, "resetClock": DisplayPrefs.resetClock]) // 显示偏好、语言手表也跟着
    }

    /// AI 变装：手机算好左右眼各变哪家（没买、演示模式都发 .none），手表只管画
    func pushCosplay(_ pair: CosplayPair) {
        send(["cosplay": pair.payload])
    }

    /// 电脑下发的工具名单（名字、颜色）：手表列表和卫星点按它上色。老小助手发空名单，手表用写死的
    static func toolsPayload() -> [String: Any] {
        let data = (try? JSONEncoder().encode(AgentToolCache.load())) ?? Data("[]".utf8)
        return ["agentTools": data]
    }

    func pushTools() {
        let part = Self.toolsPayload()
        lock.lock()
        let same = context["agentTools"] as? Data == part["agentTools"] as? Data
        lock.unlock()
        if !same { send(part) }
    }

    /// 手机配没配对电脑、电脑上的小助手是不是太旧：手表据此提示该去手机上做什么
    func pushLink(paired: Bool, helperOld: Bool) {
        lock.lock()
        let same = context["paired"] as? Bool == paired && context["helperOld"] as? Bool == helperOld
        lock.unlock()
        if !same { send(["paired": paired, "helperOld": helperOld]) }
    }

    /// 会话全貌变了（全量拉取、每条事件之后）就调一次：精简版会话列表 + 今日统计，和快照合并发给手表。
    /// 内容和上次一样就不发。clockSkew 是"手机时间 - 电脑时间"，传了就把时间换成手机时间
    @MainActor
    func pushSessions(_ state: SessionsState, clockSkew: TimeInterval = 0) {
        #if os(iOS)
        let level = WatchPrivacy.effective(computer: state.contentLevel, watch: UserDefaults.standard.string(forKey: WatchPrivacy.key) ?? "tool")
        var st = state
        st.contentLevel = level
        st.sessions = state.sessions
            .filter { $0.state != "gone" && !SessionAlerts.isHidden($0) }
            .sorted { $0.rank != $1.rank ? $0.rank < $1.rank : $0.updatedAt > $1.updatedAt }
            .prefix(12)
            .map { Self.shift(WatchPrivacy.slim($0, level: level), by: clockSkew) }
        st.now = Self.iso(Date())
        // now 每次都变，比较时去掉
        var cmp = st
        cmp.now = ""
        cmp.seq = 0
        guard let data = try? JSONEncoder().encode(st), let key = try? JSONEncoder().encode(cmp) else { return }
        lock.lock()
        let same = key == lastSessions
        lastSessions = key
        lock.unlock()
        if !same { send(["sessions": data]) }
        #endif
    }

    /// 一条会话事件（不含 progress）：按手表提醒设置决定发不发。
    /// 手表开着 Tokling 时 sendMessage 立刻震；不在前台时 transferUserInfo，手表被唤醒后自己发本地通知
    @MainActor
    func pushEvent(_ ev: SessionEvent, clockSkew: TimeInterval = 0) {
        #if canImport(WatchConnectivity) && os(iOS)
        guard ev.replayed != true, let alert = Self.watchAlert(ev), let s = ready else { return }
        let level = WatchPrivacy.effective(computer: "detail", watch: UserDefaults.standard.string(forKey: WatchPrivacy.key) ?? "tool")
        var e = ev
        e.session = Self.shift(WatchPrivacy.slim(ev.session, level: level), by: clockSkew)
        guard let data = try? JSONEncoder().encode(e) else { return }
        let payload: [String: Any] = ["event": data, "alert": alert, "at": Date().timeIntervalSince1970]
        if s.isReachable {
            s.sendMessage(payload, replyHandler: nil) { _ in s.transferUserInfo(payload) }
        } else {
            s.transferUserInfo(payload)
        }
        #endif
    }

    #if os(iOS)
    /// 这条事件手表要不要提醒，要的话返回提醒强度：strong / normal / light；不提醒返回 nil
    @MainActor
    static func watchAlert(_ ev: SessionEvent) -> String? {
        let ud = UserDefaults.standard
        let type = ev.type
        guard let def = WatchAlertKey.defaults[type] else { return nil } // progress / resolved / resumed / ended 不提醒
        if !(ud.object(forKey: WatchAlertKey.on(type)) as? Bool ?? def) { return nil }
        let s = ev.session
        if SessionAlerts.isHidden(s) || SessionAlerts.shared.isMuted(s) { return nil }
        let urgent = type == "needsAction" || type == "failed"
        if SessionAlerts.shared.isNight && (ud.bool(forKey: SessionAlerts.Key.quietAll) || !urgent) { return nil }
        if type == "needsAction" && s.need == "reply" { return nil } // 低把握的推测不打扰
        if type == "done" || type == "aborted" {
            let short = ud.double(forKey: SessionAlerts.Key.shortSec)
            if short > 0 && (ev.quiet == true || (s.last?.durationSec ?? .infinity) < short) { return nil }
        }
        switch type {
        case "needsAction": return "strong"
        case "stalled", "started": return "light"
        default: return "normal"
        }
    }
    #endif

    private static func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    /// 电脑时间换成手机时间（手表和手机同一个钟）
    private static func shift(_ s: AISession, by skew: TimeInterval) -> AISession {
        guard skew != 0 else { return s }
        func f(_ v: String) -> String { parseISODate(v).map { iso($0.addingTimeInterval(skew)) } ?? v }
        var s = s
        s.updatedAt = f(s.updatedAt)
        if let v = s.turn?.startedAt { s.turn?.startedAt = f(v) }
        if let v = s.action?.startedAt { s.action?.startedAt = f(v) }
        if let v = s.last?.endedAt { s.last?.endedAt = f(v) }
        return s
    }

    private func send(_ part: [String: Any]) {
        #if canImport(WatchConnectivity) && os(iOS)
        lock.lock()
        part.forEach { context[$0.key] = $0.value }
        context["at"] = Date().timeIntervalSince1970
        let ctx = context
        lock.unlock()
        guard let s = ready else { return }
        try? s.updateApplicationContext(ctx)
        #endif
    }
}

#if canImport(WatchConnectivity) && os(iOS)
extension PhoneSync: WCSessionDelegate {
    func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        // 激活前攒下的内容补发一次
        lock.lock()
        let ctx = context
        lock.unlock()
        if activationState == .activated, session.isPaired, session.isWatchAppInstalled, !ctx.isEmpty {
            try? session.updateApplicationContext(ctx)
        }
    }

    func sessionDidBecomeInactive(_ session: WCSession) {}
    func sessionDidDeactivate(_ session: WCSession) { session.activate() }

    func session(_ session: WCSession, didReceiveMessage message: [String: Any], replyHandler: @escaping ([String: Any]) -> Void) {
        guard message["cmd"] as? String == "refresh", let handler = onRefreshRequest else {
            replyHandler([:])
            return
        }
        Task {
            let snap = await handler()
            if let snap, let data = try? JSONEncoder().encode(snap) { replyHandler(["snapshot": data]) } else { replyHandler([:]) }
        }
    }
}
#endif
