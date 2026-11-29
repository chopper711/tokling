import SwiftUI

/// 面板上发生的、宠物需要知道的事
enum DashEvent {
    case pageChanged, ringTapped, savingsTapped
    /// 右边正在看哪家服务（"现场"页为 nil）：宠物按这一家的额度出表情
    case focus(String?)
}

/// 右侧面板：省了多少 + "现场"页和服务商卡片轮播 + 底部状态
struct DashboardView: View {
    @ObservedObject var client: HelperClient
    /// 电脑上的 AI 会话；小助手支持会话时，轮播第一页是"现场"
    @ObservedObject var feed: SessionFeed
    let theme: Theme
    var onSettings: () -> Void
    var onRefresh: () -> Void
    var onMinimal: () -> Void = {}
    var onShare: () -> Void = {}
    var onEvent: (DashEvent) -> Void = { _ in }
    /// 点了底部状态行（演示时去连接电脑，连不上时看排查）
    var onStatusTap: () -> Void = {}
    /// 打开对话中心
    var onChat: () -> Void = {}
    @EnvironmentObject private var controlFeed: ControlFeed
    @EnvironmentObject private var control: ControlClient

    @State private var page = UserDefaults.standard.integer(forKey: "page") // 截图用：-page N 直接翻到第 N 页
    @State private var lastTouch = Date()

    @State private var quotaPick: QuotaPick?
    private var snap: Snapshot { client.snapshot }
    private var showLive: Bool { feed.supported }
    private var pageCount: Int { snap.providers.count + (showLive ? 1 : 0) }
    /// 当前这一页是哪家服务
    private var focusedId: String? {
        let i = page - (showLive ? 1 : 0)
        return snap.providers.indices.contains(i) ? snap.providers[i].id : nil
    }

    /// 「对话」入口：电脑支持遥控（或在演示）才有
    private var chatEntry: ChatEntry.Info? {
        ChatEntry.info(caps: client.caps, isDemo: control.isDemo,
                       pending: PendingApprovals.list(controlFeed, control).count, chats: controlFeed.chats)
    }

    var body: some View {
        let entry = chatEntry
        VStack(alignment: .leading, spacing: 10) {
            Group {
                if client.lightMode {
                    LightModeHeader(providers: snap.providers, theme: theme)
                } else {
                    SavingsHeader(totals: snap.totals, theme: theme, isDemo: client.isDemo)
                }
            }
                .contentShape(Rectangle())
                .onTapGesture {
                    // 点省钱的数字：宠物撒一把金币
                    onEvent(.savingsTapped)
                }
                .onLongPressGesture(minimumDuration: 0.5) { onShare() } // 长按直接出分享卡
            ProviderPager(providers: snap.providers, live: showLive ? feed : nil, theme: theme, page: $page, lastTouch: $lastTouch,
                          client: client, onChat: entry == nil ? nil : onChat,
                          onRingTap: { p, w in
                              onEvent(.ringTapped)
                              // 环转完一圈再弹出消耗曲线
                              DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { quotaPick = QuotaPick(provider: p, window: w) }
                          })
                // 页码点放在卡片和底栏之间的缝里，底栏留给按钮
                .overlay(alignment: .bottom) {
                    PageDots(count: pageCount, page: page, theme: theme).allowsHitTesting(false).offset(y: 8)
                }
            StatusBar(client: client, theme: theme, onSettings: onSettings, onRefresh: onRefresh, onMinimal: onMinimal, onShare: onShare, onStatusTap: onStatusTap,
                      chat: entry, onChat: onChat)
        }
        .onReceive(NotificationCenter.default.publisher(for: .init("tp.showQuotaDetail"))) { _ in
            if let p = snap.providers.first(where: { !$0.windows.isEmpty }), // 按用户排的顺序取第一家
               let w = p.windows.last { quotaPick = QuotaPick(provider: p, window: w) }
        }
        .sheet(item: $quotaPick) { pick in
            QuotaDetailSheet(client: client, provider: pick.provider, window: pick.window, theme: theme)
                .presentationDetents([.large])
                .adaptiveSheet()
        }
        .onChange(of: pageCount) { _, n in
            let want = UserDefaults.standard.integer(forKey: "page") // 截图用的 -page N 等数据到了再翻
            page = want > 0 && want < n ? want : (page >= n ? 0 : page)
        }
        // "现场"页出现时翻到它（连上电脑、演示开始）；消失时当前看的服务商页不跳
        .onChange(of: showLive) { _, v in
            let want = UserDefaults.standard.integer(forKey: "page")
            page = want > 0 && want < pageCount ? want : v ? 0 : max(0, min(pageCount - 1, page - 1))
        }
        .onChange(of: page) { _, _ in onEvent(.pageChanged) }
        .onChange(of: focusedId, initial: true) { _, id in onEvent(.focus(id)) }
        .task {
            // 一阵子没人碰就自动翻页
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 9_000_000_000)
                if Date().timeIntervalSince(lastTouch) > 15, pageCount > 1 {
                    withAnimation(.spring(response: 0.5, dampingFraction: 0.85)) { page = (page + 1) % pageCount }
                }
            }
        }
    }
}

// MARK: - 省了多少

/// 轻量模式（没连电脑，只在手机上填了 API Key）的顶部：余额合计 + 提示装电脑端
struct LightModeHeader: View {
    let providers: [ProviderSnapshot]
    let theme: Theme

    var body: some View {
        let bal = providers.compactMap(\.balance)
        let cny = bal.filter { $0.currency == "CNY" }.map(\.amount).reduce(0, +)
        let usd = bal.filter { $0.currency != "CNY" }.map(\.amount).reduce(0, +)
        HStack(alignment: .lastTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                Text("API 余额 · 手机直连")
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(theme.dim)
                Text(cny > 0 || usd == 0 ? String(format: "¥%.2f", cny) : String(format: "$%.2f", usd))
                    .font(.system(size: 46, weight: .heavy, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(LinearGradient(colors: [theme.gold, theme.gold.opacity(0.75)], startPoint: .top, endPoint: .bottom))
                    .shadow(color: theme.gold.opacity(theme.isLight ? 0 : 0.55), radius: 14)
                    .lineLimit(1)
                    .minimumScaleFactor(0.5)
            }
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 3) {
                Text("电脑装上小助手")
                Text("看订阅额度和完成提醒")
            }
            .font(.system(size: 11.5, design: .rounded))
            .foregroundStyle(theme.dim)
            .lineLimit(1)
            .padding(.bottom, 6)
        }
    }
}

struct SavingsHeader: View {
    let totals: Totals
    let theme: Theme
    let isDemo: Bool
    @State private var shown: Double = 0

    var body: some View {
        let saved = totals.savedUSD
        HStack(alignment: .lastTextBaseline, spacing: 12) {
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 6) {
                    Text(saved >= 0 ? "近 30 天订阅帮你省下" : "离回本还差")
                        .font(.system(size: 13, weight: .medium))
                        .lineLimit(1).minimumScaleFactor(0.7)
                        .foregroundStyle(theme.dim)
                    if isDemo {
                        Text("演示数据")
                            .font(.system(size: 10, weight: .bold))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(Capsule().fill(theme.accent.opacity(0.25)))
                            .foregroundStyle(theme.accent)
                    }
                }
                HStack(alignment: .top, spacing: 5) {
                    Text(Fmt.usd(abs(shown)))
                        .font(.system(size: 46, weight: .heavy, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(LinearGradient(colors: [theme.gold, theme.gold.opacity(0.75)], startPoint: .top, endPoint: .bottom))
                        .shadow(color: theme.gold.opacity(theme.isLight ? 0 : 0.55), radius: 14)
                        .contentTransition(.numericText(value: shown))
                        .lineLimit(1)
                        .minimumScaleFactor(0.5)
                    // 回本倍数：订阅费 × 几（和分享卡同一个角标，小一号）
                    if totals.subscriptionUSD > 0 {
                        PayoffBadgeView(multiple: totals.last30dCostUSD / totals.subscriptionUSD, theme: theme, scale: 0.8)
                            .padding(.top, 4)
                    }
                }
            }
            Spacer(minLength: 0)
            // 省下的钱怎么算出来的：API 标价 − 订阅月费
            VStack(alignment: .trailing, spacing: 3) {
                Text("API 标价 \(Fmt.usd(totals.last30dCostUSD))")
                Text("订阅合计 \(Fmt.price(totals.subscriptionUSD))/月")
                Text("按公开标价估算 · 仅供参考")
                    .font(.system(size: 9.5))
                    .opacity(0.7)
            }
            .font(.system(size: 11.5, design: .rounded))
            .monospacedDigit()
            .foregroundStyle(theme.dim)
            .lineLimit(1)
            .padding(.bottom, 6)
        }
        .onAppear { animate(to: totals.savedUSD) }
        .onChange(of: totals.savedUSD) { _, v in animate(to: v) }
    }

    private func animate(to v: Double) {
        withAnimation(.spring(response: 1.2, dampingFraction: 0.9)) { shown = v }
    }
}

// MARK: - 服务商轮播

struct PageDots: View {
    let count: Int
    let page: Int
    let theme: Theme

    var body: some View {
        HStack(spacing: 5) {
            ForEach(0..<count, id: \.self) { i in
                Capsule()
                    .fill(i == page ? theme.dataColor : theme.dim.opacity(0.4))
                    .frame(width: i == page ? 14 : 5, height: 5)
            }
        }
        .frame(maxWidth: .infinity)
        .animation(.spring(response: 0.35), value: page)
    }
}

struct ProviderPager: View {
    let providers: [ProviderSnapshot]
    /// 不为空时第一页是"现场"
    var live: SessionFeed? = nil
    let theme: Theme
    @Binding var page: Int
    @Binding var lastTouch: Date
    var client: HelperClient? = nil
    /// 「现场」卡片右上角的「让 AI 干活」；nil 时不显示
    var onChat: (() -> Void)? = nil
    var onRingTap: (ProviderSnapshot, QuotaWindow) -> Void = { _, _ in }
    @GestureState private var dragX: CGFloat = 0

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let first = live == nil ? 0 : 1
            let count = providers.count + first
            ZStack {
                if let live {
                    LiveCard(feed: live, theme: theme, client: client, onChat: onChat)
                        .frame(width: w, height: geo.size.height)
                        .offset(x: CGFloat(0 - page) * (w + 16) + dragX)
                        .opacity(page <= 1 ? 1 : 0)
                }
                ForEach(Array(providers.enumerated()), id: \.element.id) { j, p in
                    let i = j + first
                    ProviderCard(provider: p, theme: theme, active: i == page, onRingTap: { w in onRingTap(p, w) },
                                 onEdgeSwipe: { dir in
                                     // 额度环翻到头了再往外划：交给外面翻到隔壁服务
                                     lastTouch = Date()
                                     let np = max(0, min(count - 1, page + dir))
                                     guard np != page else { return }
                                     Haptics.shared.detent()
                                     withAnimation(.spring(response: 0.42, dampingFraction: 0.82)) { page = np }
                                 })
                        .frame(width: w, height: geo.size.height)
                        .offset(x: CGFloat(i - page) * (w + 16) + dragX)
                        .opacity(abs(i - page) <= 1 ? 1 : 0)
                }
            }
            .clipped()
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 10)
                    .updating($dragX) { v, s, _ in
                        // 两头拉不动时加阻尼
                        let edge = (page == 0 && v.translation.width > 0) || (page == count - 1 && v.translation.width < 0)
                        s = edge ? v.translation.width * 0.3 : v.translation.width
                    }
                    .onEnded { v in
                        lastTouch = Date()
                        let threshold = w * 0.18
                        var np = page
                        if v.predictedEndTranslation.width < -threshold { np = min(page + 1, count - 1) }
                        if v.predictedEndTranslation.width > threshold { np = max(page - 1, 0) }
                        if np != page { Haptics.shared.detent() }
                        withAnimation(.spring(response: 0.42, dampingFraction: 0.82)) { page = np }
                    }
            )
        }
    }
}

/// 点了哪个额度环
struct QuotaPick: Identifiable {
    let provider: ProviderSnapshot
    let window: QuotaWindow
    var id: String { provider.id + "/" + window.id }
}

// MARK: - 现场

/// "现场"页：电脑上的 AI 此刻在干什么、今天干了多少，下面是最近十条事件流水（设计文档 5.3）
struct LiveCard: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    @ObservedObject var feed: SessionFeed
    let theme: Theme
    var client: HelperClient? = nil
    var onChat: (() -> Void)? = nil
    @State private var showInsights = false

    var body: some View {
        let list = feed.sessions.filter { !SessionAlerts.isHidden($0) }
        let running = list.filter { $0.state == "working" || $0.state == "stalled" }.count
        let waiting = list.filter { $0.state == "needsAction" }.count
        let today = feed.state?.today ?? .zero
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text("现场")
                    .font(.system(size: 19, weight: .bold, design: .rounded))
                    .foregroundStyle(theme.text)
                LiveTag(theme: theme, hot: running + waiting > 0)
                Spacer()
                if let onChat {
                    Button {
                        onChat()
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: "sparkles").font(.system(size: 10, weight: .bold))
                            Text("让 AI 干活").font(.system(size: 11.5, weight: .bold))
                            Image(systemName: "chevron.right").font(.system(size: 8, weight: .heavy))
                        }
                        .foregroundStyle(theme.dataColor)
                        .padding(.horizontal, 9)
                        .frame(height: 24)
                        .background(Capsule().fill(theme.dataColor.opacity(0.12)))
                        .overlay(Capsule().stroke(theme.dataColor.opacity(0.35), lineWidth: 1))
                        .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                } else {
                    Text("电脑上的 Claude Code 和 Codex")
                        .font(.system(size: 10))
                        .foregroundStyle(theme.dim)
                        .lineLimit(1)
                }
            }
            .frame(height: 24)

            HStack(spacing: 6) {
                LiveStat(value: [("\(running)", Self.countUnit)], label: "正在跑", color: running > 0 ? theme.dataColor : theme.dim, theme: theme)
                LiveStat(value: [("\(waiting)", Self.countUnit)], label: "等你", color: waiting > 0 ? theme.warn : theme.dim, theme: theme)
                LiveStat(value: [("\(today.turnsDone)", Self.turnUnit)], label: "今日完成", color: theme.text, theme: theme)
                LiveStat(value: Self.parts(today.workSec), label: "AI 干活", color: theme.gold, theme: theme)
                LiveStat(value: Self.parts(today.longestTurnSec), label: "最长一轮", color: theme.text, theme: theme)
            }

            // 今天最费钱的项目，点开看完整的花费分析
            if let top = client?.snapshot.topProjectsToday, !top.isEmpty {
                Button { showInsights = true } label: { TopProjectsLine(projects: top, theme: theme) }
                    .buttonStyle(.plain)
            } else if client != nil {
                Button { showInsights = true } label: {
                    HStack(spacing: 6) {
                        Image(systemName: "chart.bar.xaxis")
                        Text("花费分析：钱花在哪个项目")
                        Spacer()
                        Image(systemName: "chevron.right")
                    }
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(theme.dim)
                }
                .buttonStyle(.plain)
            }

            // 事件流水
            Rectangle().fill(theme.dataColor.opacity(0.12)).frame(height: 1)
            if feed.recent.isEmpty {
                Text("还没有新事件，电脑上开工后这里会一条条滚出来")
                    .font(.system(size: 11))
                    .foregroundStyle(theme.dim)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 5) {
                        ForEach(feed.recent, id: \.seq) { e in EventLine(event: e, feed: feed, theme: theme) }
                    }
                    .animation(.spring(response: 0.35, dampingFraction: 0.85), value: feed.recent.first?.seq)
                }
                .frame(maxHeight: .infinity, alignment: .top)
                .mask(LinearGradient(stops: [.init(color: .black, location: 0.8), .init(color: .clear, location: 1)], startPoint: .top, endPoint: .bottom))
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(theme.card)
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(LinearGradient(colors: [.white.opacity(theme.isLight ? 0.25 : 0.045), .clear], startPoint: .top, endPoint: .center)))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .stroke(LinearGradient(colors: [theme.dataColor.opacity(0.35), theme.dataColor.opacity(0.06)], startPoint: .top, endPoint: .bottom), lineWidth: 1))
        )
        .onReceive(NotificationCenter.default.publisher(for: .init("tp.showInsights"))) { _ in showInsights = true }
        .sheet(isPresented: $showInsights) {
            if let client { InsightsSheet(client: client, theme: theme).presentationDetents([.large]).adaptiveSheet() }
        }
    }

    /// 数字后面的量词：英文不需要
    static var countUnit: String { AppLang.isChinese ? "个" : "" }
    static var turnUnit: String { AppLang.isChinese ? "轮" : "" }

    /// 时长拆成"数字 + 单位"几段，数字大、单位小：2 时 36 分、23 分、40 秒
    static func parts(_ sec: Double) -> [(String, String)] {
        let s = Int(max(0, sec))
        if s < 60 { return [("\(s)", String(localized: "秒", bundle: AppLang.bundle))] }
        if s < 3600 { return [("\(s / 60)", String(localized: "分", bundle: AppLang.bundle))] }
        let m = s % 3600 / 60
        return m == 0 ? [("\(s / 3600)", String(localized: "时", bundle: AppLang.bundle))] : [("\(s / 3600)", String(localized: "时", bundle: AppLang.bundle)), ("\(m)", String(localized: "分", bundle: AppLang.bundle))]
    }
}

/// "现场"页一行：今天最费钱的 3 个项目，横条按费用比例
private struct TopProjectsLine: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    let projects: [TopProject]
    let theme: Theme

    var body: some View {
        let maxCost = projects.map(\.costUSD).max() ?? 1
        HStack(spacing: 10) {
            Text("今天\n最费")
                .font(.system(size: 10, weight: .semibold))
                .foregroundStyle(theme.dim)
                .fixedSize()
            ForEach(projects.prefix(3), id: \.name) { p in
                // 名字一行、金额加比例条一行，名字能占满整格
                VStack(alignment: .leading, spacing: 2) {
                    Text(Privacy.project(p.name) ?? p.name).font(.system(size: 11, weight: .semibold)).foregroundStyle(theme.text)
                        .lineLimit(1).minimumScaleFactor(0.7).truncationMode(.middle)
                    HStack(spacing: 5) {
                        Text(Fmt.usd(p.costUSD, decimals: p.costUSD < 10)).font(.system(size: 11, weight: .bold, design: .rounded))
                            .foregroundStyle(theme.gold).monospacedDigit().fixedSize()
                        Capsule().fill(theme.dataColor.opacity(0.7))
                            .frame(width: max(4, 34 * CGFloat(p.costUSD / maxCost)), height: 3)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            Image(systemName: "chevron.right").font(.system(size: 10, weight: .bold)).foregroundStyle(theme.dim)
        }
    }
}

/// 标题旁的 LIVE 小标：有任务在跑时圆点呼吸（呼吸交给 Core Animation，见 PulseDot 的说明）
private struct LiveTag: View {
    let theme: Theme
    let hot: Bool

    var body: some View {
        HStack(spacing: 4) {
            if hot {
                PulseDot(color: theme.warn, size: 6, period: 1.8, glow: 3...3)
            } else {
                Circle().fill(theme.dim).frame(width: 6, height: 6)
            }
            Text("LIVE").font(.system(size: 9.5, weight: .heavy, design: .monospaced))
        }
        .foregroundStyle(hot ? theme.warn : theme.dim)
        .padding(.horizontal, 6).padding(.vertical, 2)
        .background(Capsule().stroke((hot ? theme.warn : theme.dim).opacity(0.6), lineWidth: 1))
    }
}

private struct LiveStat: View {
    let value: [(String, String)]
    let label: LocalizedStringKey
    let color: Color
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 1) {
                ForEach(Array(value.enumerated()), id: \.offset) { _, p in
                    Text(p.0).font(.system(size: 20, weight: .heavy, design: .rounded)).foregroundStyle(color)
                    Text(p.1).font(.system(size: 10, weight: .semibold)).foregroundStyle(theme.dim).padding(.trailing, 2)
                }
            }
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.6)
            Text(label).font(.system(size: 10)).foregroundStyle(theme.dim).lineLimit(1)
        }
        .fixedSize() // 每格至少放得下自己的数字，多出来的宽度再平分
        .padding(.horizontal, 8).padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(theme.dataColor.opacity(theme.isLight ? 0.08 : 0.06)))
    }
}

/// 事件流水一行：时刻、工具色点、事件、项目、细节
private struct EventLine: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    let event: SessionEvent
    @ObservedObject var feed: SessionFeed
    let theme: Theme

    var body: some View {
        let e = event
        let tone: Color = e.type == "needsAction" || e.type == "failed" ? theme.warn
            : e.type == "done" ? theme.gold
            : e.type == "started" ? theme.dataColor : theme.text.opacity(0.75)
        HStack(spacing: 7) {
            Text((feed.local(parseISODate(e.at)) ?? Date()).formatted(.dateTime.hour(.twoDigits(amPM: .omitted)).minute(.twoDigits).second(.twoDigits)))
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(theme.dim)
            Circle().fill(Color(hex: ToolColor.hex(e.session.tool))).frame(width: 6, height: 6)
            Text(SessionText.event(e.type))
                .font(.system(size: 11.5, weight: .bold))
                .foregroundStyle(tone)
                .frame(width: AppLang.isChinese ? 34 : 66, alignment: .leading) // 英文事件名更长
            Text(SessionText.name(e.session))
                .font(.system(size: 11.5, weight: .semibold))
                .foregroundStyle(theme.text.opacity(0.9))
            if let d = SessionText.eventDetail(e) {
                Text(d).font(.system(size: 11)).foregroundStyle(theme.dim)
            }
        }
        .lineLimit(1)
        .monospacedDigit()
        .transition(.move(edge: .top).combined(with: .opacity))
    }
}

struct ProviderCard: View {
    /// 月费：跟在套餐胶囊后面的小字，比如 "$100/月"
    /// 额度窗口名的后缀（小助手按手机语言出，中英都认）：同一家多组额度按前缀分组、窄屏换行用
    static let windowSuffixes = [" 5 小时", " 本周", " 5-hour", " Weekly"]

    static func feeText(_ p: ProviderSnapshot) -> String? {
        guard p.kind == "subscription", let m = p.monthlyPriceUSD else { return nil }
        return m > 0 ? String(localized: "\(Fmt.price(m))/月", bundle: AppLang.bundle) : (p.plan == "免费" || p.plan == "Free" ? nil : String(localized: "免费", bundle: AppLang.bundle))
    }

    let provider: ProviderSnapshot
    let theme: Theme
    let active: Bool
    var onRingTap: (QuotaWindow) -> Void = { _ in }
    /// 额度环翻到头还往外划：-1 往前一家，1 往后一家
    var onEdgeSwipe: (Int) -> Void = { _ in }
    @State private var replay = 0
    /// 额度超过两个时分组显示，当前看第几组
    @State private var group = 0
    @GestureState private var groupDrag: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text(provider.name)
                    .font(.system(size: 19, weight: .bold, design: .rounded))
                    .foregroundStyle(theme.text)
                    .lineLimit(1)
                    .fixedSize()
                    .layoutPriority(3)
                if let plan = provider.plan {
                    Text(plan)
                        .font(.system(size: 11, weight: .bold))
                        .lineLimit(1)
                        .fixedSize()
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Capsule().stroke(theme.dataColor.opacity(0.7), lineWidth: 1))
                        .foregroundStyle(theme.dataColor)
                        .layoutPriority(2)
                }
                if let fee = Self.feeText(provider) {
                    Text(fee)
                        .font(.system(size: 12, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(theme.dim)
                        .lineLimit(1)
                        .fixedSize()
                        .layoutPriority(2)
                }
                Spacer(minLength: 0)
            }
            .frame(height: 24)

            if provider.status != "ok" && provider.windows.isEmpty && provider.balance == nil {
                Spacer()
                ProviderTroubleView(message: provider.error, theme: theme)
                Spacer()
                footer
            } else if let b = provider.balance {
                BalanceBlock(balance: b, theme: theme)
                    .frame(maxHeight: .infinity)
                footer
            } else {
                // 横屏高度有限：额度环在左，今天的用量和 30 天柱状图在右；放不下时去掉柱状图，今天用量挪到底部一行
                if provider.windows.isEmpty {
                    HStack(alignment: .center, spacing: 12) {
                        QuotaMissing(message: provider.error, theme: theme)
                        if let u = provider.usage {
                            Spacer(minLength: 4)
                            UsageStrip(usage: u, theme: theme)
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                } else {
                    GeometryReader { g in
                        ringsRow(width: g.size.width, height: g.size.height)
                            .frame(width: g.size.width, height: g.size.height, alignment: .leading)
                    }
                }
                footer
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading) // 内容少的卡片也撑满
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(theme.card)
                // 顶部一层淡淡的高光 + 上亮下暗的描边，卡片才有厚度
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(LinearGradient(colors: [.white.opacity(theme.isLight ? 0.25 : 0.045), .clear], startPoint: .top, endPoint: .center)))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .stroke(LinearGradient(colors: [theme.dataColor.opacity(0.35), theme.dataColor.opacity(0.06)], startPoint: .top, endPoint: .bottom), lineWidth: 1))
        )
        .onChange(of: active) { _, a in if a { replay += 1 } }
    }

    /// 额度分组：两个以内一组；多了先按“Gemini / Claude/GPT”这种前缀分，分不开就两个一组
    private var groups: [[QuotaWindow]] {
        let ws = provider.windows
        guard ws.count > 2 else { return [ws] }
        var keys: [String] = []
        var map: [String: [QuotaWindow]] = [:]
        for w in ws {
            var k = w.label
            for suf in Self.windowSuffixes where k.hasSuffix(suf) { k = String(k.dropLast(suf.count)) }
            if map[k] == nil { keys.append(k) }
            map[k, default: []].append(w)
        }
        let byPrefix = keys.map { map[$0]! }
        if byPrefix.count > 1, byPrefix.count < ws.count, byPrefix.allSatisfy({ $0.count <= 2 }) { return byPrefix }
        return stride(from: 0, to: ws.count, by: 2).map { Array(ws[$0..<min($0 + 2, ws.count)]) }
    }

    private static let sideW: CGFloat = 30 * 3.5 + 29 * 1.5

    /// 环的直径同时受卡片高度和宽度限制；右边留一块放柱状图或额度一览
    private func ringLayout(width: CGFloat, height: CGFloat, n: Int, paged: Bool) -> (d: CGFloat, side: Bool) {
        let n = CGFloat(max(1, n))
        let twoLine = provider.windows.contains { w in ProviderCard.windowSuffixes.contains { w.label.contains($0) } }
        let labels: CGFloat = 42 + (twoLine ? 15 : 0) + (paged ? 12 : 0)
        let byHeight = min(96, height - labels)
        let side = provider.usage != nil || paged
        let gap: CGFloat = 10
        let byWidth = (width - (side ? Self.sideW + 16 : 0) - (n - 1) * gap) / n - 24
        return (max(50, min(byHeight, byWidth)), side)
    }

    /// 左边当前一组额度环（多组时左右划切换），右边柱状图或全部额度一览
    @ViewBuilder
    private func ringsRow(width: CGFloat, height: CGFloat) -> some View {
        let gs = groups
        let gi = min(group, gs.count - 1)
        let cur = gs[gi]
        let paged = gs.count > 1
        let fit = ringLayout(width: width, height: height, n: cur.count, paged: paged)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 12) {
                VStack(spacing: 6) {
                    HStack(spacing: 10) {
                        ForEach(cur) { w in
                            QuotaRing(window: w, theme: theme, compact: false, diameter: fit.d, replay: replay)
                                .onTapGesture {
                                    Haptics.shared.ringSweep(percent: w.usedPercent)
                                    replay += 1
                                    onRingTap(w)
                                }
                        }
                    }
                    .id(gi)
                    .transition(.asymmetric(insertion: .opacity.combined(with: .offset(x: 24)), removal: .opacity))
                    .offset(x: groupDrag * 0.35)
                    if paged {
                        HStack(spacing: 5) {
                            ForEach(0..<gs.count, id: \.self) { i in
                                Capsule().fill(i == gi ? theme.dataColor : theme.dim.opacity(0.35))
                                    .frame(width: i == gi ? 14 : 5, height: 5)
                            }
                        }
                        .frame(height: 6)
                    }
                }
                .frame(maxWidth: fit.side ? nil : .infinity)
                .contentShape(Rectangle())
                .highPriorityGesture(paged ? DragGesture(minimumDistance: 12)
                    .updating($groupDrag) { v, st, _ in st = v.translation.width }
                    .onEnded { v in
                        let dx = v.predictedEndTranslation.width
                        guard abs(dx) > 40 else { return }
                        let dir = dx < 0 ? 1 : -1
                        let ng = gi + dir
                        if ng < 0 || ng >= gs.count { onEdgeSwipe(dir); return }
                        Haptics.shared.tick()
                        withAnimation(.spring(response: 0.38, dampingFraction: 0.85)) { group = ng }
                        replay += 1
                    } : nil)
                if fit.side {
                    Spacer(minLength: 4)
                    if let u = provider.usage {
                        UsageStrip(usage: u, theme: theme)
                    } else {
                        WindowsOverview(groups: gs, current: gi, theme: theme) { i in
                            Haptics.shared.tick()
                            withAnimation(.spring(response: 0.38, dampingFraction: 0.85)) { group = i }
                            replay += 1
                        }
                        .frame(width: Self.sideW)
                    }
                }
            }
            .frame(maxHeight: .infinity)
        }
    }

    /// 卡片底部固定留一行：来源或“沿用旧数据”的说明；没有也占位，各卡片版式才对得齐
    @ViewBuilder
    private var footer: some View {
        if let note = provider.note {
            Label(note, systemImage: "clock.arrow.circlepath")
                .font(.system(size: 10))
                .foregroundStyle(theme.dim)
                .lineLimit(1)
                .frame(height: 14)
        } else if provider.source != nil {
            SourceLine(provider: provider, theme: theme).frame(height: 14)
        } else {
            Color.clear.frame(height: 14)
        }
    }
}

/// 没有本地用量的订阅（Antigravity）右边放全部额度一览：每组一行标题，下面每个额度一条细进度条；点哪组左边就切到哪组
struct WindowsOverview: View {
    let groups: [[QuotaWindow]]
    let current: Int
    let theme: Theme
    var onPick: (Int) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(Array(groups.enumerated()), id: \.offset) { i, g in
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(g) { w in
                        let pct = min(100, max(0, w.usedPercent))
                        let shown = DisplayPrefs.showUsed ? pct : 100 - pct
                        let color = pct >= 85 ? theme.warn : pct >= 60 ? theme.gold : theme.dataColor
                        HStack(spacing: 5) {
                            Text(w.label)
                                .font(.system(size: 9.5, weight: i == current ? .semibold : .regular))
                                .foregroundStyle(i == current ? theme.text : theme.dim)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                            Spacer(minLength: 2)
                            Text("\(DisplayPrefs.number(pct))\(DisplayPrefs.unit)")
                                .font(.system(size: 9.5, weight: .bold, design: .rounded))
                                .monospacedDigit()
                                .foregroundStyle(theme.text.opacity(i == current ? 1 : 0.7))
                        }
                        GeometryReader { g in
                            ZStack(alignment: .leading) {
                                Capsule().fill(theme.dim.opacity(0.15))
                                Capsule().fill(color.opacity(i == current ? 1 : 0.55)).frame(width: g.size.width * shown / 100)
                            }
                        }
                        .frame(height: 4)
                    }
                }
                .padding(6)
                .background(RoundedRectangle(cornerRadius: 8).fill(theme.dataColor.opacity(i == current ? 0.1 : 0)))
                .contentShape(Rectangle())
                .onTapGesture { onPick(i) }
            }
        }
    }
}

/// 放不下柱状图时，今天的用量收成一行
struct TodayLine: View {
    let usage: UsageSummary
    let theme: Theme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text("今天").font(.system(size: 10.5)).foregroundStyle(theme.dim)
            Text(Fmt.tokens(usage.today.tokens)).font(.system(size: 13, weight: .bold, design: .rounded)).foregroundStyle(theme.text)
            Text("≈ \(Fmt.usd(usage.today.costUSD))").font(.system(size: 11, design: .rounded)).foregroundStyle(theme.dim)
            Text("· 近 30 天 \(Fmt.tokens(usage.last30d.tokens)) token").font(.system(size: 10.5)).foregroundStyle(theme.dim)
        }
        .monospacedDigit()
        .lineLimit(1)
        .frame(height: 12)
    }
}

// MARK: - 额度环

struct QuotaRing: View {
    let window: QuotaWindow
    let theme: Theme
    var compact = false
    var diameter: CGFloat? = nil // 不传就用默认大小
    var replay = 0
    @State private var progress: Double = 0

    var body: some View {
        let pct = min(100, max(0, window.usedPercent))
        let color = pct >= 85 ? theme.warn : pct >= 60 ? theme.gold : theme.dataColor
        let d: CGFloat = diameter ?? (compact ? 54 : 74)
        let lw: CGFloat = max(7, d * 0.115)
        VStack(spacing: 4) {
            ZStack {
                Circle().stroke(theme.dim.opacity(0.13), lineWidth: lw)
                // 底轨上一圈细刻度，像仪表
                Circle().inset(by: lw / 2 + 3)
                    .stroke(theme.dim.opacity(0.22), style: StrokeStyle(lineWidth: 1.5, dash: [1, 5]))
                Circle()
                    .trim(from: 0, to: (DisplayPrefs.showUsed ? progress : max(0, 100 - progress)) / 100) // 弧长跟中间的数字一致（剩余或已用）
                    .stroke(color, style: StrokeStyle(lineWidth: lw, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                    .shadow(color: color.opacity(theme.isLight ? 0 : 0.7), radius: 6)
                // 均匀节奏刻度：均匀用的话此刻应该还剩这么多；弧短于刻度 = 用快了
                if let p = window.pace() {
                    let mark = (DisplayPrefs.showUsed ? p.expected : 100 - p.expected) / 100
                    Circle()
                        .trim(from: max(0, mark - 0.006), to: min(1, mark + 0.006))
                        .stroke(theme.text.opacity(0.9), style: StrokeStyle(lineWidth: lw + 5, lineCap: .butt))
                        .rotationEffect(.degrees(-90))
                }
                VStack(spacing: -2) {
                    Text("\(DisplayPrefs.number(pct))")
                        .font(.system(size: max(17, d * 0.31), weight: .heavy, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(theme.text)
                    Text(DisplayPrefs.unit)
                        .font(.system(size: max(10, d * 0.12), weight: .medium))
                        .foregroundStyle(theme.dim)
                }
            }
            .frame(width: d, height: d)
            // 环的描边和节奏刻度都会伸出框外（刻度比环宽 5pt，落在底部缺口附近时最明显），
            // 给下面的标签让出这段距离，免得"本周"压在刻度上
            .padding(.bottom, lw / 2 + 3)
            // "Claude/GPT 本周" 这类长标签拆成两行，免得挤到隔壁
            Text(ProviderCard.windowSuffixes.reduce(window.label) { $0.replacingOccurrences(of: $1, with: "\n" + $1.dropFirst()) })
                .font(.system(size: compact ? 10 : 12, weight: .semibold))
                .foregroundStyle(theme.text)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: d + (compact ? 16 : 24))
            TimelineView(.periodic(from: .now, by: 30)) { tl in
                let p = window.pace(now: tl.date)
                Group {
                    if let out = p?.runOut {
                        // 照现在的速度撑不到重置
                        Text("约 \(Fmt.clock(out, now: tl.date)) 用完").foregroundStyle(theme.warn)
                    } else if p?.leftover == true {
                        Text("快重置 · 抓紧用").foregroundStyle(theme.text.opacity(0.75))
                    } else {
                        Text(DisplayPrefs.reset(window.resetDate, now: tl.date, short: compact))
                            .foregroundStyle(theme.dim)
                    }
                }
                .font(.system(size: compact ? 10 : 10.5, weight: p?.runOut != nil ? .semibold : .regular))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(width: d + (compact ? 16 : 24))
            }
        }
        .frame(minWidth: d)
        .onAppear { run() }
        .onChange(of: replay) { _, _ in run() }
        .onChange(of: window.usedPercent) { _, _ in run() }
    }

    private func run() {
        progress = 0
        withAnimation(.easeOut(duration: 0.9)) { progress = min(100, max(0, window.usedPercent)) }
    }
}

// MARK: - 30 天柱状图

struct UsageStrip: View {
    let usage: UsageSummary
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text("今天")
                    .font(.system(size: 10.5)).foregroundStyle(theme.dim)
                Text(Fmt.tokens(usage.today.tokens))
                    .font(.system(size: 16, weight: .bold, design: .rounded)).foregroundStyle(theme.text)
                Text("≈ \(Fmt.usd(usage.today.costUSD))")
                    .font(.system(size: 11.5, weight: .semibold, design: .rounded)).foregroundStyle(theme.dim)
            }
            .monospacedDigit()
            .lineLimit(1)
            let maxT = max(1, usage.daily.map(\.tokens).max() ?? 1)
            HStack(alignment: .bottom, spacing: 1.5) {
                ForEach(Array(usage.daily.enumerated()), id: \.offset) { i, d in
                    RoundedRectangle(cornerRadius: 1.2)
                        .fill(i == usage.daily.count - 1 ? theme.gold : theme.dataColor.opacity(0.3 + 0.55 * d.tokens / maxT))
                        .frame(width: 3.5, height: max(2, 54 * d.tokens / maxT))
                }
            }
            .frame(height: 56, alignment: .bottom)
            // 近 30 天按 API 标价折算多少钱（原来在标题行右边，和套餐、月费挤在一起）
            Text("近 30 天 \(Fmt.tokens(usage.last30d.tokens)) token")
                .font(.system(size: 10)).foregroundStyle(theme.dim)
                .monospacedDigit()
            if usage.last30d.costUSD > 0 {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text("按 API 价").font(.system(size: 10)).foregroundStyle(theme.dim)
                    Text(Fmt.usd(usage.last30d.costUSD))
                        .font(.system(size: 14, weight: .heavy, design: .rounded))
                        .foregroundStyle(theme.gold)
                }
                .monospacedDigit()
                .lineLimit(1)
            }
        }
        .fixedSize()
    }
}

/// 卡片底部一行小字：数据从哪个接口来、什么时候取的。让人知道这些数是真的
struct SourceLine: View {
    let provider: ProviderSnapshot
    let theme: Theme

    var body: some View {
        if let s = provider.source {
            Label("\(s) · \(Fmt.ago(parseISODate(provider.updatedAt)))", systemImage: provider.status == "ok" ? "checkmark.seal" : "exclamationmark.triangle")
                .font(.system(size: 10))
                .foregroundStyle(theme.dim)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
    }
}

struct BalanceBlock: View {
    let balance: Balance
    let theme: Theme

    var body: some View {
        // 左边余额大数，右边明细；右栏和其他卡片的柱状图右边线对齐
        HStack(alignment: .center, spacing: 16) {
            VStack(alignment: .leading, spacing: 4) {
                Text("账户余额")
                    .font(.system(size: 12)).foregroundStyle(theme.dim)
                Text(Fmt.money(balance.amount, currency: balance.currency))
                    .font(.system(size: 32, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(balance.amount < 10 ? theme.warn : theme.text)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
            }
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 10) {
                if let d = balance.detail {
                    Text(d).font(.system(size: 12)).foregroundStyle(theme.dim).lineLimit(1)
                }
                if let days = balance.trackedDays, days > 0 {
                    // 余额接口没有“花了多少”，这是小助手按余额下降累计出来的
                    let today = balance.spentToday ?? 0
                    detailPair(String(localized: "今天花了", bundle: AppLang.bundle), Fmt.money(today, currency: balance.currency), highlight: today > 0)
                    if days >= 2 {
                        let spent = balance.spent30d ?? 0
                        detailPair(String(localized: "近 \(Int(min(30, days))) 天", bundle: AppLang.bundle), Fmt.money(spent, currency: balance.currency), highlight: spent > 0)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func detailPair(_ label: String, _ value: String, highlight: Bool = false) -> some View {
        VStack(alignment: .trailing, spacing: 1) {
            Text(label).font(.system(size: 10)).foregroundStyle(theme.dim)
            Text(value)
                .font(.system(size: 15, weight: highlight ? .semibold : .regular, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(highlight ? theme.text : theme.dim)
                .lineLimit(1)
        }
    }
}

// MARK: - 底部状态

struct StatusBar: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    @ObservedObject var client: HelperClient
    let theme: Theme
    var onSettings: () -> Void
    var onRefresh: () -> Void
    var onMinimal: () -> Void = {}
    var onShare: () -> Void = {}
    var onStatusTap: () -> Void = {}
    /// 「对话」入口：nil 时不显示
    var chat: ChatEntry.Info? = nil
    var onChat: () -> Void = {}
    @State private var showStatus = false

    /// 状态行能不能点：演示、找不到电脑、连不上、要更新时能点
    private var statusTappable: Bool { client.state != .connected || client.effectiveIssue != nil }

    /// 各家状态里最坏的那个等级；没数据时算"查不到"
    private var worstStatus: String {
        client.snapshot.serviceStatus?.max { $0.rank < $1.rank }?.level ?? "unknown"
    }

    var body: some View {
        HStack(spacing: 10) {
            Circle().fill(dotColor).frame(width: 7, height: 7)
                .shadow(color: dotColor.opacity(0.6), radius: 2)
            TimelineView(.periodic(from: .now, by: 20)) { tl in
                let full = statusText(now: tl.date)
                // 底栏挤（多了「对话」按钮）时只留"·"前面那半句
                ViewThatFits(in: .horizontal) {
                    statusLine(full)
                    statusLine(full.components(separatedBy: " · ").first ?? full)
                }
                .font(.system(size: 11.5, weight: statusTappable ? .semibold : .regular))
                .foregroundStyle(statusTappable ? theme.text.opacity(0.85) : theme.dim)
            }
            .frame(maxWidth: 190, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture {
                guard statusTappable else { return }
                Haptics.shared.button()
                onStatusTap()
            }
            Spacer(minLength: 6)
            if let chat {
                ChatEntryButton(info: chat, theme: theme, action: onChat)
            }
            HStack(spacing: 2) {
            Button {
                Haptics.shared.button()
                showStatus = true
            } label: {
                Image(systemName: "waveform.path.ecg")
                    .overlay(alignment: .topTrailing) {
                        Circle().fill(ServiceStatusColors.color(worstStatus, theme: theme))
                            .frame(width: 6, height: 6)
                            .offset(x: 3, y: -2)
                    }
            }
            Button {
                Haptics.shared.button()
                onRefresh()
            } label: {
                Image(systemName: "arrow.clockwise")
                    .rotationEffect(.degrees(client.refreshing ? 360 : 0))
                    .animation(client.refreshing ? .linear(duration: 0.9).repeatForever(autoreverses: false) : .default, value: client.refreshing)
            }
            Button {
                Haptics.shared.button()
                onShare()
            } label: {
                Image(systemName: "square.and.arrow.up")
            }
            Button {
                onMinimal()
            } label: {
                Image(systemName: "eyes").symbolRenderingMode(.hierarchical)
            }
            Button {
                Haptics.shared.button()
                onSettings()
            } label: {
                Image(systemName: "slider.horizontal.3")
            }
            }
            .labelStyle(.iconOnly)
            .buttonStyle(StatusIconStyle())
            .padding(.trailing, -10) // 点按区放大了，最右边图标的视觉边仍对齐卡片右边
        }
        .font(.system(size: 15, weight: .semibold))
        .foregroundStyle(theme.dim)
        .sheet(isPresented: $showStatus) {
            ServiceStatusSheet(client: client, theme: theme)
                .presentationDetents([.large])
                .adaptiveSheet()
        }
        .onAppear { // 截图用：-showServiceStatus / -showInsights / -showQuotaDetail 直接打开
            let args = ProcessInfo.processInfo.arguments
            DispatchQueue.main.asyncAfter(deadline: .now() + 4) { // 等"现场"页和数据出来
                if args.contains("-showInsights") { NotificationCenter.default.post(name: .init("tp.showInsights"), object: nil) }
                if args.contains("-showQuotaDetail") { NotificationCenter.default.post(name: .init("tp.showQuotaDetail"), object: nil) }
            }
            if ProcessInfo.processInfo.arguments.contains("-showServiceStatus") {
                DispatchQueue.main.asyncAfter(deadline: .now() + 2) { showStatus = true }
            }
        }
    }

    private func statusLine(_ text: String) -> some View {
        HStack(spacing: 2) {
            Text(text).lineLimit(1).minimumScaleFactor(0.8)
            if statusTappable {
                Image(systemName: "chevron.right").font(.system(size: 8, weight: .bold))
            }
        }
    }

    private var dotColor: Color {
        switch client.state {
        case .connected: return Color(hex: 0x3DFF8A)
        case .demo: return theme.accent
        case .searching: return theme.gold
        case .offline: return theme.warn
        }
    }

    private func statusText(now: Date) -> String {
        switch client.state {
        case .demo: return client.lightMode ? String(localized: "只看余额 · 点这里连接电脑", bundle: AppLang.bundle) : String(localized: "演示数据 · 点这里连接电脑", bundle: AppLang.bundle)
        case .searching: return String(localized: "正在找 \(client.paired.map { Privacy.host($0.name) } ?? String(localized: "computer.fallbackName", defaultValue: "电脑", bundle: AppLang.bundle))…", bundle: AppLang.bundle)
        case .connected:
            if let i = client.effectiveIssue { return i.short }
            return String(localized: "\(Fmt.ago(client.snapshot.generatedDate, now: now))更新", bundle: AppLang.bundle)
        case .offline: return (client.issue ?? .unreachable).short
        }
    }
}

/// 电脑端报上来的服务错误，翻成人话：是哪一类问题、去哪修。原始报错留着给想细看的人
enum ProviderTrouble: Equatable {
    case auth // 登录过期、Key 不对、没配置
    case network // 电脑连不上这家服务
    case temporary // 限流、对方服务器出错，等一会儿就好
    case other

    static func classify(_ text: String?) -> ProviderTrouble {
        guard let t = text, !t.isEmpty else { return .other }
        if t.range(of: #"登录|Key|令牌|token|未授权|没有权限|unauthori[sz]ed|forbidden|expired|sign(ed)? ?in|log(ged)? ?in|\b401\b|\b403\b"#, options: [.regularExpression, .caseInsensitive]) != nil { return .auth }
        if t.range(of: #"限流|稍后|暂时|繁忙|429|\b5\d\d\b|过载|overloaded|rate limit"#, options: [.regularExpression, .caseInsensitive]) != nil { return .temporary }
        if t.range(of: #"连不上|超时|网络|断网|timed? ?out|ENOTFOUND|ECONN|EAI_AGAIN|fetch failed|network|socket"#, options: [.regularExpression, .caseInsensitive]) != nil { return .network }
        return .other
    }

    var title: String {
        switch self {
        case .auth: return String(localized: "登录或 Key 的问题", bundle: AppLang.bundle)
        case .network: return String(localized: "电脑连不上这家服务", bundle: AppLang.bundle)
        case .temporary: return String(localized: "这家服务暂时出问题", bundle: AppLang.bundle)
        case .other: return String(localized: "额度暂时读不到", bundle: AppLang.bundle)
        }
    }

    var hint: String {
        switch self {
        case .auth: return String(localized: "到电脑的小助手面板「服务」里处理：重新登录或重新粘贴 Key", bundle: AppLang.bundle)
        case .network: return String(localized: "看看电脑能不能上网、有没有开代理；到电脑的小助手面板「服务」里点刷新", bundle: AppLang.bundle)
        case .temporary: return String(localized: "一般过一会儿自己就好，不用管", bundle: AppLang.bundle)
        case .other: return String(localized: "到电脑的小助手面板「服务」里看看", bundle: AppLang.bundle)
        }
    }
}

/// 卡片里的错误：分类标题 + 去哪修，点「详情」看电脑端的原始报错
struct ProviderTroubleView: View {
    let message: String?
    let theme: Theme
    var compact = false
    @State private var showRaw = false

    var body: some View {
        let kind = ProviderTrouble.classify(message)
        VStack(alignment: .leading, spacing: 4) {
            Label(kind.title, systemImage: kind == .temporary ? "clock.arrow.circlepath" : "exclamationmark.triangle")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(theme.text)
            Text(showRaw ? (message ?? "") : kind.hint)
                .font(.system(size: 11))
                .foregroundStyle(theme.dim)
                .lineLimit(compact ? 2 : 3)
                .fixedSize(horizontal: false, vertical: true)
            if let m = message, !m.isEmpty {
                Text(showRaw ? "收起" : "详情")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(theme.dataColor)
                    .contentShape(Rectangle())
                    .onTapGesture { withAnimation(.easeInOut(duration: 0.2)) { showRaw.toggle() } }
            }
        }
    }
}

/// 额度暂时读不到：说清楚原因，不留一块空白
struct QuotaMissing: View {
    let message: String?
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: "gauge.with.dots.needle.0percent")
                .font(.system(size: 26, weight: .semibold))
                .foregroundStyle(theme.dim)
            if let message, !message.isEmpty {
                ProviderTroubleView(message: message, theme: theme, compact: true)
            } else {
                Text("额度暂时读不到")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(theme.text)
                Text("电脑上的小助手还没取到")
                    .font(.system(size: 11))
                    .foregroundStyle(theme.dim)
                    .lineLimit(2)
            }
            Text("用量和费用照常统计")
                .font(.system(size: 10))
                .foregroundStyle(theme.dim.opacity(0.8))
        }
        .frame(maxWidth: 200, alignment: .leading)
    }
}

/// 底部图标按钮：36×36 的点按区，按下时稍微变暗
struct StatusIconStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(width: 36, height: 36)
            .contentShape(Rectangle())
            .opacity(configuration.isPressed ? 0.5 : 1)
    }
}

/// 底栏的「对话」入口：主题色胶囊，比旁边的灰图标醒目；有待批准时右上角红色数字，有对话在跑时一个在呼吸的金点
struct ChatEntryButton: View {
    let info: ChatEntry.Info
    let theme: Theme
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Image(systemName: "bubble.left.and.text.bubble.right.fill").font(.system(size: 11.5, weight: .semibold))
                Text("对话").font(.system(size: 13, weight: .bold))
            }
            .foregroundStyle(theme.isLight ? Color.white : theme.bgTop)
            .padding(.horizontal, 11)
            .frame(height: 28)
            .background(Capsule().fill(theme.dataColor))
            .shadow(color: theme.dataColor.opacity(0.45), radius: 6)
            .overlay(alignment: .topTrailing) {
                if info.pending > 0 {
                    Text("\(info.pending)")
                        .font(.system(size: 10, weight: .heavy, design: .rounded))
                        .foregroundStyle(.white)
                        .frame(minWidth: 16, minHeight: 16)
                        .padding(.horizontal, info.pending > 9 ? 3 : 0)
                        .background(Capsule().fill(theme.warn))
                        .overlay(Capsule().stroke(theme.bgBottom, lineWidth: 1.5))
                        .offset(x: 7, y: -7)
                } else if info.running {
                    PulseDot(color: theme.gold, size: 8)
                        .overlay(Circle().stroke(theme.bgBottom, lineWidth: 1.5))
                        .offset(x: 3, y: -3)
                }
            }
            .frame(height: 36)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize()
        .layoutPriority(1)
        .accessibilityLabel(info.pending > 0 ? "对话，\(info.pending) 个等你批准" : "对话")
    }
}
