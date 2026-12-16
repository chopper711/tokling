import SwiftUI
import WidgetKit

struct RootView: View {
    @ObservedObject var client: HelperClient
    @StateObject private var feed = SessionFeed()
    @EnvironmentObject private var controlFeed: ControlFeed
    @EnvironmentObject private var control: ControlClient
    @State private var showSessions = false
    /// 对话中心（主屏「对话」按钮、「现场」卡片的「让 AI 干活」）
    @State private var showHub = false
    /// 会话列表这次打开时直接进新对话页（遥控页点了「开始新对话」）
    @State private var sessionsStartNew = false
    @State private var restAnchor = Date()
    /// 窗口偏宽还是偏高；首页的宠物区和面板在 GeometryReader 里自己算，这里给背景和极简模式用
    @State private var homeLayout = HomeLayout.wide

    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage("petStyle") private var styleRaw = PetStyle.visor.rawValue
    @AppStorage("hapticsOn") private var hapticsOn = true
    @AppStorage("hapticsStrength") private var hapticsStrength = 1.0
    @AppStorage("nightDim") private var nightDim = true
    @AppStorage("lowPower") private var lowPower = false
    @AppStorage("minimal") private var minimal = false
    @AppStorage("ambient") private var ambient = true
    @AppStorage("pure") private var pure = false
    @State private var exitShown = false
    @State private var pureTouches = 0
    @State private var exitHideTask: Task<Void, Never>?
    @AppStorage("accessory") private var accessoryRaw = Accessory.none.rawValue
    @ObservedObject private var growth = GrowthStore.shared
    @ObservedObject private var store = Store.shared
    /// AI 变装：谁在干活、停下后多留几秒
    @StateObject private var cosplay = CosplayHold()

    @State private var brain = PetBrain()
    @State private var motion = MotionSensor()
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    // 截图用：-openSettings YES；在设置里换了语言、界面重建后也回到设置页
    @State private var showSettings = UserDefaults.standard.bool(forKey: "openSettings") || AppLang.State.shared.takeReopenSettings()
    @State private var drift = CGSize.zero
    @State private var isNight = false
    @State private var booted = false
    @State private var showShare = false
    @State private var toast: Badge?
    @State private var lastToastAt = Date.distantPast
    /// 引导类弹窗：欢迎页、配对页、连不上时的排查
    @State private var guide: GuideSheet?
    /// 欢迎页只自动弹一次
    @AppStorage("welcomeShown") private var welcomeShown = false

    enum GuideSheet: String, Identifiable {
        case welcome, pairing, help
        var id: String { rawValue }
    }

    /// 系统「低电量模式」开着
    @State private var systemLowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
    /// 宠物平时的帧数：默认 30（摸它时临时 60）；省电开关、系统低电量模式、夜里调暗时降到 24
    private var petFps: Double { lowPower || systemLowPower || (nightDim && isNight) ? 24 : 30 }
    /// 有弹窗盖住主屏：宠物、HUD、扫描线都停下，不再在看不见的地方重画
    private var covered: Bool { showSettings || showSessions || showHub || showShare || guide != nil }
    /// 只有横屏挂机（宽窗口）才全屏沉浸：藏状态栏、藏 Home 条、延后边缘手势；竖屏/分屏保持正常系统栏和一次下拉
    private var immersive: Bool { homeLayout == .wide }

    private var theme: Theme { Theme.byId(themeId) }
    private var style: PetStyle { PetStyle(rawValue: styleRaw) ?? .visor }
    private var accessory: Accessory {
        let a = Accessory(rawValue: accessoryRaw) ?? .none
        return growth.isUnlocked(a) ? a : .none
    }
    private var online: Bool { client.state == .connected }
    private var linkText: String {
        switch client.state {
        case .demo: return client.lightMode ? String(localized: "只看余额", bundle: AppLang.bundle) : String(localized: "演示", bundle: AppLang.bundle)
        case .connected:
            let host = Privacy.host(client.snapshot.host.name).uppercased()
            return client.viaRelay ? host + " · " + String(localized: "经中转", bundle: AppLang.bundle) : host
        case .searching: return String(localized: "找电脑中", bundle: AppLang.bundle)
        case .offline: return String(localized: "没连上", bundle: AppLang.bundle)
        }
    }

    var body: some View {
        withGuides(withSessions(stack))
    }

    /// 引导类弹窗（欢迎、配对、连不上排查）和手表的连接提示，单独拆出来，免得 stack 太长编译器算不过来
    private func withGuides<V: View>(_ v: V) -> some View {
        v.sheet(item: $guide) { g in
            NavigationStack {
                Group {
                    switch g {
                    case .welcome: WelcomeView(client: client)
                    case .pairing: PairingView(client: client)
                    case .help: ConnectionHelpView(client: client)
                    }
                }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("关闭") { guide = nil } }
                }
            }
            .presentationDetents([.large])
            .adaptiveSheet()
        }
        .onChange(of: client.state) { _, _ in syncWatchLink() }
        .onChange(of: client.paired) { _, _ in syncWatchLink() }
        .onChange(of: client.effectiveIssue) { _, _ in syncWatchLink() }
    }

    /// 会话列表和会话状态的接线，单独拆出来，免得 body 太长编译器算不过来
    private func withSessions<V: View>(_ v: V) -> some View {
        v.sheet(isPresented: $showSessions, onDismiss: { sessionsStartNew = false }) {
            SessionsSheet(feed: feed, theme: theme, startNewChat: sessionsStartNew)
                .environmentObject(controlFeed) // 待批准卡片要用；明着传进弹窗，不靠环境自动继承
                .environmentObject(control)
                .presentationDetents([.large])
                .adaptiveSheet()
        }
        .sheet(isPresented: $showHub) {
            ChatHubView(theme: theme)
                .environmentObject(controlFeed)
                .environmentObject(control)
                .presentationDetents([.large])
                .adaptiveSheet()
        }
        .onChange(of: feed.state) { _, _ in updateActivity() }
        .onChange(of: recordingMode) { _, _ in updateActivity() } // 灵动岛和手表上的项目名也马上换
        .onChange(of: feed.supported) { _, _ in updateActivity() }
        .onChange(of: controlFeed.chats) { _, _ in refreshCosplay() }
        .onChange(of: activeCosplay) { _, new in
            brain.flashGlitch() // 换装时故障闪一下，像在变身
            PhoneSync.shared.pushCosplay(feed.isDemo ? .none : new) // 演示剧本不往手表推
        }
        .onChange(of: client.paired) { _, _ in feed.restart(); restAnchor = Date() }
    }

    private var stack: some View {
        ZStack {
            // 背景和夜间遮罩铺满全屏；宠物和面板留在安全区里，避开灵动岛和圆角
            if minimal && pure {
                // 纯净版：OLED 纯黑底（亮色主题也是黑底），整屏只有眼睛发光
                Color.black.ignoresSafeArea()
            } else {
                Backdrop(theme: theme, minimal: minimal, tall: homeLayout == .tall)
            }
            if minimal {
                minimalLayer
            } else {
                GeometryReader { geo in
                    // 只看窗口实际宽高：偏宽时左右排，否则上下排（竖着拿、Duo 内屏）。
                    // 用 AnyLayout 切换，宠物和面板还是同一份视图，翻页、动画状态都不丢
                    let mode = HomeLayout.of(geo.size)
                    let wide = mode == .wide
                    let layout = wide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
                    layout {
                        ZStack {
                            // 宠物和 HUD 每秒刷新几十次，放进独立宿主，只重算这一块，不连带右边的面板（见 IsolatedHost）
                            IsolatedHost {
                                ZStack {
                                    PetView(brain: brain, theme: theme, style: style, fps: petFps, paused: covered, accessory: accessory, cosplay: activeCosplay, onTwoFingerTap: toggleMute)
                                    PetHUD(brain: brain, theme: theme, snapshot: client.snapshot, linkText: linkText, online: online,
                                           level: Growth.level(growth.stats).lv, showToday: !feed.supported, paused: covered)
                                }
                            }
                            SessionBar(feed: feed, theme: theme, brain: brain)
                                .onTapGesture { showSessions = true }
                                .frame(maxHeight: .infinity, alignment: .bottom)
                                .padding(.bottom, 8)
                                .padding(.horizontal, 16)
                            // 扫描线只扫宠物这一块，不划过面板上的数字
                            if ambient { IsolatedHost { ScanSweep(theme: theme, paused: covered) }.allowsHitTesting(false) }
                        }
                        .frame(width: wide ? geo.size.width * HomeLayout.petWidthShare : geo.size.width,
                               height: wide ? geo.size.height : geo.size.height * HomeLayout.petHeightShare(geo.size))
                        // 宠物区和面板之间一条两头渐隐的细线：左右排时竖着，上下排时横着
                        LinearGradient(colors: [.clear, theme.dataColor.opacity(0.15), .clear],
                                       startPoint: wide ? .top : .leading, endPoint: wide ? .bottom : .trailing)
                            .frame(width: wide ? 1 : geo.size.width * 0.7, height: wide ? geo.size.height * 0.7 : 1)
                        DashboardView(client: client, feed: feed, theme: theme,
                                      onSettings: { showSettings = true },
                                      onRefresh: refresh,
                                      onMinimal: { setMinimal(true) },
                                      onShare: openShare,
                                      onEvent: handle,
                                      onStatusTap: statusTapped,
                                      onChat: openHub)
                            .padding(.top, wide ? 14 : 8)
                            .padding(.bottom, wide ? 14 : 10)
                            .padding(.leading, wide ? 12 : 14)
                            .padding(.trailing, 14)
                    }
                    .frame(width: geo.size.width, height: geo.size.height)
                    .offset(drift) // 防烧屏：整体慢慢挪几个像素
                    .animation(.easeInOut(duration: 0.35), value: mode)
                }
                .transition(.opacity)
            }
            if ambient && minimal && !pure { IsolatedHost { ScanSweep(theme: theme, paused: covered) }.allowsHitTesting(false).ignoresSafeArea(immersive ? .all : []) }
            if let b = toast {
                UnlockToast(badge: b, theme: theme, onApply: applyAction(for: b))
                    .frame(maxHeight: .infinity, alignment: .top)
                    .padding(.top, 10)
                    .padding(.horizontal, 12)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture {
                        lastToastAt = .distantPast
                        toast = nil
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { showNextUnlock() }
                    }
            }
            if let note = client.refreshNote {
                RefreshNoteView(text: note, theme: theme)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .padding(.top, 10)
                    .padding(.horizontal, 12)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { client.refreshNote = nil }
                    .task(id: note) {
                        try? await Task.sleep(nanoseconds: 3_500_000_000)
                        if client.refreshNote == note { client.refreshNote = nil }
                    }
            }
            Color.black
                .opacity(nightDim && isNight ? 0.45 : 0)
                .allowsHitTesting(false)
                .animation(.easeInOut(duration: 2), value: isNight)
                .ignoresSafeArea()
        }
        .animation(.spring(response: 0.45, dampingFraction: 0.8), value: toast?.id)
        .animation(.spring(response: 0.45, dampingFraction: 0.8), value: client.refreshNote)
        // 背景光晕、极简模式和沉浸状态按完整窗口宽高换排法（含安全区，只量尺寸、不看设备方向，也避免状态栏显隐引起临界尺寸抖动）
        .onGeometryChange(for: HomeLayout.self) { g in
            HomeLayout.of(CGSize(
                width: g.size.width + g.safeAreaInsets.leading + g.safeAreaInsets.trailing,
                height: g.size.height + g.safeAreaInsets.top + g.safeAreaInsets.bottom
            ))
        } action: { homeLayout = $0 }
        // 纯净版固定 OLED 纯黑底，浅色主题下也要用深色外观，免得状态栏黑字融进黑底里
        .preferredColorScheme(theme.isLight && !(minimal && pure) ? .light : .dark)
        #if os(iOS)
        .statusBarHidden(immersive)
        .animation(.easeInOut(duration: 0.25), value: immersive)
        .persistentSystemOverlays(immersive ? .hidden : .automatic)
        .defersSystemGestures(on: immersive ? .all : []) // 只有横屏挂机屏延后边缘手势；竖屏一次就能拉出通知/控制中心
        #endif
        .sheet(isPresented: $showSettings) {
            SettingsView(client: client, onStartChat: openNewChat)
                .presentationDetents([.large])
                .adaptiveSheet()
        }
        .sheet(isPresented: $showShare) {
            ShareSheet(snapshot: client.snapshot, theme: theme, style: style, accessory: accessory)
                .presentationDetents([.large])
                .adaptiveSheet()
        }
        .onAppear(perform: start)
        .onDisappear { feed.stop() }
        .onChange(of: client.snapshot) { old, new in
            brain.setData(new, previous: client.isDemo ? nil : old)
            if !client.isDemo { celebrateWeeklyReset(old: old, new: new) }
            if !client.isDemo {
                PhoneSync.shared.push(new, themeId: themeId, style: styleRaw)
                publish(new)
            }
        }
        .onChange(of: client.refreshing) { _, r in
            if r { brain.thinkingStarted() } else { brain.thinkingEnded() }
        }
        .onChange(of: client.state) { _, st in
            if case .offline = st { brain.offline = true } else { brain.offline = false }
        }
        .onChange(of: hapticsOn) { _, v in Haptics.shared.enabled = v }
        .onChange(of: hapticsStrength) { _, v in Haptics.shared.strength = Float(v) }
        .onChange(of: ambient) { _, v in brain.ambient = v }
        .onChange(of: styleRaw) { _, _ in brain.boot(); syncWatch() }
        .onChange(of: themeId) { _, _ in brain.boot(); syncWatch() }
        .onChange(of: accessoryRaw) { _, _ in brain.boot() }
        .onChange(of: growth.announce.count) { _, _ in showNextUnlock() }
        .task { await ticker() }
        .onReceive(NotificationCenter.default.publisher(for: .NSProcessInfoPowerStateDidChange).receive(on: RunLoop.main)) { _ in
            systemLowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        }
        .onReceive(NotificationCenter.default.publisher(for: .tokenPetPurchased)) { _ in
            // 付费页还盖着，等它收起来再庆祝
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { brain.celebrate() }
        }
    }

    /// 简洁模式：全屏只有两只大眼睛。右下角留一个淡淡的按钮回到面板
    /// 纯净版连这个按钮也藏起来：碰一下屏幕才露出 3 秒
    private var minimalLayer: some View {
        ZStack(alignment: .bottomTrailing) { // 按钮放右下角：顶边是系统下拉手势区，点了会被系统先拦住
            IsolatedHost {
                PetView(brain: brain, theme: theme, style: style, fps: petFps, paused: covered, minimal: true, pure: pure, cosplay: activeCosplay,
                        onTouch: pure ? revealExit : nil, onTwoFingerTap: toggleMute)
            }
                .offset(drift)
                .ignoresSafeArea(immersive ? .all : []) // 横屏挂机点阵铺满全屏；竖屏让出状态栏、灵动岛和底部手势区
            // 状态条居中靠下；纯净版只在要你处理时才露出来
            SessionBar(feed: feed, theme: theme, brain: brain, compact: true, urgentOnly: pure, dismissToken: pureTouches)
                .onTapGesture { showSessions = true }
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
                .padding(.bottom, 34)
                .padding(.horizontal, homeLayout == .wide ? 90 : 24)
            // 不用 Button：底边是系统手势区，触摸会被取消；这里用高优先级点按，离边缘也留够距离
            Image(systemName: "rectangle.split.2x1")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(theme.dim)
                .frame(width: 44, height: 44)
                .background(Circle().fill(theme.card.opacity(0.55)))
                .opacity(!pure || exitShown ? 0.6 : 0)
                .animation(.easeInOut(duration: 0.3), value: exitShown)
                .allowsHitTesting(!pure || exitShown)
                .contentShape(Circle().inset(by: -10))
                .highPriorityGesture(TapGesture().onEnded { setMinimal(false) })
                .zIndex(1)
                .padding(.bottom, 30)
                .padding(.trailing, 24)
        }
        .transition(.opacity)
    }

    private func revealExit() {
        pureTouches += 1 // 碰一下屏幕：纯净版的动态条收起
        exitShown = true
        exitHideTask?.cancel()
        exitHideTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            guard !Task.isCancelled else { return }
            exitShown = false
        }
    }

    /// 设置里的遥控页点了「开始新对话」：收起设置，打开对话中心
    private func openNewChat() {
        showSettings = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { showHub = true }
    }

    private func openHub() {
        Haptics.shared.button()
        showHub = true
    }

    private func setMinimal(_ v: Bool) {
        Haptics.shared.detent()
        withAnimation(.easeInOut(duration: 0.45)) { minimal = v }
        brain.boot()
    }

    /// 面板上的操作，宠物要有反应
    private func handle(_ e: DashEvent) {
        switch e {
        case .pageChanged:
            brain.lookAt(CGPoint(x: 0.95, y: 0.1), for: 1.0)
        case .ringTapped:
            brain.lookAt(CGPoint(x: 0.95, y: 0.2), for: 1.4)
        case .savingsTapped:
            brain.celebrate()
        case let .focus(id):
            brain.focus(on: id)
        }
    }

    private func start() {
        if UserDefaults.standard.bool(forKey: "openShare") { // 截图用：-openShare YES（等界面起来再弹）
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { showShare = true }
        }
        #if DEBUG
        // 截图用：-open sessions|chat|newchat|detail 打开会话列表（后三个再进对话页 / 新对话 / 第一个会话的详情页），-open control 打开设置里的遥控页，
        // -open hub 打开对话中心（空白新对话页；hubchat 再进第一个对话，hubadopt / hubadopted 接着聊电脑上的会话），-open welcome|pairing|help 打开欢迎页、配对页、连不上时的排查页
        switch UserDefaults.standard.string(forKey: "open") {
        case "sessions", "chat", "newchat", "detail": DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { showSessions = true }
        case "hub", "hubchat", "hubadopt", "hubadopted": DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { showHub = true }
        case "control": DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { showSettings = true }
        case let v?: if let g = GuideSheet(rawValue: v) { DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { guide = g } }
        default: break
        }
        #endif
        // 第一次打开、没配对、也没填 Key：先讲清楚要配合电脑上的小助手用
        if !welcomeShown, client.paired == nil, !DirectBalance.hasAnyKey, UserDefaults.standard.string(forKey: "open") == nil {
            welcomeShown = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { if client.paired == nil { guide = .welcome } }
        }
        Haptics.shared.enabled = hapticsOn
        Haptics.shared.strength = Float(hapticsStrength)
        brain.ambient = ambient
        client.startPolling()
        SessionAlerts.registerDefaults()
        feed.onEvent = { ev in handleSession(ev) }
        feed.start(client: client)
        // 刚换了语言：小组件、灵动岛、手表、提醒里的文字按新语言重写
        if AppLang.State.shared.takeResync() { syncWatch() }
        #if os(iOS)
        PetLiveActivity.shared.runDemoIfRequested() // -demoLiveActivity 截图用
        if ProcessInfo.processInfo.arguments.contains("-demoWeeklyReset") { // 截图用：3 秒后演一次周额度重置
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                brain.confetti()
                client.refreshNote = String(localized: "🎉 Claude 本周额度重置了，又满血了", bundle: AppLang.bundle)
            }
        }
        #endif
        brain.onTap = { ackLead() }
        brain.onPetted = { if feed.lead != nil { showSessions = true } }
        // 手表：推数据过去；手表点刷新时由手机去问电脑
        PhoneSync.shared.onRefreshRequest = { @MainActor in
            await client.refreshNow()
            return client.isDemo ? nil : client.snapshot
        }
        PhoneSync.shared.start()
        Store.shared.start() // 内购：读购买记录，决定哪些功能解锁
        Reminders.shared.start()
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { syncWatch(); syncWatchLink() }
        motion.onShake = { brain.shake() }
        motion.start()
        if !booted {
            booted = true
            brain.setData(client.snapshot, previous: nil)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { brain.boot() }
            // 一打开先撒一次金币：省钱是这个应用的爽点
            if client.snapshot.totals.savedUSD > 0 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { brain.celebrate() }
            }
        }
    }

    /// 周额度重置了：撒彩屑 + 顶部一句话。用掉的比例突然大降，或者重置时间往后跳了好几天，都算重置
    private func celebrateWeeklyReset(old: Snapshot, new: Snapshot) {
        var names: [String] = []
        for p in new.providers where !p.isBalance {
            guard let op = old.providers.first(where: { $0.id == p.id }) else { continue }
            for w in p.windows where (w.windowMinutes ?? 0) >= 7 * 24 * 60 - 60 {
                guard let ow = op.windows.first(where: { $0.id == w.id }), ow.usedPercent >= 5 else { continue }
                let dropped = ow.usedPercent - w.usedPercent >= 15
                let jumped = (w.resetDate?.timeIntervalSince(ow.resetDate ?? .distantFuture) ?? 0) > 3 * 86400
                if dropped || jumped { names.append(shortProviderName(p)); break }
            }
        }
        guard !names.isEmpty else { return }
        brain.confetti()
        client.refreshNote = String(localized: "🎉 \(names.joined(separator: String(localized: "、", bundle: AppLang.bundle))) 本周额度重置了，又满血了", bundle: AppLang.bundle)
    }

    // MARK: 电脑上的 AI 会话

    /// 会话全貌变了：重算眼睛的常驻状态和卫星
    /// 变装：买了才变；没配对的演示剧本免费演给人看（假数据，也方便审核和截图）
    private var activeCosplay: CosplayPair {
        store.cosplay || (feed.isDemo && Entitlements.storeEnabled) ? cosplay.pair : .none
    }

    /// 按电脑上的会话和手机发起的遥控对话重算变装；都停下后过几秒再算一次，让它变回去
    private func refreshCosplay() {
        let sessions = feed.supported ? feed.sessions.filter { !SessionAlerts.isHidden($0) } : []
        let actors = CosplayPicker.actors(sessions: sessions, chats: controlFeed.chats)
        cosplay.update(actors, now: Date())
        if actors.isEmpty && !cosplay.pair.isEmpty {
            DispatchQueue.main.asyncAfter(deadline: .now() + 4.1) { refreshCosplay() }
        }
    }

    private func updateActivity() {
        refreshCosplay()
        guard feed.supported, feed.state != nil else {
            brain.activity = .unknown
            brain.satellites = []
            return
        }
        let list = feed.sessions.filter { !SessionAlerts.isHidden($0) }
        let active = list.filter(\.isActive)
        if let s = active.first {
            switch s.state {
            case "needsAction": brain.activity = .needsAction(need: s.need)
            case "failed": brain.activity = .failed
            case "stalled": brain.activity = .stalled
            default: brain.activity = .working(phase: s.phase, kind: s.action?.kind, quotaTight: brain.quotaTight)
            }
        } else {
            let ended = list.compactMap { s -> (Date, Bool)? in
                guard let l = s.last, let d = feed.local(parseISODate(l.endedAt)) else { return nil }
                return (d, l.outcome == "done")
            }.max { $0.0 < $1.0 }
            brain.activity = .rest(since: ended?.0 ?? restAnchor, lastDone: ended?.1 ?? false)
        }
        // 卫星：最多 6 颗，再多合并到最后一颗
        var sats = active.prefix(6).map { s -> Satellite in
            let mode: Satellite.Mode = s.state == "needsAction" ? .needs : s.state == "failed" ? .failed : s.state == "stalled" ? .stalled : .working
            return Satellite(color: ToolColor.hex(s.tool), mode: mode)
        }
        if active.count > 6, !sats.isEmpty { sats[sats.count - 1].count = active.count - 5 }
        brain.satellites = Array(sats)
        // 手表和灵动岛：演示模式不往外推
        guard !feed.isDemo, let st = feed.state else { return }
        PhoneSync.shared.pushSessions(st, clockSkew: feed.clockSkew)
        #if os(iOS)
        PetLiveActivity.shared.updateSessions(lead: localized(feed.lead), running: feed.sessions.filter { $0.state == "working" }.count,
                                              waiting: feed.sessions.filter { $0.state == "needsAction" }.count, event: nil)
        #endif
    }

    private func handleSession(_ ev: SessionEvent) {
        guard !SessionAlerts.isHidden(ev.session) else { return }
        updateActivity()
        if ev.type != "progress" {
            let short = UserDefaults.standard.double(forKey: SessionAlerts.Key.shortSec)
            let quiet = ev.quiet == true || (short > 0 && (ev.session.last?.durationSec ?? .infinity) < short)
            brain.sessionEvent(ev.type, quiet: quiet, durationSec: ev.session.last?.durationSec)
        }
        // 演示剧本只演给眼睛看，不震不响：没配对时剧本会一直循环，接上提醒手机就会响个不停
        guard !feed.isDemo else { return }
        SessionAlerts.shared.handle(ev)
        PhoneSync.shared.pushEvent(ev, clockSkew: feed.clockSkew)
        #if os(iOS)
        PetLiveActivity.shared.updateSessions(lead: localized(feed.lead), running: feed.sessions.filter { $0.state == "working" }.count,
                                              waiting: feed.sessions.filter { $0.state == "needsAction" }.count, event: ev)
        #endif
    }

    /// 灵动岛的计时用手机时钟走，把会话的本轮开始时间换成手机时间
    private func localized(_ s: AISession?) -> AISession? {
        guard var s, var turn = s.turn, let d = feed.local(parseISODate(turn.startedAt)) else { return s }
        turn.startedAt = ISO8601DateFormatter().string(from: d)
        s.turn = turn
        return s
    }

    /// 单击眼睛：有会话在等你、出错或卡住时算"知道了"，停掉重复提醒
    private func ackLead() -> Bool {
        guard let s = feed.lead, ["needsAction", "failed", "stalled"].contains(s.state), s.acked != true else { return false }
        feed.ack(s.key)
        SessionAlerts.shared.stop(s.key)
        updateActivity()
        return true
    }

    /// 两指点屏幕：静音 30 分钟，再点一下取消。眼睛做"嘘"：眨一下眯眼，再看着你
    private func toggleMute() {
        let alerts = SessionAlerts.shared
        Haptics.shared.detent()
        if alerts.mutedUntil != nil {
            alerts.mute(for: nil)
            brain.sessionEvent("resolved", quiet: true, durationSec: nil)
            client.refreshNote = String(localized: "已取消静音", bundle: AppLang.bundle)
        } else {
            alerts.mute(for: 1800)
            brain.sessionEvent("aborted", quiet: true, durationSec: nil)
            brain.lookAt(.zero, for: 1.2)
            client.refreshNote = String(localized: "已静音 30 分钟，再两指点一下取消", bundle: AppLang.bundle)
        }
    }

    /// 点了底部状态行：没配对去连接，连不上看排查
    private func statusTapped() {
        guide = client.paired == nil ? .pairing : .help
    }

    /// 告诉手表：手机配没配对电脑、电脑上的小助手是不是太旧
    private func syncWatchLink() {
        PhoneSync.shared.pushLink(paired: client.paired != nil, helperOld: client.effectiveIssue == .helperTooOld)
    }

    private func syncWatch() {
        if !client.isDemo {
            PhoneSync.shared.push(client.snapshot, themeId: themeId, style: styleRaw)
            publish(client.snapshot)
        }
    }

    /// 真数据到手：记成长、写给小组件、重排提醒、更新灵动岛
    private func publish(_ s: Snapshot) {
        growth.ingest(client.isDemo ? s : client.raw) // 成长按全部服务算，藏起来的服务不影响等级
        SharedStore.save(snapshot: s, theme: themeId, style: styleRaw)
        WidgetCenter.shared.reloadAllTimelines()
        Task {
            if await Reminders.shared.requestIfNeeded() { await Reminders.shared.reschedule(for: s) }
        }
        #if os(iOS)
        PetLiveActivity.shared.update(s, style: styleRaw, themeId: themeId)
        #endif
    }

    private func openShare() {
        brain.celebrate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { showShare = true }
    }

    /// 解锁弹窗上的「换上」：只给眼睛、主题，而且现在没在用（饰品解锁时已经自动戴上）
    private func applyAction(for b: Badge) -> (() -> Void)? {
        let set: () -> Void
        switch b.reward {
        case let .style(s)? where s.rawValue != styleRaw: set = { styleRaw = s.rawValue }
        case let .theme(id)? where id != themeId: set = { themeId = id }
        default: return nil
        }
        return {
            set()
            Haptics.shared.detent()
            brain.celebrate()
            lastToastAt = .distantPast
            toast = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { showNextUnlock() }
        }
    }

    /// 解锁弹窗一个一个出；一口气解锁太多（第一次连上电脑时）就合成一条
    private func showNextUnlock() {
        guard toast == nil, !growth.announce.isEmpty else { return }
        let list = growth.announce
        if list.count >= 4 {
            growth.announce.removeAll()
            let rewards = list.compactMap(\.reward).map(\.name)
            toast = Badge(id: "bulk", title: String(localized: "一口气解锁 \(list.count) 个成就", bundle: AppLang.bundle),
                          detail: rewards.isEmpty ? String(localized: "去设置 → 成长和图鉴 看看", bundle: AppLang.bundle) : String(localized: "新到手：\(rewards.joined(separator: String(localized: "、", bundle: AppLang.bundle)))", bundle: AppLang.bundle),
                          symbol: "sparkles", reward: nil, progress: { _ in 1 })
        } else {
            toast = growth.announce.removeFirst()
        }
        brain.celebrate()
        let shownAt = Date()
        lastToastAt = shownAt
        let stay = toast.flatMap(applyAction(for:)) == nil ? 4.5 : 7.0 // 带「换上」按钮的多留一会儿
        DispatchQueue.main.asyncAfter(deadline: .now() + stay) {
            guard lastToastAt == shownAt else { return }
            withAnimation(.spring(response: 0.4)) { toast = nil }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { showNextUnlock() }
        }
    }

    private func refresh() {
        Task { await client.refreshNow() }
    }

    /// 每 0.1 秒一轮：倾斜要跟手；夜间判断、防烧屏漂移按 tick 计数折算
    private func ticker() async {
        var tick = 0
        while !Task.isCancelled {
            brain.tilt = motion.tilt
            if tick % 10 == 0 {
                let h = Calendar.current.component(.hour, from: Date())
                isNight = h >= 23 || h < 7
                brain.nightMode = nightDim && isNight
                SessionAlerts.shared.isNight = isNight
                let ud = UserDefaults.standard
                brain.restMinutes = (ud.double(forKey: SessionAlerts.Key.restJustDone), ud.double(forKey: SessionAlerts.Key.restDoze), ud.double(forKey: SessionAlerts.Key.restSleep))
            }
            if tick % 1800 == 0 && tick > 0 { // 每 3 分钟
                withAnimation(.easeInOut(duration: 6)) {
                    drift = CGSize(width: .random(in: -6...6), height: .random(in: -5...5))
                }
            }
            tick += 1
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
    }
}

/// 背景：深色渐变 + 网格 + 暗角
struct Backdrop: View {
    let theme: Theme
    var minimal = false
    /// 上下排版：光晕跟着宠物挪到上方
    var tall = false

    var body: some View {
        ZStack {
            LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
            Canvas { ctx, size in
                let step: CGFloat = 36
                var grid = Path()
                var x: CGFloat = 0
                while x < size.width { grid.move(to: CGPoint(x: x, y: 0)); grid.addLine(to: CGPoint(x: x, y: size.height)); x += step }
                var y: CGFloat = 0
                while y < size.height { grid.move(to: CGPoint(x: 0, y: y)); grid.addLine(to: CGPoint(x: size.width, y: y)); y += step }
                ctx.stroke(grid, with: .color(theme.eye.opacity(theme.isLight ? 0.05 : 0.045)), lineWidth: 0.5)
            }
            RadialGradient(colors: [theme.eye.opacity(theme.isLight ? 0.05 : 0.1), .clear], center: minimal ? .center : tall ? UnitPoint(x: 0.5, y: 0.22) : UnitPoint(x: 0.22, y: 0.5), startRadius: 0, endRadius: minimal ? 520 : 420)
            if !theme.isLight {
                RadialGradient(colors: [.clear, .black.opacity(0.55)], center: .center, startRadius: 250, endRadius: 700)
            }
        }
        .ignoresSafeArea()
    }
}

/// 手动刷新后顶部的一句话：拉到新数据，或者没拉到、先显示旧的
struct RefreshNoteView: View {
    let text: String
    let theme: Theme

    // 按当前语言的文案比较（文案都出自 HelperClient.describeRefresh 和 RootView）
    private var ok: Bool { text.hasPrefix(String(localized: "已更新", bundle: AppLang.bundle)) || text == String(localized: "已取消静音", bundle: AppLang.bundle) }
    private var muted: Bool { text == String(localized: "已静音 30 分钟，再两指点一下取消", bundle: AppLang.bundle) }

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: muted ? "bell.slash.fill" : text == String(localized: "已取消静音", bundle: AppLang.bundle) ? "bell.fill" : text.hasPrefix("🎉") ? "party.popper.fill" : ok ? "checkmark.circle.fill" : "clock.arrow.circlepath")
                .foregroundStyle(ok ? theme.dataColor : theme.gold)
            Text(text)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(theme.text)
                .lineLimit(1)
        }
        .padding(.horizontal, 14).padding(.vertical, 8)
        .background(Capsule().fill(theme.card).overlay(Capsule().stroke((ok ? theme.dataColor : theme.gold).opacity(0.4), lineWidth: 1)))
        .allowsHitTesting(true)
    }
}
