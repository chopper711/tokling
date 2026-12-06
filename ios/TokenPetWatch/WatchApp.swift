import SwiftUI

@main
struct TokenPetWatchApp: App {
    @StateObject private var store = WatchStore()
    /// 手机同步过来的语言变了就整棵重建
    @ObservedObject private var lang = AppLang.State.shared

    var body: some Scene {
        WindowGroup {
            if UserDefaults.standard.bool(forKey: "petPreview") {
                PetComplicationPreview()
            } else {
                WatchRoot(store: store)
                    .environment(\.locale, AppLang.locale)
                    .id(lang.lang)
            }
        }
    }
}

/// 四页上下滑：眼睛 / 任务 / 额度 / 省了多少
struct WatchRoot: View {
    @ObservedObject var store: WatchStore
    @State private var brain = PetBrain()
    @State private var crown = 0.0
    @State private var booted = false
    /// 启动参数 -page 1 可以直接打开到第几页（模拟器截图用）：0 眼睛、1 任务、2 额度、3 省钱
    @State private var page = UserDefaults.standard.integer(forKey: "page")

    private var theme: Theme { Theme.byId(store.themeId) }
    private var style: PetStyle { PetStyle(rawValue: store.styleRaw) ?? .visor }

    var body: some View {
        TabView(selection: $page) {
            eyesPage.tag(0)
            TasksPage(store: store, theme: theme).tag(1)
            QuotaPage(store: store, theme: theme).tag(2)
            SavingsPage(store: store, theme: theme).tag(3)
        }
        .tabViewStyle(.verticalPage)
        .onAppear {
            brain.ambient = false
            brain.setData(store.snapshot, previous: nil)
            updateActivity()
            store.onEvent = { ev in
                updateActivity()
                let short = 20.0 // 和手机默认的短任务阈值一致；要不要震已由手机按设置过滤
                let quiet = ev.quiet == true || (ev.session.last?.durationSec ?? .infinity) < short
                brain.sessionEvent(ev.type, quiet: quiet, durationSec: ev.session.last?.durationSec)
            }
            if !booted {
                booted = true
                brain.boot()
            }
        }
        .onChange(of: store.snapshot) { old, new in brain.setData(new, previous: old) }
        .onChange(of: store.sessions) { _, _ in updateActivity() }
        .onChange(of: store.refreshing) { _, r in if r { brain.thinkingStarted() } else { brain.thinkingEnded() } }
        .onChange(of: store.styleRaw) { _, _ in brain.boot() }
    }

    /// 第一页：全屏一双眼睛。点它、转表冠都会有反应
    private var eyesPage: some View {
        ZStack(alignment: .bottom) {
            LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
                .ignoresSafeArea()
            TimelineView(.animation(minimumInterval: 1 / 30)) { tl in
                Canvas { ctx, size in
                    let f = brain.step(to: tl.date.timeIntervalSinceReferenceDate)
                    PetRenderer.draw(&ctx, size: size, f: f, theme: theme, style: style, minimal: true, cosplay: store.cosplay)
                }
            }
            .ignoresSafeArea()
            .contentShape(Rectangle())
            .onTapGesture(count: 2) {
                brain.touchDown(at: .zero); brain.touchUp(isDrag: false, wasLongPress: false)
                brain.touchDown(at: .zero); brain.touchUp(isDrag: false, wasLongPress: false)
            }
            .onTapGesture {
                brain.touchDown(at: .zero)
                brain.touchUp(isDrag: false, wasLongPress: false)
            }
            .onLongPressGesture(minimumDuration: 0.5) {
                brain.longPressBegan()
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { brain.touchUp(isDrag: false, wasLongPress: true) }
            }
            bottomLine
                .padding(.bottom, 2)
                .allowsHitTesting(false)
        }
        .focusable()
        .digitalCrownRotation($crown, from: -1, through: 1, by: 0.05, sensitivity: .low, isContinuous: false, isHapticFeedbackEnabled: true)
        .onChange(of: crown) { _, v in brain.crown(v) }
    }

    /// 眼睛页底部那行：有任务时显示主角会话的状态和计时，没任务才显示省钱数
    @ViewBuilder
    private var bottomLine: some View {
        if let s = store.summary.lead {
            let urgent = s.state == "needsAction" || s.state == "failed"
            let color = urgent ? theme.warn : WatchSessions.color(s.tool)
            HStack(spacing: 4) {
                Text(WatchSessions.title(s)).fontWeight(.heavy).lineLimit(1)
                Text("·").foregroundStyle(.secondary)
                Text(shortPhase(s)).lineLimit(1)
                if s.state == "working" || s.state == "needsAction", let since = WatchSessions.since(s) {
                    Text(since, style: .timer).monospacedDigit().foregroundStyle(.secondary)
                        .fixedSize()
                }
            }
            .font(.system(size: 13, weight: .semibold, design: .rounded))
            .foregroundStyle(color)
            .shadow(color: color.opacity(0.5), radius: 5)
            .minimumScaleFactor(0.7)
            .padding(.horizontal, 10)
        } else {
            Text(Fmt.usd(store.snapshot.totals.savedUSD))
                .font(.system(size: 15, weight: .heavy, design: .rounded))
                .foregroundStyle(theme.gold)
                .shadow(color: theme.gold.opacity(0.6), radius: 6)
        }
    }

    private func shortPhase(_ s: AISession) -> String {
        switch s.state {
        case "needsAction": return s.need == "permission" ? String(localized: "等你批准", bundle: AppLang.bundle) : String(localized: "在问你", bundle: AppLang.bundle)
        case "failed": return String(localized: "停了", bundle: AppLang.bundle)
        case "stalled": return String(localized: "可能卡住", bundle: AppLang.bundle)
        default: return SessionText.phase(s)
        }
    }

    /// 会话全貌变了：重算眼睛的常驻状态和卫星（和手机 RootView.updateActivity 同一套规则）
    private func updateActivity() {
        guard let st = store.sessions else {
            brain.activity = .unknown
            brain.satellites = []
            return
        }
        let list = WatchSessions.sorted(st)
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
                guard let l = s.last, let d = parseISODate(l.endedAt) else { return nil }
                return (d, l.outcome == "done")
            }.max { $0.0 < $1.0 }
            brain.activity = .rest(since: ended?.0, lastDone: ended?.1 ?? false)
        }
        var sats = active.prefix(6).map { s -> Satellite in
            let mode: Satellite.Mode = s.state == "needsAction" ? .needs : s.state == "failed" ? .failed : s.state == "stalled" ? .stalled : .working
            return Satellite(color: WatchSessions.satelliteHex(s.tool), mode: mode)
        }
        if active.count > 6, !sats.isEmpty { sats[sats.count - 1].count = active.count - 5 }
        brain.satellites = Array(sats)
    }
}

/// 第二页：每家的额度环
struct QuotaPage: View {
    @ObservedObject var store: WatchStore
    let theme: Theme

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(store.snapshot.providers.filter { !$0.windows.isEmpty || $0.balance != nil }) { p in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 4) {
                            Text(p.name).font(.system(size: 14, weight: .bold, design: .rounded))
                            if let plan = p.plan {
                                Text(plan).font(.system(size: 10, weight: .bold)).foregroundStyle(theme.dataColor)
                            }
                        }
                        if let b = p.balance {
                            Text(Fmt.money(b.amount, currency: b.currency))
                                .font(.system(size: 20, weight: .heavy, design: .rounded))
                        } else {
                            HStack(spacing: 8) {
                                ForEach(p.windows.prefix(2)) { w in WatchRing(window: w, theme: theme) }
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(8)
                    .background(RoundedRectangle(cornerRadius: 12).fill(theme.card))
                }
            }
        }
        .navigationTitle("额度")
    }
}

struct WatchRing: View {
    let window: QuotaWindow
    let theme: Theme

    var body: some View {
        let pct = min(100, max(0, window.usedPercent))
        let color = pct >= 85 ? theme.warn : pct >= 60 ? theme.gold : theme.dataColor
        VStack(spacing: 2) {
            Gauge(value: DisplayPrefs.showUsed ? pct : 100 - pct, in: 0...100) {
                EmptyView()
            } currentValueLabel: {
                Text("\(DisplayPrefs.number(pct))").font(.system(size: 13, weight: .bold, design: .rounded))
            }
            .gaugeStyle(.accessoryCircularCapacity)
            .tint(color)
            .scaleEffect(0.85)
            Text(window.label.replacingOccurrences(of: "Claude/GPT ", with: "C/G "))
                .font(.system(size: 9)).foregroundStyle(.secondary).lineLimit(1)
            Text(DisplayPrefs.reset(window.resetDate, short: true)).font(.system(size: 8)).foregroundStyle(.secondary).lineLimit(1)
        }
        .frame(maxWidth: .infinity)
    }
}

/// 第三页：省了多少 + 刷新
struct SavingsPage: View {
    @ObservedObject var store: WatchStore
    let theme: Theme

    var body: some View {
        VStack(spacing: 4) {
            Text(store.snapshot.totals.savedUSD >= 0 ? "近 30 天省下" : "离回本还差")
                .font(.system(size: 12)).foregroundStyle(.secondary)
            Text(Fmt.usd(abs(store.snapshot.totals.savedUSD)))
                .font(.system(size: 30, weight: .heavy, design: .rounded))
                .foregroundStyle(theme.gold)
                .minimumScaleFactor(0.5)
                .lineLimit(1)
            Text("API 价 \(Fmt.usd(store.snapshot.totals.last30dCostUSD)) · 订阅 \(Fmt.usd(store.snapshot.totals.subscriptionUSD))")
                .font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
            Text("今天 \(Fmt.tokens(store.snapshot.totals.todayTokens)) token")
                .font(.system(size: 11, weight: .semibold))
            Button {
                Haptics.shared.button()
                store.refresh()
            } label: {
                if store.refreshing { ProgressView() } else { Label("刷新", systemImage: "arrow.clockwise") }
            }
            .padding(.top, 4)
            Text(store.helperOld ? String(localized: "电脑上的小助手要更新，看 iPhone 上的提示", bundle: AppLang.bundle)
                 : store.phonePaired == false ? String(localized: "先在 iPhone 的 Tokling 里连接电脑", bundle: AppLang.bundle)
                 : store.isDemo ? String(localized: "演示数据 · 打开手机上的 Tokling 同步", bundle: AppLang.bundle) : (store.message ?? String(localized: "\(Fmt.ago(store.receivedAt))同步", bundle: AppLang.bundle)))
                .font(.system(size: 9)).foregroundStyle(.secondary).multilineTextAlignment(.center)
        }
        .padding(.horizontal, 4)
    }
}
