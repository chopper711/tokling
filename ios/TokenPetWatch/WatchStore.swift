import Foundation
import UserNotifications
import WatchConnectivity
import WatchKit
import WidgetKit

/// 手表上的数据：手机推过来的快照存进 App Group（SharedStore 在 Shared/），表盘小组件也从这里读
@MainActor
final class WatchStore: NSObject, ObservableObject {
    @Published var snapshot: Snapshot
    @Published var themeId: String
    @Published var styleRaw: String
    /// AI 变装：手机算好的左右眼各变哪家
    @Published var cosplay = CosplayPair.none
    @Published var receivedAt: Date?
    @Published var refreshing = false
    @Published var isDemo: Bool
    @Published var message: String?
    /// 电脑上的 AI 会话（手机转来的精简版）；nil = 还没收到过
    @Published var sessions: SessionsState?
    /// 手机配没配对电脑；nil = 手机还没说过（旧版手机）
    @Published var phonePaired: Bool?
    /// 电脑上的小助手太旧，要去手机上看提示
    @Published var helperOld = false

    /// 收到一条要提醒的会话事件（手表在前台时）：眼睛演一下
    var onEvent: ((SessionEvent) -> Void)?

    override init() {
        phonePaired = SharedStore.defaults.object(forKey: "phonePaired") as? Bool
        helperOld = SharedStore.defaults.bool(forKey: "helperOld")
        let cached = SharedStore.load()
        snapshot = cached ?? DemoData.snapshot()
        isDemo = cached == nil
        themeId = SharedStore.defaults.string(forKey: "theme") ?? "neon"
        styleRaw = SharedStore.defaults.string(forKey: "style") ?? "visor"
        let at = SharedStore.defaults.double(forKey: "receivedAt")
        receivedAt = at > 0 ? Date(timeIntervalSince1970: at) : nil
        sessions = WatchSessions.demoEnabled ? WatchSessions.demo() : WatchSessions.load()
        super.init()
        if WatchSessions.demoEnabled { storeSessions(sessions!) }
        if WCSession.isSupported() {
            WCSession.default.delegate = self
            WCSession.default.activate()
        }
        askNotifications()
    }

    /// 演示模式（截图用）不弹授权框
    private func askNotifications() {
        guard !WatchSessions.demoEnabled else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    var summary: WatchSessions.Summary { WatchSessions.summary(sessions) }

    fileprivate func apply(_ ctx: [String: Any]) {
        if let p = ctx["paired"] as? Bool, p != phonePaired {
            phonePaired = p
            SharedStore.defaults.set(p, forKey: "phonePaired")
        }
        // 手机转来的工具名单（名字、颜色），存进手表的 App Group
        if let c = CosplayPair(payload: ctx["cosplay"]), c != cosplay { cosplay = c }
        if let tools = ctx["agentTools"] as? Data { SharedStore.defaults.set(tools, forKey: AgentToolCache.key) }
        if let o = ctx["helperOld"] as? Bool, o != helperOld {
            helperOld = o
            SharedStore.defaults.set(o, forKey: "helperOld")
        }
        if let data = ctx["snapshot"] as? Data, let s = try? JSONDecoder().decode(Snapshot.self, from: data) {
            var changed = SharedStore.defaults.data(forKey: "snapshot") != data || isDemo
            // 手机 App 里选的语言：手表和表盘跟着用
            if let l = ctx["lang"] as? String, SharedStore.defaults.string(forKey: AppLang.groupKey) != l {
                SharedStore.defaults.set(l, forKey: AppLang.groupKey)
                AppLang.reloadShared()
                changed = true
            }
            // 手机上的显示偏好（剩余/已用、重置写法）：存进手表的 App Group，表盘小组件也读得到
            for (k, v) in [(DisplayPrefs.showUsedKey, ctx["showUsed"]), (DisplayPrefs.resetClockKey, ctx["resetClock"])] {
                guard let b = v as? Bool, SharedStore.defaults.bool(forKey: k) != b else { continue }
                SharedStore.defaults.set(b, forKey: k)
                changed = true
            }
            SharedStore.save(data, theme: ctx["theme"] as? String, style: ctx["style"] as? String)
            snapshot = s
            isDemo = false
            if let t = ctx["theme"] as? String { themeId = t }
            if let st = ctx["style"] as? String { styleRaw = st }
            receivedAt = Date()
            if changed {
                WidgetCenter.shared.reloadTimelines(ofKind: "TokenPetQuota")
                WidgetCenter.shared.reloadTimelines(ofKind: "TokenPetPet")
            }
        }
        if !WatchSessions.demoEnabled, let data = ctx["sessions"] as? Data, let st = try? JSONDecoder().decode(SessionsState.self, from: data) {
            storeSessions(st)
        }
    }

    /// 存进 App Group；状态类别（空闲 / 进行中 / 需要操作…）和数量变了才让表盘刷新，省系统配额
    private func storeSessions(_ st: SessionsState) {
        sessions = st
        WatchSessions.save(st)
        let sig = WatchSessions.summary(st).signature
        if SharedStore.defaults.string(forKey: WatchSessions.sigKey) != sig {
            SharedStore.defaults.set(sig, forKey: WatchSessions.sigKey)
            WidgetCenter.shared.reloadTimelines(ofKind: WatchSessions.widgetKind)
            WidgetCenter.shared.reloadTimelines(ofKind: "TokenPetPet")
        }
    }

    /// 手机转来一条事件。前台：按类型震 + 眼睛演；后台被唤醒：发一条本地通知
    fileprivate func handleEvent(_ payload: [String: Any], foregroundHint: Bool) {
        guard let data = payload["event"] as? Data, let ev = try? JSONDecoder().decode(SessionEvent.self, from: data) else { return }
        let alert = payload["alert"] as? String ?? "normal"
        // transferUserInfo 可能很晚才到，十分钟前的事就不提醒了
        if let at = payload["at"] as? Double, Date().timeIntervalSince1970 - at > 600 { return }
        // 列表先跟上这条事件
        if var st = sessions, !WatchSessions.demoEnabled {
            if let i = st.sessions.firstIndex(where: { $0.key == ev.key }) {
                if ev.type == "ended" { st.sessions.remove(at: i) } else { st.sessions[i] = ev.session }
            } else if ev.type != "ended" {
                st.sessions.append(ev.session)
            }
            if ev.type == "done" { st.today.turnsDone += 1 }
            storeSessions(st)
        }
        let active = WKApplication.shared().applicationState == .active
        if active || foregroundHint && WKApplication.shared().applicationState != .background {
            Haptics.shared.session(ev.type, need: ev.session.need, alert: alert)
            onEvent?(ev)
        } else {
            notify(ev, alert: alert)
        }
    }

    /// 本地通知：标题像 "Claude 完成 · 用时 12 分"
    private func notify(_ ev: SessionEvent, alert: String) {
        let s = ev.session
        let name = WatchSessions.title(s)
        let c = UNMutableNotificationContent()
        switch ev.type {
        case "done": c.title = String(localized: "\(name) 完成", bundle: AppLang.bundle) + (s.last.map { String(localized: " · 用时 \(SessionText.duration($0.durationSec))", bundle: AppLang.bundle) } ?? "")
        case "failed": c.title = "\(name) \(SessionText.phase(s))"
        case "needsAction": c.title = "\(name) \(SessionText.phase(s))"
        case "stalled": c.title = String(localized: "\(name) 可能卡住了", bundle: AppLang.bundle)
        case "aborted": c.title = String(localized: "\(name) 被中断", bundle: AppLang.bundle)
        case "started": c.title = String(localized: "\(name) 开工了", bundle: AppLang.bundle)
        default: c.title = "\(name) \(SessionText.phase(s))"
        }
        if ev.type == "done", let t = s.last?.tokens, t > 0 { c.body = Fmt.tokenCount(t) }
        if ev.type == "needsAction" { c.body = String(localized: "回电脑上处理", bundle: AppLang.bundle) }
        c.sound = alert == "light" ? nil : .default
        c.threadIdentifier = "session"
        let req = UNNotificationRequest(identifier: "session.\(ev.key).\(ev.type)", content: c, trigger: nil)
        UNUserNotificationCenter.current().add(req)
    }

    /// 让手机去问电脑要最新数据
    func refresh() {
        guard WCSession.default.activationState == .activated, WCSession.default.isReachable else {
            message = String(localized: "手机不在身边或没打开 Tokling", bundle: AppLang.bundle)
            Haptics.shared.warning()
            return
        }
        refreshing = true
        message = nil
        WCSession.default.sendMessage(["cmd": "refresh"], replyHandler: { reply in
            Task { @MainActor in
                self.refreshing = false
                self.apply(reply)
                Haptics.shared.happy()
            }
        }, errorHandler: { err in
            Task { @MainActor in
                self.refreshing = false
                self.message = String(localized: "刷新失败：\(err.localizedDescription)", bundle: AppLang.bundle)
            }
        })
    }
}

extension WatchStore: WCSessionDelegate {
    nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
        let ctx = session.receivedApplicationContext
        if !ctx.isEmpty { Task { @MainActor in self.apply(ctx) } }
    }

    nonisolated func session(_ session: WCSession, didReceiveApplicationContext applicationContext: [String: Any]) {
        Task { @MainActor in self.apply(applicationContext) }
    }

    /// 手表开着 Tokling 时手机直接发过来：立刻震
    nonisolated func session(_ session: WCSession, didReceiveMessage message: [String: Any]) {
        guard message["event"] != nil else { return }
        Task { @MainActor in self.handleEvent(message, foregroundHint: true) }
    }

    /// 手表不在前台时排队送达，被唤醒后自己发通知
    nonisolated func session(_ session: WCSession, didReceiveUserInfo userInfo: [String: Any]) {
        guard userInfo["event"] != nil else { return }
        Task { @MainActor in self.handleEvent(userInfo, foregroundHint: false) }
    }
}
