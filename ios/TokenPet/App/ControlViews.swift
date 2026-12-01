import SwiftUI

/// 遥控页和会话列表引导卡片该显示什么：只看状态，抽出来好测
enum ControlGuide {
    /// 遥控页的几种页面
    enum Page: Equatable {
        /// 电脑那边不认这台手机了：去重新连接电脑
        case pairingLost
        /// 上次连上时支持遥控，现在连不上电脑
        case offline
        /// 电脑上的 Tokling 太旧，没有遥控
        case outdated
        /// 还没开通（电脑上关着遥控也算）：一个「开始设置」
        case start
        /// 旧版电脑端：要先在电脑上手动打开遥控，页面等着，打开了自动接着申请
        case switchOn
        /// 电脑上弹了确认框，等人点「允许」
        case waiting(code: String)
        /// 只能批准：主按钮是升级
        case approveOnly
        /// 可以对话：主按钮是开始新对话
        case full
    }

    static func page(_ state: ControlClient.State, pairingLost: Bool, waitingForHelper: Bool,
                     resumeScope: ControlScope?) -> Page {
        switch state {
        case .unsupported:
            if pairingLost { return .pairingLost }
            return waitingForHelper ? .offline : .outdated
        case .off:
            return resumeScope == nil ? .start : .switchOn
        case .notGranted:
            return .start
        case let .enrolling(code):
            return .waiting(code: code)
        case .granted(.approve):
            return .approveOnly
        case .granted(.full):
            return .full
        }
    }

    /// 会话列表顶上的引导卡片
    enum Card: Equatable {
        case hidden
        /// 还没开通：「开始设置」
        case setup
        /// 只能批准：「升级为可以对话」
        case upgrade
        /// 申请中：等电脑上点允许，点进去看数字
        case waiting
    }

    /// 电脑支持遥控、不是演示、还没到"可以对话"时才显示；连不上电脑（unsupported）时不打扰
    static func card(_ state: ControlClient.State, caps: Set<String>, isDemo: Bool) -> Card {
        guard !isDemo, caps.contains("control") else { return .hidden }
        switch state {
        case .off, .notGranted: return .setup
        case .enrolling: return .waiting
        case .granted(.approve): return .upgrade
        case .granted(.full), .unsupported: return .hidden
        }
    }

    /// 电脑报了工具清单，但 Claude Code、Codex、Antigravity 一个都没装。清单为空（旧版不报）不算
    static func noToolInstalled(_ tools: [String: ToolInfo]) -> Bool {
        !tools.isEmpty && !AgentTools.all.contains { tools[$0]?.installed == true }
    }

    /// 冷却还剩几秒；不在冷却里是 nil
    static func cooldownLeft(until: Date?, now: Date) -> Int? {
        guard let until else { return nil }
        let left = until.timeIntervalSince(now)
        return left > 0 ? Int(left.rounded(.up)) : nil
    }
}

/// 设置 → 遥控（会话列表的引导卡片也推到这里）：一步一步往下走，状态变了页面自己换。
/// 底层逻辑都在 ControlClient，这里只管显示和按钮。
struct ControlSettingsView: View {
    @ObservedObject var client: ControlClient
    @ObservedObject var feed: ControlFeed
    /// 「开始新对话」：从哪进来的就由谁决定怎么跳到新对话页；nil 时不显示这个按钮
    var onStartChat: (() -> Void)?
    @State private var confirmRevoke = false
    /// 刚取消过申请：提醒去电脑上点「拒绝」，免得确认框一直挂着
    @State private var cancelledHint = false
    /// 点了申请、还没等到核对码（或出错）：那个按钮转圈，申请按钮都先禁用
    @State private var requesting: ControlScope?

    init(client: ControlClient, feed: ControlFeed, onStartChat: (() -> Void)? = nil) {
        self.client = client
        self.feed = feed
        self.onStartChat = onStartChat
    }

    private var page: ControlGuide.Page {
        ControlGuide.page(client.state, pairingLost: client.pairingLost,
                          waitingForHelper: client.waitingForHelper, resumeScope: client.resumeScope)
    }

    var body: some View {
        Form {
            content
        }
        .navigationTitle("遥控")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .task { await client.refreshStatus() }
        // 等电脑上打开遥控：页面开着时每 3 秒查一次，查到打开了由下面的 onChange 接着申请
        .task(id: page == .switchOn) {
            guard page == .switchOn else { return }
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard !Task.isCancelled, page == .switchOn else { break }
                await client.refreshStatus()
            }
        }
        .onChange(of: client.state) { old, new in
            if case .enrolling = old, case .granted = new { Haptics.shared.kaChing() }
            // 状态有了变化（出现核对码、失败回到原状态…）就不用再转圈了
            requesting = nil
            // 提示只在刚取消申请回到的那个状态里有用；之后状态再变就清掉
            if case .enrolling = old {} else { cancelledHint = false }
            // 电脑上打开了遥控：接着用刚才点的那种申请
            if old == .off, new == .notGranted, let s = client.resumeScope { startEnroll(s) }
        }
        // 离开页面就不再替用户自动申请，回来看到的是「开始设置」
        .onDisappear { client.clearResume() }
    }

    @ViewBuilder
    private var content: some View {
        switch page {
        case .pairingLost:
            Section {
                notice(String(localized: "和电脑断开了配对", bundle: AppLang.bundle), icon: "link.badge.plus",
                       String(localized: "电脑那边已经不认这台手机了（可能在电脑上删掉了它，或者重装过 Tokling）。重新连接一次电脑就好。", bundle: AppLang.bundle))
                NavigationLink {
                    PairingView(client: client.helperClient)
                } label: {
                    Text("重新连接电脑").fontWeight(.semibold)
                }
            }
        case .offline:
            Section {
                notice(String(localized: "现在连不上电脑", bundle: AppLang.bundle), icon: "wifi.exclamationmark",
                       String(localized: "确认电脑开着、Tokling 在运行，手机和电脑连着同一个 Wi-Fi。连上后这里会自动显示。", bundle: AppLang.bundle))
                Button("再连一次") {
                    Haptics.shared.button()
                    Task {
                        await client.helperClient.refreshNow()
                        await client.refreshStatus()
                    }
                }
            }
        case .outdated:
            Section {
                notice(String(localized: "电脑上的 Tokling 太旧了", bundle: AppLang.bundle), icon: "arrow.down.circle",
                       client.helperClient.snapshot.helperNotice
                        ?? String(localized: "这个版本还不能遥控。在电脑上装最新版的 Tokling，装好后回到这里会自动显示。", bundle: AppLang.bundle))
                Button("装好了，再检查一次") {
                    Haptics.shared.button()
                    Task { await client.refreshStatus() }
                }
            }
        case .start:
            startPage
        case .switchOn:
            Section {
                notice(String(localized: "先在电脑上打开遥控", bundle: AppLang.bundle), icon: "desktopcomputer",
                       String(localized: "电脑上还没打开遥控。点电脑菜单栏（Windows 是右下角托盘）的 Tokling 图标，打开「遥控」开关，这里会自动继续。", bundle: AppLang.bundle))
                HStack(spacing: 8) {
                    ProgressView()
                    Text("正在等电脑…").foregroundStyle(.secondary)
                }
                Button("重新检查") {
                    Haptics.shared.button()
                    Task { await client.refreshStatus() }
                }
                Button("取消", role: .cancel) {
                    Haptics.shared.button()
                    client.clearResume()
                }
            } footer: { footer }
        case let .waiting(code):
            waitingPage(code)
        case .approveOnly:
            approvePage
        case .full:
            fullPage
        }
    }

    // MARK: 各页

    private var startPage: some View {
        Group {
            Section {
                notice(String(localized: "在手机上指挥电脑里的 AI", bundle: AppLang.bundle), icon: "iphone.and.arrow.forward",
                       String(localized: "电脑上的 Claude Code、Codex 或 Antigravity 要运行命令、改文件时，手机上点一下就能批准；也可以直接在手机上让它们干活。", bundle: AppLang.bundle))
                Text(GuideText.approvalNeedsApp).font(.footnote).foregroundStyle(.secondary)
            }
            Section {
                primaryEnroll(String(localized: "开始设置", bundle: AppLang.bundle), scope: .full)
                Text("点了之后，电脑屏幕上会弹出一个确认框，在电脑上点「允许」就好。")
                    .font(.footnote).foregroundStyle(.secondary)
                if cancelledHint { cancelledText }
            } footer: { footer }
            Section {
                Button {
                    enrollTapped(.approve)
                } label: {
                    HStack {
                        Text("只要批准，不在手机上发起对话")
                        if requesting == .approve { Spacer(); ProgressView() }
                    }
                    .font(.footnote)
                }
                .disabled(requesting != nil)   // 冷却时上面的主按钮在倒计时，这里点了不动
            }
        }
    }

    private func waitingPage(_ code: String) -> some View {
        Section {
            VStack(spacing: 12) {
                Text(code)
                    .font(.system(size: 56, weight: .bold, design: .monospaced))
                    .kerning(8)
                Text("看电脑屏幕：会弹出一个 Tokling 的确认框，上面的数字和这里一样就点「允许」。")
                    .multilineTextAlignment(.center)
                ProgressView()
                Text("没看到确认框？可能被别的窗口挡住了，把电脑上的窗口挪开找一下。一分钟没人点会自动作废。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 12)
            Button("取消", role: .cancel) {
                Haptics.shared.button()
                client.cancelEnroll()
                cancelledHint = true
            }
        } footer: { footer }
    }

    private var approvePage: some View {
        Group {
            Section {
                notice(String(localized: "现在只能批准", bundle: AppLang.bundle), icon: "checkmark.shield",
                       String(localized: "电脑上的 AI 要运行命令、改文件时，手机上能点同意或拒绝；但还不能在手机上发起对话。升级一下就可以。", bundle: AppLang.bundle))
                primaryEnroll(String(localized: "升级为可以对话", bundle: AppLang.bundle), scope: .full)
                Text("点了之后电脑上会弹出确认框，点「允许」就好。")
                    .font(.footnote).foregroundStyle(.secondary)
                if cancelledHint { cancelledText }
            } footer: { footer }
            AwayAccessSection(helper: client.helperClient)
            statusSection(.approve)
            revokeSection
        }
    }

    private var fullPage: some View {
        Group {
            Section {
                if ControlGuide.noToolInstalled(client.tools) {
                    Label(GuideText.noToolTitle, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.orange)
                    ToolInstallList(tools: ToolInstallGuide.missing(client.tools))
                        .padding(.vertical, 4)
                    Button(GuideText.recheck) {
                        Haptics.shared.button()
                        Task { await client.refreshStatus() }
                    }
                } else if let onStartChat {
                    Button {
                        Haptics.shared.button()
                        onStartChat()
                    } label: {
                        Label("开始新对话", systemImage: "square.and.pencil")
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
                }
                Text("以后从主屏进：点面板右下角的「对话」，或者「现场」卡片右上角的「让 AI 干活」。电脑上的 AI 等你批准时，那里也会出现批准卡片。")
                    .font(.footnote).foregroundStyle(.secondary)
            } footer: {
                if let e = client.lastError { Text(e).foregroundStyle(.orange) }
            }
            AwayAccessSection(helper: client.helperClient)
            if !ControlGuide.noToolInstalled(client.tools), !client.tools.isEmpty {
                let listed = ToolInstallGuide.listed(client.tools)
                let missing = ToolInstallGuide.missing(client.tools).filter(listed.contains)
                Section {
                    ForEach(Self.toolRows.filter { listed.contains($0.id) }, id: \.id) { t in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(Self.toolLine(name: t.name, info: client.tools[t.id]))
                            // 没装的：同一行下面给装法
                            if client.tools[t.id]?.installed != true {
                                ToolInstallLine(tool: t.id, showName: false)
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    if !missing.isEmpty {
                        Button(GuideText.recheck) {
                            Haptics.shared.button()
                            Task { await client.refreshStatus() }
                        }
                    }
                } header: {
                    Text("电脑上装了")
                } footer: {
                    if !missing.isEmpty { Text(GuideText.refreshTip + GuideText.panelTip) }
                }
            }
            statusSection(.full)
            revokeSection
        }
    }

    private func statusSection(_ scope: ControlScope) -> some View {
        Section {
            LabeledContent(String(localized: "状态", bundle: AppLang.bundle), value: feed.connected ? String(localized: "已连上", bundle: AppLang.bundle) : String(localized: "正在连…", bundle: AppLang.bundle))
            LabeledContent(String(localized: "能做什么", bundle: AppLang.bundle), value: scope == .full ? String(localized: "批准和对话", bundle: AppLang.bundle) : String(localized: "只能批准", bundle: AppLang.bundle))
        } footer: {
            Text(GuideText.approvalNeedsApp)
        }
    }

    private var revokeSection: some View {
        Section {
            Button("不再遥控这台电脑", role: .destructive) { confirmRevoke = true }
                .confirmationDialog("不再遥控这台电脑？", isPresented: $confirmRevoke, titleVisibility: .visible) {
                    Button("不再遥控", role: .destructive) {
                        Haptics.shared.button()
                        Task { await client.revoke() }
                    }
                } message: {
                    Text("这台手机以后不能再批准或发起对话，要用得重新设置。电脑那边的记录在电脑的 Tokling 面板「遥控」里删。")
                }
        } footer: {
            Text("电脑上随时可以在 Tokling 面板里停掉遥控。手机和电脑之间传的内容都加了密。")
        }
    }

    // MARK: 小部件

    /// 标题 + 一段说明
    private func notice(_ title: String, icon: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(title, systemImage: icon).font(.headline)
            Text(text).foregroundStyle(.secondary)
        }
        .padding(.vertical, 4)
    }

    private var cancelledText: some View {
        Text("如果电脑上已经弹出确认框，请在电脑上点「拒绝」。")
            .font(.footnote).foregroundStyle(.secondary)
    }

    /// 挂在申请分区下面：最近的错误（申请中不显示）
    @ViewBuilder private var footer: some View {
        if let e = client.lastError, !isEnrolling {
            Text(e).foregroundStyle(.orange)
        }
    }

    private var isEnrolling: Bool {
        if case .enrolling = client.state { return true }
        return false
    }

    private var cooling: Bool { ControlGuide.cooldownLeft(until: client.cooldownUntil, now: Date()) != nil }

    /// 显眼的申请按钮：冷却中禁用、显示倒计时
    private func primaryEnroll(_ title: String, scope: ControlScope) -> some View {
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            let left = ControlGuide.cooldownLeft(until: client.cooldownUntil, now: tl.date)
            Button {
                enrollTapped(scope)
            } label: {
                HStack(spacing: 8) {
                    if requesting == scope { ProgressView().tint(.white) }
                    Text(left.map { String(localized: "\($0) 秒后可以再试", bundle: AppLang.bundle) } ?? title).fontWeight(.semibold).monospacedDigit()
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            .disabled(requesting != nil || left != nil)
        }
        .listRowInsets(EdgeInsets(top: 8, leading: 16, bottom: 8, trailing: 16))
    }

    private func enrollTapped(_ scope: ControlScope) {
        Haptics.shared.button()
        guard requesting == nil, !cooling else { return }
        startEnroll(scope)
    }

    /// 申请 / 升级：点下后转圈，直到出现核对码或出错
    private func startEnroll(_ scope: ControlScope) {
        cancelledHint = false
        requesting = scope
        // 不跟着页面走：申请途中离开页面也继续等电脑上的结果
        Task {
            await client.enroll(scope: scope)
            requesting = nil
        }
    }

    private static let toolRows: [(id: String, name: String)] = AgentTools.all.map { ($0, AgentTools.name($0)) }

    static func toolLine(name: String, info: ToolInfo?) -> String {
        guard let info, info.installed else { return String(localized: "\(name)：没装", bundle: AppLang.bundle) }
        if let v = info.version, !v.isEmpty { return "\(name) \(v)" }
        return String(localized: "\(name) 已装", bundle: AppLang.bundle)
    }

    /// 设置页入口右侧的状态文字
    static func summary(_ state: ControlClient.State, connected: Bool) -> String {
        switch state {
        case .unsupported: ""  // 连不上电脑时入口也在，右边不写字
        case .off, .notGranted: String(localized: "未开通", bundle: AppLang.bundle)
        case .enrolling: String(localized: "等电脑上点允许…", bundle: AppLang.bundle)
        case .granted(let s): connected ? (s == .full ? String(localized: "可以对话", bundle: AppLang.bundle) : String(localized: "只能批准", bundle: AppLang.bundle)) : String(localized: "正在连…", bundle: AppLang.bundle)
        }
    }
}

/// 会话列表顶上的引导卡片：没开通遥控时告诉用户能干什么，点一下进遥控页
struct ControlGuideCard: View {
    let card: ControlGuide.Card
    let onOpen: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("在手机上指挥电脑里的 AI", systemImage: "iphone.and.arrow.forward")
                .font(.headline)
            Text(description)
                .font(.subheadline)
                .foregroundStyle(.secondary)
            Button {
                Haptics.shared.button()
                onOpen()
            } label: {
                HStack(spacing: 8) {
                    if card == .waiting { ProgressView().tint(.white) }
                    Text(buttonTitle).fontWeight(.semibold)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
            }
            .buttonStyle(.borderedProminent)
        }
        .padding(.vertical, 6)
    }

    private var description: String {
        switch card {
        case .upgrade: String(localized: "现在只能批准。升级后可以直接在手机上让电脑里的 Claude Code、Codex 或 Antigravity 干活。", bundle: AppLang.bundle)
        case .waiting: String(localized: "等电脑上点允许…电脑屏幕上弹出了确认框，点进来看要核对的数字。", bundle: AppLang.bundle)
        default: String(localized: "电脑上的 AI 要运行命令、改文件时在手机上批准，也可以直接在手机上让它干活。", bundle: AppLang.bundle)
        }
    }

    private var buttonTitle: String {
        switch card {
        case .upgrade: String(localized: "升级为可以对话", bundle: AppLang.bundle)
        case .waiting: String(localized: "看核对数字", bundle: AppLang.bundle)
        default: String(localized: "开始设置", bundle: AppLang.bundle)
        }
    }
}


/// 出门在外能不能用：电脑开没开“出门在外也能连”、现在走的是 Wi-Fi 还是中转。开关在电脑上，这里只显示状态、告诉人去哪开
struct AwayAccessSection: View {
    @ObservedObject var helper: HelperClient

    enum Status: Equatable {
        case viaRelay // 正在经中转连
        case ready // 电脑开了，出门会自动改走中转
        case off // 电脑支持但没开
        case oldHelper // 电脑上的小助手没有这个功能
    }

    nonisolated static func status(viaRelay: Bool, relayKnown: Bool, helperSupports: Bool) -> Status {
        if viaRelay { return .viaRelay }
        if relayKnown { return .ready }
        return helperSupports ? .off : .oldHelper
    }

    private var status: Status {
        Self.status(viaRelay: helper.viaRelay, relayKnown: helper.paired?.relayBase != nil, helperSupports: helper.caps.contains("relay"))
    }

    var body: some View {
        Section {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: icon)
                    .font(.title3)
                    .foregroundStyle(tint)
                    .frame(width: 28)
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline)
                    Text(detail).font(.subheadline).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 4)
        } header: {
            Text("出门在外")
        }
    }

    private var icon: String {
        switch status {
        case .viaRelay: return "globe"
        case .ready: return "checkmark.circle.fill"
        case .off, .oldHelper: return "wifi"
        }
    }

    private var tint: Color {
        switch status {
        case .viaRelay, .ready: return .green
        case .off, .oldHelper: return .orange
        }
    }

    private var title: String {
        switch status {
        case .viaRelay: return String(localized: "正在经中转连接", bundle: AppLang.bundle)
        case .ready: return String(localized: "已打开：出门在外也能用", bundle: AppLang.bundle)
        case .off: return String(localized: "还没打开：只能在同一个 Wi-Fi 里用", bundle: AppLang.bundle)
        case .oldHelper: return String(localized: "只能在同一个 Wi-Fi 里用", bundle: AppLang.bundle)
        }
    }

    private var detail: String {
        switch status {
        case .viaRelay: return String(localized: "手机不在电脑的 Wi-Fi 里，现在经 Tokling 的中转连到电脑。批准和对话的内容端到端加密，中转看不到。", bundle: AppLang.bundle)
        case .ready: return String(localized: "离开这个 Wi-Fi 后会自动经中转连到电脑，看数据、批准和对话都照常。", bundle: AppLang.bundle)
        case .off: return String(localized: "在电脑的 Tokling 面板「遥控」里打开「出门在外也能连这台电脑」，再连着同一个 Wi-Fi 打开一次这里。", bundle: AppLang.bundle)
        case .oldHelper: return String(localized: "电脑上的 Tokling 小助手版本旧，更新后就能出门在外也连上电脑。", bundle: AppLang.bundle)
        }
    }
}
