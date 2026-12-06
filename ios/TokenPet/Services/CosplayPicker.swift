import Foundation

/// 正在干活的一家 AI：since 是这家最早开始干活的时间，用来排左右眼
struct CosplayActor: Equatable {
    var tool: String
    var since: Date
}

/// 从电脑上的会话（SessionFeed，只认得 Claude、Codex）和手机发起的遥控对话（ControlFeed.chats，各家都有）
/// 算出谁在干活、左右眼各变哪家
enum CosplayPicker {
    /// 会话取 working / needsAction / stalled（出错不算）；遥控对话取 running。同一家只算一次，取最早的开始时间
    static func actors(sessions: [AISession], chats: [ManagedChat]) -> [CosplayActor] {
        var first: [String: Date] = [:]
        func add(_ tool: String, _ at: Date) { first[tool] = min(first[tool] ?? at, at) }
        for s in sessions where ["working", "needsAction", "stalled"].contains(s.state) {
            add(s.tool, s.turnStart ?? s.updated ?? .distantPast)
        }
        // 遥控对话没有开始时间，用最后更新时间近似
        for c in chats where c.running { add(c.tool, parseISODate(c.updatedAt) ?? .distantPast) }
        return first.map { CosplayActor(tool: $0.key, since: $0.value) }.sorted { ($0.since, $0.tool) < ($1.since, $1.tool) }
    }

    /// 一家：两只眼都是它。两家以上：取最近开始的两家，先开始的放左眼；还是上次那两家就不换边
    static func pick(_ actors: [CosplayActor], previous: CosplayPair) -> CosplayPair {
        let sorted = actors.sorted { ($0.since, $0.tool) < ($1.since, $1.tool) }
        guard let last = sorted.last else { return .none }
        guard sorted.count >= 2 else { return CosplayPair(left: last.tool, right: last.tool) }
        let two = sorted.suffix(2).map(\.tool)
        if let l = previous.left, let r = previous.right, l != r, Set([l, r]) == Set(two) { return previous }
        return CosplayPair(left: two[0], right: two[1])
    }
}

/// 变装的当前状态：都停下后再留 linger 秒才变回，让“完成”的表情演完
@MainActor
final class CosplayHold: ObservableObject {
    @Published private(set) var pair: CosplayPair = .none
    private let linger: TimeInterval
    private var idleSince: Date?

    init(linger: TimeInterval = 4) { self.linger = linger }

    func update(_ actors: [CosplayActor], now: Date) {
        if actors.isEmpty {
            guard !pair.isEmpty else { return }
            let since = idleSince ?? now
            idleSince = since
            if now.timeIntervalSince(since) >= linger { pair = .none; idleSince = nil }
            return
        }
        idleSince = nil
        let next = CosplayPicker.pick(actors, previous: pair)
        if next != pair { pair = next }
    }
}
