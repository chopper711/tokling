import SwiftUI
import WidgetKit

/// 表盘小组件：从 App Group 读手表 App 存下的快照
struct QuotaEntry: TimelineEntry {
    let date: Date
    let snapshot: Snapshot
    let isDemo: Bool
    let themeId: String
}

struct QuotaProvider: TimelineProvider {
    private func current() -> QuotaEntry {
        let d = UserDefaults(suiteName: "group.com.tokling.ios") ?? .standard
        let snap = d.data(forKey: "snapshot").flatMap { try? JSONDecoder().decode(Snapshot.self, from: $0) }
        return QuotaEntry(date: Date(), snapshot: snap ?? DemoData.snapshot(), isDemo: snap == nil, themeId: d.string(forKey: "theme") ?? "neon")
    }

    func placeholder(in context: Context) -> QuotaEntry {
        QuotaEntry(date: Date(), snapshot: DemoData.snapshot(), isDemo: true, themeId: "neon")
    }

    func getSnapshot(in context: Context, completion: @escaping (QuotaEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<QuotaEntry>) -> Void) {
        // 数据由手表 App 收到新快照时主动刷新；这里再兜底每 15 分钟重读一次（重置倒计时也要走）
        completion(Timeline(entries: [current()], policy: .after(Date().addingTimeInterval(15 * 60))))
    }
}

/// 最紧张的那个额度窗口
private func worstWindow(_ s: Snapshot) -> (ProviderSnapshot, QuotaWindow)? {
    s.providers.filter { !$0.isBalance }
        .flatMap { p in p.windows.map { (p, $0) } }
        .max { $0.1.usedPercent < $1.1.usedPercent }
}

private func shortName(_ p: ProviderSnapshot) -> String {
    switch p.id {
    case "codex": return "Codex"
    case "claude": return "Claude"
    case "antigravity": return "AG"
    default: return p.name
    }
}

struct ComplicationView: View {
    @Environment(\.widgetFamily) private var family
    let entry: QuotaEntry

    var body: some View {
        let theme = Theme.byId(entry.themeId)
        let worst = worstWindow(entry.snapshot)
        let remain = 100 - min(100, max(0, worst?.1.usedPercent ?? 0))
        let tint = remain <= 15 ? theme.warn : remain <= 40 ? theme.gold : theme.eye
        let shown = Double(DisplayPrefs.number(100 - remain)) // 按手机上的设置显示剩余或已用
        switch family {
        case .accessoryCircular:
            Gauge(value: shown, in: 0...100) {
                Image(systemName: "eyes")
            } currentValueLabel: {
                Text("\(Int(shown))")
            }
            .gaugeStyle(.accessoryCircularCapacity)
            .tint(tint)
        case .accessoryCorner:
            Text("\(Int(shown))%")
                .widgetCurvesContent()
                .widgetLabel {
                    Gauge(value: shown, in: 0...100) { Text(worst.map { shortName($0.0) } ?? "") }
                        .tint(tint)
                }
        case .accessoryInline:
            if entry.isDemo { Text("演示 · 打开 Tokling 连接电脑") }
            else if DisplayPrefs.showUsed { Text("省\(Fmt.usd(entry.snapshot.totals.savedUSD)) · \(worst.map { shortName($0.0) } ?? "")用\(Int(shown))%") }
            else { Text("省\(Fmt.usd(entry.snapshot.totals.savedUSD)) · \(worst.map { shortName($0.0) } ?? "")剩\(Int(shown))%") }
        default:
            VStack(alignment: .leading, spacing: 2) {
                HStack {
                    Text("省 \(Fmt.usd(entry.snapshot.totals.savedUSD))")
                        .font(.system(size: 15, weight: .heavy, design: .rounded))
                        .foregroundStyle(theme.gold)
                    Spacer()
                    if entry.isDemo {
                        Text("演示").font(.system(size: 11, weight: .heavy)).foregroundStyle(theme.gold)
                    } else {
                        Image(systemName: "eyes").foregroundStyle(theme.eye)
                    }
                }
                if entry.isDemo {
                    Text("打开 Tokling 连接电脑").font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary).lineLimit(1)
                }
                ForEach(entry.snapshot.providers.filter { !$0.isBalance && !$0.windows.isEmpty }.prefix(2)) { p in
                    let w = p.windows.max { $0.usedPercent < $1.usedPercent }!
                    HStack(spacing: 4) {
                        Text(shortName(p)).font(.system(size: 11, weight: .semibold)).frame(width: 46, alignment: .leading)
                        Gauge(value: Double(DisplayPrefs.number(w.usedPercent)), in: 0...100) { EmptyView() }
                            .gaugeStyle(.accessoryLinearCapacity)
                            .tint(w.usedPercent >= 85 ? theme.warn : theme.eye)
                        Text("\(DisplayPrefs.number(w.usedPercent))%").font(.system(size: 11, weight: .bold)).monospacedDigit()
                    }
                }
            }
        }
    }
}

struct TokenPetQuotaWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "TokenPetQuota", provider: QuotaProvider()) { entry in
            ComplicationView(entry: entry)
                .environment(\.locale, AppLang.locale) // 跟手机 App 里选的语言
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Tokling 额度")
        .description("最紧张的额度还剩多少、订阅省了多少钱")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryCorner, .accessoryInline])
    }
}

// MARK: - AI 任务

/// 电脑上 AI 会话的表盘组件。刷新有系统配额，所以只放变得慢的东西，计时用系统自己走的 Text(date, style: .timer)
struct SessionsEntry: TimelineEntry {
    let date: Date
    let state: SessionsState?
    let themeId: String
    let style: String
}

struct SessionsProvider: TimelineProvider {
    private func current() -> SessionsEntry {
        SessionsEntry(date: Date(), state: WatchSessions.load(), themeId: SharedStore.themeId, style: SharedStore.styleRaw)
    }

    func placeholder(in context: Context) -> SessionsEntry {
        SessionsEntry(date: Date(), state: WatchSessions.demo(), themeId: "neon", style: "visor")
    }

    func getSnapshot(in context: Context, completion: @escaping (SessionsEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : current())
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SessionsEntry>) -> Void) {
        // 手表 App 在状态类别变化时主动刷新；兜底一小时重读一次（跨天后今日轮数要归零）
        completion(Timeline(entries: [current()], policy: .after(Date().addingTimeInterval(3600))))
    }
}

struct SessionsComplicationView: View {
    @Environment(\.widgetFamily) private var family
    let entry: SessionsEntry

    var body: some View {
        let theme = Theme.byId(entry.themeId)
        let m = WatchSessions.summary(entry.state)
        let lead = m.lead
        let urgent = m.waiting > 0 || m.failed > 0
        let tint = urgent ? theme.warn : m.running > 0 ? (lead.map { WatchSessions.color($0.tool) } ?? theme.eye) : theme.eye
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                VStack(spacing: 1) {
                    MiniEyes(style: entry.style, color: tint, mood: urgent ? 2 : m.running > 0 ? 0 : 1, glow: false)
                        .frame(width: 26, height: 13)
                    if m.waiting > 0 {
                        Text("!").font(.system(size: 20, weight: .black, design: .rounded)).foregroundStyle(theme.warn)
                    } else {
                        Text("\(m.running)").font(.system(size: 18, weight: .heavy, design: .rounded))
                    }
                }
            }
            .widgetAccentable()
        case .accessoryCorner:
            Image(systemName: m.waiting > 0 ? "exclamationmark.circle.fill" : m.running > 0 ? "bolt.fill" : "eyes")
                .foregroundStyle(tint)
                .widgetLabel { Text(countsText(m)) }
        case .accessoryInline:
            Text(countsText(m))
        default:
            VStack(alignment: .leading, spacing: 1) {
                if let s = lead {
                    HStack(spacing: 4) {
                        Text(WatchSessions.title(s)).font(.system(size: 15, weight: .heavy, design: .rounded)).lineLimit(1)
                        Spacer(minLength: 2)
                        if m.running + m.waiting > 1 {
                            Text("+\(m.running + m.waiting - 1)").font(.system(size: 11, weight: .bold)).foregroundStyle(.secondary)
                        }
                    }
                    Text(phase(s)).font(.system(size: 13, weight: .semibold)).foregroundStyle(tint).lineLimit(1)
                    if let since = WatchSessions.since(s), s.state != "failed" {
                        Text(since, style: .timer).font(.system(size: 13, weight: .medium, design: .rounded)).monospacedDigit()
                    }
                } else {
                    HStack {
                        Text("AI 任务").font(.system(size: 15, weight: .heavy, design: .rounded))
                        Spacer()
                        MiniEyes(style: entry.style, color: theme.eye, mood: 1, glow: false).frame(width: 24, height: 12)
                    }
                    Text(entry.state == nil ? "打开手机上的 Tokling" : "空闲中").font(.system(size: 12)).foregroundStyle(.secondary)
                    Text("今天完成 \(m.turnsDone) 轮").font(.system(size: 13, weight: .semibold))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// 表盘上地方小，状态说短一点
    private func phase(_ s: AISession) -> String {
        switch s.state {
        case "needsAction": return s.need == "permission" ? String(localized: "等你批准", bundle: AppLang.bundle) : String(localized: "在问你问题", bundle: AppLang.bundle)
        case "failed": return SessionText.phase(s)
        case "stalled": return String(localized: "可能卡住了", bundle: AppLang.bundle)
        default: return SessionText.phase(s)
        }
    }

    private func countsText(_ m: WatchSessions.Summary) -> String {
        if m.running == 0 && m.waiting == 0 { return m.failed > 0 ? String(localized: "出错 \(m.failed)", bundle: AppLang.bundle) : String(localized: "空闲 · 今天 \(m.turnsDone) 轮", bundle: AppLang.bundle) }
        return String(localized: "跑着 \(m.running)", bundle: AppLang.bundle) + (m.waiting > 0 ? String(localized: " · 等你 \(m.waiting)", bundle: AppLang.bundle) : "")
    }
}

struct TokenPetSessionsWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WatchSessions.widgetKind, provider: SessionsProvider()) { entry in
            SessionsComplicationView(entry: entry)
                .environment(\.locale, AppLang.locale) // 跟手机 App 里选的语言
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Tokling 任务")
        .description("电脑上的 AI 任务：在跑几个、有没有等你处理")
        .supportedFamilies([.accessoryCircular, .accessoryRectangular, .accessoryCorner, .accessoryInline])
    }
}

@main
struct TokenPetComplications: WidgetBundle {
    var body: some Widget {
        TokenPetPetWidget()
        TokenPetSessionsWidget()
        TokenPetQuotaWidget()
    }
}
