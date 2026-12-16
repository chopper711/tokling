import SwiftUI

/// 设置页的眼睛选择：横着滑，一次停一张。中间那张放大、会动；两边缩小变暗、静止。
/// 滑动只是预览，点中间那张才算选中（画勾 + 震一下 + 宠物开心）。下面一排能预览各家 AI 变装。
/// 设计见 docs/superpowers/specs/2026-12-03-ai-cosplay-design.md 第 6 节
struct StyleCarousel: View {
    @Binding var styleRaw: String
    let theme: Theme
    /// 点了锁住的造型：由外面提示还差什么
    var onLocked: (PetStyle) -> Void
    /// 预览条末尾的“解锁 AI 变装”
    var onUnlockCosplay: () -> Void

    @ObservedObject private var growth = GrowthStore.shared
    @ObservedObject private var store = Store.shared
    @State private var centered: PetStyle?
    /// 打开设置页、自动滚到正在用的那张时不震
    @State private var ready = false
    /// 每点选一次加一，卡片据此重画一遍勾
    @State private var pickToken = 0
    /// 正在演示哪家变装（几秒后自动收回）
    @State private var previewTool: String?
    @State private var previewTask: Task<Void, Never>?

    private static let toolNames = ["claude": "Claude", "codex": "Codex", "antigravity": "Antigravity", "grok": "Grok", "cursor": "Cursor"]

    var body: some View {
        VStack(spacing: 10) {
            GeometryReader { geo in
                let cardW = min(220, geo.size.width * 0.5)
                ScrollView(.horizontal, showsIndicators: false) {
                    LazyHStack(spacing: 12) {
                        ForEach(PetStyle.allCases) { st in
                            card(st).frame(width: cardW)
                        }
                    }
                    .scrollTargetLayout()
                }
                .contentMargins(.horizontal, (geo.size.width - cardW) / 2, for: .scrollContent)
                .scrollTargetBehavior(.viewAligned)
                .scrollPosition(id: $centered, anchor: .center)
            }
            .frame(height: 132)
            dots
            if Entitlements.storeEnabled { previewBar }
        }
        .onAppear {
            centered = PetStyle(rawValue: styleRaw) ?? .visor
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { ready = true }
        }
        .onChange(of: centered) { _, _ in
            previewTool = nil
            if ready { Haptics.shared.detent() }
        }
        .onDisappear { previewTask?.cancel() }
    }

    private func card(_ st: PetStyle) -> some View {
        let open = growth.isUnlocked(st)
        let isCenter = centered == st
        return StylePreview(style: st, theme: theme, selected: st.rawValue == styleRaw, animating: isCenter,
                            locked: !open, kept: growth.isLegacy(st) && !growth.isUnlocked(.style(st)),
                            cosplay: isCenter ? previewTool.map { CosplayPair(left: $0, right: $0) } ?? .none : .none,
                            pickToken: st.rawValue == styleRaw ? pickToken : 0)
            .scrollTransition(.interactive, axis: .horizontal) { content, phase in
                content
                    .scaleEffect(phase.isIdentity ? 1 : 0.8)
                    .opacity(phase.isIdentity ? 1 : 0.55)
                    .rotation3DEffect(.degrees(-12 * phase.value), axis: (x: 0, y: 1, z: 0), perspective: 0.6)
            }
            .id(st)
            .contentShape(Rectangle())
            .onTapGesture { tap(st, open: open) }
    }

    private func tap(_ st: PetStyle, open: Bool) {
        guard centered == st else {
            withAnimation(.snappy) { centered = st } // 点旁边那张：先滚过来
            return
        }
        guard open else {
            onLocked(st)
            Haptics.shared.warning()
            return
        }
        styleRaw = st.rawValue
        pickToken += 1
    }

    /// 页点：当前位置实心，正在用的那个带外圈
    private var dots: some View {
        HStack(spacing: 7) {
            ForEach(PetStyle.allCases) { st in
                Circle()
                    .fill(centered == st ? Color.accentColor : Color.secondary.opacity(0.35))
                    .frame(width: 6, height: 6)
                    .overlay(Circle().stroke(Color.accentColor, lineWidth: 1.2).frame(width: 11, height: 11)
                        .opacity(st.rawValue == styleRaw ? 1 : 0))
                    .frame(width: 12, height: 12)
            }
        }
        .animation(.snappy, value: centered)
    }

    /// 预览各家 AI 变装：点一下，中间那只演 3 秒（不看买没买）
    private var previewBar: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("预览 AI 变装").font(.caption).foregroundStyle(.secondary)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(CosplayTool.known, id: \.self) { t in
                        let on = previewTool == t
                        let c = CosplayTool.color(t) ?? .accentColor
                        Button {
                            Haptics.shared.button()
                            preview(t)
                        } label: {
                            Text(verbatim: Self.toolNames[t] ?? t)
                                .font(.caption.weight(on ? .semibold : .regular))
                                .padding(.horizontal, 10).padding(.vertical, 6)
                                .background(Capsule().fill(c.opacity(on ? 0.3 : 0.12)))
                                .overlay(Capsule().stroke(c.opacity(on ? 1 : 0.4), lineWidth: 1))
                        }
                        .buttonStyle(.plain)
                    }
                    if store.cosplay {
                        Label("已开启", systemImage: "checkmark.seal.fill").font(.caption).foregroundStyle(.secondary)
                    } else if Entitlements.storeEnabled {
                        Button("解锁 AI 变装") { onUnlockCosplay() }
                            .font(.caption.weight(.semibold)).buttonStyle(.borderless)
                    }
                }
                .padding(.vertical, 2)
            }
        }
    }

    private func preview(_ tool: String) {
        previewTask?.cancel()
        previewTool = tool
        previewTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 3_000_000_000)
            if !Task.isCancelled { previewTool = nil }
        }
    }
}

/// 一张造型卡片：一只真的会动的小宠物。只有 animating 的那张在动（7 只一起按 30 帧画，滚动会卡）
struct StylePreview: View {
    let style: PetStyle
    let theme: Theme
    let selected: Bool
    var animating = true
    /// 要成就解锁、还没解锁：盖一层锁
    var locked = false
    /// 老用户升级前就在用、现在要成就解锁的：照常能用，标一下"已在用"
    var kept = false
    var cosplay: CosplayPair = .none
    /// 变了就重画一遍勾，并让宠物开心一下
    var pickToken = 0
    @State private var brain = PetBrain()
    @State private var ring: CGFloat = 1
    @State private var tick: CGFloat = 1

    var body: some View {
        VStack(spacing: 6) {
            ZStack {
                LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
                TimelineView(.animation(minimumInterval: 1 / 30, paused: !animating)) { tl in
                    Canvas { ctx, size in
                        let f = brain.step(to: tl.date.timeIntervalSinceReferenceDate)
                        PetRenderer.draw(&ctx, size: size, f: f, theme: theme, style: style, cosplay: cosplay)
                    }
                }
            }
            .frame(height: 104)
            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay {
                if locked {
                    RoundedRectangle(cornerRadius: 16, style: .continuous).fill(.black.opacity(0.5))
                    Image(systemName: "lock.fill").foregroundStyle(.white)
                }
            }
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous)
                .stroke(selected ? Color.accentColor : Color.secondary.opacity(0.25), lineWidth: selected ? 2.5 : 1))
            .overlay(alignment: .topTrailing) { if selected { check.padding(7) } }
            Text(kept ? String(localized: "\(style.name) · 已在用", bundle: AppLang.bundle) : style.name)
                .font(.caption.weight(selected ? .bold : .regular))
                .foregroundStyle(selected ? Color.accentColor : locked ? .secondary : .primary)
                .lineLimit(1).minimumScaleFactor(0.7)
        }
        .onAppear { brain.ambient = false }
        .onChange(of: pickToken) { _, new in
            guard Self.celebrates(pickToken: new) else { return } // 旧卡片的 token 变回 0，不演
            // 勾选：圆圈画出来，对勾弹一下，宠物连点两下 = 开心
            ring = 0
            tick = 0
            withAnimation(.easeOut(duration: 0.25)) { ring = 1 }
            withAnimation(.spring(response: 0.3, dampingFraction: 0.5).delay(0.18)) { tick = 1 }
            Haptics.shared.detent()
            brain.touchDown(at: .zero)
            brain.touchUp(isDrag: false, wasLongPress: false)
            brain.touchDown(at: .zero)
            brain.touchUp(isDrag: false, wasLongPress: false)
        }
    }

    /// 只有刚被选中的那张演勾选和开心
    static func celebrates(pickToken: Int) -> Bool { pickToken != 0 }

    private var check: some View {
        ZStack {
            Circle().fill(Color.accentColor).opacity(Double(ring))
            Circle().trim(from: 0, to: ring).stroke(Color.white, lineWidth: 1.5).rotationEffect(.degrees(-90))
            Image(systemName: "checkmark").font(.system(size: 10, weight: .heavy)).foregroundStyle(.white).scaleEffect(tick)
        }
        .frame(width: 20, height: 20)
    }
}
