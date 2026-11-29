import SwiftUI
#if os(iOS)
import Photos
#endif

/// 分享卡有三张，一张只晒一件事
enum ShareKind: String, CaseIterable, Identifiable {
    case saved, appetite, profile
    var id: String { rawValue }
    var name: String {
        switch self {
        case .saved: String(localized: "省钱", bundle: AppLang.bundle)
        case .appetite: String(localized: "饭量", bundle: AppLang.bundle)
        case .profile: String(localized: "名片", bundle: AppLang.bundle)
        }
    }
}

/// 省钱卡金额旁的回本倍数（按 API 价要花的 ÷ 订阅费）。
/// 不到 1 倍字很小、灰的；越往上字越大越亮，99 倍封顶写 ×99+。数字一律往下取，不会把 98.6 吹成 99
enum PayoffBadge {
    struct Tier: Equatable {
        var rank: Int
        var title: String
        var size: CGFloat
    }

    static func tier(_ m: Double) -> Tier {
        switch m {
        case 99...: Tier(rank: 6, title: String(localized: "传说级", bundle: AppLang.bundle), size: 30)
        case 30...: Tier(rank: 5, title: String(localized: "羊毛战神", bundle: AppLang.bundle), size: 27)
        case 10...: Tier(rank: 4, title: String(localized: "薅麻了", bundle: AppLang.bundle), size: 24)
        case 5...: Tier(rank: 3, title: String(localized: "血赚", bundle: AppLang.bundle), size: 21)
        case 2...: Tier(rank: 2, title: String(localized: "小赚", bundle: AppLang.bundle), size: 18)
        case 1...: Tier(rank: 1, title: String(localized: "回本", bundle: AppLang.bundle), size: 16)
        default: Tier(rank: 0, title: String(localized: "热身中", bundle: AppLang.bundle), size: 13)
        }
    }

    static func text(_ m: Double) -> String {
        guard m.isFinite else { return "×99+" }
        if m >= 99 { return "×99+" }
        if m >= 10 { return "×\(Int(m))" }
        if m < 0.1 { return "×<0.1" }
        return String(format: "×%.1f", (m * 10).rounded(.down) / 10)
    }
}

/// 金额右上角的回本倍数角标：倍数越大字越大、越亮，下面一个称号。分享卡和首页共用，scale 整体缩放
struct PayoffBadgeView: View {
    let multiple: Double
    let theme: Theme
    var scale: CGFloat = 1

    var body: some View {
        let tier = PayoffBadge.tier(multiple)
        let fill: AnyShapeStyle = switch tier.rank {
        case 0: AnyShapeStyle(theme.dim)
        case 1, 2: AnyShapeStyle(theme.text)
        case 3, 4: AnyShapeStyle(theme.gold)
        default: AnyShapeStyle(LinearGradient(colors: [theme.gold, theme.accent], startPoint: .topLeading, endPoint: .bottomTrailing))
        }
        let glow = tier.rank >= 3 && !theme.isLight
        return VStack(alignment: .leading, spacing: 1) {
            Text(PayoffBadge.text(multiple))
                .font(.system(size: tier.size * scale, weight: .black, design: .rounded))
                .italic()
                .monospacedDigit()
                .foregroundStyle(fill)
                .shadow(color: theme.gold.opacity(glow ? (tier.rank >= 5 ? 0.9 : 0.5) : 0), radius: (tier.rank >= 5 ? 10 : 6) * scale)
                .lineLimit(1)
                .fixedSize()
            Text(tier.title)
                .font(.system(size: 9 * max(scale, 1), weight: .heavy))
                .kerning(1)
                .foregroundStyle(tier.rank == 0 ? theme.dim : theme.eye)
                .fixedSize()
        }
        .rotationEffect(.degrees(-6), anchor: .bottomLeading)
    }
}

/// 分享卡：竖版 4:5（按 360 × 450 排版，3 倍导出就是 1080 × 1350），发朋友圈、小红书、X 都合适。
/// 宠物是主角，每张卡只有一个大数字；API 价的口径用一行小字写在卡上，免得被说"大头是缓存"。
struct ShareCard: View {
    let kind: ShareKind
    let snapshot: Snapshot
    let theme: Theme
    let style: PetStyle
    let accessory: Accessory
    let mood: Mood
    let stats: GrowthStats
    var hideMoney = false

    static let size = CGSize(width: 360, height: 450)

    private var totals: Totals { snapshot.totals }
    private var level: (lv: Int, title: String, progress: Double, next: Double?) { Growth.level(stats) }

    var body: some View {
        ZStack {
            background
            VStack(spacing: 0) {
                header
                switch kind {
                case .saved: savedBody
                case .appetite: appetiteBody
                case .profile: profileBody
                }
                footer
            }
            .padding(.horizontal, 24)
            .padding(.vertical, 20)
        }
        .frame(width: Self.size.width, height: Self.size.height)
    }

    // MARK: 公共部分

    private var background: some View {
        ZStack {
            LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
            // 宠物背后的光
            RadialGradient(colors: [theme.eye.opacity(theme.isLight ? 0.10 : 0.22), .clear],
                           center: UnitPoint(x: glowX, y: glowY), startRadius: 0, endRadius: 230)
            RadialGradient(colors: [theme.accent.opacity(theme.isLight ? 0.05 : 0.10), .clear],
                           center: UnitPoint(x: 0.95, y: 1.0), startRadius: 0, endRadius: 240)
            // 点阵，越往下越淡
            Canvas { ctx, size in
                var dots = Path()
                var y: CGFloat = 12
                while y < size.height {
                    var x: CGFloat = 12
                    while x < size.width { dots.addEllipse(in: CGRect(x: x, y: y, width: 1.2, height: 1.2)); x += 16 }
                    y += 16
                }
                ctx.fill(dots, with: .color(theme.eye.opacity(theme.isLight ? 0.16 : 0.13)))
            }
            .mask(LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: UnitPoint(x: 0.5, y: 0.75)))
            // 内描边
            RoundedRectangle(cornerRadius: 14)
                .strokeBorder(theme.eye.opacity(theme.isLight ? 0.18 : 0.14), lineWidth: 1)
                .padding(9)
        }
    }

    private var glowX: CGFloat { kind == .appetite ? 0.78 : 0.5 }
    private var glowY: CGFloat { kind == .appetite ? 0.22 : 0.28 }

    private var header: some View {
        HStack {
            Text("TOKLING")
                .font(.system(size: 11, weight: .heavy, design: .monospaced))
                .kerning(1.5)
                .foregroundStyle(theme.eye)
            Spacer()
            Text(dateText)
                .font(.system(size: 10, weight: .medium, design: .monospaced))
                .foregroundStyle(theme.dim)
        }
    }

    private var footer: some View {
        HStack {
            if kind != .profile {
                Text("LV.\(level.lv) \(level.title)")
                    .font(.system(size: 10, weight: .bold, design: .monospaced))
                    .foregroundStyle(theme.eye)
            }
            Spacer()
            Text("把闲置手机变成 AI 桌宠")
                .font(.system(size: 9.5))
                .foregroundStyle(theme.dim)
            if kind == .profile { Spacer() }
        }
    }

    private func pet(height: CGFloat) -> some View {
        Canvas { ctx, size in
            let f = PetFrame(time: 1.3, mood: mood, gaze: .zero, open: 1, squash: CGSize(width: 1, height: 1), bob: 0,
                             tiltAngle: 0, pupil: 1, spin: 0, scan: 0, glow: 1, particles: [])
            PetRenderer.draw(&ctx, size: size, f: f, theme: theme, style: style, accessory: accessory)
        }
        .frame(height: height)
    }

    private func hero(_ s: String, size: CGFloat, color: Color) -> some View {
        Text(s)
            .font(.system(size: size, weight: .heavy, design: .rounded))
            .monospacedDigit()
            .foregroundStyle(color)
            .shadow(color: color.opacity(theme.isLight ? 0 : 0.45), radius: 14)
            .lineLimit(1)
            .minimumScaleFactor(0.4)
    }

    /// 没有底框的小数据：大字在上，说明在下
    private func stat(_ v: String, _ k: String) -> some View {
        VStack(spacing: 2) {
            Text(v).font(.system(size: 16, weight: .heavy, design: .rounded)).foregroundStyle(theme.text).monospacedDigit()
                .lineLimit(1).minimumScaleFactor(0.5)
            Text(k).font(.system(size: 9.5)).foregroundStyle(theme.dim)
        }
        .frame(maxWidth: .infinity)
    }

    private func statRow(_ items: [(String, String)]) -> some View {
        HStack(spacing: 0) {
            ForEach(Array(items.enumerated()), id: \.offset) { i, it in
                if i > 0 { Rectangle().fill(theme.dim.opacity(0.25)).frame(width: 1, height: 24) }
                stat(it.0, it.1)
            }
        }
    }

    // MARK: 省钱

    private var savedBody: some View {
        let ahead = totals.savedUSD >= 0
        let multiple = snapshot.payoffMultiple
        return VStack(spacing: 0) {
            pet(height: 176).padding(.top, 2)

            Text(savedLabel(ahead: ahead))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(theme.dim)
            HStack(alignment: .top, spacing: 6) {
                hero(hideMoney ? "$ •••" : Fmt.usd(abs(totals.savedUSD)), size: 70, color: theme.gold)
                if let m = multiple { payoffBadge(m).padding(.top, 4) }
            }

            Text(quip(multiple))
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(theme.text.opacity(0.85))
                .padding(.top, -2)

            compareBar.padding(.top, 14)

            Spacer(minLength: 6)

            Text(savedFootnote)
                .font(.system(size: 8))
                .foregroundStyle(theme.dim.opacity(0.9))
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.bottom, 8)
        }
    }

    private func savedLabel(ahead: Bool) -> String {
        ahead ? String(localized: "近 30 天，订阅帮我省下", bundle: AppLang.bundle) : String(localized: "近 30 天，离回本还差", bundle: AppLang.bundle)
    }

    private func payoffBadge(_ m: Double) -> some View { PayoffBadgeView(multiple: m, theme: theme) }

    /// 订阅费和 API 价画在同一条上：订阅那一小截有多短，一眼就看出值不值
    private var compareBar: some View {
        let sub = totals.subscriptionUSD, api = totals.last30dCostUSD
        let whole = max(sub, api, 0.01)
        let subShare = min(1, max(0, sub / whole)), apiShare = min(1, max(0, api / whole))
        return VStack(spacing: 6) {
            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(theme.dim.opacity(0.18))
                    Capsule().fill(LinearGradient(colors: [theme.gold.opacity(0.55), theme.gold], startPoint: .leading, endPoint: .trailing))
                        .frame(width: max(10, g.size.width * apiShare))
                    Capsule().fill(theme.eye)
                        .frame(width: max(10, g.size.width * subShare))
                        .shadow(color: theme.eye.opacity(theme.isLight ? 0 : 0.8), radius: 5)
                }
            }
            .frame(height: 10)
            HStack(spacing: 5) {
                Circle().fill(theme.eye).frame(width: 6, height: 6)
                Text(hideMoney ? "订阅费" : "订阅 \(Fmt.usd(sub)) / 月").foregroundStyle(theme.text)
                Spacer()
                Text(hideMoney ? "按 API 价要花的" : "按 API 价要 \(Fmt.usd(api))").foregroundStyle(theme.gold)
                Circle().fill(theme.gold).frame(width: 6, height: 6)
            }
            .font(.system(size: 11, weight: .semibold))
            .monospacedDigit()
        }
    }

    private func quip(_ m: Double?) -> String {
        guard let m else { return String(localized: "按 API 价算，用掉了这么多", bundle: AppLang.bundle) }
        if hideMoney { return m >= 1 ? String(localized: "订阅费早就吃回来了", bundle: AppLang.bundle) : String(localized: "还没吃回本，接着用", bundle: AppLang.bundle) }
        // 倍数已经在角标上了，这里不再重复
        switch m {
        case 20...: return String(localized: "订阅费早就吃回来了", bundle: AppLang.bundle)
        case 5...: return String(localized: "这订阅值", bundle: AppLang.bundle)
        case 1...: return String(localized: "已经回本，接着吃", bundle: AppLang.bundle)
        default: return String(localized: "才用了订阅费的 \(Int((m * 100).rounded()))%，接着用", bundle: AppLang.bundle)
        }
    }

    private var savedFootnote: String {
        if let c = snapshot.cacheReadShare, c > 0.05 {
            return String(localized: "API 价按各家公开标价折算，其中 \(Int((c * 100).rounded()))% 的 token 是缓存读取、已按缓存价算。只用来比订阅值不值，不是实际扣费。", bundle: AppLang.bundle)
        }
        return String(localized: "API 价按各家公开标价折算。只用来比订阅值不值，不是实际扣费。", bundle: AppLang.bundle)
    }

    // MARK: 饭量

    private var appetiteBody: some View {
        let days = daily
        let peak = days.max { $0.tokens < $1.tokens }
        let top = days.map(\.tokens).max() ?? 0
        return VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 0) {
                VStack(alignment: .leading, spacing: 0) {
                    Text("近 30 天喂了它")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(theme.dim)
                    hero(Fmt.tokens(tokens30d), size: 56, color: theme.eye)
                        .fixedSize()
                    Text("TOKEN")
                        .font(.system(size: 11, weight: .heavy, design: .monospaced))
                        .kerning(3)
                        .foregroundStyle(theme.dim)
                }
                Spacer(minLength: 4)
                pet(height: 110).frame(width: 118)
            }
            .padding(.top, 14)

            if let peak, peak.tokens > 0 {
                HStack(spacing: 5) {
                    Circle().fill(theme.gold).frame(width: 6, height: 6)
                    Text("最猛的一天 · \(Self.dayText(peak.date)) · \(Fmt.tokens(peak.tokens))")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(theme.gold)
                }
                .padding(.top, 18)
            }

            // 每日柱状图，最猛的那天标金色
            GeometryReader { g in
                let n = max(days.count, 1)
                let gap: CGFloat = 3
                let w = (g.size.width - gap * CGFloat(n - 1)) / CGFloat(n)
                HStack(alignment: .bottom, spacing: gap) {
                    ForEach(Array(days.enumerated()), id: \.offset) { _, d in
                        let isPeak = d.date == peak?.date
                        RoundedRectangle(cornerRadius: min(2.5, w / 2))
                            .fill(isPeak ? theme.gold : theme.dataColor.opacity(theme.isLight ? 0.75 : 0.6))
                            .frame(width: w, height: max(2, g.size.height * (top > 0 ? d.tokens / top : 0)))
                            .shadow(color: isPeak && !theme.isLight ? theme.gold.opacity(0.7) : .clear, radius: 5)
                    }
                }
                .frame(maxHeight: .infinity, alignment: .bottom)
            }
            .frame(height: 124)
            .padding(.top, 8)
            HStack {
                Text(days.first.map { Self.dayText($0.date) } ?? "")
                Spacer()
                Text("今天")
            }
            .font(.system(size: 9, design: .monospaced))
            .foregroundStyle(theme.dim)
            .padding(.top, 4)

            Spacer(minLength: 8)

            statRow([
                (stats.streak >= 1 ? String(localized: "\(stats.streak) 天", bundle: AppLang.bundle) : "—", String(localized: "连续开工", bundle: AppLang.bundle)),
                (Fmt.tokens(totals.todayTokens), String(localized: "今天吃了", bundle: AppLang.bundle)),
                (topModel ?? "—", String(localized: "主力模型", bundle: AppLang.bundle)),
            ])
            .padding(.bottom, 14)
        }
    }

    private var tokens30d: Double { snapshot.providers.compactMap { $0.usage?.last30d.tokens }.reduce(0, +) }

    /// 各家的每日用量按日期合起来，取最近 30 天
    private var daily: [(date: String, tokens: Double)] {
        var m: [String: Double] = [:]
        for p in snapshot.providers {
            for d in p.usage?.daily ?? [] { m[d.date, default: 0] += d.tokens }
        }
        return m.sorted { $0.key < $1.key }.suffix(30).map { (date: $0.key, tokens: $0.value) }
    }

    private var topModel: String? {
        var m: [String: Double] = [:]
        for p in snapshot.providers {
            for t in p.usage?.topModels ?? [] { m[t.model, default: 0] += t.tokens }
        }
        return m.max { $0.value < $1.value }.map { Fmt.modelName($0.key) }
    }

    /// 2026-11-18 → 11 月 18 日
    private static func dayText(_ key: String) -> String {
        let p = key.split(separator: "-").compactMap { Int($0) }
        return p.count == 3 ? String(localized: "\(p[1]) 月 \(p[2]) 日", bundle: AppLang.bundle) : key
    }

    // MARK: 名片

    private var profileBody: some View {
        let lv = level
        let got = Growth.badges.filter { stats.unlocked.contains($0.id) }
        // 最近到手的排前面，最多摆 6 个
        let shown = stats.unlocked.reversed().compactMap { id in got.first { $0.id == id } }.prefix(6)
        return VStack(spacing: 0) {
            pet(height: 184).padding(.top, 2)

            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("LV.\(lv.lv)")
                    .font(.system(size: 40, weight: .heavy, design: .monospaced))
                    .foregroundStyle(theme.eye)
                    .shadow(color: theme.eye.opacity(theme.isLight ? 0 : 0.5), radius: 12)
                Text(lv.title)
                    .font(.system(size: 20, weight: .heavy))
                    .foregroundStyle(theme.text)
                    .lineLimit(1).minimumScaleFactor(0.6)
            }

            GeometryReader { g in
                ZStack(alignment: .leading) {
                    Capsule().fill(theme.dim.opacity(0.18))
                    Capsule().fill(LinearGradient(colors: [theme.eye.opacity(0.6), theme.eye], startPoint: .leading, endPoint: .trailing))
                        .frame(width: max(8, g.size.width * min(1, max(0, lv.progress))))
                }
            }
            .frame(height: 6)
            .padding(.top, 8)
            Text(lv.next.map { String(localized: "再吃 \(Fmt.tokens(max(0, $0 - stats.totalTokens))) token 升 LV.\(lv.lv + 1)", bundle: AppLang.bundle) } ?? String(localized: "已经满级", bundle: AppLang.bundle))
                .font(.system(size: 9.5))
                .foregroundStyle(theme.dim)
                .padding(.top, 5)

            statRow([
                (Fmt.tokens(stats.totalTokens), String(localized: "累计吃掉 token", bundle: AppLang.bundle)),
                (stats.streak >= 1 ? String(localized: "\(stats.streak) 天", bundle: AppLang.bundle) : "—", String(localized: "连续开工", bundle: AppLang.bundle)),
                ("\(got.count) / \(Growth.badges.count)", String(localized: "成就", bundle: AppLang.bundle)),
            ])
            .padding(.top, 16)

            if !shown.isEmpty {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 3), spacing: 6) {
                    ForEach(Array(shown), id: \.id) { b in
                        Text(b.title)
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(theme.gold)
                            .lineLimit(1).minimumScaleFactor(0.7)
                            .padding(.horizontal, 6).padding(.vertical, 4)
                            .frame(maxWidth: .infinity)
                            .background(Capsule().fill(theme.gold.opacity(theme.isLight ? 0.12 : 0.10)))
                            .overlay(Capsule().strokeBorder(theme.gold.opacity(0.35), lineWidth: 0.8))
                    }
                }
                .padding(.top, 12)
            }

            Spacer(minLength: 8)
        }
    }

    private var dateText: String {
        let c = Calendar.current.dateComponents([.year, .month, .day], from: snapshot.generatedDate ?? Date())
        return String(format: "%04d.%02d.%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }
}

/// 分享页：左右滑着挑一张卡，换表情，存相册或者发出去
struct ShareSheet: View {
    let snapshot: Snapshot
    let theme: Theme
    let style: PetStyle
    let accessory: Accessory
    @ObservedObject var growth = GrowthStore.shared
    @Environment(\.dismiss) private var dismiss
    // 截图用：-shareKind appetite
    @State private var kind = ShareKind(rawValue: UserDefaults.standard.string(forKey: "shareKind") ?? "") ?? .saved
    @State private var mood: Mood = .smug
    @State private var hideMoney = false
    @State private var image: Image?
    @State private var note: String?
    #if os(iOS)
    @State private var uiImage: UIImage?
    #endif

    private let moods: [Mood] = [.smug, .happy, .love, .starry, .excited, .giggle, .shy, .surprised, .whistle, .sleepy, .cry, .dead]

    var body: some View {
        NavigationStack {
            GeometryReader { g in
                if HomeLayout.of(g.size) == .wide {
                    // 横着：卡片在左边按高度缩放，控件在右边一栏，放不下就滚
                    let s = max(0.4, min((g.size.height - 36) / ShareCard.size.height, (g.size.width * 0.55 - 32) / ShareCard.size.width))
                    HStack(spacing: 0) {
                        cards(scale: s)
                            .frame(width: ShareCard.size.width * s + 40)
                            .frame(maxWidth: .infinity)
                        ScrollView {
                            VStack(spacing: 14) { controls }
                                .padding(.vertical, 12)
                        }
                        .frame(maxWidth: 380)
                    }
                } else {
                    // 竖着：卡片尽量大，但要给下面的控件留够地方
                    let s = max(0.4, min((g.size.width - 48) / ShareCard.size.width, (g.size.height - 250) / ShareCard.size.height))
                    VStack(spacing: 14) {
                        cards(scale: s)
                        controls
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .defaultScrollMargins() // 横着时已经自己分好左右两栏，不用弹窗统一的居中收窄
            .navigationTitle("晒一下")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
        }
        .onAppear {
            if snapshot.totals.savedUSD < 0 { mood = .cry }
            render()
        }
        .onChange(of: kind) { _, _ in Haptics.shared.tick(); note = nil; render() }
        .onChange(of: mood) { _, _ in render() }
        .onChange(of: hideMoney) { _, _ in render() }
    }

    /// 左右滑着挑卡片
    private func cards(scale s: CGFloat) -> some View {
        TabView(selection: $kind) {
            ForEach(ShareKind.allCases) { k in
                card(k)
                    .scaleEffect(s)
                    .frame(width: ShareCard.size.width * s, height: ShareCard.size.height * s)
                    .clipShape(RoundedRectangle(cornerRadius: 16))
                    .shadow(color: .black.opacity(0.35), radius: 14, y: 6)
                    .tag(k)
            }
        }
        #if os(iOS)
        .tabViewStyle(.page(indexDisplayMode: .never))
        #endif
        .frame(height: ShareCard.size.height * s + 30)
    }

    /// 卡片下面（横着时在右边）的选项和按钮
    @ViewBuilder private var controls: some View {
        Picker("卡片", selection: $kind) {
            ForEach(ShareKind.allCases) { Text($0.name).tag($0) }
        }
        .pickerStyle(.segmented)
        .padding(.horizontal, 20)

        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(moods, id: \.self) { m in moodChip(m) }
            }
            .padding(.horizontal, 20)
        }
        .defaultScrollMargins() // 弹窗在宽屏里收窄时，这条横向滚动不跟着收

        if kind == .saved {
            Toggle("藏起金额，只晒回本倍数", isOn: $hideMoney)
                .font(.subheadline)
                .padding(.horizontal, 20)
        }

        Spacer(minLength: 0)

        if let note {
            Text(note).font(.footnote).foregroundStyle(.secondary)
        }
        HStack(spacing: 12) {
            #if os(iOS)
            Button(action: save) {
                Label("存到相册", systemImage: "square.and.arrow.down")
                    .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
            }
            .buttonStyle(.bordered)
            #endif
            if let image {
                ShareLink(item: image, preview: SharePreview("Tokling \(kind.name)卡", image: image)) {
                    Label("分享", systemImage: "square.and.arrow.up")
                        .font(.headline).frame(maxWidth: .infinity).padding(.vertical, 6)
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 12)
    }

    private func card(_ k: ShareKind) -> ShareCard {
        ShareCard(kind: k, snapshot: snapshot, theme: theme, style: style, accessory: accessory, mood: mood,
                  stats: growth.stats, hideMoney: hideMoney)
    }

    /// 表情直接画成小头像，点哪个换哪个
    private func moodChip(_ m: Mood) -> some View {
        Button {
            mood = m
            Haptics.shared.tick()
        } label: {
            Canvas { ctx, size in
                let f = PetFrame(time: 1.3, mood: m, gaze: .zero, open: 1, squash: CGSize(width: 1, height: 1), bob: 0,
                                 tiltAngle: 0, pupil: 1, spin: 0, scan: 0, glow: 1, particles: [])
                PetRenderer.draw(&ctx, size: size, f: f, theme: theme, style: style)
            }
            .frame(width: 58, height: 46)
            .background(RoundedRectangle(cornerRadius: 10).fill(theme.bgBottom))
            .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(mood == m ? Color.accentColor : .clear, lineWidth: 2.5))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(m.title)
    }

    @MainActor private func render() {
        let r = ImageRenderer(content: card(kind))
        r.scale = 3 // 1080 × 1350
        #if os(iOS)
        if let ui = r.uiImage {
            uiImage = ui
            image = Image(uiImage: ui)
        }
        #else
        if let cg = r.cgImage { image = Image(decorative: cg, scale: 1) }
        #endif
    }

    #if os(iOS)
    /// 只申请"添加"权限，不读相册
    private func save() {
        guard let ui = uiImage else { return }
        Haptics.shared.button()
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            guard status == .authorized || status == .limited else {
                DispatchQueue.main.async { note = String(localized: "没有相册权限，到系统设置里给 Tokling 打开「添加照片」", bundle: AppLang.bundle) }
                return
            }
            PHPhotoLibrary.shared().performChanges {
                PHAssetChangeRequest.creationRequestForAsset(from: ui)
            } completionHandler: { ok, _ in
                DispatchQueue.main.async { note = ok ? String(localized: "已存到相册", bundle: AppLang.bundle) : String(localized: "没存成，再试一次", bundle: AppLang.bundle) }
            }
        }
    }
    #endif
}
