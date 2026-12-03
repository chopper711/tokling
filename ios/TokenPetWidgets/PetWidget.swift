import SwiftUI
import WidgetKit

/// 桌面 / StandBy / 锁屏小组件：一对眼睛 + 最紧张的额度 + 省了多少。数据由手机 App 写进 App Group
struct PetEntry: TimelineEntry {
    let date: Date
    let snapshot: Snapshot
    let isDemo: Bool
    let theme: Theme
    let style: String
    let level: Int
    var pinned: String? = nil // 小组件钉住的服务；nil = 自动挑最紧张的
}

struct PetProvider: AppIntentTimelineProvider {
    private func current(_ cfg: PetWidgetIntent, _ now: Date = Date()) -> PetEntry {
        let snap = SharedStore.load()
        return PetEntry(date: now, snapshot: snap ?? DemoData.snapshot(), isDemo: snap == nil,
                        theme: Theme.byId(SharedStore.themeId), style: SharedStore.styleRaw, level: SharedStore.level,
                        pinned: cfg.provider?.id)
    }

    func placeholder(in context: Context) -> PetEntry {
        PetEntry(date: Date(), snapshot: DemoData.snapshot(), isDemo: true, theme: .neon, style: "visor", level: 1)
    }

    func snapshot(for configuration: PetWidgetIntent, in context: Context) async -> PetEntry {
        context.isPreview ? placeholder(in: context) : current(configuration)
    }

    func timeline(for configuration: PetWidgetIntent, in context: Context) async -> Timeline<PetEntry> {
        // 手机 App 每次拿到新数据都会主动刷新；这里兜底每 15 分钟重读一次
        Timeline(entries: [current(configuration)], policy: .after(Date().addingTimeInterval(15 * 60)))
    }
}

struct PetWidgetView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var renderingMode
    let entry: PetEntry

    /// StandBy 夜间、锁屏、着色主屏都不是全彩：这时只用白色 + 透明度，交给系统去染色
    private var fullColor: Bool { renderingMode == .fullColor }
    private var theme: Theme { entry.theme }
    private var eyeColor: Color { fullColor ? theme.eye : .white }
    /// 钉住了某家就看那家最紧的窗口；那家被藏起来或者没数据时，退回最紧张的那家
    private var worst: (ProviderSnapshot, QuotaWindow)? {
        if let id = entry.pinned, let p = entry.snapshot.providers.first(where: { $0.id == id }),
           let w = p.windows.max(by: { $0.usedPercent < $1.usedPercent }) { return (p, w) }
        return entry.snapshot.worstWindow
    }
    private var remain: Double { 100 - min(100, max(0, worst?.1.usedPercent ?? 0)) }
    private var tint: Color {
        guard fullColor else { return .white }
        return remain <= 15 ? theme.warn : remain <= 40 ? theme.gold : theme.dataColor
    }
    private var mood: Int { MiniEyes.mood(worstUsed: entry.pinned == nil ? entry.snapshot.worstUsedPercent : (worst?.1.usedPercent ?? 0)) }

    var body: some View {
        switch family {
        case .accessoryCircular:
            Gauge(value: remain, in: 0...100) {
                Image(systemName: "eyes")
            } currentValueLabel: {
                Text("\(Int(remain))")
            }
            .gaugeStyle(.accessoryCircularCapacity)
        case .accessoryInline:
            Text("\(entry.isDemo ? String(localized: "演示 · ", bundle: AppLang.bundle) : "")省\(Fmt.usd(entry.snapshot.totals.savedUSD)) · \(worst.map { shortProviderName($0.0) } ?? "")剩\(Int(remain))%")
        case .accessoryRectangular:
            rectangular
        case .systemMedium:
            medium
        default:
            small
        }
    }

    // StandBy 里放大显示的就是这个尺寸
    private var small: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .top) {
                MiniEyes(style: entry.style, color: eyeColor, mood: mood, glow: fullColor)
                    .frame(width: 58, height: 30)
                    .widgetAccentable()
                Spacer()
                if entry.isDemo {
                    demoBadge
                } else {
                    Text("LV.\(entry.level)")
                        .font(.system(size: 10, weight: .heavy, design: .monospaced))
                        .foregroundStyle(fullColor ? theme.dim : .white.opacity(0.6))
                }
            }
            Spacer(minLength: 0)
            Text(worst.map { $0.1.fullName(provider: shortProviderName($0.0)) } ?? String(localized: "额度", bundle: AppLang.bundle))
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(fullColor ? theme.dim : .white.opacity(0.7))
                .lineLimit(1)
            HStack(alignment: .firstTextBaseline, spacing: 2) {
                Text("\(DisplayPrefs.number(100 - remain))")
                    .font(.system(size: 34, weight: .heavy, design: .rounded))
                    .foregroundStyle(tint)
                    .widgetAccentable()
                Text(DisplayPrefs.unit)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(fullColor ? theme.dim : .white.opacity(0.7))
            }
            if entry.isDemo { connectHint } else { resetLine }
            Text("省 \(Fmt.usd(entry.snapshot.totals.savedUSD))")
                .font(.system(size: 13, weight: .heavy, design: .rounded))
                .foregroundStyle(fullColor ? theme.gold : .white)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .containerBackground(for: .widget) { background }
    }

    /// 演示数据的角标：不能让人以为这是自己的额度
    private var demoBadge: some View {
        Text("演示")
            .font(.system(size: 10, weight: .heavy))
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(Capsule().fill((fullColor ? theme.gold : .white).opacity(0.25)))
            .foregroundStyle(fullColor ? theme.gold : .white)
    }

    private var connectHint: some View {
        Text("打开 Tokling 连接电脑")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(fullColor ? theme.dim : .white.opacity(0.7))
            .lineLimit(1)
            .minimumScaleFactor(0.7)
    }

    @ViewBuilder
    private var resetLine: some View {
        if let w = worst?.1 {
            if let out = w.pace(now: entry.date)?.runOut {
                Text("约 \(Fmt.clock(out, now: entry.date)) 用完")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundStyle(fullColor ? theme.warn : .white)
            } else if let r = w.resetDate {
                (DisplayPrefs.resetClock ? Text("\(Fmt.clock(r, now: entry.date)) 重置") : Text("\(Text(r, style: .relative))后重置"))
                    .font(.system(size: 10))
                    .foregroundStyle(fullColor ? theme.dim : .white.opacity(0.6))
                    .lineLimit(1)
            }
        }
    }

    private var medium: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(alignment: .top, spacing: 6) {
                    MiniEyes(style: entry.style, color: eyeColor, mood: mood, glow: fullColor)
                        .frame(width: 80, height: 42)
                        .widgetAccentable()
                    if entry.isDemo { demoBadge }
                }
                Spacer(minLength: 0)
                Text("近 30 天省下")
                    .font(.system(size: 11)).foregroundStyle(fullColor ? theme.dim : .white.opacity(0.7))
                Text(Fmt.usd(entry.snapshot.totals.savedUSD))
                    .font(.system(size: 24, weight: .heavy, design: .rounded))
                    .foregroundStyle(fullColor ? theme.gold : .white)
                    .lineLimit(1).minimumScaleFactor(0.6)
                    .widgetAccentable()
                if entry.isDemo { connectHint }
            }
            VStack(alignment: .leading, spacing: 8) {
                ForEach(entry.snapshot.providers.filter { !$0.isBalance && !$0.windows.isEmpty }.prefix(3)) { p in
                    let w = p.windows.max { $0.usedPercent < $1.usedPercent }!
                    VStack(alignment: .leading, spacing: 2) {
                        HStack {
                            Text(shortProviderName(p)).font(.system(size: 11, weight: .semibold))
                            Spacer()
                            Text("\(Int(100 - w.usedPercent))%").font(.system(size: 11, weight: .bold)).monospacedDigit()
                        }
                        .foregroundStyle(fullColor ? theme.text : .white)
                        Gauge(value: 100 - w.usedPercent, in: 0...100) { EmptyView() }
                            .gaugeStyle(.accessoryLinearCapacity)
                            .tint(fullColor ? (w.usedPercent >= 85 ? theme.warn : theme.dataColor) : .white)
                    }
                }
            }
        }
        .containerBackground(for: .widget) { background }
    }

    private var rectangular: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                Text("省 \(Fmt.usd(entry.snapshot.totals.savedUSD))").font(.system(size: 15, weight: .heavy, design: .rounded))
                Spacer()
                if entry.isDemo { Text("演示").font(.system(size: 11, weight: .heavy)) } else { Image(systemName: "eyes") }
            }
            ForEach(entry.snapshot.providers.filter { !$0.isBalance && !$0.windows.isEmpty }.prefix(2)) { p in
                let w = p.windows.max { $0.usedPercent < $1.usedPercent }!
                HStack(spacing: 4) {
                    Text(shortProviderName(p)).font(.system(size: 11, weight: .semibold)).frame(width: 46, alignment: .leading)
                    Gauge(value: 100 - w.usedPercent, in: 0...100) { EmptyView() }.gaugeStyle(.accessoryLinearCapacity)
                    Text("\(Int(100 - w.usedPercent))%").font(.system(size: 11, weight: .bold)).monospacedDigit()
                }
            }
        }
        .containerBackground(for: .widget) { Color.clear }
    }

    @ViewBuilder
    private var background: some View {
        if fullColor {
            LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
        } else {
            Color.clear
        }
    }
}

struct PetWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "TokenPetHome", intent: PetWidgetIntent.self, provider: PetProvider()) { entry in
            PetWidgetView(entry: entry)
                .environment(\.locale, AppLang.locale) // 跟手机 App 里选的语言
        }
        .configurationDisplayName("Tokling")
        .description("最紧张的额度还剩多少、几点用完、订阅省了多少。横放充电时在待机显示里也能看。")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}
