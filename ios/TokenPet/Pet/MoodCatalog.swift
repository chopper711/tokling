import SwiftUI

/// 表情图鉴：每种表情的名字和怎么逗出来
extension Mood {
    static let catalog: [Mood] = [
        .idle, .happy, .smug, .love, .shy, .giggle, .excited, .starry,
        .surprised, .thinking, .focused, .suspicious, .confused, .blank, .bored, .sleepy,
        .asleep, .worried, .sad, .cry, .annoyed, .pout, .angry, .squint,
        .scared, .dizzy, .dead, .strain, .whistle,
    ]

    var title: String {
        switch self {
        case .idle: String(localized: "平常", bundle: AppLang.bundle)
        case .happy: String(localized: "开心", bundle: AppLang.bundle)
        case .smug: String(localized: "得意", bundle: AppLang.bundle)
        case .worried: String(localized: "着急", bundle: AppLang.bundle)
        case .sleepy: String(localized: "犯困", bundle: AppLang.bundle)
        case .asleep: String(localized: "睡着", bundle: AppLang.bundle)
        case .dizzy: String(localized: "头晕", bundle: AppLang.bundle)
        case .angry: String(localized: "生气", bundle: AppLang.bundle)
        case .love: String(localized: "喜欢你", bundle: AppLang.bundle)
        case .thinking: String(localized: "思考", bundle: AppLang.bundle)
        case .surprised: String(localized: "惊讶", bundle: AppLang.bundle)
        case .shy: String(localized: "害羞", bundle: AppLang.bundle)
        case .starry: String(localized: "星星眼", bundle: AppLang.bundle)
        case .cry: String(localized: "哭了", bundle: AppLang.bundle)
        case .annoyed: String(localized: "嫌弃", bundle: AppLang.bundle)
        case .squint: String(localized: "眯眼", bundle: AppLang.bundle)
        case .dead: String(localized: "晕死", bundle: AppLang.bundle)
        case .suspicious: String(localized: "怀疑", bundle: AppLang.bundle)
        case .excited: String(localized: "兴奋", bundle: AppLang.bundle)
        case .bored: String(localized: "无聊", bundle: AppLang.bundle)
        case .focused: String(localized: "专注", bundle: AppLang.bundle)
        case .scared: String(localized: "害怕", bundle: AppLang.bundle)
        case .confused: String(localized: "困惑", bundle: AppLang.bundle)
        case .sad: String(localized: "失落", bundle: AppLang.bundle)
        case .giggle: String(localized: "咯咯笑", bundle: AppLang.bundle)
        case .pout: String(localized: "生闷气", bundle: AppLang.bundle)
        case .blank: String(localized: "发呆", bundle: AppLang.bundle)
        case .strain: String(localized: "吃力", bundle: AppLang.bundle)
        case .whistle: String(localized: "吹口哨", bundle: AppLang.bundle)
        }
    }

    /// 没见过时显示的提示
    var hint: String {
        switch self {
        case .idle: String(localized: "平时就这样", bundle: AppLang.bundle)
        case .happy: String(localized: "双击它", bundle: AppLang.bundle)
        case .smug: String(localized: "省下的钱变多时", bundle: AppLang.bundle)
        case .worried: String(localized: "额度用到 85% 以上", bundle: AppLang.bundle)
        case .sleepy: String(localized: "夜里，或者一直按着它", bundle: AppLang.bundle)
        case .asleep: String(localized: "很久不理它", bundle: AppLang.bundle)
        case .dizzy: String(localized: "摇手机，或者 AI 连着干了一个半小时", bundle: AppLang.bundle)
        case .angry: String(localized: "一口气连点五下", bundle: AppLang.bundle)
        case .love: String(localized: "来回摸它", bundle: AppLang.bundle)
        case .thinking: String(localized: "电脑上的 AI 在思考", bundle: AppLang.bundle)
        case .surprised: String(localized: "点一下", bundle: AppLang.bundle)
        case .shy: String(localized: "连着拍它的头", bundle: AppLang.bundle)
        case .starry: String(localized: "快速点三下", bundle: AppLang.bundle)
        case .cry: String(localized: "戳个没完", bundle: AppLang.bundle)
        case .annoyed: String(localized: "戳它的眼睛", bundle: AppLang.bundle)
        case .squint: String(localized: "手指凑到眼睛上", bundle: AppLang.bundle)
        case .dead: String(localized: "连着摇两次", bundle: AppLang.bundle)
        case .suspicious: String(localized: "偶尔会盯着你", bundle: AppLang.bundle)
        case .excited: String(localized: "跟着节拍一下一下点", bundle: AppLang.bundle)
        case .bored: String(localized: "很久没人陪", bundle: AppLang.bundle)
        case .focused: String(localized: "AI 在写代码", bundle: AppLang.bundle)
        case .scared: String(localized: "手指飞快划过", bundle: AppLang.bundle)
        case .confused: String(localized: "AI 卡住不动了", bundle: AppLang.bundle)
        case .sad: String(localized: "额度用光了（隔一阵失落一下）", bundle: AppLang.bundle)
        case .giggle: String(localized: "挠它下巴，或者飞快地来回蹭", bundle: AppLang.bundle)
        case .pout: String(localized: "把它戳哭以后再点", bundle: AppLang.bundle)
        case .blank: String(localized: "偶尔会走神", bundle: AppLang.bundle)
        case .strain: String(localized: "电脑上的 AI 连着干了一刻钟以上", bundle: AppLang.bundle)
        case .whistle: String(localized: "电脑上的活干完了", bundle: AppLang.bundle)
        }
    }
}

/// 一个会动的表情：自带一个固定在该表情上的小脑子，眨眼、视线、粒子、抖动都照常跑
struct LiveMood: View {
    let mood: Mood
    let theme: Theme
    let style: PetStyle
    var accessory: Accessory = .none
    var fps: Double = 24
    var minimal = true
    /// 每隔几秒自动再演一遍（爱心、金币这类一次性的粒子）；0 表示不重演
    var replayEvery: Double = 0
    var replayToken = 0
    @State private var brain: PetBrain
    @State private var lastReplay = Date.distantPast

    init(mood: Mood, theme: Theme, style: PetStyle, accessory: Accessory = .none, fps: Double = 24,
         minimal: Bool = true, replayEvery: Double = 0, replayToken: Int = 0) {
        self.mood = mood; self.theme = theme; self.style = style; self.accessory = accessory
        self.fps = fps; self.minimal = minimal; self.replayEvery = replayEvery; self.replayToken = replayToken
        // 创建时就关掉记录、锁好表情，免得第一帧被记进图鉴
        let b = PetBrain()
        b.recordsMoods = false
        b.ambient = false
        b.lockedMood = mood
        _brain = State(initialValue: b)
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / fps)) { tl in
            Canvas { ctx, size in
                let f = brain.step(to: tl.date.timeIntervalSinceReferenceDate)
                PetRenderer.draw(&ctx, size: size, f: f, theme: theme, style: style, minimal: minimal, accessory: accessory)
            }
            .onChange(of: tl.date) { _, d in
                guard replayEvery > 0, d.timeIntervalSince(lastReplay) > replayEvery else { return }
                lastReplay = d
                brain.haptics = .shared
                brain.perform(mood)
            }
        }
        .onAppear {
            brain.ambient = false
            brain.recordsMoods = false
            brain.lockedMood = mood
        }
        .onChange(of: mood) { _, m in
            brain.lockedMood = m
            brain.perform(m)
            lastReplay = Date()
        }
        .onChange(of: replayToken) { _, _ in
            brain.perform(mood)
            lastReplay = Date()
        }
    }
}

/// 表情馆：大图实时演选中的表情，下面每格都在动，点哪个演哪个
struct MoodGalleryView: View {
    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage("petStyle") private var styleRaw = PetStyle.visor.rawValue
    @AppStorage("accessory") private var accessoryRaw = Accessory.none.rawValue
    @State private var picked: Mood = .happy
    @State private var autoPlay = false
    @State private var token = 0
    @State private var seen = MoodDex.seen
    private let timer = Timer.publish(every: 3.2, on: .main, in: .common).autoconnect()

    var body: some View {
        let theme = Theme.byId(themeId)
        let style = PetStyle(rawValue: styleRaw) ?? .visor
        ScrollView {
            VStack(spacing: 14) {
                LiveMood(mood: picked, theme: theme, style: style, accessory: Accessory(rawValue: accessoryRaw) ?? .none,
                         fps: 60, minimal: false, replayEvery: 3.5, replayToken: token)
                    .frame(height: 230)
                    .background(RoundedRectangle(cornerRadius: 22).fill(LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)))
                    .onTapGesture { token += 1 }

                VStack(spacing: 4) {
                    HStack(spacing: 8) {
                        Text(picked.title).font(.title2.weight(.heavy))
                        if seen.contains(picked.rawValue) {
                            Label("平时遇到过", systemImage: "checkmark.seal.fill").font(.caption).foregroundStyle(.orange)
                        }
                    }
                    Text("平时怎么逗出来：\(picked.hint)").font(.footnote).foregroundStyle(.secondary)
                }

                Toggle("自动轮播", isOn: $autoPlay).padding(.horizontal, 4)

                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 4), spacing: 10) {
                    ForEach(Mood.catalog, id: \.self) { m in
                        VStack(spacing: 4) {
                            // 像素造型格子太粗，小图看不清表情，换成面罩双眼画
                            LiveMood(mood: m, theme: theme, style: style == .pixel ? .visor : style)
                                .frame(height: 50)
                                .background(RoundedRectangle(cornerRadius: 12).fill(theme.bgBottom))
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(picked == m ? Color.accentColor : .clear, lineWidth: 2.5))
                            HStack(spacing: 2) {
                                if seen.contains(m.rawValue) { Circle().fill(.orange).frame(width: 5, height: 5) }
                                Text(m.title).font(.system(size: 11, weight: .semibold))
                            }
                        }
                        .contentShape(Rectangle())
                        .onTapGesture {
                            if picked == m { token += 1 } else { picked = m }
                            autoPlay = false
                        }
                    }
                }
                Text("橙点表示平时已经逗出来过：\(Mood.catalog.filter { seen.contains($0.rawValue) }.count)/\(Mood.catalog.count)。点大图再演一遍。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .padding(16)
        }
        .navigationTitle("表情馆")
        .onAppear { seen = MoodDex.seen }
        .onReceive(timer) { _ in
            guard autoPlay, let i = Mood.catalog.firstIndex(of: picked) else { return }
            picked = Mood.catalog[(i + 1) % Mood.catalog.count]
        }
    }
}

/// 成长页里的表情图鉴入口
struct MoodDexSection: View {
    @State private var seen = MoodDex.seen

    var body: some View {
        Section {
            NavigationLink {
                MoodGalleryView()
            } label: {
                LabeledContent("表情馆", value: String(localized: "遇到过 \(Mood.catalog.filter { seen.contains($0.rawValue) }.count)/\(Mood.catalog.count)", bundle: AppLang.bundle))
            }
        } footer: {
            Text("点的快慢、点在哪儿、怎么摸、摇不摇手机，它的反应都不一样。表情馆里每种都能直接看。")
        }
        .onAppear { seen = MoodDex.seen }
    }
}

/// 全部表情一屏摆开（启动参数 -moodSheet YES），调试和拍视频素材用
struct MoodSheetView: View {
    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage("petStyle") private var styleRaw = PetStyle.visor.rawValue

    var body: some View {
        let theme = Theme.byId(themeId)
        let style = PetStyle(rawValue: styleRaw) ?? .visor
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 9), spacing: 6) {
            ForEach(Mood.catalog, id: \.self) { m in
                VStack(spacing: 2) {
                    LiveMood(mood: m, theme: theme, style: style, fps: 30).frame(height: 62)
                    Text(m.title).font(.system(size: 11, weight: .semibold)).foregroundStyle(theme.text)
                }
            }
        }
        .padding(.horizontal, 50)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom).ignoresSafeArea())
    }
}
