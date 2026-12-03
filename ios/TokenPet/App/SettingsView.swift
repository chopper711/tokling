import SwiftUI
import WidgetKit
#if canImport(UIKit)
import UIKit
#endif

struct SettingsView: View {
    @ObservedObject var client: HelperClient
    /// 遥控页点了「开始新对话」：由主屏收起设置、打开会话列表进新对话页
    var onStartChat: () -> Void = {}
    @EnvironmentObject private var control: ControlClient
    /// 换语言时整页重算，标题等已经算好的文字跟着换
    @ObservedObject private var lang = AppLang.State.shared
    @EnvironmentObject private var controlFeed: ControlFeed
    @Environment(\.dismiss) private var dismiss

    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage("petStyle") private var styleRaw = PetStyle.visor.rawValue
    @AppStorage("hapticsOn") private var hapticsOn = true
    @AppStorage("hapticsStrength") private var hapticsStrength = 1.0
    @AppStorage("nightDim") private var nightDim = true
    @AppStorage("lowPower") private var lowPower = false
    @AppStorage("minimal") private var minimal = false
    @AppStorage("pure") private var pure = false
    @AppStorage("ambient") private var ambient = true
    @State private var confirmUnpair = false
    @State private var alertTestNote: String?
    @State private var intervalNote: String?
    @AppStorage(Reminders.resetKey) private var remindReset = true
    @AppStorage(Reminders.leftoverKey) private var remindLeftover = true
    @AppStorage(Reminders.runOutKey) private var remindRunOut = true
    @AppStorage(Reminders.authKey) private var remindAuth = true
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false
    @AppStorage(DisplayPrefs.showUsedKey, store: SharedStore.defaults) private var showUsed = false
    @AppStorage(DisplayPrefs.resetClockKey, store: SharedStore.defaults) private var resetClock = false
    @AppStorage(Reminders.thresholdsKey) private var thresholdsRaw = "80,95,100"
    @AppStorage(PetLiveActivity.enabledKey) private var liveActivity = true
    @ObservedObject private var growth = GrowthStore.shared
    @State private var lockedHint: String?
    /// 设置里选的界面语言，选了马上生效
    @State private var langChoice = AppLang.choice
    @AppStorage("accessory") private var accessoryRaw = Accessory.none.rawValue
    @ObservedObject private var store = Store.shared
    @State private var showPaywall = false
    /// 系统里关了 Tokling 的通知
    @State private var notificationsDenied = false
    /// 系统里允许实时活动（灵动岛）
    @State private var activitiesEnabled = true
    #if DEBUG
    /// 截图用：-open control 直接进遥控页（演示模式下入口不显示，只有这样能看到）
    @State private var debugControl = UserDefaults.standard.string(forKey: "open") == "control"
    #endif

    private var thresholdSet: Set<Int> { Set(thresholdsRaw.split(separator: ",").compactMap { Int($0) }) }

    private func openPaywall() {
        Haptics.shared.button()
        showPaywall = true
    }

    private func toggleThreshold(_ t: Int) {
        var set = thresholdSet
        if set.contains(t) { set.remove(t) } else { set.insert(t) }
        thresholdsRaw = set.sorted().map(String.init).joined(separator: ",")
        Haptics.shared.tick()
    }

    private func refreshSystemPermissions() async {
        notificationsDenied = await Reminders.shared.isDenied()
        activitiesEnabled = PetLiveActivity.systemEnabled
    }

    private func rescheduleReminders() {
        let s = client.snapshot
        guard !client.isDemo else { return }
        Task {
            if await Reminders.shared.requestIfNeeded() { await Reminders.shared.reschedule(for: s) }
        }
    }

    var body: some View {
        NavigationStack {
            Form {
                if Entitlements.storeEnabled { Section {
                    Button { openPaywall() } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "paintpalette.fill").foregroundStyle(Color.orange)
                            Text("外观全解锁").foregroundStyle(Color.primary)
                            Spacer()
                            Text(store.skins ? "已解锁" : "眼睛、主题、饰品直接全开")
                                .foregroundStyle(Color.secondary).lineLimit(1)
                            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(Color.secondary.opacity(0.6))
                        }
                    }
                } }

                Section("电脑") {
                    if let p = client.paired {
                        // 配对失效、连不上、版本对不上：放在最上面，带下一步
                        if let issue = client.effectiveIssue {
                            VStack(alignment: .leading, spacing: 4) {
                                Label(issue.message, systemImage: "exclamationmark.triangle.fill")
                                    .font(.subheadline.weight(.semibold)).foregroundStyle(.orange)
                                if issue == .helperTooOld {
                                    HelperDownloadBlock(fallback: String(localized: "在电脑上重新安装最新版的 Tokling 小助手。", bundle: AppLang.bundle))
                                }
                            }
                            .padding(.vertical, 2)
                            if issue == .pairingLost {
                                NavigationLink { PairingView(client: client) } label: {
                                    Text("重新连接").fontWeight(.semibold).foregroundStyle(Color.accentColor)
                                }
                            } else if issue == .unreachable || issue == .helperError {
                                NavigationLink("连不上？看看怎么办") { ConnectionHelpView(client: client) }
                            }
                        } else if client.state == .searching {
                            NavigationLink("还没找到电脑？看看怎么办") { ConnectionHelpView(client: client) }
                        }
                        LabeledContent("已配对", value: Privacy.host(p.name))
                        if client.state == .connected {
                            LabeledContent("连接方式", value: client.viaRelay ? String(localized: "经中转（不在同一个 Wi-Fi）", bundle: AppLang.bundle) : String(localized: "同一个 Wi-Fi", bundle: AppLang.bundle))
                            if !client.viaRelay, p.relayBase == nil, client.caps.contains("relay") {
                                Text("想出门也能看数据、批准和对话：在电脑的 Tokling 面板里打开「出门在外也能连」，再回到这里")
                                    .font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        if let v = client.snapshot.helperVersion {
                            LabeledContent("小助手版本", value: v)
                        }
                        if client.state == .connected, client.effectiveIssue != .helperTooOld, let n = client.snapshot.helperNotice {
                            Label(n, systemImage: "arrow.down.circle")
                                .font(.footnote)
                                .foregroundStyle(.orange)
                        }
                        // 小助手 hello 的 caps 里有 control 才显示；演示模式、旧版小助手时 state 是 unsupported。
                        // 电脑暂时连不上时用上次存下的 caps，入口留着（进去显示连不上）
                        // 配对失效时也留着，进去有「重新连接电脑」
                        if client.caps.contains("control"), control.state != .unsupported || !client.capsLive || control.pairingLost, !control.isDemo {
                            NavigationLink {
                                ControlSettingsView(client: control, feed: controlFeed, onStartChat: onStartChat)
                            } label: {
                                LabeledContent("遥控", value: ControlSettingsView.summary(control.state, connected: controlFeed.connected))
                            }
                        }
                        Picker("电脑多久拉一次额度", selection: Binding(
                            get: { client.snapshot.refreshMinutes ?? 10 },
                            set: { m in
                                Task {
                                    if let err = await client.setRefreshMinutes(m) { intervalNote = err } else { intervalNote = nil }
                                }
                            })) {
                            ForEach([5, 10, 20], id: \.self) { Text("\($0) 分钟").tag($0) }
                        }
                        if let n = intervalNote { Text(n).font(.footnote).foregroundStyle(.red) }
                        Button("取消配对，回到演示模式", role: .destructive) { confirmUnpair = true }
                            .confirmationDialog("取消和 \(p.name) 的配对？", isPresented: $confirmUnpair, titleVisibility: .visible) {
                                Button("取消配对", role: .destructive) { client.unpair() }
                            } message: {
                                Text("之后想连回来：在「连接电脑」里点这台电脑，再到电脑上点允许就行。")
                            }
                    } else {
                        NavigationLink("连接电脑") { PairingView(client: client) }
                        NavigationLink("新手引导") { WelcomeView(client: client) }
                        NavigationLink("不装电脑端：直接填 API Key 看余额") { DirectKeysView(client: client) }
                    }
                    Picker("额度数字", selection: $showUsed) {
                        Text("显示剩余").tag(false)
                        Text("显示已用").tag(true)
                    }
                    .onChange(of: showUsed) { _, _ in client.reapplyProviderPrefs(); WidgetCenter.shared.reloadAllTimelines() }
                    Picker("重置时间", selection: $resetClock) {
                        Text("还剩多久").tag(false)
                        Text("几点重置").tag(true)
                    }
                    .onChange(of: resetClock) { _, _ in client.reapplyProviderPrefs(); WidgetCenter.shared.reloadAllTimelines() }
                    Toggle("录屏模式：项目名、电脑名换成代号", isOn: $recordingMode)
                        .onChange(of: recordingMode) { _, _ in client.reapplyProviderPrefs() }
                    NavigationLink {
                        ProviderOrderView(client: client)
                    } label: {
                        LabeledContent("服务显示和顺序", value: ProviderOrderView.summary(client.raw))
                    }
                }

                Section {
                    // 每种造型都实时动起来，直接看效果再选
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 4), spacing: 10) {
                        ForEach(PetStyle.allCases) { st in
                            let open = growth.isUnlocked(st)
                            StylePreview(style: st, theme: Theme.byId(themeId), selected: st.rawValue == styleRaw,
                                         locked: !open, kept: growth.isLegacy(st) && !growth.isUnlocked(.style(st))) {
                                if open {
                                    styleRaw = st.rawValue
                                    lockedHint = nil
                                } else {
                                    lockedHint = growth.lockedHint(.style(st))
                                    Haptics.shared.warning()
                                }
                            }
                        }
                    }
                    .padding(.vertical, 4)
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 12) {
                            ForEach(Theme.all) { t in
                                let open = growth.isUnlocked(theme: t.id)
                                ThemeChip(theme: t, selected: t.id == themeId, locked: !open,
                                          kept: growth.isLegacy(theme: t.id) && !growth.isUnlocked(.theme(t.id)))
                                    .onTapGesture {
                                        if open {
                                            themeId = t.id
                                            lockedHint = nil
                                            Haptics.shared.detent()
                                        } else {
                                            lockedHint = growth.lockedHint(.theme(t.id))
                                            Haptics.shared.warning()
                                        }
                                    }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .defaultScrollMargins() // 弹窗在宽屏里收窄时，这条横向滚动不跟着收
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 10) {
                            ForEach(Accessory.allCases) { a in
                                let open = growth.isUnlocked(a)
                                let on = accessoryRaw == a.rawValue
                                Label(a.name, systemImage: open ? a.symbol : "lock.fill")
                                    .font(.subheadline.weight(on ? .semibold : .regular))
                                    .padding(.horizontal, 12).padding(.vertical, 7)
                                    .background(Capsule().fill(on ? Color.accentColor.opacity(0.18) : Color.secondary.opacity(0.1)))
                                    .overlay(Capsule().stroke(on ? Color.accentColor : .clear, lineWidth: 1.5))
                                    .opacity(open ? 1 : 0.5)
                                    .contentShape(Capsule())
                                    .onTapGesture {
                                        if open {
                                            accessoryRaw = a.rawValue
                                            lockedHint = nil
                                            Haptics.shared.detent()
                                        } else {
                                            lockedHint = growth.lockedHint(a)
                                            Haptics.shared.warning()
                                        }
                                    }
                            }
                        }
                        .padding(.vertical, 2)
                    }
                    .defaultScrollMargins() // 弹窗在宽屏里收窄时，这条横向滚动不跟着收
                    if let lockedHint, !store.skins {
                        HStack {
                            Label(lockedHint, systemImage: "lock").font(.footnote).foregroundStyle(.secondary)
                            Spacer()
                            if Entitlements.storeEnabled {
                                Button("直接全解锁") { openPaywall() }.font(.footnote.weight(.semibold)).buttonStyle(.borderless)
                            }
                        }
                    }
                    NavigationLink {
                        GrowthView()
                    } label: {
                        let lv = Growth.level(growth.stats)
                        LabeledContent("成长和图鉴", value: "LV.\(lv.lv) \(lv.title) · \(Growth.badges.filter { growth.stats.unlocked.contains($0.id) }.count)/\(Growth.badges.count)")
                    }
                    NavigationLink {
                        MoodGalleryView()
                    } label: {
                        LabeledContent(String(localized: "表情馆", bundle: AppLang.bundle), value: String(localized: "\(Mood.catalog.count) 种表情，点哪个演哪个", bundle: AppLang.bundle))
                    }
                    Toggle("简洁模式：全屏只显示两只眼睛", isOn: $minimal)
                    Toggle("纯净版：纯黑底，只剩两只眼睛", isOn: $pure)
                        .onChange(of: pure) { _, on in if on { minimal = true } }
                    Toggle("漂浮光点和扫描线", isOn: $ambient)
                } header: {
                    Text("宠物")
                } footer: {
                    Text("后三种眼睛、带锁的主题和饰品靠成就解锁，点一下能看到还差多少；饰品解锁后自动戴上。点预览里的宠物可以先试试手感。简洁模式下点右下角的按钮回到面板；纯净版没有按钮，碰一下屏幕它会露出 3 秒。")
                }

                Section {
                    if notificationsDenied {
                        VStack(alignment: .leading, spacing: 6) {
                            Label("通知被关掉了，下面这些提醒都发不出来", systemImage: "bell.slash.fill")
                                .font(.subheadline.weight(.semibold)).foregroundStyle(.orange)
                            Text("设置 → Tokling → 通知 → 打开「允许通知」").font(.footnote).foregroundStyle(.secondary)
                        }
                        Button("去打开") { openAppSettings(notifications: true) }.fontWeight(.semibold)
                    }
                    Toggle("额度重置时提醒", isOn: $remindReset)
                    Toggle("快重置了还剩很多时提醒", isOn: $remindLeftover)
                    Toggle("照现在速度撑不到重置时提醒", isOn: $remindRunOut)
                    VStack(alignment: .leading, spacing: 8) {
                        Text("额度用到这些档位时提醒")
                        HStack(spacing: 8) {
                            ForEach(Reminders.thresholdChoices, id: \.self) { t in
                                let picked = thresholdSet.contains(t)
                                Text(t == 100 ? "用光" : "\(t)%")
                                    .font(.subheadline.weight(.semibold))
                                    .padding(.horizontal, 10).padding(.vertical, 5)
                                    .background(Capsule().fill(picked ? Color.accentColor : Color.secondary.opacity(0.15)))
                                    .foregroundStyle(picked ? .white : .primary)
                                    .onTapGesture { toggleThreshold(t) }
                            }
                        }
                    }
                    .padding(.vertical, 2)
                    Toggle("登录过期、Key 失效时提醒", isOn: $remindAuth)
                    Button(alertTestNote ?? String(localized: "测试手表提醒：5 秒后发一条", bundle: AppLang.bundle)) {
                        Haptics.shared.button()
                        if let err = PetLiveActivity.shared.testAlert(client.snapshot, style: styleRaw, themeId: themeId, after: 5) {
                            alertTestNote = err
                        } else {
                            alertTestNote = String(localized: "已排上，5 秒后看手表", bundle: AppLang.bundle)
                            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { alertTestNote = nil }
                        }
                    }
                    Toggle("灵动岛和锁屏实时卡片", isOn: $liveActivity)
                        .onChange(of: liveActivity) { _, on in
                            if on { PetLiveActivity.shared.update(client.snapshot, style: styleRaw, themeId: themeId) }
                            else { PetLiveActivity.shared.end() }
                        }
                    if liveActivity && !activitiesEnabled {
                        HStack {
                            Text("系统里关掉了实时活动：设置 → Tokling → 实时活动").font(.footnote).foregroundStyle(.orange)
                            Spacer()
                            Button("去打开") { openAppSettings() }.font(.footnote.weight(.semibold)).buttonStyle(.borderless)
                        }
                    }
                } header: {
                    Text("提醒")
                } footer: {
                    Text("提醒都由手机自己定时发出，不经过任何服务器；连着 Apple Watch 时手表也会响。档位提醒同一轮额度里每档只说一次，一个都不选就是关掉。实时卡片只在 Tokling 开着时更新。")
                }
                .onChange(of: remindReset) { _, _ in rescheduleReminders() }
                .onChange(of: remindLeftover) { _, _ in rescheduleReminders() }
                .onChange(of: remindRunOut) { _, _ in rescheduleReminders() }
                .onChange(of: remindAuth) { _, _ in rescheduleReminders() }

                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("① 打开「快捷指令」→ 底部「自动化」→ 右上角 +")
                        Text("② 选「充电器」→ 勾「已连接」→ 选「立即运行」")
                        Text("③ 新建空白自动化 → 添加操作「打开 App」→ 选 Tokling")
                    }
                    .font(.callout)
                    Button("打开快捷指令") {
                        if let u = URL(string: "shortcuts://") { UIApplication.shared.open(u) }
                    }
                    Text("也可以加 Tokling 自带的「打开挂机屏」操作，直接进简洁模式。")
                        .font(.footnote).foregroundStyle(.secondary)
                } header: {
                    Text("放上充电座自动打开")
                } footer: {
                    Text("苹果不允许应用自己在充电时启动，用快捷指令的自动化补上。手机横放充电、锁着屏时，系统会进入待机显示（StandBy），这时可以在小组件堆栈里加 Tokling 小组件。")
                }

                Section {
                    NavigationLink("AI 任务提醒") { SessionAlertSettings(client: client) }
                } footer: {
                    Text("电脑上 Claude Code、Codex 开工、完成、等你批准时怎么提醒。眼睛表情一直跟着状态，这里只管震动和声音。")
                }

                Section("震动") {
                    Toggle("触感反馈", isOn: $hapticsOn)
                    if hapticsOn {
                        HStack {
                            Text("强度")
                            Slider(value: $hapticsStrength, in: 0.3...1) { editing in
                                if !editing { Haptics.shared.happy() }
                            }
                        }
                    }
                }

                Section {
                    Toggle("23 点到 7 点自动调暗", isOn: $nightDim)
                    Toggle("省电（24 帧）", isOn: $lowPower)
                } header: {
                    Text("常亮")
                } footer: {
                    Text("应用开着时屏幕不会自动锁定。想把手机锁在这个应用里，可以在 设置 → 辅助功能 → 引导式访问 打开后，三击侧边按钮开启。")
                }

                Section {
                    Picker("界面语言", selection: $langChoice) {
                        Text("跟随系统").tag("auto")
                        Text(verbatim: "简体中文").tag("zh")
                        Text(verbatim: "English").tag("en")
                    }
                    .onChange(of: langChoice) { _, v in
                        AppLang.State.shared.reopenSettings = true
                        AppLang.choose(v)
                        Task { await client.reloadForLanguage() } // 电脑给的文字也按新语言重拉
                    }
                } header: {
                    Text("语言")
                }

                Section {
                    EmptyView()
                } footer: {
                    Text("费用按各家 API 公开标价估算（价格表来自 models.dev），只用来对比订阅值不值，不等于实际扣费。")
                }
            }
            .navigationTitle(String(localized: "设置", bundle: AppLang.bundle)) // 用字符串：换语言时标题跟着变（导航栏不会因为 \.locale 变了重新取字）
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .paywall(isPresented: $showPaywall)
            .task { await refreshSystemPermissions() }
            #if canImport(UIKit)
            // 从系统设置回来：权限可能刚改过
            .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
                Task { await refreshSystemPermissions() }
            }
            #endif
            #if DEBUG
            .navigationDestination(isPresented: $debugControl) {
                ControlSettingsView(client: control, feed: controlFeed, onStartChat: onStartChat)
            }
            #endif
        }
    }
}

/// 设置页里的造型预览：一只真的会动的小宠物，点它会开心并震一下
struct StylePreview: View {
    let style: PetStyle
    let theme: Theme
    let selected: Bool
    /// 要成就解锁、还没解锁：盖一层锁，点了只把事情交给 onSelect（由它提示还差什么）
    var locked = false
    /// 老用户升级前就在用、现在要成就解锁的：照常能用，标一下"已在用"
    var kept = false
    var onSelect: () -> Void = {}
    @State private var brain = PetBrain()

    var body: some View {
        VStack(spacing: 6) {
            ZStack {
                LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
                // 只让选中的那只动：7 只一起按 30 帧画，滚动设置页会明显卡（模拟器实测每秒 210 帧）
                TimelineView(.animation(minimumInterval: 1 / 30, paused: !selected)) { tl in
                    Canvas { ctx, size in
                        let f = brain.step(to: tl.date.timeIntervalSinceReferenceDate)
                        PetRenderer.draw(&ctx, size: size, f: f, theme: theme, style: style)
                    }
                }
            }
            .frame(height: 92)
            .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                if locked {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).fill(.black.opacity(0.5))
                    Image(systemName: "lock.fill").foregroundStyle(.white)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous)
                .stroke(selected ? Color.accentColor : Color.secondary.opacity(0.25), lineWidth: selected ? 2.5 : 1))
            Text(kept ? String(localized: "\(style.name) · 已在用", bundle: AppLang.bundle) : style.name)
                .font(.caption.weight(selected ? .bold : .regular))
                .foregroundStyle(selected ? Color.accentColor : locked ? .secondary : .primary)
                .lineLimit(1).minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity)
        .contentShape(Rectangle()) // 整块（预览 + 名字）都能点：选中，同时宠物开心一下
        .onTapGesture {
                onSelect()
                guard !locked else { return }
                Haptics.shared.detent()
                brain.ambient = false
                brain.touchDown(at: .zero)
                brain.touchUp(isDrag: false, wasLongPress: false)
                brain.touchDown(at: .zero)
                brain.touchUp(isDrag: false, wasLongPress: false) // 连点两下 = 开心
        }
        .onAppear { brain.ambient = false }
    }
}

struct ThemeChip: View {
    let theme: Theme
    let selected: Bool
    var locked = false
    /// 老用户升级前就在用、现在要成就解锁的：照常能用，标一下"已在用"
    var kept = false

    var body: some View {
        VStack(spacing: 6) {
            ZStack {
                RoundedRectangle(cornerRadius: 12).fill(LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom))
                RoundedRectangle(cornerRadius: 8).fill(theme.plate).frame(width: 46, height: 30)
                HStack(spacing: 8) {
                    RoundedRectangle(cornerRadius: 3).fill(theme.eye).frame(width: 8, height: 14)
                    RoundedRectangle(cornerRadius: 3).fill(theme.eye).frame(width: 8, height: 14)
                }
                .shadow(color: theme.eye, radius: 4)
            }
            .frame(width: 68, height: 52)
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(selected ? Color.accentColor : .clear, lineWidth: 2.5))
            .overlay {
                if locked {
                    RoundedRectangle(cornerRadius: 12).fill(.black.opacity(0.5))
                    Image(systemName: "lock.fill").foregroundStyle(.white)
                }
            }
            Text(kept ? String(localized: "\(theme.name) · 已在用", bundle: AppLang.bundle) : theme.name).font(.caption).foregroundStyle(locked ? .secondary : .primary)
        }
    }
}

struct PairingView: View {
    @ObservedObject var client: HelperClient
    @Environment(\.dismiss) private var dismiss
    @State private var selected: FoundHost?
    @State private var waitingFor: String? // 正在等哪台电脑点“允许”
    @State private var requestTask: Task<Void, Never>?
    @State private var code = ""
    @State private var manualAddress = ""
    @State private var showCode = false
    @State private var busy = false
    @State private var message: String?
    /// 转圈超过 10 秒还没找到电脑：展开排查清单
    @State private var slow = false

    /// 确认框上的同意按钮：Windows 是「是」，Mac 是「允许」
    private var word: String { HelperClient.confirmWord(client.pairingPlatform) }

    /// 「配对」按钮灰着时还差什么；齐了返回 nil
    static func missing(code: String, address: String, hostPicked: Bool) -> String? {
        let needCode = code.count != 6
        let needAddr = address.trimmingCharacters(in: .whitespaces).isEmpty && !hostPicked
        switch (needCode, needAddr) {
        case (true, true): return String(localized: "还差 6 位配对码和电脑地址", bundle: AppLang.bundle)
        case (true, false): return String(localized: "还差 6 位配对码", bundle: AppLang.bundle)
        case (false, true): return String(localized: "还差电脑地址", bundle: AppLang.bundle)
        default: return nil
        }
    }

    var body: some View {
        Form {
            if client.localNetworkDenied {
                Section {
                    VStack(alignment: .leading, spacing: 6) {
                        Label(HelperClient.localNetworkText, systemImage: "wifi.exclamationmark").font(.headline).foregroundStyle(.orange)
                        Text("设置 → Tokling → 打开「本地网络」，打开后回到这里会自己接着找。").font(.footnote).foregroundStyle(.secondary)
                    }
                    Button("去打开") { openAppSettings() }.fontWeight(.semibold)
                }
            }

            Section {
                if client.found.isEmpty && !client.localNetworkDenied {
                    HStack {
                        ProgressView()
                        Text("正在找同一个 Wi-Fi 下的电脑…").foregroundStyle(.secondary)
                    }
                }
                ForEach(client.found) { h in
                    Button {
                        selected = h
                        ask(label: h.id) { await client.requestPair(with: h) }
                    } label: {
                        HStack {
                            Image(systemName: "laptopcomputer")
                            Text(h.name)
                            Spacer()
                            if waitingFor == h.id {
                                ProgressView()
                            } else {
                                Text("连接").foregroundStyle(Color.accentColor)
                            }
                        }
                    }
                    .disabled(waitingFor != nil)
                }
                if waitingFor != nil {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("去电脑上点「\(word)」").font(.headline)
                        Text("电脑屏幕上弹出了 Tokling 的确认框，60 秒内有效。").font(.footnote).foregroundStyle(.secondary)
                        Text("没看到确认框？可能被别的窗口挡住了，看看任务栏或者把其他窗口挪开。").font(.footnote).foregroundStyle(.secondary)
                    }
                    Button("取消", role: .cancel) { cancelRequest() }
                }
                if let e = client.lastError, !client.localNetworkDenied {
                    Text(e).font(.footnote).foregroundStyle(.red)
                }
            } header: {
                Text("找到的电脑")
            } footer: {
                Text("电脑上要先开着 Tokling 小助手。点一下电脑，电脑上点“允许”（Windows 上是“是”）就连上了。")
            }

            if slow && client.found.isEmpty && !client.localNetworkDenied {
                Section {
                    TroubleChecklist()
                    Text("都没问题就用下面的配对码和地址连接。").font(.footnote.weight(.semibold))
                } header: {
                    Text("找不到电脑？一条条看看")
                }
                Section("电脑上还没装小助手？") { HelperDownloadBlock() }
            }

            if let m = message {
                Section { Text(m).foregroundStyle(.red).font(.footnote) }
            }

            Section {
                DisclosureGroup("用配对码和地址连接", isExpanded: $showCode) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("第 1 步：拿配对码").font(.subheadline.weight(.semibold))
                        Text("在电脑上打开 Tokling 小助手面板（Mac 点菜单栏的 Tokling 图标，Windows 点右下角托盘图标），点「用配对码连接」，会显示 6 位数。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    TextField("6 位数字", text: $code)
                        #if os(iOS)
                        .keyboardType(.numberPad)
                        #endif
                        .font(.system(size: 28, weight: .bold, design: .monospaced))
                        .onChange(of: code) { _, v in code = String(v.filter(\.isNumber).prefix(6)) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("第 2 步：填电脑地址").font(.subheadline.weight(.semibold))
                        Text(selected.map { String(localized: "已选「\($0.name)」，可以不填。", bundle: AppLang.bundle) } ?? String(localized: "地址显示在电脑的小助手面板「已连接的手机」里。", bundle: AppLang.bundle))
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    TextField("比如 192.168.1.18", text: $manualAddress)
                        #if os(iOS)
                        .keyboardType(.numbersAndPunctuation)
                        .textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled()
                    let missing = Self.missing(code: code, address: manualAddress, hostPicked: selected != nil)
                    Button {
                        Task { await doPair() }
                    } label: {
                        HStack {
                            Spacer()
                            if busy { ProgressView() } else { Text("配对").bold() }
                            Spacer()
                        }
                    }
                    .disabled(missing != nil || busy)
                    if let missing {
                        Text(missing).font(.footnote).foregroundStyle(.secondary)
                    }
                    if code.isEmpty && !manualAddress.isEmpty {
                        Button("没有配对码？只用地址，去电脑上点允许") {
                            let addr = manualAddress
                            ask(label: "manual") { await client.requestPair(address: addr) }
                        }
                        .font(.footnote)
                        .disabled(waitingFor != nil)
                    }
                }
            } footer: {
                Text("有的路由器会挡住局域网发现，或者电脑没接显示器、点不到确认框，就用这个。")
            }
        }
        .navigationTitle("连接电脑")
        .onAppear { client.startBrowsing() }
        .onDisappear { cancelRequest() }
        .task {
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            if client.found.isEmpty {
                withAnimation { slow = true; showCode = true }
            }
        }
        #if canImport(UIKit)
        // 从系统设置回来：「本地网络」可能刚打开，重新找一遍
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            client.restartBrowsingIfBlocked()
        }
        #endif
    }

    /// 发起“点一下确认”，等电脑上的结果
    private func ask(label: String, _ op: @escaping () async -> String?) {
        guard waitingFor == nil else { return }
        Haptics.shared.tick()
        message = nil
        waitingFor = label
        requestTask = Task { @MainActor in
            let err = await op()
            waitingFor = nil
            if Task.isCancelled { return }
            if let err {
                message = err
                Haptics.shared.angry()
            } else {
                Haptics.shared.kaChing()
                dismiss()
            }
        }
    }

    private func cancelRequest() {
        requestTask?.cancel()
        requestTask = nil
        waitingFor = nil
    }

    private func doPair() async {
        busy = true
        defer { busy = false }
        let err: String?
        if !manualAddress.isEmpty {
            err = await client.pair(address: manualAddress, code: code)
        } else if let h = selected {
            err = await client.pair(with: h, code: code)
        } else {
            err = String(localized: "先在上面点一台电脑", bundle: AppLang.bundle)
        }
        if let err {
            message = err
            Haptics.shared.angry()
        } else {
            Haptics.shared.kaChing()
            dismiss()
        }
    }
}


/// 轻量模式：不装电脑端，在手机上填 DeepSeek、Kimi 的 API Key 直接看余额
struct DirectKeysView: View {
    @ObservedObject var client: HelperClient
    @State private var input: [String: String] = [:]
    @State private var result: [String: String] = [:]
    @State private var checking: String?

    var body: some View {
        Form {
            Section {
                Text("Key 只存在这台手机的钥匙串里，只发给对应服务的官方余额接口。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            ForEach(DirectBalance.services) { svc in
                Section {
                    let saved = DirectBalance.key(svc.id) != nil
                    SecureField(saved ? "已填过，重新填会覆盖" : "粘贴 API Key", text: Binding(get: { input[svc.id] ?? "" }, set: { input[svc.id] = $0 }))
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    HStack {
                        Button(checking == svc.id ? "检查中…" : "保存并检查") { Task { await save(svc.id) } }
                            .disabled(checking != nil || (input[svc.id] ?? "").trimmingCharacters(in: .whitespaces).isEmpty)
                        Spacer()
                        if saved {
                            Button("删除", role: .destructive) {
                                DirectBalance.setKey(svc.id, nil)
                                result[svc.id] = nil
                                Task { await client.loadUnpaired() }
                            }
                        }
                    }
                    if let r = result[svc.id] { Text(r).font(.footnote).foregroundStyle(.secondary) }
                } header: {
                    Text(svc.name)
                } footer: {
                    Text("在哪拿：\(svc.hint)")
                }
            }
            Section {
                Text("Claude Code、Codex、Grok、Cursor 等订阅的额度，以及 AI 干完活的提醒，要在电脑上装 Tokling 小助手才能看到。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
        }
        .navigationTitle("直接填 API Key")
    }

    private func save(_ id: String) async {
        let k = (input[id] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !k.isEmpty else { return }
        checking = id
        DirectBalance.setKey(id, k)
        let p = await DirectBalance.fetch(id)
        if let b = p.balance {
            result[id] = String(localized: "✓ 读到了，余额 \(b.currency == "CNY" ? "¥" : "$")\(String(format: "%.2f", b.amount))", bundle: AppLang.bundle)
            input[id] = ""
            Haptics.shared.happy()
        } else {
            DirectBalance.setKey(id, nil) // Key 不对就不留着
            result[id] = String(localized: "没读到：\(p.error ?? String(localized: "未知错误", bundle: AppLang.bundle))", bundle: AppLang.bundle)
            Haptics.shared.warning()
        }
        checking = nil
        await client.loadUnpaired()
    }
}
