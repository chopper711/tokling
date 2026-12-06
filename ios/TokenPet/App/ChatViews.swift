import SwiftUI

// 手机发起的对话页（消息列表、待批准、输入框）。新对话页在 ChatComposeView.swift。
// 底层逻辑都在 ControlFeed / ControlClient，这里只管显示和按钮。

/// 只按 key 算哈希：相等的两个 key 一定相同，和自动生成的 == 一致
extension ManagedChat: Hashable {
    func hash(into h: inout Hasher) { h.combine(key) }
}

/// 会话列表里 push 的页面
enum ChatRoute: Hashable {
    case new
    case chat(ManagedChat)
    /// 会话列表里的引导卡片、"只能批准"提示框推进来的遥控设置页
    case control
    /// 接着聊电脑上的会话：先说一句
    case adopt(AdoptTarget)
}

enum ChatText {
    static func toolName(_ tool: String) -> String {
        AgentTools.name(tool)
    }

    /// 录屏模式下对话标题也是正文，打码
    static func title(_ chat: ManagedChat) -> String {
        Privacy.on || chat.title.isEmpty ? String(localized: "对话", bundle: AppLang.bundle) : chat.title
    }

    /// 项目 · 工具；从电脑上复制出来的再说一句
    static func subtitle(_ chat: ManagedChat) -> String {
        var parts = [Privacy.project(chat.project) ?? chat.project, toolName(chat.tool)]
        if chat.forked == true, let note = AdoptFlow.originNote(chat) { parts.append(note) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 回复正文的 Markdown：只认行内语法（粗体、代码、链接），保留换行；解析失败就是纯文本
    static func rich(_ s: String) -> AttributedString {
        (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(s)
    }

    static var masked: String { String(localized: "（录屏模式下不显示）", bundle: AppLang.bundle) }

    /// 录屏模式下这条 system 文字能不能原样显示：只放行小助手的几句固定文案，
    /// 其余（可能带出错原文、路径、命令输出）一律打码
    static func systemAllowedWhenRecording(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // 小助手按手机语言出这几句，中英文都认
        if isStopped(t) || t == "电脑上关掉了遥控" || t.lowercased().hasPrefix("remote control was turned off") { return true }
        if t.hasPrefix("小助手重启了") || t.lowercased().hasPrefix("the helper restarted") || t.lowercased().hasPrefix("helper restarted") { return true }
        return t.wholeMatch(of: /还有 ?\d+ ?条消息没有发出/) != nil
            || t.wholeMatch(of: /(?i)\d+ (more )?messages? (weren't|were not|wasn't|was not|not) sent\.?/) != nil
    }

    /// 这条 system 文字是不是“已停止”（小助手出的可能是中文或英文，手机自己补的按当前语言）
    static func isStopped(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return t == "已停止" || t.lowercased() == "stopped" || t == String(localized: "已停止", bundle: AppLang.bundle)
    }

    /// 回复正文按围栏代码块切成段：``` 开头的行到下一个 ``` 行之间是代码（围栏行和语言名不要），
    /// 没闭合的围栏一直算到末尾。代码块以外的部分原样留给行内 Markdown 解析；只剩空白的文字段丢掉
    static func segments(_ s: String) -> [ChatSegment] {
        var out: [ChatSegment] = []
        var buf: [Substring] = []
        var inCode = false
        func flush() {
            let joined = buf.joined(separator: "\n")
            if inCode {
                out.append(.code(joined))
            } else if !joined.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                out.append(.text(joined))
            }
            buf = []
        }
        for line in s.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.drop(while: { $0 == " " || $0 == "\t" }).hasPrefix("```") {
                flush()
                inCode.toggle()
            } else {
                buf.append(line)
            }
        }
        if inCode || !buf.isEmpty { flush() }
        return out
    }
}

/// 回复正文的一段：普通文字（走行内 Markdown）或围栏代码块
enum ChatSegment: Equatable {
    case text(String)
    case code(String)
}

// MARK: - 会话列表里的一行

struct ChatRow: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画
    let chat: ManagedChat

    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(Color(hex: ToolColor.hex(chat.tool))).frame(width: 9, height: 9)
            VStack(alignment: .leading, spacing: 2) {
                Text(ChatText.title(chat)).font(.body.weight(.semibold)).lineLimit(1)
                HStack(spacing: 4) {
                    if chat.fromPC { PCBadge(forked: chat.forked == true, color: .secondary) }
                    Text(ChatText.subtitle(chat)).lineLimit(1)
                }
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 6)
            if chat.running {
                HStack(spacing: 4) {
                    ProgressView().controlSize(.mini)
                    Text("在干活").font(.caption)
                }
                .foregroundStyle(.secondary)
            } else {
                Text(Fmt.ago(parseISODate(chat.updatedAt))).font(.caption).foregroundStyle(.secondary)
            }
        }
        .foregroundStyle(.primary)
    }
}

// MARK: - 对话页

/// 对话页：顶上状态胶囊，中间是回复（整宽 Markdown）、工具步骤（可展开看输出 / diff）、插在流里的批准卡片，
/// 底下输入框（运行中发送键旁边是醒目的停止键）。在底部时跟着新内容走，往上翻了就不抢，右下角给"↓ 最新"
struct ChatView: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画
    @AppStorage("theme") private var themeId = Theme.neon.id
    @EnvironmentObject private var control: ControlClient
    @ObservedObject private var feed: ControlFeed
    @Environment(\.dismiss) private var dismiss

    private let initial: ManagedChat

    @State private var draft = ""
    @State private var sending = false
    @State private var sendError: String?
    @State private var stopping = false
    @State private var loading = true
    /// 进页面拉消息没拉到：空列表时显示"没拉到消息"和「重试」，而不是"还没有消息"
    @State private var loadFailed = false
    @State private var atBottom = true
    @State private var dragging = false
    /// 用户在滑（按着或者松手后还在惯性滚）；iOS 17 不知道，当作一直在滑
    @State private var userScrolling = true
    @State private var viewportHeight: CGFloat = 0
    @State private var confirmDelete = false
    @State private var deleting = false
    /// 手动点过的展开 / 收起：步骤按 n，组按第一步的 n。没点过的按默认（在跑的命令展开，跑完收起）
    @State private var stepOverride: [Int: Bool] = [:]
    @State private var groupOverride: [Int: Bool] = [:]
    /// 这页里改过的模型 / 强度：从下一条消息起生效；nil = 没改过，用小助手报的当前值
    @State private var nextChoice: ModelChoice?
    /// 这页里改过的权限模式：从下一条消息起生效；nil = 没改过，用会话当前的 mode
    @State private var nextMode: ChatMode?
    @State private var showModels = false
    /// 本页里点过 × 关掉的模型不一致提醒 key（和 UserDefaults 同步，触发即时重画）
    @State private var dismissedMismatch: Set<String> = []
    @FocusState private var focused: Bool
    /// 对话上面「之前聊的」（电脑上的会话记录，只读）：从哪拉、拉到的、在不在拉、拉失败没有
    @State private var earlierSource: ChatEarlier.Source?
    @State private var earlier = PCHistoryState()
    @State private var loadingEarlier = false
    @State private var earlierFailed = false
    /// 往前翻了一页后要停在哪（原来最上面那条），不跳到新拉的最顶上
    @State private var earlierAnchor: String?

    private static let bottomID = "chat.bottom"
    #if DEBUG
    /// 截图用：-chatExpand 1 默认全部展开
    private static let expandAll = UserDefaults.standard.bool(forKey: "chatExpand")
    #else
    private static let expandAll = false
    #endif

    init(chat: ManagedChat, feed: ControlFeed) {
        self.initial = chat
        self.feed = feed
    }

    /// 列表里的最新状态（running、标题）优先
    private var chat: ManagedChat { feed.chats.first { $0.key == initial.key } ?? initial }
    private var p: ChatPalette { ChatPalette(theme: Theme.byId(themeId)) }
    private var list: [ChatItem] { feed.items[initial.key] ?? [] }
    private var approvals: [Approval] {
        PendingApprovals.list(feed, control).filter { $0.sessionKey == initial.key }
    }
    /// 小助手能给完整输出（第二版）；演示也算
    private var stream: Bool { control.isDemo || control.helperClient.caps.contains("chatStream") }
    private var picker: Bool { control.has(ChatCaps.picker) }
    private var canBypass: Bool { control.has(ChatCaps.bypassMode) }

    /// 列表尾巴变了就该考虑滚到底
    private struct Tail: Equatable {
        var count: Int
        var lastN: Int?
        var lastStatus: String?
        var lastLength: Int
        var lastDetail: Int
        var approvals: Int
        var running: Bool
    }

    private var tail: Tail {
        Tail(count: list.count, lastN: list.last?.n, lastStatus: list.last?.status,
             lastLength: list.last?.text.count ?? 0, lastDetail: list.last?.detail?.count ?? 0,
             approvals: approvals.count, running: chat.running)
    }

    var body: some View {
        let c = chat
        let p = p
        let earlierShown = earlier.loaded && !earlier.items.isEmpty
        let blocks = ChatEarlier.phoneBlocks(ChatFlow.blocks(list, approvals: approvals, decided: feed.decided[initial.key] ?? []), earlierShown: earlierShown)
        // 状态胶囊、消息、输入框上下排开：输入框不盖在列表上，滚到底就是真的到底
        ScrollViewReader { proxy in
          VStack(spacing: 0) {
            StatusPill(status: ChatStatus.of(running: c.running, items: list, pending: approvals.count), p: p)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
                .zIndex(1)
            if let hint = originHint(c) {
                HStack(spacing: 5) {
                    Image(systemName: c.forked == true ? "desktopcomputer.and.arrow.down" : "arrow.triangle.2.circlepath")
                        .font(.system(size: 10, weight: .semibold))
                    Text(ChatText.rich(hint))
                }
                .font(.system(size: 11))
                .foregroundStyle(p.dim)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 20)
                .padding(.bottom, 4)
            }
            if let mismatch = activeMismatch(c) {
                ModelMismatchBanner(
                    activeModel: ChatModels.activeModelLabel(for: c) ?? "",
                    mismatch: mismatch,
                    p: p,
                    onSwitch: mismatch.pickId.map { id in { switchToModel(id, chat: c) } },
                    onDismiss: { dismissMismatch(c, mismatch) }
                )
                .frame(maxWidth: SheetLayout.maxContentWidth)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .padding(.bottom, 6)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
            ScrollView {
                // 不用 LazyVStack：懒加载时底部哨兵的位置不准，scrollTo 滚不到真正的底
                VStack(alignment: .leading, spacing: 16) {
                    earlierSection(c, p: p)
                    messages(c, blocks: blocks, earlierShown: earlierShown, p: p)
                    Color.clear.frame(height: 1).id(Self.bottomID)
                        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .scrollView).minY } action: { y in
                            let near = ChatScroll.nearBottom(sentinelMinY: y, viewportHeight: viewportHeight)
                            let next = ChatScroll.nextAtBottom(current: atBottom, near: near, userScrolling: userScrolling)
                            if next != atBottom { atBottom = next }
                        }
                        .onDisappear {
                            // 新内容把底部挤出去不算离开底部，只有手指滑走才算
                            atBottom = ChatScroll.nextAtBottom(current: atBottom, near: false, userScrolling: userScrolling)
                        }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 12)
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { viewportHeight = $0 }
            .chatScrollAnchors()
            .trackDragging($dragging, scrolling: $userScrolling)
            .scrollDismissesKeyboard(.interactively)
            .overlay(alignment: .top) {
                // 列表顶上往下淡出一点，滚上去的内容不是硬切
                LinearGradient(colors: [p.theme.bgTop, p.theme.bgTop.opacity(0)], startPoint: .top, endPoint: .bottom)
                    .frame(height: 12)
                    .allowsHitTesting(false)
            }
            .overlay(alignment: .bottomTrailing) {
                if ChatScroll.showJump(atBottom: atBottom, blockCount: blocks.count) {
                    Button {
                        Haptics.shared.tick()
                        scrollToBottom(proxy)
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "arrow.down").font(.system(size: 11, weight: .bold))
                            Text("最新").font(.system(size: 12, weight: .bold))
                        }
                        .foregroundStyle(p.onAccent)
                        .padding(.horizontal, 12)
                        .frame(height: 30)
                        .background(Capsule().fill(p.accent))
                        .shadow(color: .black.opacity(0.35), radius: 6, y: 2)
                    }
                    .buttonStyle(.plain)
                    .padding(.trailing, 16)
                    .padding(.bottom, 10)
                    .transition(.scale(scale: 0.8).combined(with: .opacity))
                }
            }
            .animation(.easeOut(duration: 0.18), value: atBottom)
            .onChange(of: tail) { old, new in
                let mine = new.count > old.count && list.last?.role == "user"
                if ChatScroll.shouldFollow(atBottom: atBottom, dragging: dragging, mine: mine) {
                    scrollToBottom(proxy, animated: new.count != old.count)
                }
            }
            .onChange(of: focused) { _, f in
                // 键盘弹出来时列表跟着上移
                if f && atBottom {
                    Task {
                        try? await Task.sleep(nanoseconds: 300_000_000)
                        scrollToBottom(proxy)
                    }
                }
            }
            .onChange(of: earlier) { old, new in
                if let a = earlierAnchor {
                    // 往前翻了一页：停在原来最上面那条
                    earlierAnchor = nil
                    proxy.scrollTo(a, anchor: .top)
                } else if !old.loaded, new.loaded, !dragging {
                    // 第一次拉到：内容加在上面，接着停在最新的
                    Task {
                        try? await Task.sleep(nanoseconds: 50_000_000)
                        scrollToBottom(proxy, animated: false)
                    }
                }
            }
            .onChange(of: loading) { _, l in
                if !l {
                    Task {
                        try? await Task.sleep(nanoseconds: 50_000_000)
                        scrollToBottom(proxy, animated: false)
                    }
                }
            }
            inputBar(c, proxy: proxy, p: p)
          }
          .background(p.background)
        }
        .navigationTitle(ChatText.title(c))
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(p.theme.bgTop, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 1) {
                    Text(ChatText.title(c)).font(.system(size: 15, weight: .bold)).foregroundStyle(p.text).lineLimit(1)
                    HStack(spacing: 5) {
                        Circle().fill(Color(hex: ToolColor.hex(c.tool))).frame(width: 6, height: 6)
                        Text(ChatText.subtitle(c)).font(.system(size: 11)).foregroundStyle(p.dim).lineLimit(1)
                    }
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    Button(role: .destructive) { confirmDelete = true } label: {
                        Label("删除对话", systemImage: "trash")
                    }
                } label: {
                    if deleting { ProgressView() } else { Image(systemName: "ellipsis.circle") }
                }
                .disabled(deleting || feed.remoteOff)
            }
        }
        .confirmationDialog("删除这个对话？", isPresented: $confirmDelete, titleVisibility: .visible) {
            Button("删除对话", role: .destructive) { delete() }
            Button("取消", role: .cancel) {}
        } message: {
            Text("电脑上正在跑的会停下，这个对话的记录也一起删掉。")
        }
        .task(id: initial.key) {
            loading = true
            loadFailed = !(await feed.open(initial.key))
            loading = false
            // 对话拉完再看要不要拉「之前聊的」
            earlierSource = ChatEarlier.source(chat, listEmpty: list.isEmpty, loaded: !loadFailed, mode: earlierMode)
            await loadEarlier(older: false)
            #if DEBUG
            // 截图用：-chatAuto 1 进来后自动发一句（演示里看对账插进来的内容、"没发出"）
            if UserDefaults.standard.bool(forKey: "chatAuto"), chat.fromPC, chat.forked != true {
                try? await Task.sleep(nanoseconds: 4_000_000_000)
                if !chat.running, !(feed.items[initial.key] ?? []).contains(where: ChatFailed.isFailed) {
                    draft = String(localized: "列表页也换成骨架屏", bundle: AppLang.bundle)
                    sendNow()
                }
            }
            #endif
        }
        .onDisappear { feed.close(initial.key) }
        .onChange(of: chat.mode) { _, m in
            if nextMode?.rawValue == m { nextMode = nil }
        }
        .task(id: initial.tool) { if picker { await feed.loadModels(tool: initial.tool) } }
        .sheet(isPresented: $showModels) {
            ModelPickerSheet(tool: c.tool, theme: p.theme, choice: Binding(
                get: { ChatModels.current(next: nextChoice, chat: c) },
                set: { v in
                    nextChoice = v
                    ChatModels.save(v, tool: c.tool)
                }
            ), note: String(localized: "从下一条消息起生效，已经在跑的这一轮不变。", bundle: AppLang.bundle))
        }
    }

    /// 顶上的小字：接管电脑会话的说回电脑怎么看，复制出来的说原来的不受影响
    private func originHint(_ c: ManagedChat) -> String? {
        if Privacy.on { return nil }
        if c.fromPC, c.forked == true { return String(localized: "复制自电脑上的对话，电脑上原来那个不受影响", bundle: AppLang.bundle) }
        return AdoptFlow.resumeHint(c)
    }

    private func activeMismatch(_ c: ManagedChat) -> ModelMismatch? {
        guard let m = ModelMismatchFlow.visible(for: c, nextChoice: nextChoice) else { return nil }
        let k = ModelMismatchFlow.dismissKey(sessionKey: c.key, pcModel: m.pcModel)
        return dismissedMismatch.contains(k) ? nil : m
    }

    /// 点「改用 {pcModelName}」：和模型胶囊选模型同一套逻辑，设置 nextChoice，提示条立即消失
    private func switchToModel(_ pickId: String, chat c: ManagedChat) {
        Haptics.shared.button()
        let picked = ModelMismatchFlow.choice(for: pickId, in: feed.modelLists[c.tool])
        withAnimation(.easeOut(duration: 0.18)) {
            nextChoice = picked
        }
        ChatModels.save(picked, tool: c.tool)
    }

    private func dismissMismatch(_ c: ManagedChat, _ m: ModelMismatch) {
        Haptics.shared.tick()
        let k = ModelMismatchFlow.dismissKey(sessionKey: c.key, pcModel: m.pcModel)
        ModelMismatchFlow.dismiss(sessionKey: c.key, pcModel: m.pcModel)
        withAnimation(.easeOut(duration: 0.18)) {
            _ = dismissedMismatch.insert(k)
        }
    }

    // MARK: 之前聊的

    private var earlierMode: PCHistoryFlow.Mode {
        PCHistoryFlow.mode(tool: initial.tool, caps: control.helperClient.caps, isDemo: control.isDemo, state: control.state)
    }

    /// 拉「之前聊的」：older 为假拉接手前最近的一页，为真再往前翻一页
    private func loadEarlier(older: Bool) async {
        guard let src = earlierSource, !loadingEarlier else { return }
        let before = older ? PCHistoryFlow.before(earlier) : src.before
        if older, before == nil { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let page = try await control.pcHistory(key: src.key, title: chat.title, before: before)
            earlierFailed = false
            if older {
                earlierAnchor = ChatFlow.blocks(ChatEarlier.shift(earlier.items), approvals: [], decided: []).first?.id
                earlier = PCHistoryFlow.applyOlder(earlier, page)
            } else {
                earlier = PCHistoryState(items: page.items, more: page.more, total: page.total ?? 0, loaded: true)
            }
        } catch {
            earlierFailed = true
        }
    }

    /// 对话上面：往前翻的按钮、之前聊的（压暗、只读）、分隔线；没拉到时一行重试
    @ViewBuilder private func earlierSection(_ c: ManagedChat, p: ChatPalette) -> some View {
        if earlierSource != nil {
            if earlierFailed || (earlier.loaded && earlier.more) || (loadingEarlier && earlier.loaded) {
                Button {
                    Haptics.shared.tick()
                    Task { await loadEarlier(older: earlier.loaded) }
                } label: {
                    HStack(spacing: 6) {
                        if loadingEarlier { ProgressView().controlSize(.small).tint(p.accent) }
                        else { Image(systemName: earlierFailed ? "arrow.clockwise" : "arrow.up.circle").font(.system(size: 12, weight: .semibold)) }
                        Text(earlierFailed ? "之前的对话没拉到，点这里重试" : "加载更早的对话").font(.system(size: 12.5, weight: .semibold))
                    }
                    .foregroundStyle(p.accent)
                    .padding(.horizontal, 14)
                    .frame(height: 30)
                    .background(Capsule().fill(p.raised))
                }
                .buttonStyle(.plain)
                .disabled(loadingEarlier)
                .frame(maxWidth: .infinity)
            } else if loadingEarlier {
                ProgressView().tint(p.accent).frame(maxWidth: .infinity)
            }
            if earlier.loaded, !earlier.items.isEmpty {
                let eb = ChatFlow.blocks(ChatEarlier.shift(earlier.items), approvals: [], decided: [])
                ForEach(eb, id: \.id) { b in
                    block(b, tool: c.tool, masked: Privacy.on, p: p)
                        .opacity(0.7)
                        .id(b.id)
                }
                PCDivider(p: p)
            }
        }
    }

    // MARK: 消息列表

    @ViewBuilder private func messages(_ c: ManagedChat, blocks: [ChatBlock], earlierShown: Bool, p: ChatPalette) -> some View {
        let masked = Privacy.on
        if blocks.isEmpty && !earlierShown {
            VStack(spacing: 10) {
                if loading {
                    ProgressView().tint(p.accent)
                } else if loadFailed {
                    Text("没拉到消息").font(.subheadline).foregroundStyle(p.dim)
                    Button("重试") { retryLoad() }
                        .buttonStyle(.bordered)
                        .tint(p.accent)
                } else {
                    Text("还没有消息").font(.subheadline).foregroundStyle(p.dim)
                }
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 60)
        }
        // 接过来的对话：分隔线前面是电脑上的上文，压暗一点
        let cut = AdoptFlow.dividerIndex(blocks)
        ForEach(Array(blocks.enumerated()), id: \.element.id) { i, b in
            block(b, tool: c.tool, masked: masked, p: p)
                .opacity(cut.map { i < $0 } == true ? 0.7 : 1)
                .id(b.id)
        }
        if showTyping(c, blocks: blocks) {
            HStack(spacing: 8) {
                TypingDots(color: p.accent)
                Text("\(ChatText.toolName(c.tool)) 在想…").font(.system(size: 12.5)).foregroundStyle(p.dim)
            }
            .padding(.leading, 2)
            .transition(.opacity)
        }
    }

    /// 在跑、末尾又没有正在吐的回复 / 正在跑的步骤 / 待批准：补一行"在想"
    private func showTyping(_ c: ManagedChat, blocks: [ChatBlock]) -> Bool {
        guard c.running, !list.contains(where: { $0.role == "activity" && $0.status == "running" }) else { return false }
        switch blocks.last {
        case let .reply(it): return it.streaming != true
        case let .steps(items): return !items.contains { $0.status == "running" }
        case .approval: return false
        default: return true
        }
    }

    @ViewBuilder private func block(_ b: ChatBlock, tool: String, masked: Bool, p: ChatPalette) -> some View {
        switch b {
        case let .user(it):
            UserBubble(item: it, masked: masked, p: p) {
                // 点"没发出"：原话放回输入框，已经有字就接在后面
                Haptics.shared.tick()
                draft = ChatFailed.restore(it.text, into: draft)
                focused = true
            }
        case let .reply(it):
            if masked {
                Text(ChatText.masked).italic().font(.system(size: 15)).foregroundStyle(p.dim)
            } else {
                ReplyView(item: it, p: p)
            }
        case let .steps(items):
            let gid = items.first?.n ?? 0
            let open = groupOverride[gid] ?? (Self.expandAll || ChatSteps.groupAutoOpen(items))
            StepsGroup(items: items, open: open, stream: stream, masked: masked, p: p,
                       isExpanded: { it in ChatSteps.isExpanded(it, override: stepOverride[it.n] ?? (Self.expandAll ? true : nil)) },
                       onToggleGroup: {
                           withAnimation(.easeInOut(duration: 0.22)) { groupOverride[gid] = !open }
                       },
                       onToggleStep: { it in
                           let now = ChatSteps.isExpanded(it, override: stepOverride[it.n] ?? (Self.expandAll ? true : nil))
                           withAnimation(.easeInOut(duration: 0.22)) { stepOverride[it.n] = !now }
                       })
                .animation(.easeInOut(duration: 0.25), value: items.map(\.status))
        case let .system(it) where AdoptFlow.isDivider(it):
            PCDivider(p: p)
        case let .system(it) where AdoptFlow.isLaterDivider(it):
            PCDivider(later: true, p: p)
        case let .system(it):
            let hidden = masked && !ChatText.systemAllowedWhenRecording(it.text)
            Text(hidden ? ChatText.masked : it.text)
                .font(.system(size: 12))
                .foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 12)
                .padding(.vertical, 5)
                .background(Capsule().fill(p.raised))
                .frame(maxWidth: .infinity)
        case let .approval(a):
            InlineApprovalCard(approval: a, feed: feed, p: p)
                .transition(.asymmetric(insertion: .scale(scale: 0.96).combined(with: .opacity), removal: .opacity))
        case let .decided(d):
            DecidedLine(decided: d, masked: masked, p: p)
                .transition(.opacity)
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy, animated: Bool = true) {
        if animated {
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(Self.bottomID, anchor: .bottom) }
        } else {
            proxy.scrollTo(Self.bottomID, anchor: .bottom)
        }
    }

    // MARK: 输入框

    private func inputBar(_ c: ManagedChat, proxy: ScrollViewProxy, p: ChatPalette) -> some View {
        let empty = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let off = feed.remoteOff
        return VStack(alignment: .leading, spacing: 8) {
            if (picker || canBypass) && !off {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        if picker {
                            ModelCapsule(choice: ChatModels.current(next: nextChoice, chat: c), list: feed.modelLists[c.tool],
                                         activeModel: ChatModels.activeModelLabel(for: c), p: p, compact: true) { showModels = true }
                        }
                        if canBypass {
                            ModeCapsule(mode: ChatModes.current(next: nextMode, chat: c), canBypass: true, p: p, compact: true) { m in
                                nextMode = m.rawValue == c.mode ? nil : m
                            }
                        }
                        if nextChoice != nil || nextMode != nil {
                            Text("下一条起生效").font(.system(size: 10.5)).foregroundStyle(p.dim)
                        }
                    }
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                }
            }
            if off {
                Label("电脑上关掉了遥控。到「设置 → 遥控」点「开始设置」，电脑上点「允许」就能接着聊。", systemImage: "pause.circle")
                    .font(.system(size: 12))
                    .foregroundStyle(p.dim)
            }
            if let sendError {
                HStack(alignment: .top, spacing: 5) {
                    Image(systemName: "exclamationmark.circle.fill")
                    Text(sendError)
                    Spacer(minLength: 0)
                    Button {
                        self.sendError = nil
                    } label: {
                        Image(systemName: "xmark").font(.caption2.weight(.bold))
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(p.dim)
                }
                .font(.system(size: 12))
                .foregroundStyle(p.warn)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField(c.running ? "AI 在干活，也可以接着说…" : "接着说…", text: $draft, axis: .vertical)
                    .font(.system(size: 15.5))
                    .foregroundStyle(p.text)
                    .lineLimit(1...6)
                    .focused($focused)
                    .disabled(off)
                    .frame(minHeight: 22)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(p.raised))
                .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(focused ? p.accent.opacity(0.5) : p.line, lineWidth: 1))
                .contentShape(Rectangle())
                .onTapGesture { focused = true }

                if c.running {
                    Button { stop() } label: {
                        ZStack {
                            Circle().fill(p.warn)
                            if stopping {
                                ProgressView().tint(.white)
                            } else {
                                RoundedRectangle(cornerRadius: 3).fill(.white).frame(width: 13, height: 13)
                            }
                        }
                        .frame(width: 42, height: 42)
                        .shadow(color: p.warn.opacity(0.5), radius: 6)
                    }
                    .buttonStyle(.plain)
                    .disabled(stopping || off)
                    .accessibilityLabel("停止")
                }
                if !c.running || !empty {
                    Button { send(proxy) } label: {
                        ZStack {
                            Circle().fill(empty || off ? p.dim.opacity(0.3) : p.accent)
                            if sending {
                                ProgressView().tint(p.onAccent)
                            } else {
                                Image(systemName: "arrow.up").font(.system(size: 17, weight: .bold)).foregroundStyle(p.onAccent)
                            }
                        }
                        .frame(width: 42, height: 42)
                    }
                    .buttonStyle(.plain)
                    .disabled(empty || sending || off)
                    .accessibilityLabel("发送")
                }
            }
            .animation(.easeInOut(duration: 0.2), value: c.running)
        }
        .padding(.horizontal, 12)
        .frame(maxWidth: SheetLayout.maxContentWidth) // 横屏时和上面的消息对齐成一栏，底色照样铺满
        .frame(maxWidth: .infinity)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .background(
            p.theme.bgBottom
                .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
                .ignoresSafeArea()
        )
    }

    // MARK: 操作

    private func send(_ proxy: ScrollViewProxy) {
        scrollToBottom(proxy)
        sendNow()
    }

    private func sendNow() {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, !sending, !feed.remoteOff else { return }
        Haptics.shared.button()
        draft = ""
        sendError = nil
        sending = true
        let sentMode = canBypass ? nextMode : nil
        Task {
            if let e = await feed.send(initial.key, text, choice: picker ? nextChoice : nil, mode: sentMode?.rawValue) {
                sendError = e
                // 把刚才打的字放回去；这段时间又打了新字就接在后面
                draft = draft.isEmpty ? text : text + "\n" + draft
                Haptics.shared.warning()
            } else if sentMode != nil, nextMode == sentMode {
                nextMode = nil
            }
            sending = false
        }
    }

    /// 重拉一次消息：先关掉刚才那次再开，打开计数不变
    private func retryLoad() {
        Haptics.shared.button()
        loading = true
        Task {
            feed.close(initial.key)
            loadFailed = !(await feed.open(initial.key))
            loading = false
        }
    }

    private func stop() {
        Haptics.shared.button()
        stopping = true
        Task {
            if let e = await feed.interrupt(initial.key) {
                sendError = e
                Haptics.shared.warning()
            }
            stopping = false
        }
    }

    private func delete() {
        guard !feed.remoteOff else { return }
        Haptics.shared.button()
        deleting = true
        Task {
            let e = await feed.delete(initial.key)
            deleting = false
            if let e {
                sendError = e
                Haptics.shared.warning()
            } else {
                dismiss()
            }
        }
    }
}

private extension View {
    /// 内容少时从上往下排、一打开就在最底下（iOS 18 起系统能分开设；iOS 17 靠打开后手动滚到底）
    @ViewBuilder func chatScrollAnchors() -> some View {
        if #available(iOS 18.0, *) {
            self.defaultScrollAnchor(.top, for: .alignment)
                .defaultScrollAnchor(.bottom, for: .initialOffset)
        } else {
            self
        }
    }

    /// 手指按着在滑：iOS 18 起能知道，这时新内容不抢滚动
    @ViewBuilder func trackDragging(_ dragging: Binding<Bool>, scrolling: Binding<Bool>) -> some View {
        if #available(iOS 18.0, *) {
            self
                .onAppear { scrolling.wrappedValue = false }
                .onScrollPhaseChange { _, phase in
                    dragging.wrappedValue = phase == .interacting
                    scrolling.wrappedValue = phase == .interacting || phase == .decelerating
                }
        } else {
            self
        }
    }
}

// MARK: - 一条消息

/// 实际模型和电脑上不一致时的顶部黄色提示条
private struct ModelMismatchBanner: View {
    let activeModel: String
    let mismatch: ModelMismatch
    let p: ChatPalette
    let onSwitch: (() -> Void)?
    let onDismiss: () -> Void

    var body: some View {
        let pcName = mismatch.displayName
        let curName = activeModel.isEmpty ? "—" : activeModel
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 7) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(p.gold)
                    .padding(.top, 1)
                Text(String(localized: "这次用的是 \(curName)，电脑上用的是 \(pcName)", bundle: AppLang.bundle))
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(p.text)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                Button(action: onDismiss) {
                    Image(systemName: "xmark")
                        .font(.system(size: 10.5, weight: .bold))
                        .foregroundStyle(p.dim)
                        .frame(width: 24, height: 24)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("关闭")
            }
            if let old = mismatch.oldBin {
                Text(String(localized: "电脑上的小助手用的是旧版 Claude Code \(old.version)，本机还有 \(old.newer)。在电脑终端运行 claude update，或删掉旧版后重启 Tokling 小助手", bundle: AppLang.bundle))
                    .font(.system(size: 11.5))
                    .foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 20)
            }
            if let onSwitch {
                Button(action: onSwitch) {
                    Text(String(localized: "改用 \(pcName)", bundle: AppLang.bundle))
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(p.theme.isLight ? .white : p.theme.bgTop)
                        .padding(.horizontal, 12)
                        .frame(height: 26)
                        .background(Capsule().fill(p.gold))
                }
                .buttonStyle(.plain)
                .padding(.leading, 20)
                .padding(.top, 1)
            } else if mismatch.oldBin == nil {
                Text(String(localized: "点下方模型胶囊选 \(pcName)，或在电脑终端运行 claude update 后重启小助手", bundle: AppLang.bundle))
                    .font(.system(size: 11.5))
                    .foregroundStyle(p.dim)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.leading, 20)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 9)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(p.gold.opacity(p.theme.isLight ? 0.14 : 0.12)))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.gold.opacity(p.theme.isLight ? 0.45 : 0.35), lineWidth: 1))
    }
}

/// 自己发的：右边的气泡
struct UserBubble: View {
    let item: ChatItem
    var masked = false
    let p: ChatPalette
    /// 没发出去时点红色小标：把这句放回输入框；nil = 只看不能点
    var onRestore: (() -> Void)? = nil

    var body: some View {
        let pending = item.n < 0
        let failed = ChatFailed.isFailed(item)
        HStack(alignment: .center, spacing: 8) {
            Spacer(minLength: 56)
            if failed { failedTag }
            VStack(alignment: .trailing, spacing: 3) {
                Text(masked ? ChatText.masked : item.text)
                    .italic(masked)
                    .font(.system(size: 15.5))
                    .lineSpacing(2)
                    .foregroundStyle(p.text)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(
                        UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 6,
                                               topTrailingRadius: 18, style: .continuous)
                            .fill(p.accent.opacity(p.theme.isLight ? 0.14 : 0.17))
                    )
                    .overlay(
                        UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: 18, bottomTrailingRadius: 6,
                                               topTrailingRadius: 18, style: .continuous)
                            .stroke(p.accent.opacity(0.32), lineWidth: 1)
                    )
                    .textSelection(.enabled)
                if pending {
                    Text("发送中").font(.system(size: 10.5)).foregroundStyle(p.dim)
                }
            }
            .opacity(pending ? 0.55 : 1)
        }
    }

    private var failedTag: some View {
        let red = Color(hex: 0xFF4D4F)
        let label = HStack(spacing: 3) {
            Image(systemName: "exclamationmark.circle.fill").font(.system(size: 11, weight: .bold))
            Text("没发出").font(.system(size: 11, weight: .bold))
        }
        .foregroundStyle(red)
        .padding(.horizontal, 7)
        .frame(height: 22)
        .background(Capsule().fill(red.opacity(0.12)))
        .overlay(Capsule().stroke(red.opacity(0.4), lineWidth: 1))
        .fixedSize()
        return Group {
            if let onRestore {
                Button(action: onRestore) { label.contentShape(Capsule()) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("没发出，点了放回输入框")
            } else {
                label
            }
        }
    }
}

/// AI 的回复：不要气泡，整宽 Markdown。streaming 时文字一点点追上收到的全文（收到的是 150 毫秒一截），末尾闪光标
struct ReplyView: View {
    let item: ChatItem
    let p: ChatPalette
    /// 已经显示出来的字数；第一次出现时直接显示收到的全部
    @State private var shown: Int

    init(item: ChatItem, p: ChatPalette) {
        self.item = item
        self.p = p
        _shown = State(initialValue: item.text.count)
    }

    var body: some View {
        let streaming = item.streaming == true
        let total = item.text.count
        let text = streaming && shown < total ? String(item.text.prefix(shown)) : item.text
        MarkdownView(text: text, streaming: streaming, p: p)
            .textSelection(.enabled)
            .task(id: item.text) { await catchUp() }
    }

    private func catchUp() async {
        let target = item.text.count
        guard item.streaming == true else {
            shown = target
            return
        }
        if shown > target { shown = target }
        while shown < target, !Task.isCancelled {
            shown += max(1, (target - shown) / 4)
            try? await Task.sleep(nanoseconds: 32_000_000)
        }
    }
}

#if DEBUG
private func demoItem(_ n: Int, _ role: String, _ text: String, kind: String? = nil, status: String? = nil) -> ChatItem {
    ChatItem(n: n, at: "2026-11-26T10:00:00Z", role: role, text: text, kind: kind, status: status, clientMsgId: nil)
}

#Preview("对话零件") {
    let p = ChatPalette(theme: .neon)
    var run = demoItem(3, "activity", "npm test", kind: "shell", status: "running")
    run.detail = ControlDemo.liveOutput.joined(separator: "\n")
    run.detailKind = "output"
    var edit = demoItem(4, "activity", "src/components/LoginForm.tsx", kind: "edit", status: "ok")
    edit.detail = ControlDemo.fixDiff
    edit.detailKind = "diff"
    edit.durationMs = 820
    return ScrollView {
        VStack(alignment: .leading, spacing: 16) {
            UserBubble(item: demoItem(1, "user", "帮我看看为什么测试挂了"), p: p)
            ReplyView(item: demoItem(2, "assistant", ControlDemo.liveSummary), p: p)
            StepsGroup(items: [run, edit], open: true, stream: true, p: p, isExpanded: { _ in true })
        }
        .padding(16)
    }
    .background(p.background)
}
#endif
