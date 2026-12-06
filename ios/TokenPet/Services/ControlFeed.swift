import AudioToolbox
import Combine
import Foundation

// MARK: - 合并逻辑（不碰网络，单元测试只测这里）

/// 遥控的内存状态：待批准、对话列表、打开着的对话的消息。事件和全量列表都往这里合并。
///
/// 全量列表在路上时来的事件先照常合并（界面马上看得到），同时攒起来；列表到了先整个换掉，再把攒下的按顺序重放一遍。
/// 事件本身是按顺序来的，重放到最后一条就和电脑上一致，所以列表比事件早或晚都不会丢、不会重。
/// 所有合并都是幂等的：同一条待批准按 id 替换，同一条消息按 n 替换，chatState 直接覆盖。
struct ControlStore: Equatable {
    /// 按 createdAt 排，早的在前
    private(set) var approvals: [Approval] = []
    /// 按 updatedAt 排，新的在前
    private(set) var chats: [ManagedChat] = []
    /// 只有打开着的对话有；按 n 排，乐观插入的占位（n 为负）排在最后
    private(set) var items: [String: [ChatItem]] = [:]
    /// 收到的最大事件序号，续传时当 since；nil 表示还没有，下次连接要全量
    var seq: Int64?

    /// 正在拉的全量列表个数；大于 0 时事件要攒进 pending
    private var snapshots = 0
    private var pending: [ControlEvent] = []
    /// 正在拉全量消息的对话：只认代数最新的那次；fetched 是已经拉到的页，pending 是拉的这段时间里来的消息
    private struct ItemsLoad: Equatable {
        var gen: Int
        var fetched: [ChatItem] = []
        var pending: [ChatItem] = []
    }
    private var loads: [String: ItemsLoad] = [:]
    private var nextGen = 1
    /// 占位消息的 n：-1、-2…
    private var nextPlaceholder = -1
    /// 本地已经批准 / 拒绝掉的待批准 id：迟到的全量和重放都跳过，收到 remove 时清掉。最多留 200 个
    private var decided: [String] = []
    private static let decidedMax = 200
    /// 刚 startChat 成功的对话：保护期内全量列表里没有也不删
    private var fresh: [String: Date] = [:]
    static let freshWindow: TimeInterval = 30

    /// 小助手一页最多回 200 条消息；最多拉 20 页，异常时不至于死循环
    static let pageSize = 200
    static let maxPages = 20

    /// 拉完一页后下一页的 after；nil 表示不用再拉了。pages 是已经拉了几页
    static func nextAfter(pageCount: Int, last: Int, pages: Int) -> Int? {
        pageCount < pageSize || pages >= maxPages ? nil : last
    }

    /// 合并事件后外面要做的事
    enum Effect: Equatable {
        /// 新来的待批准（以前没有这个 id），要不要提醒由外面看 quiet 和开关
        case newApproval(Approval)
        /// 对话列表里没有这个 key：去拉一次对话列表
        case unknownChat(String)
    }

    // MARK: 事件

    /// 合并一条事件。resync / control / unknown 不在这里处理（外面管），原样忽略
    @discardableResult
    mutating func apply(_ e: ControlEvent) -> [Effect] {
        if e.seq > 0 {
            // 续传时重复收到的旧事件不再合并（全量重放走 merge，不经过这里）
            if let s = seq, e.seq <= s { return [] }
            seq = e.seq
        }
        if snapshots > 0 { pending.append(e) }
        return merge(e)
    }

    private mutating func merge(_ e: ControlEvent) -> [Effect] {
        switch e.kind {
        case let .approvalAdd(a):
            guard !decided.contains(a.id) else { return [] }
            let isNew = !approvals.contains { $0.id == a.id }
            upsertApproval(a)
            return isNew ? [.newApproval(a)] : []
        case let .approvalRemove(id):
            approvals.removeAll { $0.id == id }
            decided.removeAll { $0 == id }
            return []
        case let .chat(key, item):
            loads[key]?.pending.append(item)
            upsertItem(key, item)
            guard let i = chats.firstIndex(where: { $0.key == key }) else { return [.unknownChat(key)] }
            if item.at > chats[i].updatedAt {
                chats[i].updatedAt = item.at
                sortChats()
            }
            return []
        case let .chatState(key, running, title, mode, activeModel, activeModelName, modelMismatch, clearModelMismatch):
            guard let i = chats.firstIndex(where: { $0.key == key }) else { return [.unknownChat(key)] }
            chats[i].running = running
            if let title, !title.isEmpty { chats[i].title = title }
            if let mode, !mode.isEmpty { chats[i].mode = mode }
            if let activeModel, !activeModel.isEmpty { chats[i].activeModel = activeModel }
            if let activeModelName, !activeModelName.isEmpty { chats[i].activeModelName = activeModelName }
            if clearModelMismatch {
                chats[i].modelMismatch = nil
            } else if let modelMismatch {
                chats[i].modelMismatch = modelMismatch
            }
            return []
        case .control, .resync, .unknown:
            return []
        }
    }

    // MARK: 全量

    /// 开始拉全量列表：从现在起来的事件要攒着，等列表到了重放
    mutating func beginSnapshot() {
        snapshots += 1
    }

    /// 全量列表到了。nil 表示这一项没拉（保留现在的）。之后重放拉的这段时间来的事件，不产生提醒
    mutating func applySnapshot(approvals a: [Approval]?, chats c: [ManagedChat]?, now: Date = Date()) {
        if let a {
            approvals = []
            for x in a where !decided.contains(x.id) { upsertApproval(x) }
        }
        if let c {
            fresh = fresh.filter { $0.value > now }
            // 刚发起、这份全量里还没有的对话留着
            let kept = chats.filter { ch in fresh[ch.key] != nil && !c.contains { $0.key == ch.key } }
            chats = c + kept
            sortChats()
            // 列表里已经没有的对话，打开着的消息也没用了
            for key in items.keys where !chats.contains(where: { $0.key == key }) { items[key] = nil; loads[key] = nil }
        }
        for e in pending { _ = merge(e) }
        endSnapshot()
    }

    /// 全量列表没拉成
    mutating func cancelSnapshot() {
        endSnapshot()
    }

    private mutating func endSnapshot() {
        snapshots = max(0, snapshots - 1)
        if snapshots == 0 { pending = [] }
    }

    // MARK: 对话消息

    /// 进对话页：从现在起这个对话的消息要记着，拉全量的这段时间来的先攒着。
    /// 返回这次拉取的代数：同一个 key 又开了一次，旧的那次就作废
    mutating func beginItems(_ key: String) -> Int {
        if items[key] == nil { items[key] = [] }
        let gen = nextGen
        nextGen += 1
        loads[key] = ItemsLoad(gen: gen)
        return gen
    }

    /// 拉到一页消息，先存着。返回 false 表示这次拉取已经作废（关掉了或有更新的一次），别再拉了
    mutating func addItemsPage(_ key: String, gen: Int, _ page: [ChatItem]) -> Bool {
        guard items[key] != nil, loads[key]?.gen == gen else { return false }
        loads[key]?.fetched += page
        return true
    }

    /// 全部页拉完：整个换掉，还没回来的占位留着，再重放拉的这段时间来的。作废的那次直接丢
    mutating func finishItems(_ key: String, gen: Int) {
        guard let load = loads[key], load.gen == gen else { return }
        loads[key] = nil
        guard let old = items[key] else { return }
        var byN: [Int: ChatItem] = [:]
        for it in load.fetched where it.n >= 0 { byN[it.n] = it }
        let confirmed = Set(byN.values.compactMap(\.clientMsgId))
        let placeholders = old.filter { $0.n < 0 && !($0.clientMsgId.map(confirmed.contains) ?? false) }
        items[key] = byN.values.sorted { $0.n < $1.n } + placeholders
        for it in load.pending { upsertItem(key, it) }
    }

    /// 只有一页时的简写（测试用）
    mutating func applyItems(_ key: String, gen: Int, _ list: [ChatItem]) {
        if addItemsPage(key, gen: gen, list) { finishItems(key, gen: gen) }
    }

    /// 全量消息没拉成：保留事件攒下的。作废的那次不动新的那次
    mutating func cancelItems(_ key: String, gen: Int) {
        if loads[key]?.gen == gen { loads[key] = nil }
    }

    /// 离开对话页：丢掉消息
    mutating func close(_ key: String) {
        items[key] = nil
        loads[key] = nil
    }

    /// 乐观插入自己发的一条，n 用负数占位；对话没打开就不插
    mutating func insertPlaceholder(_ key: String, text: String, clientMsgId: String, at: String) {
        guard items[key] != nil else { return }
        let it = ChatItem(n: nextPlaceholder, at: at, role: "user", text: text, kind: nil, status: nil, clientMsgId: clientMsgId)
        nextPlaceholder -= 1
        items[key]?.append(it)
    }

    /// 发送失败：去掉占位
    mutating func removePlaceholder(_ key: String, clientMsgId: String) {
        items[key]?.removeAll { $0.n < 0 && $0.clientMsgId == clientMsgId }
    }

    /// 演示模式自己造一个对话（新对话流程），带上已有的消息
    mutating func addLocalChat(_ c: ManagedChat, items list: [ChatItem]) {
        upsertChat(c)
        items[c.key] = list.sorted { $0.n < $1.n }
    }

    /// 演示模式自己加一条消息（n 接着最后一条），返回用的 n
    @discardableResult
    mutating func appendLocal(_ key: String, _ item: ChatItem) -> Int {
        var it = item
        it.n = (items[key]?.map(\.n).max() ?? 0) + 1
        upsertItem(key, it)
        return it.n
    }

    /// 演示模式按 n 覆盖一条（逐字长、输出在涨、状态变了）
    mutating func upsertLocal(_ key: String, _ item: ChatItem) {
        upsertItem(key, item)
    }

    private mutating func upsertItem(_ key: String, _ it: ChatItem) {
        guard var list = items[key] else { return }
        // 自己发的那条回来了：替换掉占位
        if it.role == "user", let id = it.clientMsgId {
            list.removeAll { $0.n < 0 && $0.clientMsgId == id }
        }
        if let i = list.firstIndex(where: { $0.n == it.n }) {
            list[i] = it
        } else {
            // 插在第一个比它大的正数前面；占位都在最后
            let i = list.firstIndex { $0.n < 0 || $0.n > it.n } ?? list.endIndex
            list.insert(it, at: i)
        }
        items[key] = list
    }

    // MARK: 待批准、对话列表

    /// 电脑关了遥控：待批准全部作废，拿掉（对话和消息不动）
    mutating func clearApprovals() {
        approvals = []
    }

    /// 本地批准 / 拒绝掉了：拿掉，并记住别让迟到的全量和重放加回来
    mutating func markDecided(_ id: String) {
        approvals.removeAll { $0.id == id }
        decided.removeAll { $0 == id }
        decided.append(id)
        if decided.count > Self.decidedMax { decided.removeFirst(decided.count - Self.decidedMax) }
    }

    private mutating func upsertApproval(_ a: Approval) {
        if let i = approvals.firstIndex(where: { $0.id == a.id }) {
            approvals[i] = a
        } else {
            let i = approvals.firstIndex { $0.createdAt > a.createdAt } ?? approvals.endIndex
            approvals.insert(a, at: i)
        }
    }

    /// 刚发起成功的对话：插进列表，保护期内全量列表里没有也留着
    mutating func addStarted(_ c: ManagedChat, now: Date = Date()) {
        fresh[c.key] = now.addingTimeInterval(Self.freshWindow)
        upsertChat(c)
    }

    mutating func upsertChat(_ c: ManagedChat) {
        if let i = chats.firstIndex(where: { $0.key == c.key }) { chats[i] = c } else { chats.append(c) }
        sortChats()
    }

    mutating func updateChat(_ key: String, _ change: (inout ManagedChat) -> Void) {
        guard let i = chats.firstIndex(where: { $0.key == key }) else { return }
        change(&chats[i])
    }

    mutating func removeChat(_ key: String) {
        chats.removeAll { $0.key == key }
        fresh[key] = nil
        close(key)
    }

    private mutating func sortChats() {
        // 稳定排序：updatedAt 一样时保持原来的先后
        chats = chats.enumerated().sorted { a, b in
            a.element.updatedAt != b.element.updatedAt ? a.element.updatedAt > b.element.updatedAt : a.offset < b.offset
        }.map(\.element)
    }

    /// 整个换掉（演示数据、授权没了时清空）
    static func fixed(approvals: [Approval], chats: [ManagedChat], items: [String: [ChatItem]]) -> ControlStore {
        var s = ControlStore()
        for a in approvals { s.upsertApproval(a) }
        s.chats = chats
        s.sortChats()
        s.items = items.mapValues { $0.sorted { $0.n < $1.n } }
        return s
    }
}

// MARK: - 打开着的对话

/// 打开着的对话页：同一个 key 开两次（比如从两处进了同一个对话）要关两次才算关。纯数据，单元测试测这里
struct OpenChats: Equatable {
    private var counts: [String: Int] = [:]

    mutating func open(_ key: String) {
        counts[key, default: 0] += 1
    }

    /// 返回 true 表示这次真的关掉了（最后一个页面也走了）
    @discardableResult
    mutating func close(_ key: String) -> Bool {
        guard let n = counts[key] else { return false }
        if n <= 1 {
            counts[key] = nil
            return true
        }
        counts[key] = n - 1
        return false
    }

    func isOpen(_ key: String) -> Bool { counts[key] != nil }

    var keys: Set<String> { Set(counts.keys) }

    /// 全量重拉时要重拉消息的对话：还开着、并且新的对话列表里还有的。按 key 排，顺序稳定
    static func refetchKeys(open: OpenChats, chats: [ManagedChat]) -> [String] {
        let listed = Set(chats.map(\.key))
        return open.keys.filter(listed.contains).sorted()
    }
}

// MARK: - 事件流

/// 遥控事件流和内存状态。只在 ControlClient 是 granted 时连：先连事件流，再拉待批准和对话列表，按 id / key 合并。
/// SSE 失败累计 3 次改长轮询；正常结束等 2 秒重连。退到后台断开，回前台重连并全量重拉。界面只读这里。
@MainActor
final class ControlFeed: ObservableObject {
    @Published private(set) var approvals: [Approval] = []
    @Published private(set) var chats: [ManagedChat] = []
    @Published private(set) var items: [String: [ChatItem]] = [:]
    @Published private(set) var connected = false
    /// 电脑上关掉了遥控：内容留着只读，输入框和批准按钮都禁用
    @Published private(set) var remoteOff = false
    /// 手机上点过的待批准，按对话 key 记着：对话流里收成一行"已同意 / 已拒绝"。只在内存里，每个对话最多留 50 条
    @Published private(set) var decided: [String: [DecidedApproval]] = [:]
    /// 项目清单，按 ChatProjects.cacheKey 分格：切工具时先显示上次的，再在后台刷新，不闪
    @Published private(set) var projectLists: [String: [ControlProject]] = [:]
    /// 模型列表，按工具分
    @Published private(set) var modelLists: [String: ControlModelList] = [:]
    private var modelsFetchedAt: [String: Date] = [:]

    private let client: ControlClient
    private var store = ControlStore() {
        didSet { publish() }
    }
    private var cancellables: Set<AnyCancellable> = []
    private var task: Task<Void, Never>?
    /// 跑着的循环是按哪个授权范围连的；范围变了要重连（full 才拉对话列表）
    private var runningScope: ControlScope?
    private var controlState: ControlClient.State
    private var started = false
    private var paused = false
    /// 演示模式：数据是喂进来的，不连、不震不响，操作只改本地
    private var demoMode = false
    /// 演示：Codex 接原会话时第一次撞写锁、接过来的对话第一次发消息演对账，各只演一次
    private var demoLocked: Set<String> = []
    private var demoReconciled: Set<String> = []
    /// 下次连接不带 since，连上后全量重拉
    private var needsFull = true
    private var chatsRefresh: Task<Void, Never>?
    private var chatsRefreshId = 0
    /// 打开着的对话页；全量重拉只重拉这些，关掉了的不再打开
    private var openChats = OpenChats()
    /// 演示的代数：进出演示都加一，演示里排着的延时回复看到代数变了就作废
    private var demoGen = 0

    /// 会话演示剧本（SessionFeed.runDemo）往这里喂待批准；不在演示模式时喂了也不收
    static weak var demoTarget: ControlFeed?

    private static let streamPath = "/v1/control/events"
    private static let pollPath = "/v1/control/events/poll"

    /// 语言改了会换成带新 Accept-Language 的会话
    private let langSession = AppLang.Session { c in
        c.timeoutIntervalForRequest = 60
        c.timeoutIntervalForResource = 24 * 3600
        c.waitsForConnectivity = false
    }
    private var session: URLSession { langSession.current }

    init(client: ControlClient) {
        self.client = client
        controlState = client.state
        Self.demoTarget = self
        // @Published 在 willSet 时发，读 client.state 还是旧值，所以用传进来的新值
        client.$state
            .removeDuplicates()
            .sink { [weak self] s in
                MainActor.assumeIsolated { self?.stateChanged(s) }
            }
            .store(in: &cancellables)
        // 局域网和中转之间切换：事件流按新地址重连
        client.helperClient.$viaRelay
            .dropFirst()
            .removeDuplicates()
            .sink { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self, self.task != nil else { return }
                    self.stop()
                    self.reconcile()
                }
            }
            .store(in: &cancellables)
    }

    func start() {
        started = true
        reconcile()
    }

    /// 退到后台：断开事件流，内存里的东西留着
    func pause() {
        paused = true
        reconcile()
    }

    /// 回前台：重连并全量重拉
    func resume() {
        paused = false
        reconcile()
    }

    /// 手机时间 - 电脑时间：批准卡片的倒计时用它把电脑给的过期时间换成手机时间
    var clockSkew: TimeInterval { client.clockSkew }

    /// 演示模式的数据：不连电脑，操作只改本地
    func demo(approvals: [Approval], chats: [ManagedChat], items: [String: [ChatItem]]) {
        demoMode = true
        demoGen += 1
        stop()
        store = .fixed(approvals: approvals, chats: chats, items: items)
        connected = true
    }

    /// 演示剧本里"等批准"那一段开始：喂一条待批准
    func demoAddApproval(_ a: Approval) {
        guard demoMode else { return }
        store.apply(ControlEvent(seq: 0, kind: .approvalAdd(a)))
    }

    /// 那一段结束：拿掉（已经点过同意 / 拒绝的话本来就没了）
    func demoRemoveApproval(_ id: String) {
        guard demoMode else { return }
        store.apply(ControlEvent(seq: 0, kind: .approvalRemove(id: id)))
    }

    private func enterDemo() {
        let d = ControlDemo.data()
        demo(approvals: d.approvals, chats: d.chats, items: d.items)
        runDemoScript()
    }

    /// 演示数据清干净，回到按真实状态连接
    private func leaveDemo() {
        demoMode = false
        demoGen += 1
        store = ControlStore()
        decided = [:]
        clearPickerCache()
        connected = false
    }

    private func clearPickerCache() {
        projectLists = [:]
        modelLists = [:]
        modelsFetchedAt = [:]
    }

    /// 演示里 AI "回"一句：半秒后回复逐字长出来，吐完对话停下来。被停掉了就停在吐到的地方
    private func demoReply(_ key: String) {
        let gen = demoGen
        store.updateChat(key) { $0.running = true }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard let self, self.demoAlive(gen, key) else { return }
            guard await self.demoStream(key, ControlDemo.reply, gen: gen) else { return }
            self.store.updateChat(key) { $0.running = false; $0.updatedAt = Self.iso.string(from: Date()) }
        }
    }

    private func demoAlive(_ gen: Int, _ key: String) -> Bool {
        demoMode && demoGen == gen && store.chats.first { $0.key == key }?.running == true
    }

    /// 逐字吐一段回复：每 150 毫秒长一截（和小助手推的频率一样），最后一版去掉 streaming。中途被停了返回 false
    private func demoStream(_ key: String, _ text: String, gen: Int) async -> Bool {
        var it = ChatItem(n: 0, at: Self.iso.string(from: Date()), role: "assistant", text: "", kind: nil, status: nil,
                          clientMsgId: nil, streaming: true)
        it.n = store.appendLocal(key, it)
        let chars = Array(text)
        var i = 0
        while i < chars.count {
            try? await Task.sleep(nanoseconds: 150_000_000)
            guard demoAlive(gen, key) else {
                if demoMode, demoGen == gen { it.streaming = nil; store.upsertLocal(key, it) }
                return false
            }
            i = min(chars.count, i + Int.random(in: 4...9))
            it.text = String(chars[0..<i])
            store.upsertLocal(key, it)
        }
        it.streaming = nil
        store.upsertLocal(key, it)
        return true
    }

    /// 演示剧本：进演示 5 秒后，演示对话接着来一轮——用户说一句、回复逐字出来、改测试文件（带 diff）、
    /// 要跑命令先等批准（卡片插在对话流里，10 秒没点当作同意）、命令输出一行行滚出来、最后逐字给出总结
    private func runDemoScript() {
        let gen = demoGen
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            await self?.playDemo(gen: gen)
        }
    }

    private func playDemo(gen: Int) async {
        let key = ControlDemo.chatKey
        guard demoMode, demoGen == gen, store.chats.contains(where: { $0.key == key }) else { return }
        func now() -> String { Self.iso.string(from: Date()) }
        func pause(_ s: Double) async { try? await Task.sleep(nanoseconds: UInt64(s * 1e9)) }
        store.appendLocal(key, ChatItem(n: 0, at: now(), role: "user", text: ControlDemo.liveAsk, kind: nil, status: nil, clientMsgId: "demo-live"))
        store.updateChat(key) { $0.running = true; $0.updatedAt = now() }
        await pause(1.5)
        guard demoAlive(gen, key), await demoStream(key, ControlDemo.livePlan, gen: gen) else { return demoSettle(key, gen) }

        // 改测试文件
        var edit = ChatItem(n: 0, at: now(), role: "activity", text: "src/components/LoginForm.test.tsx", kind: "edit", status: "running", clientMsgId: nil)
        edit.n = store.appendLocal(key, edit)
        await pause(0.9)
        guard demoAlive(gen, key) else { return demoSettle(key, gen) }
        edit.status = "ok"
        edit.detail = ControlDemo.liveDiff
        edit.detailKind = "diff"
        edit.durationMs = 640
        store.upsertLocal(key, edit)
        await pause(0.7)

        // 跑测试：先等批准
        guard demoAlive(gen, key) else { return demoSettle(key, gen) }
        var cmd = ChatItem(n: 0, at: now(), role: "activity", text: "npm test", kind: "shell", status: "running", clientMsgId: nil)
        cmd.n = store.appendLocal(key, cmd)
        let ask = ControlDemo.approval(id: "demo-chat-\(UUID().uuidString.prefix(8))", sessionKey: key, project: "my-app")
        store.apply(ControlEvent(seq: 0, kind: .approvalAdd(ask)))
        var decision: String?
        for _ in 0..<50 {
            await pause(0.2)
            guard demoMode, demoGen == gen else { return }
            if let d = decided[key]?.first(where: { $0.approval.id == ask.id }) { decision = d.decision; break }
            guard demoAlive(gen, key) else {
                store.markDecided(ask.id)
                return demoSettle(key, gen)
            }
        }
        if decision == nil {
            // 演示里没人点：当作同意，接着演
            store.markDecided(ask.id)
            record(ask, "allow")
            decision = "allow"
        }
        if decision == "deny" {
            cmd.status = "denied"
            store.upsertLocal(key, cmd)
            await pause(0.6)
            guard demoAlive(gen, key), await demoStream(key, String(localized: "好，先不跑测试。要跑的时候跟我说一声。", bundle: AppLang.bundle), gen: gen) else { return demoSettle(key, gen) }
            store.updateChat(key) { $0.running = false; $0.updatedAt = now() }
            return
        }

        // 命令输出一行行滚出来（小助手最多每 300 毫秒推一次）
        let start = Date()
        var out = ""
        for line in ControlDemo.liveOutput {
            await pause(0.35)
            guard demoAlive(gen, key) else { return demoSettle(key, gen) }
            out += (out.isEmpty ? "" : "\n") + line
            cmd.detail = out
            cmd.detailKind = "output"
            store.upsertLocal(key, cmd)
        }
        cmd.status = "ok"
        cmd.exitCode = 0
        cmd.durationMs = Date().timeIntervalSince(start) * 1000
        store.upsertLocal(key, cmd)
        await pause(0.9)
        guard demoAlive(gen, key), await demoStream(key, ControlDemo.liveSummary, gen: gen) else { return demoSettle(key, gen) }
        store.updateChat(key) { $0.running = false; $0.updatedAt = now() }
    }

    /// 剧本被停掉了：还在跑的步骤记成出错，还在吐的回复收尾，这个对话的待批准拿掉
    private func demoSettle(_ key: String, _ gen: Int) {
        guard demoMode, demoGen == gen else { return }
        for var it in store.items[key] ?? [] where it.status == "running" || it.streaming == true {
            if it.status == "running" { it.status = "error" }
            it.streaming = nil
            store.upsertLocal(key, it)
        }
        for a in store.approvals where a.sessionKey == key { store.markDecided(a.id) }
    }

    /// 记一条手机上处理过的待批准
    private func record(_ a: Approval, _ decision: String) {
        var list = decided[a.sessionKey] ?? []
        list.removeAll { $0.approval.id == a.id }
        list.append(DecidedApproval(approval: a, decision: decision))
        if list.count > 50 { list.removeFirst(list.count - 50) }
        decided[a.sessionKey] = list
    }

    // MARK: 对话页

    /// 进对话页：拉全量消息，之后靠事件增量。返回 false 表示没拉到（连不上、没获准、出错），页面显示"没拉到消息"
    @discardableResult
    func open(_ key: String) async -> Bool {
        guard !demoMode else { return true }
        openChats.open(key)
        return await load(key)
    }

    /// 拉一个对话的全量消息（不改打开计数）；已经关掉的不拉
    @discardableResult
    private func load(_ key: String) async -> Bool {
        guard openChats.isOpen(key) else { return false }
        let gen = store.beginItems(key)
        guard runningScope == .full else {
            store.cancelItems(key, gen: gen)
            return false
        }
        // 一页最多 200 条：按上一页的 last 接着拉，直到一页不满（最多 20 页）
        var after: Int?
        var pages = 0
        do {
            while true {
                let r = try await client.items(key, after: after)
                pages += 1
                // 关掉了或者又开了一次：这次作废，别再拉（又开的那次自己会报结果）
                guard store.addItemsPage(key, gen: gen, r.items) else { return openChats.isOpen(key) }
                guard let next = ControlStore.nextAfter(pageCount: r.items.count, last: r.last, pages: pages) else { break }
                after = next
            }
            store.finishItems(key, gen: gen)
            return true
        } catch {
            store.cancelItems(key, gen: gen)
            return false
        }
    }

    /// 离开对话页：最后一个页面也走了才丢掉内存里的消息
    func close(_ key: String) {
        guard !demoMode else { return }
        if openChats.close(key) { store.close(key) }
    }

    // MARK: 操作

    /// nil 成功（包括已被别处处理）；否则是给用户看的错误。成功后立刻从列表里拿掉，不等事件
    func decide(_ a: Approval, _ decision: String) async -> String? {
        if demoMode {
            store.markDecided(a.id)
            record(a, decision)
            return nil
        }
        do {
            _ = try await client.decide(a.id, decision)
            store.markDecided(a.id)
            record(a, decision)
            return nil
        } catch {
            return Self.message(error)
        }
    }

    /// 先乐观插入一条，事件带着同一个 clientMsgId 回来时替换掉；失败时去掉并返回错误文字
    /// choice：这条消息起换模型 / 强度；nil 或跟电脑上一样都不传
    /// mode：这条消息起换权限模式（ask / edits / bypass）；nil 表示不换
    func send(_ key: String, _ text: String, choice: ModelChoice? = nil, mode: String? = nil) async -> String? {
        let id = UUID().uuidString
        let now = Self.iso.string(from: Date())
        let model = choice?.model
        let effort = model == nil ? nil : choice?.effort
        if demoMode {
            // 接原会话的那两个演示对话，第一次发消息演一下对账：Claude 插进电脑上后来聊的，Codex 撞上写锁没发出
            let chat = store.chats.first { $0.key == key }
            let reconcile = chat.map { $0.fromPC && $0.forked != true } == true && demoReconciled.insert(key).inserted
            if reconcile, chat?.tool == "codex" {
                var u = ChatItem(n: 0, at: now, role: "user", text: text, kind: nil, status: "failed", clientMsgId: id)
                u.failReason = "locked"
                store.appendLocal(key, u)
                let name = chat?.clientName ?? AdoptFlow.clientName(nil, tool: "codex")
                store.appendLocal(key, ChatItem(n: 0, at: now, role: "system", text: ControlDemo.lockedNote(clientName: name),
                                                kind: nil, status: nil, clientMsgId: nil))
                store.updateChat(key) { $0.updatedAt = now }
                return nil
            }
            if reconcile {
                for it in ControlDemo.pcLater(now: Date()) { store.appendLocal(key, it) }
            }
            store.appendLocal(key, ChatItem(n: 0, at: now, role: "user", text: text, kind: nil, status: nil, clientMsgId: id))
            store.updateChat(key) { c in
                c.updatedAt = now
                if let model { c.model = model; c.effort = effort; c.modelMismatch = nil }
                if let mode { c.mode = mode }
            }
            demoReply(key)
            return nil
        }
        store.insertPlaceholder(key, text: text, clientMsgId: id, at: now)
        do {
            try await client.send(key, text: text, clientMsgId: id, model: model, effort: effort, mode: mode)
            if model != nil || mode != nil {
                store.updateChat(key) { c in
                    if let model { c.model = model; c.effort = effort; c.modelMismatch = nil }
                    if let mode { c.mode = mode }
                }
            }
            return nil
        } catch {
            store.removePlaceholder(key, clientMsgId: id)
            return Self.message(error)
        }
    }

    /// clientMsgId：「开始」失败后重试沿用同一个，小助手 5 分钟内按它去重，不会建出两个对话；不传就新生成
    func startChat(tool: String, projectId: String, mode: String, text: String, clientMsgId: String? = nil,
                   choice: ModelChoice = .pc) async -> Result<ManagedChat, ControlError> {
        let effort = choice.model == nil ? nil : choice.effort
        if demoMode {
            // 本地造一个对话：第一句话放进去，1.5 秒后回一句演示回复
            let now = Self.iso.string(from: Date())
            let name = ControlClient.demoProjects.first { $0.id == projectId }?.name ?? "my-app"
            let title = String(text.prefix(20))
            let c = ManagedChat(key: "\(tool):demo-\(UUID().uuidString.prefix(8))", tool: tool, project: name,
                                title: title, mode: mode, running: true, updatedAt: now, model: choice.model, effort: effort,
                                origin: "phone",
                                activeModel: tool == "claude" ? "claude-opus-5-5" : nil,
                                activeModelName: tool == "claude" ? "Opus 5.5" : nil)
            store.addLocalChat(c, items: [ChatItem(n: 1, at: now, role: "user", text: text, kind: nil, status: nil, clientMsgId: UUID().uuidString)])
            demoReply(c.key)
            return .success(c)
        }
        do {
            let c = try await client.startChat(tool: tool, projectId: projectId, mode: mode, text: text, clientMsgId: clientMsgId,
                                               model: choice.model, effort: effort)
            store.addStarted(c)
            return .success(c)
        } catch let e as ControlError {
            return .failure(e)
        } catch {
            return .failure(ControlError(code: nil, message: error.localizedDescription, status: 0))
        }
    }

    /// 接着聊电脑上的会话。窗口还开着又没 fork 时回 409 sessionOpen（AdoptFlow.after 决定弹确认）
    func adopt(_ t: AdoptTarget, text: String, clientMsgId: String, mode: String, choice: ModelChoice,
               fork: Bool) async -> Result<ManagedChat, ControlError> {
        let effort = choice.model == nil ? nil : choice.effort
        if demoMode {
            // 已经接着聊着的直接回那个；Codex 第一次撞上写锁（重试就好）；然后本地造一个带电脑上文的对话
            if !fork, let c = store.chats.first(where: { $0.key == t.key }) { return .success(c) }
            let info = ControlDemo.adoptInfo(key: t.key)
            if t.tool == "codex" && !fork && demoLocked.insert(t.key).inserted {
                try? await Task.sleep(nanoseconds: 400_000_000)
                return .failure(ControlError(code: "sessionOpen", message: ControlDemo.lockedError(clientName: info.clientName), status: 409))
            }
            let now = Date()
            let at = Self.iso.string(from: now)
            let key = fork ? "\(t.tool):demo-fork-\(UUID().uuidString.prefix(8))" : t.key
            var items = ControlDemo.pcContext(tool: t.tool, title: t.title, now: now)
            items.append(ChatItem(n: items.count + 1, at: at, role: "system", text: AdoptFlow.divider, kind: nil, status: nil, clientMsgId: nil))
            items.append(ChatItem(n: items.count + 1, at: at, role: "user", text: text, kind: nil, status: nil, clientMsgId: clientMsgId))
            let c = ManagedChat(key: key, tool: t.tool, project: t.project, title: t.title, mode: mode, running: true,
                                updatedAt: at, model: choice.model, effort: effort, origin: "pc", forked: fork ? true : nil,
                                client: info.client, clientName: info.clientName,
                                activeModel: t.tool == "claude" ? "claude-opus-5-5" : nil,
                                activeModelName: t.tool == "claude" ? "Opus 5.5" : nil)
            store.addLocalChat(c, items: items)
            demoReply(c.key)
            return .success(c)
        }
        do {
            let c = try await client.adopt(key: t.key, text: text, clientMsgId: clientMsgId, mode: mode,
                                           model: choice.model, effort: effort, fork: fork)
            store.addStarted(c)
            return .success(c)
        } catch let e as ControlError {
            return .failure(e)
        } catch {
            return .failure(ControlError(code: nil, message: error.localizedDescription, status: 0))
        }
    }

    /// 接管前先问：电脑上是用什么开的这个会话
    func adoptInfo(_ t: AdoptTarget) async -> Result<AdoptInfo, ControlError> {
        do {
            return .success(try await client.adoptInfo(key: t.key))
        } catch let e as ControlError {
            return .failure(e)
        } catch {
            return .failure(ControlError(code: nil, message: error.localizedDescription, status: 0))
        }
    }

    // MARK: 项目和模型

    /// 拉某个工具的项目清单并记下；切工具时界面先读 projectLists 里上次的
    func loadProjects(tool: String) async throws -> [ControlProject] {
        let picker = client.has(ChatCaps.picker)
        let list = try await client.projects(tool: picker ? tool : nil)
        projectLists[ChatProjects.cacheKey(tool: tool, picker: picker)] = list
        return list
    }

    /// 上次拉到的项目清单（已经按工具筛好）；没拉过是 nil
    func cachedProjects(tool: String) -> [ControlProject]? {
        let picker = client.has(ChatCaps.picker)
        return projectLists[ChatProjects.cacheKey(tool: tool, picker: picker)].map { ChatProjects.forTool($0, tool: tool) }
    }

    /// 拉某个工具的模型列表；一分钟内拉过的不再拉（force 除外）。连不上也记成一份带 error 的空列表
    func loadModels(tool: String, force: Bool = false) async {
        guard client.has(ChatCaps.picker) else { return }
        if !force, let at = modelsFetchedAt[tool], Date().timeIntervalSince(at) < 60, modelLists[tool]?.error == nil { return }
        do {
            let list = try await client.models(tool: tool)
            modelLists[tool] = list
            modelsFetchedAt[tool] = Date()
        } catch {
            // 之前拉到过就留着旧的
            if modelLists[tool].map({ $0.models.isEmpty }) ?? true {
                modelLists[tool] = ControlModelList(models: [], default: nil, error: Self.message(error))
            }
        }
    }

    /// 某个项目里电脑上最近的会话
    func history(tool: String, projectId: String) async throws -> [PCHistoryItem] {
        try await client.history(tool: tool, projectId: projectId)
    }

    /// 「停」：nil 成功，否则是给用户看的错误
    func interrupt(_ key: String) async -> String? {
        if demoMode {
            guard store.chats.first(where: { $0.key == key })?.running == true else { return nil }
            store.updateChat(key) { $0.running = false }
            store.appendLocal(key, ChatItem(n: 0, at: Self.iso.string(from: Date()), role: "system", text: String(localized: "已停止", bundle: AppLang.bundle), kind: nil, status: nil, clientMsgId: nil))
            return nil
        }
        do {
            try await client.interrupt(key)
            return nil
        } catch {
            return String(localized: "没停下来：\(Self.message(error))", bundle: AppLang.bundle)
        }
    }

    /// 删除对话：nil 成功（电脑上已经没了也算），否则是给用户看的错误
    func delete(_ key: String) async -> String? {
        if demoMode {
            store.removeChat(key)
            return nil
        }
        do {
            try await client.deleteChat(key)
            store.removeChat(key)
            return nil
        } catch let e as ControlError where e.code == "notFound" {
            store.removeChat(key)   // 电脑上已经没了
            return nil
        } catch {
            return String(localized: "删除没成功：\(Self.message(error))", bundle: AppLang.bundle)
        }
    }

    // MARK: 起停

    /// 演示模式跟着 ControlClient 走：它在演示里报"已获准"时装演示数据；
    /// 配对成功（或取消配对）时它会先退回 unsupported，这里就把演示数据清干净，再按真实状态连
    private func stateChanged(_ s: ControlClient.State) {
        controlState = s
        let off = s == .off
        if remoteOff != off { remoteOff = off }
        var demoNow = false
        if case .granted = s { demoNow = client.isDemo }
        if demoNow {
            if !demoMode { enterDemo() }
            return
        }
        if demoMode { leaveDemo() }
        reconcile()
    }

    /// 遥控状态变成这个之后内存里还留什么：notGranted / unsupported 全清；
    /// off（电脑关了遥控）待批准已经全部作废，只清待批准，对话和消息留着只读；enrolling（升级授权中）、granted 都不动
    nonisolated static func storeAfter(_ s: ControlClient.State, _ store: ControlStore) -> ControlStore {
        switch s {
        case .notGranted, .unsupported: return ControlStore()
        case .off:
            var st = store
            st.clearApprovals()
            return st
        case .enrolling, .granted: return store
        }
    }

    private var grantedScope: ControlScope? {
        if case let .granted(scope) = controlState { return scope }
        return nil
    }

    private func reconcile() {
        guard !demoMode else { return }
        guard let scope = grantedScope else {
            // 断开；授权真没了（或者不支持、配对失效）全清，电脑关了遥控只清待批准，升级授权中都留着
            stop()
            let next = Self.storeAfter(controlState, store)
            if next != store { store = next }
            if controlState == .notGranted || controlState == .unsupported, !projectLists.isEmpty || !modelLists.isEmpty {
                clearPickerCache()
            }
            return
        }
        guard started, !paused else {
            stop()
            return
        }
        if task != nil, runningScope == scope { return }
        stop()
        runningScope = scope
        needsFull = true
        task = Task { [weak self] in await self?.run() }
    }

    private func stop() {
        task?.cancel()
        task = nil
        chatsRefresh?.cancel()
        chatsRefresh = nil
        runningScope = nil
        connected = false
    }

    // MARK: 主循环（照 SessionFeed）

    private enum End { case closed, failed, fatal }

    private func run() async {
        var sseFailures = 0
        while !Task.isCancelled, grantedScope != nil {
            let end = sseFailures >= 3 ? await poll() : await stream()
            if Task.isCancelled { return }
            switch end {
            case .closed:
                // 长轮询一轮正常结束直接接着等；SSE 正常结束等 2 秒重连
                if sseFailures < 3 { try? await Task.sleep(nanoseconds: 2_000_000_000) }
            case .failed:
                setConnected(false)
                if sseFailures < 3 {
                    sseFailures += 1
                    try? await Task.sleep(nanoseconds: 2_000_000_000)
                } else {
                    try? await Task.sleep(nanoseconds: 3_000_000_000)
                }
            case .fatal:
                // 授权、总开关、配对出了问题：ControlClient 已经改了状态，状态一变这个循环会被停掉；没变就慢慢重试
                setConnected(false)
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
        setConnected(false)
    }

    /// 被换掉的旧循环已经被取消了：只有还在用的循环才改 connected
    private func setConnected(_ v: Bool) {
        if !Task.isCancelled, connected != v { connected = v }
    }

    /// 这次连接带不带 since：要全量或者还没收到过事件就不带，连上后全量重拉
    private var since: Int64? { needsFull ? nil : store.seq }

    private func stream() async -> End {
        let since = since
        guard let req = client.eventsRequest(since: since, poll: false) else { return .fatal }
        do {
            let (bytes, resp) = try await session.bytes(for: req)
            guard let http = resp as? HTTPURLResponse else { return .failed }
            guard http.statusCode == 200 else {
                var data = Data()
                for try await b in bytes {
                    data.append(b)
                    if data.count > 16_384 { break }
                }
                return await failure(status: http.statusCode, data: data)
            }
            setConnected(true)
            // 不带 since 时序号从这条连接收到的第一条事件重新算（小助手重启后序号会重来）
            if since == nil { store.seq = nil }
            // 先连流再拉列表：中间来的事件在流里排着，拉完再读，不会漏
            if since == nil, await !fetchAll() { return .failed }
            var badInARow = 0
            for try await line in bytes.lines {
                if Task.isCancelled { return .closed }
                // bytes.lines 会吞掉空行，每个 data 行单独当一条消息
                guard line.hasPrefix("data:") else { continue }
                let payload = Data(line.dropFirst(5).trimmingCharacters(in: .whitespaces).utf8)
                guard let ev = try? client.openEvent(payload, path: Self.streamPath) else {
                    // 偶尔一条解不开就跳过；连着 3 条解不开说明这条连接不对了，断开重新造请求
                    badInARow += 1
                    if badInARow >= 3 { return .failed }
                    continue
                }
                badInARow = 0
                if await handle(ev) == false { return .closed }
            }
            return .closed
        } catch {
            return .failed
        }
    }

    private func poll() async -> End {
        let since = since
        guard let req = client.eventsRequest(since: since, poll: true) else { return .fatal }
        guard let (data, resp) = try? await session.data(for: req), let http = resp as? HTTPURLResponse else { return .failed }
        guard http.statusCode == 200 else { return await failure(status: http.statusCode, data: data) }
        guard let p = try? client.openPoll(data, path: Self.pollPath) else { return .failed }
        setConnected(true)
        switch p {
        case let .resync(seq):
            store.seq = seq
            return await fetchAll() ? .closed : .failed
        case let .events(seq, evs):
            if since == nil {
                // 不带 since 的那次只是拿个起点
                store.seq = seq
                return await fetchAll() ? .closed : .failed
            }
            for e in evs {
                if await handle(e) == false { return .closed }
            }
            if let s = store.seq { store.seq = max(s, seq) } else { store.seq = seq }
            return .closed
        }
    }

    /// 事件流回了错误：先让 ControlClient 按 code 改状态，再决定怎么重连
    private func failure(status: Int, data: Data) async -> End {
        let e = await client.handleFailure(status: status, data: data)
        switch e.code {
        case "expired":
            // 重新对一下时间（refreshStatus 会从 Date 头更新时间差），马上重试
            await client.refreshStatus()
            return .failed
        case "replay":
            return .failed
        case nil:
            return status == 404 ? .fatal : .failed
        default:
            return .fatal
        }
    }

    /// 处理一条事件；返回 false 表示这条连接不要再读了
    private func handle(_ e: ControlEvent) async -> Bool {
        switch e.kind {
        case .resync:
            store.seq = e.seq > 0 ? e.seq : store.seq
            return await fetchAll()
        case .control:
            // ControlClient.openEvent 已经改了状态；授权没了循环会被停掉
            return grantedScope != nil
        default:
            for effect in store.apply(e) {
                switch effect {
                case let .newApproval(a): alert(a)
                case .unknownChat: refreshChats()
                }
            }
            return true
        }
    }

    /// 拉待批准和（full 时）对话列表，打开着的对话也重拉消息
    private func fetchAll() async -> Bool {
        let full = runningScope == .full
        store.beginSnapshot()
        do {
            let a = try await client.approvals()
            let c = full ? try await client.chats() : []
            store.applySnapshot(approvals: a, chats: c)
        } catch {
            store.cancelSnapshot()
            return false
        }
        needsFull = false
        if full {
            // 只重拉还开着的；每拉一个前再确认一次，拉前一个的时候它可能被关掉了
            for key in OpenChats.refetchKeys(open: openChats, chats: store.chats) where openChats.isOpen(key) {
                await load(key)
            }
        }
        return true
    }

    /// 来了列表里没有的对话（别的手机发起的、刚建好的）：拉一次对话列表，同一时间只拉一次
    private func refreshChats() {
        guard runningScope == .full, chatsRefresh == nil else { return }
        chatsRefreshId += 1
        let id = chatsRefreshId
        chatsRefresh = Task { [weak self] in
            guard let self else { return }
            // 只清自己的句柄：被 stop() 换掉后又起了新的一次，不能把新的清掉
            defer { if self.chatsRefreshId == id { self.chatsRefresh = nil } }
            self.store.beginSnapshot()
            if let c = try? await self.client.chats(), !Task.isCancelled {
                self.store.applySnapshot(approvals: nil, chats: c)
            } else {
                self.store.cancelSnapshot()
            }
        }
    }

    // MARK: 提醒

    /// 新的待批准：震一下加系统声音 1007，跟"需要你操作"那组开关走；quiet（人在电脑前）不震不响。
    /// 同一个会话的 needsAction 会话事件也会震（SessionAlerts），两路谁先到谁震，见 SessionAlerts.claimNeedsAction
    private func alert(_ a: Approval) {
        guard !demoMode, a.quiet != true else { return }
        let alerts = SessionAlerts.shared
        let ud = UserDefaults.standard
        if alerts.mutedUntil != nil { return }
        if alerts.isNight && ud.bool(forKey: SessionAlerts.Key.quietAll) { return }
        if let p = a.project,
           SessionAlerts.list(SessionAlerts.Key.mutedProjects).union(SessionAlerts.list(SessionAlerts.Key.hiddenProjects)).contains(p) { return }
        let vibrate = ud.bool(forKey: SessionAlerts.Key.vibrate("needsAction"))
        let sound = ud.bool(forKey: SessionAlerts.Key.sound("needsAction"))
        guard vibrate || sound, alerts.claimNeedsAction(a.sessionKey, approvalId: a.id) else { return }
        if vibrate {
            a.choices?.isEmpty == false ? Haptics.shared.taskNeedsChoice() : Haptics.shared.taskNeedsPermission()
        }
        if sound {
            AudioServicesPlaySystemSound(1007)
        }
    }

    // MARK: 工具

    /// 同一条消息频繁更新（逐字回复、命令输出）时，界面最多每 120 毫秒刷一次；有新消息、少了消息马上刷
    private func publish() {
        if approvals != store.approvals { approvals = store.approvals }
        if chats != store.chats { chats = store.chats }
        guard items != store.items else { return }
        let sameShape = Self.sameShape(items, store.items)
        let wait = Self.itemsInterval - Date().timeIntervalSince(lastItemsPublish)
        if !sameShape || wait <= 0 {
            flushItems()
        } else if itemsFlush == nil {
            itemsFlush = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(wait * 1e9))
                self?.itemsFlush = nil
                self?.flushItems()
            }
        }
    }

    private static let itemsInterval: TimeInterval = 0.12
    private var lastItemsPublish = Date.distantPast
    private var itemsFlush: Task<Void, Never>?

    private func flushItems() {
        itemsFlush?.cancel()
        itemsFlush = nil
        lastItemsPublish = Date()
        if items != store.items { items = store.items }
    }

    /// 两份消息只是内容变了（同样的对话、每个对话同样的 n 序列）
    nonisolated static func sameShape(_ a: [String: [ChatItem]], _ b: [String: [ChatItem]]) -> Bool {
        guard a.count == b.count else { return false }
        for (k, x) in a {
            guard let y = b[k], x.count == y.count else { return false }
            for i in x.indices where x[i].n != y[i].n { return false }
        }
        return true
    }

    private static func message(_ error: Error) -> String {
        (error as? ControlError)?.message ?? error.localizedDescription
    }

    private static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
}

// MARK: - 演示数据

/// 没连电脑时遥控的假数据：一个 Claude Code 对话（修登录按钮），一条"要运行命令"的待批准由会话剧本按时喂进来
enum ControlDemo {
    static let chatKey = "claude:demo-chat"
    static var reply: String { String(localized: "这是演示。连上电脑后，这里是 Claude Code 或 Codex 的真实回复。", bundle: AppLang.bundle) }

    static func data(now: Date = Date()) -> (approvals: [Approval], chats: [ManagedChat], items: [String: [ChatItem]]) {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: now.addingTimeInterval(-s)) }
        func it(_ n: Int, _ a: Double, _ role: String, _ text: String, kind: String? = nil) -> ChatItem {
            ChatItem(n: n, at: ago(a), role: role, text: text, kind: kind, status: role == "activity" ? "ok" : nil,
                     clientMsgId: role == "user" ? "demo-\(n)" : nil)
        }
        func step(_ n: Int, _ a: Double, _ kind: String, _ text: String, _ detailKind: String, _ detail: String,
                  ms: Double, exit: Int? = nil) -> ChatItem {
            var x = it(n, a, "activity", text, kind: kind)
            x.detail = detail
            x.detailKind = detailKind
            x.durationMs = ms
            x.exitCode = exit
            return x
        }
        let items = [
            it(1, 260, "user", String(localized: "登录页的「登录」按钮点了没反应，帮我看看怎么回事，修好再跑一下测试。", bundle: AppLang.bundle)),
            step(2, 250, "read", "src/components/LoginForm.tsx", "text", readFile, ms: 40),
            step(3, 240, "search", "onSubmit", "text", searchResult, ms: 180),
            it(4, 225, "assistant", String(localized: "找到了：「登录」按钮放在 `<form>` 外面，点了不会触发表单的 `onSubmit`。我把它挪进表单里，顺手防一下连点。", bundle: AppLang.bundle)),
            step(5, 215, "edit", "src/components/LoginForm.tsx", "diff", fixDiff, ms: 820),
            step(6, 200, "shell", "npm test -- LoginForm", "output", firstRun, ms: 4200, exit: 0),
            it(7, 180, "assistant", firstSummary),
        ]
        let chat = ManagedChat(key: chatKey, tool: "claude", project: "my-app", title: String(localized: "修登录按钮点了没反应", bundle: AppLang.bundle),
                               mode: "edits", running: false, updatedAt: ago(180), model: nil, effort: nil, origin: "phone",
                               activeModel: "claude-opus-5", activeModelName: "Opus 5",
                               modelMismatch: ModelMismatch(pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5", pickId: "opus"))
        return ([], [chat], [chatKey: items])
    }

    static var readFile: String { demoCode("""
    import { useState } from "react";
    import { login } from "../api/auth";

    export function LoginForm() {
      const [email, setEmail] = useState("");
      const [password, setPassword] = useState("");

      async function onSubmit(e: React.FormEvent) {
        e.preventDefault();
        await login(email, password);
      }

      return (
        <>
          <form onSubmit={onSubmit}>
            <input value={email} onChange={(e) => setEmail(e.target.value)} />
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </form>
          <button type="submit">登录</button>
        </>
      );
    }
    """) }

    /// 演示代码里的界面文字（按钮名、测试名）跟着界面语言换
    private static func demoCode(_ s: String) -> String {
        s.replacingOccurrences(of: "连点两次只发一次请求", with: String(localized: "连点两次只发一次请求", bundle: AppLang.bundle))
            .replacingOccurrences(of: "登录", with: String(localized: "登录", bundle: AppLang.bundle))
    }

    static let searchResult = """
    src/components/LoginForm.tsx:8:  async function onSubmit(e: React.FormEvent) {
    src/components/LoginForm.tsx:15:      <form onSubmit={onSubmit}>
    src/components/SignupForm.tsx:12:      <form onSubmit={handleSignup}>
    """

    static var fixDiff: String { demoCode("""
    --- a/src/components/LoginForm.tsx
    +++ b/src/components/LoginForm.tsx
    @@ -4,22 +4,25 @@ import { login } from "../api/auth";
     export function LoginForm() {
       const [email, setEmail] = useState("");
       const [password, setPassword] = useState("");
    +  const [busy, setBusy] = useState(false);
     
       async function onSubmit(e: React.FormEvent) {
         e.preventDefault();
    -    await login(email, password);
    +    if (busy) return;
    +    setBusy(true);
    +    try { await login(email, password); } finally { setBusy(false); }
       }
     
       return (
    -    <>
    -      <form onSubmit={onSubmit}>
    -        <input value={email} onChange={(e) => setEmail(e.target.value)} />
    -        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
    -      </form>
    -      <button type="submit">登录</button>
    -    </>
    +    <form onSubmit={onSubmit}>
    +      <input value={email} onChange={(e) => setEmail(e.target.value)} />
    +      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
    +      <button type="submit" disabled={busy}>登录</button>
    +    </form>
       );
     }
    """) }

    static let firstRun = """
    > my-app@1.4.0 test
    > vitest run LoginForm

     ✓ src/components/LoginForm.test.tsx (12 tests) 312ms

     Test Files  1 passed (1)
          Tests  12 passed (12)
       Duration  1.84s
    """

    static var firstSummary: String { String(localized: """
    改好了，测试 12 个全过。

    **原因**：按钮在 `<form>` 外面，点了不会提交。

    **改动**：
    - 按钮挪进表单
    - 提交时先把按钮禁用，免得连点发两次请求

    要不要再补一条点击登录的测试？
    """, bundle: AppLang.bundle) }

    // MARK: 剧本里新的一轮

    static var liveAsk: String { String(localized: "好，补一条点击登录的测试，然后把全部测试跑一遍。", bundle: AppLang.bundle) }

    static var livePlan: String { String(localized: "好的。我在 `LoginForm.test.tsx` 里加一条：连点两次「登录」只发**一次**请求。加完跑一遍全部测试。", bundle: AppLang.bundle) }

    static var liveDiff: String { demoCode("""
    --- a/src/components/LoginForm.test.tsx
    +++ b/src/components/LoginForm.test.tsx
    @@ -38,3 +38,16 @@ describe("LoginForm", () => {
         expect(screen.getByRole("button")).toBeEnabled();
       });
    +
    +  it("连点两次只发一次请求", async () => {
    +    const spy = vi.spyOn(auth, "login").mockResolvedValue({ ok: true });
    +    render(<LoginForm />);
    +    await user.type(screen.getByRole("textbox"), "me@example.com");
    +    const button = screen.getByRole("button", { name: "登录" });
    +    await user.click(button);
    +    await user.click(button);
    +    expect(spy).toHaveBeenCalledTimes(1);
    +  });
     });
    """) }

    static let liveOutput = [
        "> my-app@1.4.0 test",
        "> vitest run",
        "",
        " ✓ src/utils/format.test.ts (9 tests) 41ms",
        " ✓ src/api/auth.test.ts (6 tests) 88ms",
        " ✓ src/components/Header.test.tsx (4 tests) 120ms",
        " ✓ src/components/SignupForm.test.tsx (8 tests) 264ms",
        " ✓ src/components/LoginForm.test.tsx (13 tests) 331ms",
        " ✓ src/pages/Dashboard.test.tsx (11 tests) 402ms",
        "",
        " Test Files  6 passed (6)",
        "      Tests  51 passed (51)",
        "   Start at  10:24:08",
        "   Duration  3.12s (transform 410ms, setup 0ms, collect 1.9s, tests 1.2s)",
    ]

    static var liveSummary: String { String(localized: """
    ### 跑完了，51 个测试全过

    新加的测试在 `LoginForm.test.tsx` 第 41 行：

    1. 填好邮箱，连点两次「登录」
    2. 断言 `login` 只被调用了 **1** 次

    想自己再跑一遍的话：

    ```bash
    npm test -- LoginForm
    ```
    """, bundle: AppLang.bundle) }

    /// 会话剧本"等批准"那一段的待批准（对话剧本里也用这个，项目换成 my-app）
    static func approval(id: String, sessionKey: String, project: String = "tokling", now: Date = Date()) -> Approval {
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return Approval(id: id, sessionKey: sessionKey, source: "hook", tool: "claude", kind: "shell",
                        title: String(localized: "要运行命令", bundle: AppLang.bundle), detail: "npm test", choices: nil, canAllowForSession: true,
                        project: project, createdAt: iso.string(from: now),
                        expiresAt: iso.string(from: now.addingTimeInterval(120)), quiet: nil)
    }

    // MARK: 对话第三版：模型、电脑上的历史会话、接过来时的上文

    static func models(_ tool: String) -> ControlModelList {
        if tool == "codex" {
            return ControlModelList(models: [
                ControlModel(id: "gpt-6.1-terra", name: "GPT-6.1 Terra", description: String(localized: "写代码最强，复杂改动用它", bundle: AppLang.bundle),
                             efforts: ["minimal", "low", "medium", "high", "xhigh"], defaultEffort: "medium", isDefault: true),
                ControlModel(id: "gpt-6.1-terra-mini", name: "GPT-6.1 Terra Mini", description: String(localized: "快、省额度，小改动够用", bundle: AppLang.bundle),
                             efforts: ["low", "medium", "high"], defaultEffort: "medium", isDefault: nil),
            ], default: .init(model: "gpt-6.1-terra", effort: "medium"), error: nil)
        }
        return ControlModelList(models: [
            ControlModel(id: "opus", name: "Opus 5.5", description: String(localized: "最聪明，适合复杂任务和大改动", bundle: AppLang.bundle),
                         efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "high", isDefault: true),
            ControlModel(id: "sonnet", name: "Sonnet 5", description: String(localized: "又快又好，日常干活够用", bundle: AppLang.bundle),
                         efforts: ["low", "medium", "high", "xhigh", "max"], defaultEffort: "medium", isDefault: nil),
            ControlModel(id: "haiku", name: "Haiku 5", description: String(localized: "最快最省，查查问问", bundle: AppLang.bundle),
                         efforts: nil, defaultEffort: nil, isDefault: nil),
        ], default: .init(model: "opus", effort: "high"), error: nil)
    }

    /// 演示：某个项目里电脑上最近的会话，第一个的窗口还开着
    static func history(tool: String, projectId: String, now: Date = Date()) -> [PCHistoryItem] {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: now.addingTimeInterval(-s)) }
        guard let p = ControlClient.demoProjects.first(where: { $0.id == projectId }),
              ChatProjects.forTool([p], tool: tool).isEmpty == false else { return [] }
        let titles: [String]
        switch (tool, p.name) {
        case ("claude", "my-app"): titles = [String(localized: "首页加载动画换成骨架屏", bundle: AppLang.bundle), String(localized: "登录接口失败时自动重试", bundle: AppLang.bundle), String(localized: "升级到 React 19", bundle: AppLang.bundle)]
        case ("codex", "my-app"): titles = [String(localized: "给设置页补单元测试", bundle: AppLang.bundle), String(localized: "把日期格式统一成 YYYY-MM-DD", bundle: AppLang.bundle)]
        case ("claude", "tokling"): titles = [String(localized: "补现场页", bundle: AppLang.bundle), String(localized: "手表表盘加额度环", bundle: AppLang.bundle)]
        case ("codex", "video-studio"): titles = [String(localized: "霓虹字幕换行修一下", bundle: AppLang.bundle), String(localized: "导出时加进度条", bundle: AppLang.bundle)]
        case (_, "blog"): titles = [String(localized: "新写一篇周报模板", bundle: AppLang.bundle), String(localized: "RSS 输出加全文", bundle: AppLang.bundle)]
        default: titles = [String(localized: "整理一下脚本目录", bundle: AppLang.bundle)]
        }
        let ages: [Double] = [6 * 60, 5 * 3600, 2 * 86400]
        return titles.enumerated().map { i, t in
            PCHistoryItem(key: "\(tool):demo-h-\(p.name)-\(i)", title: t, updatedAt: ago(ages[min(i, ages.count - 1)]), open: i == 0)
        }
    }

    /// 演示：电脑上是用什么开的。Claude 在终端里，Codex 在桌面端
    static func adoptInfo(key: String) -> AdoptInfo {
        key.hasPrefix("codex")
            ? AdoptInfo(tool: "codex", client: "desktop", clientName: String(localized: "Codex 桌面端", bundle: AppLang.bundle))
            : AdoptInfo(tool: "claude", client: "terminal", clientName: String(localized: "终端里的 Claude Code", bundle: AppLang.bundle))
    }

    /// 小助手撞上 Codex 写锁时回的那句（约定第 2 节）
    static func lockedError(clientName: String) -> String {
        guard AppLang.isChinese else {
            return String(localized: "电脑上的\(clientName)正开着这个对话，Codex 同一时间只让一个地方写。先在电脑上退出它，再点重试；或者另开一份接着聊。", bundle: AppLang.bundle)
        }
        return AdoptFlow.joinMixed(AdoptFlow.joinMixed("电脑上的", clientName), "正开着这个对话，Codex 同一时间只让一个地方写。先在电脑上退出它，再点重试；或者另开一份接着聊。")
    }

    /// 对话中途撞上写锁时小助手插的那条 system（约定第 4 节）
    static func lockedNote(clientName: String) -> String {
        guard AppLang.isChinese else {
            return String(localized: "电脑上的\(clientName)正开着这个对话，先在电脑上退出它，再重新发", bundle: AppLang.bundle)
        }
        return AdoptFlow.joinMixed(AdoptFlow.joinMixed("电脑上的", clientName), "正开着这个对话，先在电脑上退出它，再重新发")
    }

    /// 演示：发消息前对账发现电脑上后来又聊了几句
    static func pcLater(now: Date = Date()) -> [ChatItem] {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: now.addingTimeInterval(-s)) }
        func it(_ a: Double, _ role: String, _ text: String, kind: String? = nil) -> ChatItem {
            ChatItem(n: 0, at: ago(a), role: role, text: text, kind: kind, status: role == "activity" ? "ok" : nil, clientMsgId: nil)
        }
        return [
            it(2, "system", AdoptFlow.laterDivider),
            it(2, "user", String(localized: "骨架屏的灰色再浅一点", bundle: AppLang.bundle)),
            it(2, "activity", "src/components/Skeleton.css", kind: "edit"),
            it(2, "assistant", String(localized: "调浅了：底色从 `#e5e7eb` 换成 `#f1f3f5`，动画也放慢了一点。", bundle: AppLang.bundle)),
        ]
    }

    /// 演示：接过来时带上的电脑上文（用户的原话、几步工具、一段回复）
    static func pcContext(tool: String, title: String, now: Date = Date()) -> [ChatItem] {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: now.addingTimeInterval(-s)) }
        var n = 0
        func it(_ a: Double, _ role: String, _ text: String, kind: String? = nil) -> ChatItem {
            n += 1
            return ChatItem(n: n, at: ago(a), role: role, text: text, kind: kind, status: role == "activity" ? "ok" : nil,
                            clientMsgId: nil)
        }
        let codex = tool == "codex"
        return [
            it(1500, "user", String(localized: "\(title)。改完跑一下相关的测试。", bundle: AppLang.bundle)),
            it(1480, "activity", codex ? "rg -n \"wrap\" src" : "src/pages/Home.tsx", kind: codex ? "search" : "read"),
            it(1460, "activity", codex ? "src/render/subtitle.ts" : "src/pages/Home.tsx", kind: "edit"),
            it(1400, "activity", codex ? "npm test -- subtitle" : "npm test -- Home", kind: "shell"),
            it(1380, "assistant", codex
               ? String(localized: "改好了：长字幕按词换行，不再从单词中间断开。测试 8 个全过。\n\n还有一处：竖屏模板的字号偏大，要不要一起调？", bundle: AppLang.bundle)
               : String(localized: "改好了，相关的测试全过。\n\n- 改动集中在 `src/` 下两个文件\n- 顺手补了一条测试，覆盖刚才那种情况\n\n还有别的地方要一起改吗？", bundle: AppLang.bundle)),
        ]
    }
}
