import Foundation
import UserNotifications

/// 额度提醒：全部是手机本地定时通知，不需要服务器。
/// 每次拿到新数据都把待发的提醒整个重排一遍，时间以最新的重置时间为准。
@MainActor
final class Reminders: NSObject {
    static let shared = Reminders()
    private let center = UNUserNotificationCenter.current()
    private let prefix = "tp."

    // 设置项（默认都开）
    static let resetKey = "remindReset"
    static let leftoverKey = "remindLeftover"
    static let runOutKey = "remindRunOut"
    static let authKey = "remindAuth"
    /// 用到多少时提醒，逗号分隔；空字符串表示关掉
    static let thresholdsKey = "remindThresholds"
    static let thresholdChoices = [50, 80, 90, 95, 100]
    static let defaultThresholds = [80, 95, 100]
    static var thresholds: [Int] {
        let raw = UserDefaults.standard.string(forKey: thresholdsKey) ?? "80,95,100"
        return raw.split(separator: ",").compactMap { Int($0) }.sorted()
    }
    private func on(_ key: String) -> Bool { UserDefaults.standard.object(forKey: key) as? Bool ?? true }

    func start() {
        center.delegate = self
    }

    /// 第一次连上电脑、有了真数据时再问权限，用户知道为什么要提醒
    func requestIfNeeded() async -> Bool {
        let st = await center.notificationSettings()
        switch st.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .notDetermined:
            return (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        default: return false
        }
    }

    /// 系统里把 Tokling 的通知关掉了
    func isDenied() async -> Bool {
        await center.notificationSettings().authorizationStatus == .denied
    }

    func reschedule(for s: Snapshot) async {
        let st = await center.notificationSettings()
        guard st.authorizationStatus == .authorized || st.authorizationStatus == .provisional else { return }
        let pending = await center.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefix) }
        center.removePendingNotificationRequests(withIdentifiers: pending)

        let now = Date()
        notifyThresholds(s, now: now)
        if on(Self.authKey) { notifyAuth(s) }
        for p in s.providers where !p.isBalance {
            for w in p.windows {
                guard let reset = w.resetDate, reset > now else { continue }
                let name = w.fullName(provider: shortProviderName(p))
                let remain = Int(100 - min(100, max(0, w.usedPercent)))
                let key = "\(p.id).\(w.id)"

                // 1. 重置那一刻：用掉一小半以上才值得说
                if on(Self.resetKey), w.usedPercent >= 30 {
                    add("reset.\(key)", at: reset,
                        title: String(localized: "\(name) 额度重置了", bundle: AppLang.bundle),
                        body: String(localized: "上一轮用掉 \(Int(w.usedPercent))%，现在满血，可以接着干活了。", bundle: AppLang.bundle))
                }
                // 2. 快重置还剩一大截：周额度提前约 20 小时，5 小时额度提前约 36 分钟
                if on(Self.leftoverKey), let len = w.windowLength, remain >= 40 {
                    let at = reset.addingTimeInterval(-len * 0.12)
                    if at > now.addingTimeInterval(60) {
                        add("leftover.\(key)", at: at,
                            title: String(localized: "\(name) 还剩 \(remain)% 没用", bundle: AppLang.bundle),
                            body: String(localized: "\(Fmt.resetIn(reset, now: at))，到时候没用完的就清零了。", bundle: AppLang.bundle))
                    }
                }
                // 3. 照现在的速度撑不到重置：提前半小时说；已经来不及就立刻说，每一轮只说一次
                if on(Self.runOutKey), let out = w.pace(now: now)?.runOut {
                    let onceKey = "tp.notified.runout.\(key).\(Self.roundId(w))"
                    if !UserDefaults.standard.bool(forKey: onceKey) {
                        let at = max(now.addingTimeInterval(5), out.addingTimeInterval(-30 * 60))
                        add("runout.\(key)", at: at,
                            title: String(localized: "\(name) 照这个速度约 \(Fmt.clock(out)) 用完", bundle: AppLang.bundle),
                            body: String(localized: "已经用掉 \(Int(w.usedPercent))%，离重置还有 \(Fmt.remaining(reset))。省着点，或者换一家先用。", bundle: AppLang.bundle))
                        if at.timeIntervalSince(now) < 10 { UserDefaults.standard.set(true, forKey: onceKey) }
                    }
                }
            }
        }
    }

    /// 额度用到设定的档位：立刻提醒。同一轮额度里每一档只说一次；一次跨过好几档只说最高的那档
    private func notifyThresholds(_ s: Snapshot, now: Date) {
        let levels = Self.thresholds
        guard !levels.isEmpty else { return }
        let d = UserDefaults.standard
        for p in s.providers where !p.isBalance && p.status != "disabled" {
            for w in p.windows {
                let used = w.usedPercent
                let crossed = levels.filter { Double($0) <= used + 0.001 }
                guard let top = crossed.last else { continue }
                let round = "tp.notified.level.\(p.id).\(w.id).\(Self.roundId(w))"
                let done = d.integer(forKey: round)
                guard top > done else { continue }
                d.set(top, forKey: round)
                let name = w.fullName(provider: shortProviderName(p))
                let reset = w.resetDate.map { Fmt.resetIn($0, now: now) } ?? ""
                if top >= 100 {
                    add("level.\(p.id).\(w.id)", at: nil,
                        title: String(localized: "\(name) 用光了", bundle: AppLang.bundle),
                        body: reset.isEmpty ? String(localized: "先换一家用，或者等它重置。", bundle: AppLang.bundle) : String(localized: "\(reset)，这之前先换一家用。", bundle: AppLang.bundle))
                } else {
                    add("level.\(p.id).\(w.id)", at: nil,
                        title: String(localized: "\(name) 已经用到 \(Int(used.rounded()))%", bundle: AppLang.bundle),
                        body: reset.isEmpty ? String(localized: "还剩 \(100 - Int(used.rounded()))%。", bundle: AppLang.bundle) : String(localized: "还剩 \(100 - Int(used.rounded()))%，\(reset)。", bundle: AppLang.bundle)) // 两个数加起来正好 100
                }
            }
        }
    }

    /// 登录过期、Key 失效：限流和网络问题不算。每家出一次问题提醒一次，恢复正常后再出问题会再提醒
    private func notifyAuth(_ s: Snapshot) {
        let d = UserDefaults.standard
        for p in s.providers where p.status != "disabled" {
            let text = [p.error, p.note].compactMap { $0 }.joined(separator: " ")
            let key = "tp.notified.auth.\(p.id)"
            guard Self.isAuthProblem(text) else {
                if p.status == "ok" && p.note == nil { d.removeObject(forKey: key) } // 恢复了
                continue
            }
            guard !d.bool(forKey: key) else { continue }
            d.set(true, forKey: key)
            let fix = p.isBalance ? String(localized: "在电脑上打开 Tokling 小助手面板，在「服务」里重新粘贴 Key", bundle: AppLang.bundle) : String(localized: "在电脑的小助手面板里，点这个服务旁边的修复按钮重新登录", bundle: AppLang.bundle)
            add("auth.\(p.id)", at: nil,
                title: String(localized: "\(p.name) 读不到额度了", bundle: AppLang.bundle),
                body: String(localized: "登录过期或 Key 失效，额度数字会停在上一次。\(fix)。", bundle: AppLang.bundle))
        }
    }

    /// 这一轮额度的标识：重置时间取整到分钟（有的接口每次返回的小数秒不一样）
    static func roundId(_ w: QuotaWindow) -> String {
        guard let d = w.resetDate else { return w.resetsAt ?? "" }
        return String(Int((d.timeIntervalSince1970 / 60).rounded()))
    }

    static func isAuthProblem(_ text: String) -> Bool {
        guard !text.isEmpty else { return false }
        // 小助手的报错可能是中文也可能是英文（按手机语言出）
        return text.range(of: #"登录已过期|没登录|登录过期|令牌过期|Key 无效|没有权限|\b401\b|\b403\b|(?i)expired|not (signed|logged) in|invalid (api )?key|unauthori[sz]ed|permission denied"#, options: .regularExpression) != nil
    }

    /// date 为 nil：马上发（不进待发队列，免得下一轮 reschedule 清队列时被删掉，而“已提醒”记录已经写了）
    private func add(_ id: String, at date: Date?, title: String, body: String) {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        c.threadIdentifier = "quota"
        let trigger = date.map {
            UNCalendarNotificationTrigger(dateMatching: Calendar.current.dateComponents([.year, .month, .day, .hour, .minute, .second], from: $0), repeats: false)
        }
        let req = UNNotificationRequest(identifier: prefix + id, content: c, trigger: trigger)
        center.add(req)
    }
}

extension Reminders: UNUserNotificationCenterDelegate {
    /// 应用开着（挂机屏）时也弹横幅
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .sound, .list]
    }
}
