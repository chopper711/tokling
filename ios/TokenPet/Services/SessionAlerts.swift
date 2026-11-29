import AudioToolbox
import Foundation

/// 会话事件要不要震、要不要响、要不要重复提醒。眼睛表情不归这里管（一定展示），这里只管能屏蔽的打扰
@MainActor
final class SessionAlerts {
    static let shared = SessionAlerts()

    /// 设置项的键，SettingsView 用 @AppStorage 读写同一批键
    enum Key {
        static func vibrate(_ type: String) -> String { "alert.vib.\(type)" }
        static func sound(_ type: String) -> String { "alert.sound.\(type)" }
        static func tool(_ tool: String) -> String { "alert.tool.\(tool)" }
        static let mutedProjects = "alert.mutedProjects" // 逗号分隔
        static let hiddenProjects = "alert.hiddenProjects"
        static let shortSec = "alert.shortSec"
        static let repeatMin = "alert.repeatMin"
        static let repeatCount = "alert.repeatCount" // -1 一直
        static let quietAll = "alert.quietAll" // 夜间全部静音
        static let muteUntil = "alert.muteUntil"
        static let restJustDone = "rest.justDone"
        static let restDoze = "rest.doze"
        static let restSleep = "rest.sleep"
    }

    /// 可屏蔽的提醒类型和默认值（设计文档第 8 节）
    static let kinds: [(type: String, name: String, vibrate: Bool, sound: Bool)] = [
        ("started", String(localized: "开工", bundle: AppLang.bundle), true, false),
        ("done", String(localized: "完成", bundle: AppLang.bundle), true, false),
        ("aborted", String(localized: "被中断", bundle: AppLang.bundle), true, false),
        ("needsAction", String(localized: "需要你操作", bundle: AppLang.bundle), true, true),
        ("stalled", String(localized: "可能卡住", bundle: AppLang.bundle), true, false),
        ("failed", String(localized: "出错停了", bundle: AppLang.bundle), true, false),
    ]

    static func registerDefaults() {
        var d: [String: Any] = [
            Key.shortSec: 20, Key.repeatMin: 2, Key.repeatCount: 3, Key.quietAll: false,
            Key.tool("claude"): true, Key.tool("codex"): true,
            Key.restJustDone: 5.0, Key.restDoze: 30.0, Key.restSleep: 120.0,
        ]
        for k in kinds {
            d[Key.vibrate(k.type)] = k.vibrate
            d[Key.sound(k.type)] = k.sound
        }
        UserDefaults.standard.register(defaults: d)
    }

    var isNight = false
    private var repeats: [String: Task<Void, Never>] = [:]
    private var needsDedup = NeedsActionDedup()

    /// 同一条"等你批准"会从两路来：会话事件（needsAction，不带待批准 id）和遥控的待批准卡片（ControlFeed，带 id）。
    /// 同一条两路只震一次，不同的待批准各震各的。返回 true 表示这次该震
    func claimNeedsAction(_ key: String, approvalId: String? = nil) -> Bool {
        needsDedup.claim(key, approvalId: approvalId, now: Date())
    }
    private let ud = UserDefaults.standard

    static func list(_ key: String) -> Set<String> {
        Set((UserDefaults.standard.string(forKey: key) ?? "").split(separator: ",").map(String.init).filter { !$0.isEmpty })
    }

    static func setList(_ key: String, _ v: Set<String>) {
        UserDefaults.standard.set(v.sorted().joined(separator: ","), forKey: key)
    }

    var mutedUntil: Date? {
        let v = ud.double(forKey: Key.muteUntil)
        return v > Date().timeIntervalSince1970 ? Date(timeIntervalSince1970: v) : nil
    }

    func mute(for seconds: TimeInterval?) {
        ud.set(seconds.map { Date().timeIntervalSince1970 + $0 } ?? 0, forKey: Key.muteUntil)
        if seconds != nil { stopAll() }
    }

    /// 被项目设置"完全隐藏"的会话，列表和眼睛都不管
    static func isHidden(_ s: AISession) -> Bool {
        guard let p = s.project else { return false }
        return list(Key.hiddenProjects).contains(p)
    }

    /// 这个会话的提醒有没有被屏蔽（工具、项目、临时静音）
    func isMuted(_ s: AISession) -> Bool {
        if !ud.bool(forKey: Key.tool(s.tool)) { return true }
        if let p = s.project, Self.list(Key.mutedProjects).union(Self.list(Key.hiddenProjects)).contains(p) { return true }
        return mutedUntil != nil
    }

    func handle(_ ev: SessionEvent) {
        let s = ev.session
        // 状态变了就停掉旧的重复提醒
        if ev.type != "needsAction" && ev.type != "progress" { stop(ev.key) }
        // 这一轮的批准结束了：清掉去重记录，紧接着的下一条批准照常震
        if NeedsActionDedup.clearing.contains(ev.type) { needsDedup.clearEvent(ev.key) }
        guard ev.type != "progress", !isMuted(s) else { return }
        let urgent = ev.type == "needsAction" || ev.type == "failed"
        if isNight && (ud.bool(forKey: Key.quietAll) || !urgent) { return }
        // 短任务只给眼睛小反应
        if ev.type == "done" || ev.type == "aborted" {
            let short = ud.double(forKey: Key.shortSec)
            if ev.quiet == true && short > 0 { return }
            if short > 0, let d = s.last?.durationSec, d < short { return }
        }
        // 只给"等你回复"这种低把握的推测改表情，不震
        if ev.type == "needsAction" && s.need == "reply" { return }
        // 待批准卡片刚为这个会话震过就不再震，重复提醒照常排上
        if ev.type != "needsAction" || claimNeedsAction(ev.key) { play(ev.type, need: s.need) }
        if ev.type == "needsAction" { scheduleRepeat(ev.key, need: s.need) }
    }

    private func play(_ type: String, need: String?) {
        let typeKey = type == "resolved" || type == "resumed" ? "" : type
        guard !typeKey.isEmpty else { return }
        if ud.bool(forKey: Key.vibrate(typeKey)) {
            let h = Haptics.shared
            switch type {
            case "started": h.taskStarted()
            case "done": h.taskDone()
            case "aborted": h.taskAborted()
            case "needsAction": need == "permission" ? h.taskNeedsPermission() : h.taskNeedsChoice()
            case "stalled": h.taskStalled()
            case "failed": h.taskFailed()
            default: break
            }
        }
        if ud.bool(forKey: Key.sound(typeKey)) {
            AudioServicesPlaySystemSound(type == "needsAction" ? 1007 : 1001)
        }
    }

    private func scheduleRepeat(_ key: String, need: String?) {
        stop(key)
        let every = max(1, ud.double(forKey: Key.repeatMin)) * 60
        let count = ud.integer(forKey: Key.repeatCount)
        guard count != 0 else { return }
        repeats[key] = Task { @MainActor [weak self] in
            var n = 0
            while count < 0 || n < count {
                try? await Task.sleep(nanoseconds: UInt64(every * 1e9))
                guard let self, !Task.isCancelled else { return }
                if self.mutedUntil == nil && !(self.isNight && self.ud.bool(forKey: Key.quietAll)) {
                    self.play("needsAction", need: need)
                }
                n += 1
            }
        }
    }

    /// "知道了"或者状态变了：停掉重复提醒
    func stop(_ key: String) {
        repeats[key]?.cancel()
        repeats[key] = nil
    }

    func stopAll() {
        repeats.values.forEach { $0.cancel() }
        repeats.removeAll()
    }
}

/// "等你批准"提醒的去重。纯数据，单元测试测这里。
/// 待批准卡片带 id，会话事件不带：两路各记一笔"还没配上对"的提醒，另一路在窗口内到了就配对、不再震。
/// 同一个 id 的卡片只震一次；会话的批准结束（resolved / done 等）时只清会话事件那一路的记录
struct NeedsActionDedup {
    /// 会话事件从日志里读出来，比钩子来的待批准晚几秒到十几秒；重复提醒最短 1 分钟一次，不会被这个窗口吞掉
    static let window: TimeInterval = 30
    /// 见过的待批准 id 留多久（防同一张卡片重复来）
    static let idTTL: TimeInterval = 3600
    /// 收到这些会话事件就清掉这个会话"会话事件那一路"的记录
    static let clearing: Set<String> = ["resolved", "resumed", "done", "aborted", "failed", "ended", "started"]

    private struct Slot {
        var ids: [String: Date] = [:]
        var approvals: [Date] = [] // 卡片先到、还没配上会话事件的
        var event: Date? // 会话事件先到、还没配上卡片的
        var isEmpty: Bool { ids.isEmpty && approvals.isEmpty && event == nil }
    }

    private var slots: [String: Slot] = [:]

    var count: Int { slots.count }

    mutating func claim(_ key: String, approvalId: String? = nil, now: Date) -> Bool {
        prune(now)
        var slot = slots[key] ?? Slot()
        defer { slots[key] = slot.isEmpty ? nil : slot }
        if let id = approvalId {
            if slot.ids[id] != nil { return false }
            slot.ids[id] = now
            if slot.event != nil { slot.event = nil; return false }
            slot.approvals.append(now)
            return true
        }
        if !slot.approvals.isEmpty { slot.approvals.removeFirst(); return false }
        if slot.event != nil { return false }
        slot.event = now
        return true
    }

    /// 会话的这一轮批准结束了：只清会话事件那一路。还没配上的待批准卡片留着——
    /// 上一轮的 resolved 可能比下一轮的卡片晚到，清掉卡片记录会让下一轮的会话事件再震一次
    mutating func clearEvent(_ key: String) {
        guard var slot = slots[key] else { return }
        slot.event = nil
        slots[key] = slot.isEmpty ? nil : slot
    }

    private mutating func prune(_ now: Date) {
        for (k, var s) in slots {
            s.ids = s.ids.filter { now.timeIntervalSince($0.value) < Self.idTTL }
            s.approvals = s.approvals.filter { now.timeIntervalSince($0) < Self.window }
            if let e = s.event, now.timeIntervalSince(e) >= Self.window { s.event = nil }
            slots[k] = s.isEmpty ? nil : s
        }
    }
}

enum ToolColor {
    static func hex(_ tool: String) -> UInt32 {
        switch tool {
        case "claude": return 0xFF8A3D // 橙
        case "codex": return 0x2EE6C9 // 青
        case "antigravity": return 0x8B7CFF // 蓝紫
        default: return 0xB0B8C8
        }
    }
}
