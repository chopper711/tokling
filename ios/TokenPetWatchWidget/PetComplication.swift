import SwiftUI
import WidgetKit

// MARK: - 宠物表情：放在表盘上的那双眼睛

/// 苹果不让第三方做表盘，这个组件就是表盘上能放的“宠物”。
/// 小组件是静态画面、刷新有系统配额：表情按状态挑一个，接下来十几个小时每半小时排一张，
/// 手表 App 收到新数据时会立刻刷新
struct PetEntry: TimelineEntry {
    let date: Date
    let mood: Int
    let line: String
    let detail: String
    let urgent: Bool
    let themeId: String
    let style: String
}

enum PetMood {
    static let kind = "TokenPetPet"

    struct Inputs {
        var snapshot: Snapshot?
        var sessions: SessionsState?
    }

    static func load() -> Inputs {
        let d = SharedStore.defaults
        let snap = d.data(forKey: "snapshot").flatMap { try? JSONDecoder().decode(Snapshot.self, from: $0) }
        return Inputs(snapshot: snap, sessions: WatchSessions.load())
    }

    /// 最紧张的额度还剩多少（0~100），没有订阅额度时为 nil
    private static func worstLeft(_ s: Snapshot?) -> (String, Double)? {
        guard let s else { return nil }
        let pairs = s.providers.filter { !$0.isBalance }.flatMap { p in p.windows.map { (p, $0) } }
        guard let w = pairs.max(by: { $0.1.usedPercent < $1.1.usedPercent }) else { return nil }
        let name = w.0.id == "claude" ? "Claude" : w.0.id == "antigravity" ? "AG" : w.0.name
        return (name, max(0, 100 - w.1.usedPercent))
    }

    /// 最近一次干完活的时间
    private static func lastDone(_ st: SessionsState?) -> Date? {
        (st?.sessions ?? []).compactMap { $0.last?.outcome == "done" ? parseISODate($0.last!.endedAt) : nil }.max()
    }

    static func entry(at date: Date, _ inp: Inputs) -> PetEntry {
        let m = WatchSessions.summary(inp.sessions)
        let theme = SharedStore.themeId, style = SharedStore.styleRaw
        let hour = Calendar.current.component(.hour, from: date)
        let quota = worstLeft(inp.snapshot)
        let quotaText = quota.map { String(localized: "\($0.0) 剩 \(Int($0.1.rounded()))%", bundle: AppLang.bundle) } ?? String(localized: "打开手机上的 Tokling", bundle: AppLang.bundle)
        func e(_ mood: Int, _ line: String, _ detail: String, urgent: Bool = false) -> PetEntry {
            PetEntry(date: date, mood: mood, line: line, detail: detail, urgent: urgent, themeId: theme, style: style)
        }

        // 先看电脑上的 AI：有事等你最要紧
        if m.waiting > 0 {
            let who = m.lead.map { WatchSessions.title($0) } ?? "AI"
            return e(MiniEyes.Mood.stare, String(localized: "等你处理", bundle: AppLang.bundle), who, urgent: true)
        }
        if m.failed > 0 { return e(MiniEyes.Mood.glitch, String(localized: "出错了", bundle: AppLang.bundle), m.lead.map { WatchSessions.title($0) } ?? quotaText, urgent: true) }
        if m.running > 0 {
            let who = m.lead.map { WatchSessions.title($0) } ?? "AI"
            return e(MiniEyes.Mood.focus, m.running > 1 ? String(localized: "\(m.running) 个在干活", bundle: AppLang.bundle) : String(localized: "在干活", bundle: AppLang.bundle), who)
        }
        // 额度快没了
        if let q = quota, q.1 <= 15 { return e(MiniEyes.Mood.worried, String(localized: "额度快用完了", bundle: AppLang.bundle), quotaText, urgent: true) }
        // 刚干完活：得意 20 分钟
        if let t = lastDone(inp.sessions), date.timeIntervalSince(t) < 20 * 60, date >= t {
            return e(MiniEyes.Mood.happy, String(localized: "刚干完活", bundle: AppLang.bundle), String(localized: "今天 \(m.turnsDone) 轮", bundle: AppLang.bundle))
        }
        // 深夜犯困
        if hour < 6 { return e(MiniEyes.Mood.sleep, String(localized: "睡着了", bundle: AppLang.bundle), quotaText) }
        if let q = quota, q.1 >= 60 { return e(MiniEyes.Mood.happy, String(localized: "额度充足", bundle: AppLang.bundle), quotaText) }
        return e(MiniEyes.Mood.normal, m.turnsDone > 0 ? String(localized: "今天 \(m.turnsDone) 轮", bundle: AppLang.bundle) : String(localized: "待命中", bundle: AppLang.bundle), quotaText)
    }
}

struct PetProvider: TimelineProvider {
    func placeholder(in context: Context) -> PetEntry {
        PetEntry(date: Date(), mood: MiniEyes.Mood.happy, line: String(localized: "额度充足", bundle: AppLang.bundle), detail: String(localized: "Codex 剩 68%", bundle: AppLang.bundle), urgent: false, themeId: "neon", style: "visor")
    }

    func getSnapshot(in context: Context, completion: @escaping (PetEntry) -> Void) {
        completion(context.isPreview ? placeholder(in: context) : PetMood.entry(at: Date(), PetMood.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<PetEntry>) -> Void) {
        let inp = PetMood.load()
        let now = Date()
        // 接下来 12 小时每半小时一张：犯困、"刚干完活"过期这类随时间变的表情不用等系统来刷
        let entries = (0..<24).map { PetMood.entry(at: now.addingTimeInterval(Double($0) * 1800), inp) }
        completion(Timeline(entries: entries, policy: .atEnd))
    }
}

struct PetComplicationView: View {
    @Environment(\.widgetFamily) private var envFamily
    @Environment(\.widgetRenderingMode) private var renderingMode
    let entry: PetEntry
    /// 手表 App 里的调试预览用：表盘之外拿不到 widgetFamily
    var familyOverride: WidgetFamily?
    private var family: WidgetFamily { familyOverride ?? envFamily }

    var body: some View {
        let theme = Theme.byId(entry.themeId)
        let color = entry.urgent ? theme.warn : theme.eye
        // 有色表盘才发光；单色、染色表盘发光会糊成一片
        let glow = renderingMode == .fullColor
        switch family {
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                MiniEyes(style: entry.style, color: color, mood: entry.mood, glow: glow)
                    .frame(width: 40, height: 24)
            }
            .widgetAccentable()
        case .accessoryCorner:
            MiniEyes(style: entry.style, color: color, mood: entry.mood, glow: false)
                .frame(width: 26, height: 14)
                .widgetLabel { Text(entry.line) }
        case .accessoryInline:
            Text("👀 \(entry.line)")
        default:
            HStack(spacing: 8) {
                MiniEyes(style: entry.style, color: color, mood: entry.mood, glow: glow)
                    .frame(width: 62, height: 34)
                    .widgetAccentable()
                VStack(alignment: .leading, spacing: 1) {
                    Text(entry.line)
                        .font(.system(size: 15, weight: .heavy, design: .rounded))
                        .foregroundStyle(entry.urgent ? theme.warn : .primary)
                        .lineLimit(1)
                    Text(entry.detail)
                        .font(.system(size: 12, weight: .medium, design: .rounded))
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                        .minimumScaleFactor(0.8)
                }
                Spacer(minLength: 0)
            }
        }
    }
}

struct TokenPetPetWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: PetMood.kind, provider: PetProvider()) { entry in
            PetComplicationView(entry: entry)
                .environment(\.locale, AppLang.locale) // 跟手机 App 里选的语言
                .containerBackground(.clear, for: .widget)
        }
        .configurationDisplayName("Tokling 宠物")
        .description("把宠物的眼睛放在表盘上：额度、AI 任务都会让它换表情")
        .supportedFamilies([.accessoryRectangular, .accessoryCircular, .accessoryCorner, .accessoryInline])
    }
}

/// 调试预览：手表 App 带 -petPreview YES 启动时显示，把几种尺寸和表情排在一起截图核对
struct PetComplicationPreview: View {
    var body: some View {
        let moods: [(Int, String, String, Bool)] = [
            (MiniEyes.Mood.happy, String(localized: "额度充足", bundle: AppLang.bundle), String(localized: "Codex 剩 68%", bundle: AppLang.bundle), false),
            (MiniEyes.Mood.focus, String(localized: "在干活", bundle: AppLang.bundle), "tokling", false),
            (MiniEyes.Mood.stare, String(localized: "等你处理", bundle: AppLang.bundle), "video-studio", true),
            (MiniEyes.Mood.worried, String(localized: "额度快用完了", bundle: AppLang.bundle), String(localized: "Claude 剩 9%", bundle: AppLang.bundle), true),
            (MiniEyes.Mood.sleep, String(localized: "睡着了", bundle: AppLang.bundle), String(localized: "Codex 剩 50%", bundle: AppLang.bundle), false),
        ]
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(moods.enumerated()).dropFirst(UserDefaults.standard.integer(forKey: "petPreviewFrom")), id: \.offset) { _, m in
                    let e = PetEntry(date: Date(), mood: m.0, line: m.1, detail: m.2, urgent: m.3, themeId: SharedStore.themeId, style: SharedStore.styleRaw)
                    PetComplicationView(entry: e, familyOverride: .accessoryRectangular)
                        .frame(height: 50)
                    HStack(spacing: 10) {
                        PetComplicationView(entry: e, familyOverride: .accessoryCircular).frame(width: 50, height: 50)
                        Text(m.1).font(.caption2).foregroundStyle(.secondary)
                    }
                    Divider()
                }
            }
            .padding(.horizontal, 4)
        }
    }
}
