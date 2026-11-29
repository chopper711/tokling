import SwiftUI

/// 眼睛下方的状态条：显示眼睛正跟着的那个会话；没任务时显示刚完成的或今日战绩。点一下打开会话列表
/// 有多个活跃会话时左右滑切换显示哪个（眼睛仍然跟最紧急的），半分钟没动就回到自动
struct SessionBar: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    @ObservedObject var feed: SessionFeed
    @EnvironmentObject private var controlFeed: ControlFeed
    @EnvironmentObject private var control: ControlClient
    let theme: Theme
    let brain: PetBrain
    var compact = false
    var urgentOnly = false // 纯净版：有新动态才露出来，碰一下屏幕就收起，等下一条动态
    var dismissToken = 0 // 纯净版里每碰一次屏幕加 1

    /// 纯净版：这条动态（seq）已经看过了
    @State private var dismissedSeq: Int?

    /// 手动切到的会话；nil = 自动（跟眼睛一样挑最紧急的）
    @State private var pinned: String?
    @State private var pinnedAt = Date.distantPast
    @State private var dragX: CGFloat = 0

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            let pending = PendingApprovals.list(controlFeed, control).count
            // 有待批准时整行换成待批准，不分页；纯净版里也一直露出来
            let pages = pending > 0 ? [nil] : pages()
            let idx = index(in: pages, now: tl.date)
            if let line = shownLine(pending: pending, page: pages[idx], now: tl.date) {
                HStack(spacing: 7) {
                    Circle().fill(line.color).frame(width: 7, height: 7)
                        .shadow(color: line.color.opacity(0.8), radius: 3)
                    Text(line.text)
                        .font(.system(size: compact ? 11 : 12, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(line.urgent ? theme.warn : theme.text.opacity(0.85))
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                    if pages.count > 1 {
                        // 第几个：小点，当前这个拉长
                        HStack(spacing: 3) {
                            ForEach(0..<pages.count, id: \.self) { i in
                                Capsule().fill(i == idx ? line.color : theme.dim.opacity(0.45))
                                    .frame(width: i == idx ? 9 : 4, height: 4)
                            }
                        }
                        .padding(.leading, 2)
                    }
                }
                .padding(.horizontal, 12).padding(.vertical, 6)
                .background(Capsule().fill(theme.card.opacity(0.7))
                    .overlay(Capsule().stroke((line.urgent ? theme.warn : line.color).opacity(0.35), lineWidth: 1)))
                .contentShape(Capsule())
                .offset(x: dragX * 0.35)
                .gesture(swipe(pages, idx), including: pages.count > 1 ? .all : .subviews)
                .animation(.easeInOut(duration: 0.25), value: line.text)
            }
        }
        .onAppear { dismissedSeq = latestSeq ?? -1 } // 进纯净版之前的旧动态不算
        .onChange(of: dismissToken) { _, _ in dismissedSeq = latestSeq ?? -1 }
        #if DEBUG
        // 截图用：启动参数 -demoDetailAt <秒>，到点自动打开眼睛跟着的那个会话的详情
        .sheet(item: $debugDetail) { s in
            SessionDetail(session: s, feed: feed).environmentObject(controlFeed).environmentObject(control)
        }
        .task {
            let at = UserDefaults.standard.double(forKey: "demoDetailAt")
            guard at > 0 else { return }
            try? await Task.sleep(nanoseconds: UInt64(at * 1e9))
            debugDetail = feed.lead ?? feed.sessions.first
        }
        #endif
    }

    #if DEBUG
    @State private var debugDetail: AISession?
    #endif

    private struct Line { var text: String; var color: Color; var urgent = false }

    /// 最新一条算"动态"的事件：开始、完成、等你、出错、卡住……不算进度刷新、重放和静音的
    private var latestSeq: Int? {
        feed.recent.first { $0.type != "progress" && $0.type != "ended" && $0.replayed != true && $0.quiet != true }?.seq
    }
    private var hasNews: Bool {
        guard let s = latestSeq else { return false }
        return s != dismissedSeq
    }

    private var visible: [AISession] { feed.sessions.filter { !SessionAlerts.isHidden($0) } }

    /// 能切到的几页：第一页是自动（眼睛跟着的），后面是其余的活跃会话
    private func pages() -> [String?] {
        let active = visible.filter(\.isActive)
        guard active.count > 1 else { return [nil] }
        let waiting = active.filter { $0.state == "needsAction" }.count
        // 两个以上在等你时，自动页是汇总，不代表某一个会话，所以每个会话都单独列
        return [nil] + (waiting >= 2 ? active : Array(active.dropFirst())).map { Optional($0.key) }
    }

    private func index(in pages: [String?], now: Date) -> Int {
        guard let p = pinned, now.timeIntervalSince(pinnedAt) < 30 else { return 0 }
        return pages.firstIndex(of: p) ?? 0
    }

    private func swipe(_ pages: [String?], _ idx: Int) -> some Gesture {
        DragGesture(minimumDistance: 14)
            .onChanged { v in dragX = v.translation.width }
            .onEnded { v in
                withAnimation(.spring(response: 0.3, dampingFraction: 0.8)) { dragX = 0 }
                guard abs(v.translation.width) > 30, abs(v.translation.width) > abs(v.translation.height) else { return }
                let n = pages.count
                let next = (idx + (v.translation.width < 0 ? 1 : -1) + n) % n
                pinned = pages[next]
                pinnedAt = Date()
                Haptics.shared.detent()
            }
    }

    /// 这一刻状态条显示什么：待批准优先；纯净版里会话动态看过了就收起
    private func shownLine(pending: Int, page: String?, now: Date) -> Line? {
        if pending > 0 { return Line(text: String(localized: "⚠ \(pending) 个操作等你批准", bundle: AppLang.bundle), color: theme.warn, urgent: true) }
        guard !urgentOnly || hasNews else { return nil }
        return line(for: page, now: now, restTier: brain.restTier)
    }

    private func line(for key: String?, now: Date, restTier: RestTier?) -> Line? {
        guard feed.supported else { return nil }
        let list = visible
        if let key, let s = list.first(where: { $0.key == key }) {
            return sessionLine(s, now: now, others: 0)
        }
        let waiting = list.filter { $0.state == "needsAction" }
        if waiting.count >= 2 {
            return Line(text: String(localized: "⚠ \(waiting.count) 个会话在等你", bundle: AppLang.bundle), color: theme.warn, urgent: true)
        }
        if let s = list.first(where: { $0.isActive }) {
            return sessionLine(s, now: now, others: list.filter { $0.isActive }.count - 1)
        }
        // 休息
        if restTier == .justDone, let s = list.first(where: { $0.last != nil }), let l = s.last {
            let verb = l.outcome == "done" ? String(localized: "完成", bundle: AppLang.bundle) : l.outcome == "aborted" ? String(localized: "被中断", bundle: AppLang.bundle) : String(localized: "停了", bundle: AppLang.bundle)
            var t = String(localized: "\(SessionText.titled(s, max: compact ? 9 : 12)) \(verb) · 用时 \(SessionText.duration(l.durationSec))", bundle: AppLang.bundle)
            if l.tokens > 0 { t += " · " + Fmt.tokenCount(l.tokens) }
            return Line(text: t, color: Color(hex: ToolColor.hex(s.tool)))
        }
        if restTier == .doze || restTier == .sleep { return nil } // 打瞌睡和睡觉时状态条隐去
        guard let today = feed.state?.today, today.turnsDone > 0 else { return Line(text: String(localized: "电脑上没有任务在跑", bundle: AppLang.bundle), color: theme.dim) }
        return Line(text: String(localized: "今天完成 \(today.turnsDone) 轮 · AI 干了 \(SessionText.duration(today.workSec))", bundle: AppLang.bundle), color: theme.dataColor)
    }

    private func sessionLine(_ s: AISession, now: Date, others: Int) -> Line {
        let color = Color(hex: ToolColor.hex(s.tool))
        let name = SessionText.titled(s, max: compact ? 9 : 12)
        switch s.state {
        case "needsAction":
            return Line(text: s.need == "permission" ? String(localized: "⚠ \(name) \(SessionText.phase(s))：\(SessionText.action(s.action))", bundle: AppLang.bundle) : "⚠ \(name) \(SessionText.phase(s))", color: color, urgent: true)
        case "failed", "stalled":
            return Line(text: "\(name) \(SessionText.phase(s))", color: color, urgent: s.state == "failed")
        default:
            var parts = [name, SessionText.phase(s)]
            if let st = feed.local(s.turnStart) { parts.append(SessionText.clock(now.timeIntervalSince(st))) }
            if let tk = s.turn?.tokens, tk > 0 { parts.append(Fmt.tokenCount(tk)) }
            if others > 0 && !compact { parts.append(String(localized: "另有 \(others) 个在跑", bundle: AppLang.bundle)) }
            return Line(text: parts.joined(separator: " · "), color: color)
        }
    }
}

/// 会话列表 + 今日统计 + 最近事件 + 静音
struct SessionsSheet: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    @ObservedObject var feed: SessionFeed
    @EnvironmentObject private var controlFeed: ControlFeed
    @EnvironmentObject private var control: ControlClient
    let theme: Theme
    @Environment(\.dismiss) private var dismiss
    @State private var detail: AISession?
    @State private var mutedNote: String?
    @State private var path: [ChatRoute] = []
    @State private var upgradeHint = false
    /// 打开时直接进新对话页（遥控页点了「开始新对话」，从设置跳过来）
    var startNewChat = false

    init(feed: SessionFeed, theme: Theme, startNewChat: Bool = false) {
        self.feed = feed
        self.theme = theme
        self.startNewChat = startNewChat
        _path = State(initialValue: startNewChat ? [.new] : [])
    }

    /// 顶上的遥控引导卡片
    private var guideCard: ControlGuide.Card {
        ControlGuide.card(control.state, caps: control.helperClient.caps, isDemo: control.isDemo)
    }

    /// full 才能发起对话、看对话；approve 只露出"新对话"按钮，点了提示去升级
    private var chatScope: ControlScope? {
        if case let .granted(s) = control.state { return s }
        return nil
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                let card = guideCard
                if card != .hidden {
                    Section {
                        ControlGuideCard(card: card) { path.append(.control) }
                    }
                }
                let pending = PendingApprovals.list(controlFeed, control)
                if !pending.isEmpty {
                    Section {
                        ForEach(pending) { a in ApprovalCard(approval: a, feed: controlFeed) }
                    } header: {
                        Text("等你批准").foregroundStyle(theme.warn)
                    }
                }
                if chatScope == .full {
                    Section("手机发起的对话") {
                        if controlFeed.chats.isEmpty {
                            VStack(alignment: .leading, spacing: 10) {
                                Text("还没有对话。选一个电脑上的项目，让 Claude Code 或 Codex 在里面干活。")
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                Button {
                                    Haptics.shared.button()
                                    path.append(.new)
                                } label: {
                                    Label("新对话", systemImage: "square.and.pencil")
                                        .fontWeight(.semibold)
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 4)
                                }
                                .buttonStyle(.borderedProminent)
                            }
                            .padding(.vertical, 4)
                        }
                        ForEach(controlFeed.chats) { c in
                            NavigationLink(value: ChatRoute.chat(c)) { ChatRow(chat: c) }
                        }
                    }
                }
                if let t = feed.state?.today {
                    Section("今天") {
                        HStack {
                            stat("\(feed.sessions.filter { $0.state == "working" }.count)", "正在跑")
                            stat("\(feed.sessions.filter { $0.state == "needsAction" }.count)", "等你")
                            stat("\(t.turnsDone)", "完成")
                            stat("\(t.turnsAborted)", "中断")
                        }
                        LabeledContent("AI 累计干活", value: SessionText.duration(t.workSec))
                        LabeledContent("最长的一轮", value: SessionText.duration(t.longestTurnSec))
                    }
                }
                Section {
                    let list = feed.sessions.filter { !SessionAlerts.isHidden($0) }
                    if list.isEmpty {
                        Text("电脑上现在没有 Claude Code 或 Codex 会话").foregroundStyle(.secondary)
                    }
                    ForEach(list) { s in
                        Button { detail = s } label: { SessionRow(session: s, feed: feed) }
                            .buttonStyle(.plain)
                            .contextMenu { projectMenu(s) }
                    }
                } header: {
                    Text("会话")
                } footer: {
                    Text("状态从电脑上的会话日志里读出来；写着“可能”的是推测。云端会话和 Antigravity、DeepSeek、Kimi 看不到会话状态。长按一行可以静音或隐藏这个项目。")
                }
                if !feed.recent.isEmpty {
                    Section("最近") {
                        ForEach(feed.recent, id: \.seq) { e in
                            HStack {
                                Text(SessionText.event(e.type)).font(.subheadline.weight(.semibold))
                                    .foregroundStyle(e.type == "needsAction" || e.type == "failed" ? theme.warn : .primary)
                                Text(SessionText.name(e.session)).font(.subheadline).foregroundStyle(.secondary)
                                Spacer()
                                Text(Fmt.ago(feed.local(parseISODate(e.at)))).font(.caption).foregroundStyle(.secondary)
                            }
                        }
                    }
                }
                Section {
                    if let u = SessionAlerts.shared.mutedUntil {
                        Button("取消静音（静音到 \(u.formatted(date: .omitted, time: .shortened))）") {
                            SessionAlerts.shared.mute(for: nil); mutedNote = nil
                        }
                    } else {
                        Button("静音 30 分钟") { mute(1800) }
                        Button("静音 1 小时") { mute(3600) }
                        Button("静音到明早 7 点") { mute(untilMorning()) }
                    }
                } footer: {
                    Text(mutedNote ?? String(localized: "静音只停震动和声音，眼睛照常表现状态。", bundle: AppLang.bundle))
                }
            }
            .navigationTitle("电脑上的 AI")
            .navigationBarTitleDisplayMode(.inline)
            .safeAreaInset(edge: .top, spacing: 0) {
                // 演示时说清楚：列表里的任务都是假的
                if feed.isDemo {
                    Text("这是演示，连上电脑后显示你电脑上的真实任务")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                        .background(.bar)
                }
            }
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
                if let scope = chatScope {
                    ToolbarItem(placement: .topBarLeading) {
                        Button {
                            Haptics.shared.button()
                            if scope == .full { path.append(.new) } else { upgradeHint = true }
                        } label: {
                            Label("新对话", systemImage: "square.and.pencil")
                        }
                    }
                }
            }
            .alert("现在只能批准操作", isPresented: $upgradeHint) {
                Button("去升级") { path.append(.control) }
                Button("以后再说", role: .cancel) {}
            } message: {
                Text("升级为「可以对话」后，就能在手机上让电脑里的 Claude Code 或 Codex 干活。升级时电脑上会弹确认框，点「允许」就行。")
            }
            .navigationDestination(for: ChatRoute.self) { r in
                switch r {
                case .new:
                    ChatComposeView(onOpen: { c in path = [.chat(c)] }, onAdopt: { t in path = [.adopt(t)] })
                        .navigationTitle("新对话")
                case let .chat(c):
                    ChatView(chat: c, feed: controlFeed)
                case .control:
                    ControlSettingsView(client: control, feed: controlFeed) { path = [.new] }
                case let .adopt(t):
                    AdoptView(target: t) { c in path = [.chat(c)] }
                }
            }
            .sheet(item: $detail) { s in
                SessionDetail(session: feed.sessions.first { $0.key == s.key } ?? s, feed: feed)
                    .environmentObject(controlFeed).environmentObject(control)
            }
        }
        #if DEBUG
        // 截图用：-open chat 进第一个对话，-open newchat 进新对话
        .task {
            switch UserDefaults.standard.string(forKey: "open") {
            case "chat": if let c = controlFeed.chats.first { path = [.chat(c)] }
            case "newchat": path = [.new]
            case "detail":
                // 截图用：-open detail 打开第一个电脑会话的详情页
                try? await Task.sleep(nanoseconds: 600_000_000)
                detail = feed.sessions.first
            default: break
            }
        }
        #endif
    }

    private func stat(_ v: String, _ label: LocalizedStringKey) -> some View {
        VStack(spacing: 2) {
            Text(v).font(.title3.weight(.bold)).monospacedDigit()
            Text(label).font(.caption).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder private func projectMenu(_ s: AISession) -> some View {
        if let p = s.project {
            let muted = SessionAlerts.list(SessionAlerts.Key.mutedProjects).contains(p)
            Button(muted ? "取消静音 \(Privacy.project(p) ?? p)" : "静音 \(Privacy.project(p) ?? p)") {
                var l = SessionAlerts.list(SessionAlerts.Key.mutedProjects)
                if muted { l.remove(p) } else { l.insert(p) }
                SessionAlerts.setList(SessionAlerts.Key.mutedProjects, l)
            }
            Button("完全隐藏 \(p)", role: .destructive) {
                var l = SessionAlerts.list(SessionAlerts.Key.hiddenProjects)
                l.insert(p)
                SessionAlerts.setList(SessionAlerts.Key.hiddenProjects, l)
            }
        }
        if s.state == "needsAction" || s.state == "failed" || s.state == "stalled" {
            Button("知道了，别再提醒") { feed.ack(s.key); SessionAlerts.shared.stop(s.key) }
        }
    }

    private func mute(_ sec: TimeInterval) {
        SessionAlerts.shared.mute(for: sec)
        mutedNote = String(localized: "已静音到 \(Date().addingTimeInterval(sec).formatted(date: .omitted, time: .shortened))", bundle: AppLang.bundle)
    }

    private func untilMorning() -> TimeInterval {
        let cal = Calendar.current
        var d = cal.date(bySettingHour: 7, minute: 0, second: 0, of: Date())!
        if d < Date() { d = cal.date(byAdding: .day, value: 1, to: d)! }
        return d.timeIntervalSinceNow
    }
}

struct SessionRow: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    let session: AISession
    @ObservedObject var feed: SessionFeed

    var body: some View {
        let s = session
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            HStack(spacing: 10) {
                Circle().fill(Color(hex: ToolColor.hex(s.tool))).frame(width: 9, height: 9)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(SessionText.name(s)).font(.body.weight(.semibold))
                        Text(s.toolName).font(.caption).foregroundStyle(.secondary)
                    }
                    if let title = s.title, !Privacy.on { Text(title).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
                    Text(SessionText.phase(s))
                        .font(.subheadline)
                        .foregroundStyle(s.state == "needsAction" || s.state == "failed" ? Color.orange : .secondary)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 2) {
                    if s.state != "idle", let st = feed.local(s.turnStart) {
                        Text(SessionText.clock(tl.date.timeIntervalSince(st))).font(.subheadline).monospacedDigit()
                    } else if let l = s.last {
                        Text(Fmt.ago(feed.local(parseISODate(l.endedAt)))).font(.caption).foregroundStyle(.secondary)
                    }
                    if let tk = s.turn?.tokens ?? s.last?.tokens, tk > 0 {
                        Text(Fmt.tokens(tk)).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                    }
                }
            }
            .foregroundStyle(.primary)
        }
    }
}

/// 一个会话的细节：本轮在干什么、每个工具调用、用了多少、上一轮怎么结束的
/// 打开时向小助手要一次本轮时间线，会话还在进行就每 5 秒刷新；旧版小助手没有这个接口，只显示现有内容。
/// 小助手能给（chatHistory）且已获准对话时，最下面是这个会话「最近的对话」（只读），打开就滚到最新，往上滑到顶加载更早的
struct SessionDetail: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    @AppStorage("theme") private var themeId = Theme.neon.id
    let session: AISession
    @ObservedObject var feed: SessionFeed
    @EnvironmentObject private var controlFeed: ControlFeed
    @EnvironmentObject private var control: ControlClient
    @Environment(\.dismiss) private var dismiss
    @State private var data: SessionDetailData?
    @State private var path: [ChatRoute] = []
    // 最近的对话
    @State private var hist = PCHistoryState()
    @State private var histError: String?
    @State private var loadingOlder = false
    /// 最底下那一行在屏幕上：刷新出新内容时跟到底
    @State private var atBottom = false
    /// 手动点过的展开 / 收起：步骤按 n，组按第一步的 n（同对话页）
    @State private var stepOverride: [Int: Bool] = [:]
    @State private var groupOverride: [Int: Bool] = [:]

    private static let histBottomID = "pchist.bottom"

    /// 事件流里的最新状态优先，其次是详情接口带回来的
    private var live: AISession { feed.sessions.first { $0.key == session.key } ?? data?.session ?? session }
    private var histMode: PCHistoryFlow.Mode {
        PCHistoryFlow.mode(tool: session.tool, caps: control.helperClient.caps, isDemo: control.isDemo, state: control.state)
    }
    /// 最近的对话已经显示出来了：上面的"最后一条回复""时间线"就不重复了
    private var showingHistory: Bool { histMode == .show && hist.loaded && !hist.items.isEmpty }

    var body: some View {
        let s = live
        NavigationStack(path: $path) {
          ScrollViewReader { proxy in
            List {
                let pending = PendingApprovals.list(controlFeed, control).filter { $0.sessionKey == session.key }
                if !pending.isEmpty {
                    Section("等你批准") {
                        ForEach(pending) { a in ApprovalCard(approval: a, feed: controlFeed) }
                    }
                }
                Section {
                    LabeledContent("状态", value: SessionText.phase(s))
                    if s.isGuess { Text("这是根据日志推测的，不一定准").font(.caption).foregroundStyle(.secondary) }
                    if let a = s.action { LabeledContent("当前动作", value: SessionText.action(a)) }
                    if s.state != "idle", let st = feed.local(s.turnStart) {
                        TimelineView(.periodic(from: .now, by: 1)) { tl in
                            LabeledContent("本轮已用", value: SessionText.clock(tl.date.timeIntervalSince(st)))
                                .monospacedDigit()
                        }
                    }
                }
                if !showingHistory, let r = data?.lastReply, !r.isEmpty {
                    Section("最后一条回复") {
                        Text(r.count > 120 ? String(r.prefix(120)) + "…" : r)
                            .font(.callout)
                            .foregroundStyle(.secondary)
                    }
                }
                if !showingHistory, let items = data?.timeline, !items.isEmpty {
                    Section {
                        ForEach(Array(items.enumerated()), id: \.offset) { _, it in TimelineRow(item: it) }
                    } header: {
                        Text(s.state == "idle" ? "上一轮做了什么" : "本轮时间线")
                    } footer: {
                        Text(s.state == "idle" ? "\(items.count) 次工具调用" : "\(items.count) 次工具调用，每 5 秒刷新")
                    }
                }
                if let t = s.turn {
                    Section("本轮") {
                        LabeledContent("Token", value: Fmt.tokens(t.tokens))
                        LabeledContent("估算费用", value: Fmt.usd(t.costUSD))
                        LabeledContent(String(localized: "工具调用", bundle: AppLang.bundle), value: String(localized: "\(t.toolCalls) 次", bundle: AppLang.bundle))
                        if t.subagents > 0 { LabeledContent(String(localized: "子任务", bundle: AppLang.bundle), value: String(localized: "\(t.subagents) 个", bundle: AppLang.bundle)) }
                        if t.queued > 0 { LabeledContent(String(localized: "排队中的指令", bundle: AppLang.bundle), value: String(localized: "\(t.queued) 条", bundle: AppLang.bundle)) }
                    }
                }
                if let l = s.last {
                    Section("上一轮") {
                        LabeledContent(String(localized: "结局", bundle: AppLang.bundle), value: l.outcome == "done" ? String(localized: "完成", bundle: AppLang.bundle) : l.outcome == "aborted" ? String(localized: "被中断", bundle: AppLang.bundle) : String(localized: "出错", bundle: AppLang.bundle))
                        LabeledContent("用时", value: SessionText.duration(l.durationSec))
                        LabeledContent("Token", value: Fmt.tokens(l.tokens))
                        if let r = l.reason { LabeledContent("原因", value: r) }
                    }
                }
                Section("会话") {
                    LabeledContent("工具", value: s.toolName + (s.entry.map { " · \($0)" } ?? ""))
                    if let p = Privacy.project(s.project) { LabeledContent("项目", value: p) }
                    if let b = s.branch, !Privacy.on { LabeledContent("分支", value: b) }
                    if let m = s.model { LabeledContent("模型", value: m) }
                    if let c = s.contextPercent { LabeledContent("上下文占用", value: "\(Int(c))%") }
                }
                historySection(s, proxy: proxy)
            }
            .task(id: "\(session.key)|\(histMode == .show)") { await historyLoop(proxy) }
            .onChange(of: s.updated) { _, _ in
                // 会话有新动静（事件流推来的）：马上拉一次，不等定时
                guard histMode == .show, hist.loaded else { return }
                // 上面的状态块会跟着变高变矮，原来在底部的先贴回底部
                if atBottom { proxy.scrollTo(Self.histBottomID, anchor: .bottom) }
                Task { await loadLatest(proxy) }
            }
          }
            .navigationTitle(SessionText.name(s))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .safeAreaInset(edge: .bottom, spacing: 0) { adoptBar(s) }
            .navigationDestination(for: ChatRoute.self) { r in
                switch r {
                case .new:
                    ChatComposeView(onOpen: { c in path = [.chat(c)] }, onAdopt: { t in path = [.adopt(t)] })
                        .navigationTitle("新对话")
                case let .chat(c):
                    ChatView(chat: c, feed: controlFeed)
                case .control:
                    ControlSettingsView(client: control, feed: controlFeed)
                case let .adopt(t):
                    AdoptView(target: t) { c in path = [.chat(c)] }
                }
            }
            .task(id: session.key) { await refreshLoop() }
        }
    }

    /// 底部主按钮「在手机上接着聊」：小助手能接管时才有；已经接着聊着的直接打开，还没获准对话的去遥控设置
    @ViewBuilder private func adoptBar(_ s: AISession) -> some View {
        let entry = AdoptFlow.entry(tool: s.tool, key: s.key, caps: control.helperClient.caps, isDemo: control.isDemo,
                                    full: control.state == .granted(.full), chats: controlFeed.chats)
        if entry != .hidden {
            VStack(spacing: 6) {
                Button {
                    Haptics.shared.button()
                    switch entry {
                    case let .open(c): path = [.chat(c)]
                    case .adopt: path = [.adopt(adoptTarget(s))]
                    case .setup: path = [.control]
                    case .hidden: break
                    }
                } label: {
                    Label(entry.isOpen ? "打开手机上的这段对话" : "在手机上接着聊", systemImage: "iphone.and.arrow.forward")
                        .font(.body.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
                .tint(Color(hex: ToolColor.hex(s.tool)))
                .disabled(controlFeed.remoteOff)
                Text(entry == .setup ? "要先开通遥控里的「可以对话」，电脑上点「允许」就行"
                     : entry.isOpen ? "这个会话已经在手机上接着聊了" : "电脑上的上文会一起接过来")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 8)
            .background(.bar)
        }
    }

    private func adoptTarget(_ s: AISession) -> AdoptTarget {
        // 窗口开没开以小助手为准；这里只是给演示用的猜测：没结束、半小时内有动静
        let recent = s.updated.map { Date().timeIntervalSince(feed.local($0) ?? $0) < 1800 } ?? false
        return AdoptTarget(key: s.key, tool: s.tool, project: s.project ?? "", title: s.title ?? "",
                           open: s.state != "gone" && recent)
    }

    // MARK: 最近的对话

    @ViewBuilder private func historySection(_ s: AISession, proxy: ScrollViewProxy) -> some View {
        let mode = histMode
        if mode == .show {
            let p = ChatPalette(theme: Theme.byId(themeId))
            let bg = p.theme.bgTop
            let blocks = ChatFlow.blocks(hist.items)
            Section {
                if !hist.loaded {
                    HStack(spacing: 8) {
                        if let e = histError {
                            Text(e).font(.footnote).foregroundStyle(p.dim)
                            Spacer()
                            Button("重试") { Task { await loadLatest(proxy) } }
                                .buttonStyle(.bordered)
                                .tint(p.accent)
                        } else {
                            ProgressView().tint(p.accent)
                            Text("正在拉对话内容…").font(.footnote).foregroundStyle(p.dim)
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .listRowBackground(bg)
                } else if blocks.isEmpty {
                    Text("这个会话里还没有对话内容")
                        .font(.footnote)
                        .foregroundStyle(p.dim)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .listRowBackground(bg)
                } else {
                    if hist.more {
                        HStack(spacing: 8) {
                            if loadingOlder { ProgressView().controlSize(.small).tint(p.accent) }
                            Text(loadingOlder ? "正在加载更早的…" : "往上滑加载更早的")
                                .font(.system(size: 12))
                                .foregroundStyle(p.dim)
                        }
                        .frame(maxWidth: .infinity)
                        .listRowBackground(bg)
                        .listRowSeparator(.hidden)
                        .onAppear { loadOlder(proxy, firstBlock: blocks.first?.id) }
                    }
                    ForEach(blocks) { b in
                        historyBlock(b, p: p)
                            .id(b.id)
                            .listRowBackground(bg)
                            .listRowSeparator(.hidden)
                            .listRowInsets(EdgeInsets(top: 7, leading: 14, bottom: 7, trailing: 14))
                    }
                }
                Color.clear.frame(height: 1)
                    .id(Self.histBottomID)
                    .listRowBackground(bg)
                    .listRowSeparator(.hidden)
                    .listRowInsets(EdgeInsets())
                    .onAppear { atBottom = true }
                    .onDisappear { atBottom = false }
            } header: {
                Text("最近的对话")
            } footer: {
                if hist.loaded, hist.total > 0 {
                    Text(isRunning(s) ? "电脑上这个会话共 \(hist.total) 条，在跑时几秒刷新一次。只能看，要接着聊点下面的按钮。" : "电脑上这个会话共 \(hist.total) 条。只能看，要接着聊点下面的按钮。")
                }
            }
        } else if let hint = PCHistoryFlow.hint(mode) {
            Section("最近的对话") {
                if PCHistoryFlow.canSetup(mode) {
                    Button {
                        Haptics.shared.button()
                        path = [.control]
                    } label: {
                        HStack {
                            Text(hint).font(.callout).foregroundStyle(.secondary)
                            Spacer()
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
                        }
                    }
                } else {
                    Text(hint).font(.callout).foregroundStyle(.secondary)
                }
            }
        }
    }

    /// 一块对话：同对话页（用户气泡、Markdown 回复、可展开的步骤组），只读
    @ViewBuilder private func historyBlock(_ b: ChatBlock, p: ChatPalette) -> some View {
        let masked = Privacy.on
        switch b {
        case let .user(it):
            UserBubble(item: it, masked: masked, p: p)
        case let .reply(it):
            if masked {
                Text(ChatText.masked).italic().font(.system(size: 15)).foregroundStyle(p.dim)
            } else {
                ReplyView(item: it, p: p)
            }
        case let .steps(items):
            let gid = items.first?.n ?? 0
            let open = groupOverride[gid] ?? ChatSteps.groupAutoOpen(items)
            StepsGroup(items: items, open: open, stream: true, masked: masked, p: p,
                       isExpanded: { it in ChatSteps.isExpanded(it, override: stepOverride[it.n]) },
                       onToggleGroup: {
                           withAnimation(.easeInOut(duration: 0.22)) { groupOverride[gid] = !open }
                       },
                       onToggleStep: { it in
                           let now = ChatSteps.isExpanded(it, override: stepOverride[it.n])
                           withAnimation(.easeInOut(duration: 0.22)) { stepOverride[it.n] = !now }
                       })
        case let .system(it):
            let hidden = masked && !ChatText.systemAllowedWhenRecording(it.text)
            Text(hidden ? ChatText.masked : it.text)
                .font(.system(size: 12))
                .foregroundStyle(p.dim)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(Capsule().fill(p.raised))
                .frame(maxWidth: .infinity)
        case .approval, .decided:
            EmptyView()
        }
    }

    private func isRunning(_ s: AISession) -> Bool { s.state != "idle" && s.state != "gone" }

    /// 打开时拉一次；会话在跑就每隔几秒再拉
    private func historyLoop(_ proxy: ScrollViewProxy) async {
        guard histMode == .show else { return }
        while !Task.isCancelled {
            await loadLatest(proxy)
            guard isRunning(live) else { return }
            try? await Task.sleep(nanoseconds: PCHistoryFlow.refreshEvery * 1_000_000_000)
        }
    }

    private func loadLatest(_ proxy: ScrollViewProxy) async {
        do {
            let page = try await control.pcHistory(key: session.key, title: session.title ?? "")
            let old = hist
            hist = PCHistoryFlow.applyLatest(hist, page)
            histError = nil
            // 第一次拉到：滚到最新；之后原来就在底部的跟着新内容走
            if !old.loaded {
                // List 的行是懒排版的，一次滚不准：等行量出高度后再补两次
                for ms in [80, 250, 600] as [UInt64] {
                    try? await Task.sleep(nanoseconds: ms * 1_000_000)
                    proxy.scrollTo(Self.histBottomID, anchor: .bottom)
                }
            } else if PCHistoryFlow.shouldFollow(atBottom: atBottom, old: old, new: hist) {
                try? await Task.sleep(nanoseconds: 80_000_000)
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.histBottomID, anchor: .bottom) }
            }
        } catch {
            // 已经有内容时刷新失败不打扰，下次再拉
            if !hist.loaded { histError = (error as? ControlError)?.message ?? String(localized: "没拉到对话内容", bundle: AppLang.bundle) }
        }
    }

    /// 滑到顶：往前翻一页，翻完停在原来看的那一块
    private func loadOlder(_ proxy: ScrollViewProxy, firstBlock: String?) {
        guard !loadingOlder, let before = PCHistoryFlow.before(hist) else { return }
        loadingOlder = true
        Task {
            defer { loadingOlder = false }
            guard let page = try? await control.pcHistory(key: session.key, title: session.title ?? "", before: before) else { return }
            hist = PCHistoryFlow.applyOlder(hist, page)
            if let firstBlock {
                try? await Task.sleep(nanoseconds: 30_000_000)
                proxy.scrollTo(firstBlock, anchor: .top)
            }
        }
    }

    private func refreshLoop() async {
        while !Task.isCancelled {
            if let d = await feed.detail(session.key) { data = d }
            let s = feed.sessions.first { $0.key == session.key } ?? data?.session ?? session
            guard s.state != "idle", s.state != "gone" else { return } // 结束了的会话拉一次就够
            try? await Task.sleep(nanoseconds: 5_000_000_000)
        }
    }
}

/// 时间线的一行：类别图标、摘要（没有就是工具名）、耗时、结果
struct TimelineRow: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    let item: SessionTimelineItem

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: SessionText.kindIcon(item.kind))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(.secondary)
                .frame(width: 22)
            VStack(alignment: .leading, spacing: 1) {
                Text(item.summary.flatMap { $0.isEmpty ? nil : $0 } ?? item.name)
                    .font(.subheadline)
                    .lineLimit(1)
                    .truncationMode(.middle)
                Text(SessionText.kindName(item.kind) + (item.summary != nil ? " · \(item.name)" : ""))
                    .font(.caption2)
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 6)
            if let d = item.durationSec {
                Text(d < 1 ? String(localized: "<1 秒", bundle: AppLang.bundle) : SessionText.duration(d)).font(.caption).monospacedDigit().foregroundStyle(.secondary)
            }
            status
        }
    }

    @ViewBuilder private var status: some View {
        switch item.status {
        case "running": ProgressView().controlSize(.small)
        case "error": Image(systemName: "xmark.circle.fill").foregroundStyle(.red)
        case "denied": Image(systemName: "hand.raised.fill").foregroundStyle(.orange)
        default: Image(systemName: "checkmark.circle.fill").foregroundStyle(.green)
        }
    }
}

/// 设置 → AI 任务提醒（设计文档第 8、9 节）
struct SessionAlertSettings: View {
    @ObservedObject var client: HelperClient
    typealias K = SessionAlerts.Key

    @AppStorage(K.tool("claude")) private var claudeOn = true
    @AppStorage(K.tool("codex")) private var codexOn = true
    @AppStorage(K.shortSec) private var shortSec = 20.0
    @AppStorage(K.repeatMin) private var repeatMin = 2.0
    @AppStorage(K.repeatCount) private var repeatCount = 3
    @AppStorage(K.quietAll) private var quietAll = false
    @AppStorage(K.restJustDone) private var restJustDone = 5.0
    @AppStorage(K.restDoze) private var restDoze = 30.0
    @AppStorage(K.restSleep) private var restSleep = 120.0
    @AppStorage("session.contentLevel") private var contentLevel = "project"
    @State private var levelNote: String?
    @State private var muted = SessionAlerts.list(K.mutedProjects)
    @State private var hidden = SessionAlerts.list(K.hiddenProjects)

    var body: some View {
        Form {
            Section {
                ForEach(SessionAlerts.kinds, id: \.type) { k in
                    KindRow(type: k.type, name: k.name)
                }
            } header: {
                Text("每种状态")
            } footer: {
                Text("点名字试一下手机上的震动。这里只管手机；连着 Apple Watch 时，任务完成、等你批准、卡住、出错也会在手表上提醒，灵动岛显示正在跑和等你的任务数。")
            }

            Section("工具") {
                Toggle("Claude Code", isOn: $claudeOn)
                Toggle("Codex", isOn: $codexOn)
            }

            Section {
                Picker("短任务不提醒", selection: $shortSec) {
                    Text("10 秒以内").tag(10.0)
                    Text("20 秒以内").tag(20.0)
                    Text("1 分钟以内").tag(60.0)
                    Text("都提醒").tag(0.0)
                }
                Picker("没处理时再提醒", selection: $repeatCount) {
                    Text("不重复").tag(0)
                    Text("最多 3 次").tag(3)
                    Text("一直提醒").tag(-1)
                }
                if repeatCount != 0 {
                    Picker("间隔", selection: $repeatMin) {
                        Text("1 分钟").tag(1.0)
                        Text("2 分钟").tag(2.0)
                        Text("5 分钟").tag(5.0)
                    }
                }
                Toggle("夜里全部静音", isOn: $quietAll)
            } footer: {
                Text("问一句答一句的短对话只让眼睛动一下，不震。夜里（23 点到 7 点）默认只有“需要你操作”和“出错”会震。单击眼睛表示“知道了”，停止重复提醒。")
            }

            Section {
                Picker("屏幕上显示", selection: $contentLevel) {
                    Text("只显示工具").tag("tool")
                    Text("项目和动作").tag("project")
                    Text("详细（含命令）").tag("detail")
                }
                .onChange(of: contentLevel) { _, v in
                    Task { levelNote = await client.setContentLevel(v) ?? String(localized: "已改，电脑按这个档位往外发", bundle: AppLang.bundle) }
                }
            } header: {
                Text("隐私")
            } footer: {
                Text(levelNote ?? String(localized: "这个档位存在电脑上：没选“详细”时，命令和文件名不会离开电脑。你提的问题原文任何档位都不发。", bundle: AppLang.bundle))
            }

            Section {
                Stepper("刚忙完：\(Int(restJustDone)) 分钟", value: $restJustDone, in: 1...30)
                Stepper("打瞌睡：空闲 \(Int(restDoze)) 分钟后", value: $restDoze, in: 10...120, step: 5)
                Stepper("睡觉：空闲 \(Int(restSleep)) 分钟后", value: $restSleep, in: 30...480, step: 30)
            } header: {
                Text("休息")
            } footer: {
                Text("电脑上没有任务在跑时，眼睛按空闲多久慢慢犯困；有任务开工会立刻惊醒。碰一下会醒 2 分钟。")
            }

            if !muted.isEmpty || !hidden.isEmpty {
                Section("静音和隐藏的项目") {
                    ForEach(muted.union(hidden).sorted(), id: \.self) { p in
                        HStack {
                            Text(p)
                            Spacer()
                            Text(hidden.contains(p) ? "已隐藏" : "已静音").foregroundStyle(.secondary)
                            Button("恢复") {
                                muted.remove(p); hidden.remove(p)
                                SessionAlerts.setList(K.mutedProjects, muted)
                                SessionAlerts.setList(K.hiddenProjects, hidden)
                            }
                            .buttonStyle(.borderless)
                        }
                    }
                }
            }
        }
        .navigationTitle("AI 任务提醒")
    }

    private struct KindRow: View {
        let type: String
        let name: String
        @AppStorage private var vibrate: Bool
        @AppStorage private var sound: Bool

        init(type: String, name: String) {
            self.type = type
            self.name = name
            let d = SessionAlerts.kinds.first { $0.type == type }
            _vibrate = AppStorage(wrappedValue: d?.vibrate ?? true, K.vibrate(type))
            _sound = AppStorage(wrappedValue: d?.sound ?? false, K.sound(type))
        }

        var body: some View {
            HStack {
                Button(name) { preview() }.foregroundStyle(.primary)
                Spacer()
                Toggle("震动", isOn: $vibrate).labelsHidden()
                Image(systemName: "iphone.radiowaves.left.and.right").foregroundStyle(.secondary)
                Toggle("声音", isOn: $sound).labelsHidden()
                Image(systemName: "speaker.wave.2").foregroundStyle(.secondary)
            }
        }

        private func preview() {
            let h = Haptics.shared
            switch type {
            case "started": h.taskStarted()
            case "done": h.taskDone()
            case "aborted": h.taskAborted()
            case "needsAction": h.taskNeedsPermission()
            case "stalled": h.taskStalled()
            case "failed": h.taskFailed()
            default: break
            }
        }
    }
}
