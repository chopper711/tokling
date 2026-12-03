import SwiftUI
import UIKit

// 对话页和对话中心的零件：配色、回复正文（Markdown）、代码块、终端输出、diff、工具步骤、
// 插在对话流里的批准卡片、状态胶囊。只管显示，数据和规则在 ChatLogic / ControlFeed。

// MARK: - 配色

/// 从主题里取颜色，不另起一套；终端、代码块、diff 一直是深色底
struct ChatPalette {
    let theme: Theme

    var text: Color { theme.text }
    var dim: Color { theme.dim }
    var accent: Color { theme.dataColor }
    var warn: Color { theme.warn }
    var gold: Color { theme.gold }
    var ok: Color { theme.isLight ? Color(hex: 0x16A34A) : Color(hex: 0x3DFF8A) }
    var card: Color { theme.card }
    /// 卡片描边、分隔线
    var line: Color { theme.dataColor.opacity(theme.isLight ? 0.2 : 0.16) }
    /// 比背景亮一点的底（步骤卡、输入框）
    var raised: Color { theme.isLight ? Color.white.opacity(0.8) : Color.white.opacity(0.045) }
    /// 亮色强调按钮上的字
    var onAccent: Color { theme.isLight ? .white : theme.bgTop }

    static let termBg = Color(hex: 0x04070D)
    static let termText = Color(hex: 0xCAD5E6)
    static let termDim = Color(hex: 0x66738F)
    static let addBg = Color(hex: 0x2BD576, alpha: 0.14)
    static let addText = Color(hex: 0x8DF5B4)
    static let delBg = Color(hex: 0xFF5A5A, alpha: 0.14)
    static let delText = Color(hex: 0xFFA3A3)

    /// 整页背景：和主屏一样的深色渐变，顶上一点主题色的光
    var background: some View {
        ZStack {
            LinearGradient(colors: [theme.bgTop, theme.bgBottom], startPoint: .top, endPoint: .bottom)
            RadialGradient(colors: [theme.eye.opacity(theme.isLight ? 0.05 : 0.09), .clear],
                           center: UnitPoint(x: 0.5, y: 0), startRadius: 0, endRadius: 420)
        }
        .ignoresSafeArea()
    }
}

// MARK: - 小零件

/// 复制按钮：点了变成对勾一秒
struct CopyButton: View {
    let text: String
    var color: Color = ChatPalette.termDim
    @State private var done = false

    var body: some View {
        Button {
            UIPasteboard.general.string = text
            Haptics.shared.tick()
            done = true
            Task {
                try? await Task.sleep(nanoseconds: 1_200_000_000)
                done = false
            }
        } label: {
            Label(done ? "已复制" : "复制", systemImage: done ? "checkmark" : "doc.on.doc")
                .font(.system(size: 11, weight: .semibold))
                .labelStyle(.titleAndIcon)
                .foregroundStyle(color)
                .padding(.horizontal, 8)
                .padding(.vertical, 4)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("复制")
    }
}

/// 在呼吸的小圆点：有东西在跑。
/// 不用 SwiftUI 动画：repeatForever 会让整个界面跟着屏幕刷新率（最高 120Hz）逐帧重算，
/// 就算降到每秒十几帧，也会连带重画旁边的面板。这里交给 Core Animation，在系统渲染进程里跑，应用自己几乎不花 CPU
struct PulseDot: View {
    let color: Color
    var size: CGFloat = 7
    var period = 1.6
    /// 最暗时的透明度
    var dim = 0.35
    /// 阴影半径：最暗时 → 最亮时
    var glow: ClosedRange<CGFloat> = 1...4

    var body: some View {
        BreathingDot(color: UIColor(color), period: period, dim: Float(dim), glow: glow)
            .frame(width: size, height: size)
    }
}

private struct BreathingDot: UIViewRepresentable {
    let color: UIColor
    let period: Double
    let dim: Float
    let glow: ClosedRange<CGFloat>

    func makeUIView(context: Context) -> DotView { DotView() }

    func updateUIView(_ v: DotView, context: Context) {
        v.configure(color: color, period: period, dim: dim, glow: glow)
    }

    final class DotView: UIView {
        private var period = 1.6
        private var dim: Float = 0.35
        private var glow: ClosedRange<CGFloat> = 1...4

        override init(frame: CGRect) {
            super.init(frame: frame)
            isUserInteractionEnabled = false
            layer.shadowOffset = .zero
            layer.shadowOpacity = 0.8
        }
        required init?(coder: NSCoder) { fatalError() }

        func configure(color: UIColor, period: Double, dim: Float, glow: ClosedRange<CGFloat>) {
            backgroundColor = color
            layer.shadowColor = color.cgColor
            let changed = period != self.period || dim != self.dim || glow != self.glow
            self.period = period; self.dim = dim; self.glow = glow
            if changed || layer.animation(forKey: "breath") == nil { restart() }
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            layer.cornerRadius = min(bounds.width, bounds.height) / 2
        }

        // 离开窗口（切后台、页面收起）时系统会摘掉动画，回来时重新挂上
        override func didMoveToWindow() {
            super.didMoveToWindow()
            if window != nil { restart() }
        }

        private func restart() {
            layer.removeAnimation(forKey: "breath")
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = dim
            fade.toValue = 1
            let shine = CABasicAnimation(keyPath: "shadowRadius")
            shine.fromValue = glow.lowerBound
            shine.toValue = glow.upperBound
            let g = CAAnimationGroup()
            g.animations = [fade, shine]
            g.duration = period / 2
            g.autoreverses = true
            g.repeatCount = .infinity
            g.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
            g.isRemovedOnCompletion = false
            layer.add(g, forKey: "breath")
        }
    }
}

/// "思考中"后面三个依次亮起的点
struct TypingDots: View {
    let color: Color

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.2)) { tl in
            let step = Int(tl.date.timeIntervalSinceReferenceDate * 5) % 4
            HStack(spacing: 4) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().fill(color).frame(width: 5, height: 5).opacity(i < step ? 1 : 0.25)
                }
            }
        }
    }
}

// MARK: - 回复正文

/// 整宽排版的 Markdown：标题、段落、列表、引用、代码块。streaming 时末尾一个闪烁的光标
struct MarkdownView: View {
    let text: String
    var streaming = false
    let p: ChatPalette

    var body: some View {
        let blocks = ChatMarkdown.blocks(text)
        if streaming {
            TimelineView(.periodic(from: .now, by: 0.5)) { tl in
                let on = Int(tl.date.timeIntervalSinceReferenceDate * 2) % 2 == 0
                content(blocks, cursor: on)
            }
        } else {
            content(blocks, cursor: nil)
        }
    }

    /// cursor：nil 不画光标，true / false 是这一刻亮还是暗
    private func content(_ blocks: [MDBlock], cursor: Bool?) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { i, b in
                block(b, cursor: i == blocks.count - 1 ? cursor : nil)
            }
            // 还没有字，或者最后一块是代码：光标单独一行
            if let cursor, blocks.isEmpty || { if case .code = blocks.last { return true } else { return false } }() {
                cursorText(cursor).font(.system(size: 15.5))
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func cursorText(_ on: Bool) -> Text {
        Text("▍").foregroundColor(p.accent.opacity(on ? 1 : 0.15))
    }

    private func withCursor(_ t: Text, _ cursor: Bool?) -> Text {
        guard let cursor else { return t }
        return t + cursorText(cursor)
    }

    @ViewBuilder private func block(_ b: MDBlock, cursor: Bool?) -> some View {
        switch b {
        case let .heading(level, t):
            withCursor(Text(Self.inline(t, p)), cursor)
                .font(.system(size: level == 1 ? 20 : level == 2 ? 18 : 16, weight: .bold))
                .foregroundStyle(p.text)
                .padding(.top, 2)
        case let .paragraph(t):
            withCursor(Text(Self.inline(t, p)), cursor)
                .font(.system(size: 15.5))
                .lineSpacing(3)
                .foregroundStyle(p.text)
        case let .list(items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(items.enumerated()), id: \.offset) { j, it in
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(it.marker)
                            .font(.system(size: it.marker == "•" ? 15.5 : 14, weight: .semibold, design: it.marker == "•" ? .default : .rounded))
                            .foregroundStyle(p.accent)
                            .monospacedDigit()
                            .frame(minWidth: 14, alignment: .trailing)
                        withCursor(Text(Self.inline(it.text, p)), j == items.count - 1 ? cursor : nil)
                            .font(.system(size: 15.5))
                            .lineSpacing(3)
                            .foregroundStyle(p.text)
                    }
                    .padding(.leading, CGFloat(it.indent) * 16)
                }
            }
        case let .code(lang, code, _):
            CodeBlock(lang: lang, code: code)
        case let .quote(t):
            HStack(alignment: .top, spacing: 10) {
                RoundedRectangle(cornerRadius: 1.5).fill(p.accent.opacity(0.6)).frame(width: 3)
                withCursor(Text(Self.inline(t, p)), cursor)
                    .font(.system(size: 15))
                    .foregroundStyle(p.dim)
            }
            .fixedSize(horizontal: false, vertical: true)
        case .rule:
            Rectangle().fill(p.line).frame(height: 1).padding(.vertical, 4)
        }
    }

    /// 行内 Markdown：粗体、斜体、行内代码（主题色等宽、淡底）、链接。解析失败就是纯文本
    static func inline(_ s: String, _ p: ChatPalette) -> AttributedString {
        var a = (try? AttributedString(markdown: s, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(s)
        var codes: [Range<AttributedString.Index>] = []
        var links: [Range<AttributedString.Index>] = []
        for run in a.runs {
            if run.inlinePresentationIntent?.contains(.code) == true { codes.append(run.range) }
            if run.link != nil { links.append(run.range) }
        }
        for r in codes {
            a[r].foregroundColor = p.accent
            a[r].backgroundColor = p.accent.opacity(0.12)
            a[r].font = .system(size: 14, design: .monospaced)
        }
        for r in links {
            a[r].foregroundColor = p.accent
            a[r].underlineStyle = .single
        }
        return a
    }
}

/// 回复里的围栏代码块：深色底、等宽、能横着滑，右上角复制
struct CodeBlock: View {
    let lang: String
    let code: String

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(lang.isEmpty ? String(localized: "代码", bundle: AppLang.bundle) : lang)
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundStyle(ChatPalette.termDim)
                Spacer()
                CopyButton(text: code)
            }
            .padding(.leading, 12)
            .padding(.trailing, 4)
            .padding(.vertical, 2)
            Rectangle().fill(Color.white.opacity(0.06)).frame(height: 1)
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code.isEmpty ? " " : code)
                    .font(.system(size: 12.5, design: .monospaced))
                    .foregroundStyle(ChatPalette.termText)
                    .fixedSize(horizontal: true, vertical: false)
                    .textSelection(.enabled)
                    .padding(12)
            }
            .defaultScrollMargins() // 弹窗在宽屏里收窄时，这条横向滚动不跟着收
        }
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(ChatPalette.termBg))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(Color.white.opacity(0.07), lineWidth: 1))
        .contextMenu { Button { UIPasteboard.general.string = code } label: { Label("复制代码", systemImage: "doc.on.doc") } }
    }
}

// MARK: - 工具内容

/// 命令输出：终端样式，平时只显示末尾 12 行，点开看全部；底下是退出码 / 在跑
struct TerminalBlock: View {
    let text: String
    let running: Bool
    var exitCode: Int?
    var truncated = false
    let p: ChatPalette
    @State private var full = false

    var body: some View {
        let shown = full ? (text: text, hidden: 0) : ChatSteps.tail(text, lines: 12)
        VStack(alignment: .leading, spacing: 8) {
            if shown.hidden > 0 || (full && text.split(separator: "\n").count > 12) {
                Button {
                    Haptics.shared.tick()
                    withAnimation(.easeInOut(duration: 0.2)) { full.toggle() }
                } label: {
                    Text(full ? "收起，只看最后 12 行" : "前面还有 \(shown.hidden) 行，点开全看")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(p.accent)
                }
                .buttonStyle(.plain)
            }
            if truncated {
                Text("输出太长，只显示了最后一部分")
                    .font(.system(size: 10.5))
                    .foregroundStyle(ChatPalette.termDim)
            }
            Text(shown.text.isEmpty ? (running ? String(localized: "等输出…", bundle: AppLang.bundle) : String(localized: "（没有输出）", bundle: AppLang.bundle)) : shown.text)
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundStyle(shown.text.isEmpty ? ChatPalette.termDim : ChatPalette.termText)
                .lineSpacing(1.5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
            HStack(spacing: 6) {
                if running {
                    ProgressView().controlSize(.mini).tint(ChatPalette.termDim)
                    Text("运行中").font(.system(size: 11)).foregroundStyle(ChatPalette.termDim)
                } else if let exitCode {
                    Circle().fill(exitCode == 0 ? p.ok : p.warn).frame(width: 6, height: 6)
                    Text("退出码 \(exitCode)")
                        .font(.system(size: 11, weight: .semibold, design: .monospaced))
                        .foregroundStyle(exitCode == 0 ? p.ok : p.warn)
                }
                Spacer()
                if !text.isEmpty { CopyButton(text: text) }
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
        .padding(.bottom, 4)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChatPalette.termBg))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.06), lineWidth: 1))
        .contextMenu { Button { UIPasteboard.general.string = text } label: { Label("复制全部输出", systemImage: "doc.on.doc") } }
    }
}

/// 改动：文件名、+N −M，红绿行着色。长的先显示 40 行
struct DiffBlock: View {
    let text: String
    var truncated = false
    let p: ChatPalette
    @State private var full = false

    private static let preview = 40

    var body: some View {
        let info = ChatDiff.parse(text)
        let lines = full ? info.lines : Array(info.lines.prefix(Self.preview))
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Image(systemName: "doc.text").font(.system(size: 11, weight: .semibold)).foregroundStyle(ChatPalette.termDim)
                Text(info.file ?? String(localized: "改动", bundle: AppLang.bundle))
                    .font(.system(size: 11.5, weight: .semibold, design: .monospaced))
                    .foregroundStyle(ChatPalette.termText)
                    .lineLimit(1)
                    .truncationMode(.head)
                Spacer(minLength: 4)
                Text("+\(info.added)").font(.system(size: 11.5, weight: .bold, design: .monospaced)).foregroundStyle(ChatPalette.addText)
                Text("−\(info.removed)").font(.system(size: 11.5, weight: .bold, design: .monospaced)).foregroundStyle(ChatPalette.delText)
                CopyButton(text: text)
            }
            .padding(.leading, 12)
            .padding(.vertical, 3)
            Rectangle().fill(Color.white.opacity(0.06)).frame(height: 1)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(lines.enumerated()), id: \.offset) { _, l in row(l) }
            }
            .padding(.vertical, 6)
            if info.lines.count > Self.preview {
                Button {
                    Haptics.shared.tick()
                    withAnimation(.easeInOut(duration: 0.2)) { full.toggle() }
                } label: {
                    Text(full ? "收起" : "还有 \(info.lines.count - Self.preview) 行，展开")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(p.accent)
                        .padding(.horizontal, 12)
                        .padding(.bottom, 8)
                }
                .buttonStyle(.plain)
            }
            if truncated {
                Text("改动太长，只显示了一部分")
                    .font(.system(size: 10.5))
                    .foregroundStyle(ChatPalette.termDim)
                    .padding(.horizontal, 12)
                    .padding(.bottom, 8)
            }
        }
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChatPalette.termBg))
        .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.06), lineWidth: 1))
        .contextMenu { Button { UIPasteboard.general.string = text } label: { Label("复制 diff", systemImage: "doc.on.doc") } }
    }

    private func row(_ l: DiffLine) -> some View {
        let sign: String
        let fg: Color
        let bg: Color
        switch l.kind {
        case .add: sign = "+"; fg = ChatPalette.addText; bg = ChatPalette.addBg
        case .del: sign = "−"; fg = ChatPalette.delText; bg = ChatPalette.delBg
        case .hunk: sign = ""; fg = p.accent.opacity(0.8); bg = .clear
        case .ctx: sign = ""; fg = ChatPalette.termText.opacity(0.75); bg = .clear
        }
        return HStack(alignment: .top, spacing: 0) {
            Text(sign).frame(width: 16, alignment: .center)
            Text(l.text.isEmpty ? " " : l.text)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(.system(size: 10.5, design: .monospaced))
        .foregroundStyle(fg)
        .padding(.vertical, 1)
        .padding(.trailing, 8)
        .background(bg)
        .padding(.top, l.kind == .hunk ? 4 : 0)
    }
}

/// 读到的内容、搜索结果：等宽文本，先显示 12 行
struct TextDetailBlock: View {
    let text: String
    var truncated = false
    let p: ChatPalette
    @State private var full = false

    var body: some View {
        let shown = full ? (text: text, hidden: 0) : ChatSteps.head(text, lines: 12)
        VStack(alignment: .leading, spacing: 6) {
            Text(shown.text)
                .font(.system(size: 10.5, design: .monospaced))
                .foregroundStyle(ChatPalette.termText)
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
            HStack {
                if shown.hidden > 0 || full {
                    Button {
                        Haptics.shared.tick()
                        withAnimation(.easeInOut(duration: 0.2)) { full.toggle() }
                    } label: {
                        Text(full ? "收起" : "还有 \(shown.hidden) 行，展开")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(p.accent)
                    }
                    .buttonStyle(.plain)
                }
                if truncated {
                    Text("只显示了一部分").font(.system(size: 10.5)).foregroundStyle(ChatPalette.termDim)
                }
                Spacer()
                CopyButton(text: text)
            }
        }
        .padding(.horizontal, 12)
        .padding(.top, 10)
        .padding(.bottom, 4)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChatPalette.termBg))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(Color.white.opacity(0.06), lineWidth: 1))
        .contextMenu { Button { UIPasteboard.general.string = text } label: { Label("复制", systemImage: "doc.on.doc") } }
    }
}

// MARK: - 工具步骤

/// 一步：图标 + 人话（读了 / 改了 / 跑了 + 对象）+ 耗时 + 状态；能展开的点一下看完整内容
struct StepRow: View {
    let item: ChatItem
    let expandable: Bool
    let expanded: Bool
    var masked = false
    let p: ChatPalette
    var onToggle: () -> Void = {}

    var body: some View {
        let bad = item.status == "error" || item.status == "denied"
        VStack(alignment: .leading, spacing: 8) {
            Button {
                guard expandable else { return }
                Haptics.shared.tick()
                onToggle()
            } label: {
                HStack(spacing: 9) {
                    Image(systemName: SessionText.kindIcon(item.kind ?? "other"))
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(bad ? p.warn : p.accent)
                        .frame(width: 24, height: 24)
                        .background(RoundedRectangle(cornerRadius: 7, style: .continuous).fill((bad ? p.warn : p.accent).opacity(0.12)))
                    HStack(spacing: 6) {
                        Text(ChatSteps.verb(item.kind, status: item.status))
                            .font(.system(size: 13.5, weight: .semibold))
                            .foregroundStyle(p.text)
                            .fixedSize()
                        Text(masked || item.text.isEmpty ? SessionText.kindName(item.kind ?? "other") : ChatSteps.target(item.text))
                            .font(.system(size: 12.5, design: .monospaced))
                            .foregroundStyle(p.dim)
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    Spacer(minLength: 4)
                    if let d = ChatSteps.duration(item.durationMs), item.status != "running" {
                        Text(d).font(.system(size: 11)).monospacedDigit().foregroundStyle(p.dim).fixedSize()
                    }
                    status(bad: bad)
                    if expandable {
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(p.dim)
                            .rotationEffect(.degrees(expanded ? 90 : 0))
                    }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if expanded, expandable {
                if masked {
                    Text(ChatText.masked).font(.caption).italic().foregroundStyle(p.dim)
                } else {
                    detail
                }
            }
        }
    }

    @ViewBuilder private func status(bad: Bool) -> some View {
        switch item.status {
        case "running":
            ProgressView().controlSize(.mini).tint(p.accent)
        case "error":
            Image(systemName: "xmark.circle.fill").font(.system(size: 13)).foregroundStyle(p.warn)
        case "denied":
            Text("已拒绝").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.warn).fixedSize()
        default:
            Image(systemName: "checkmark.circle.fill").font(.system(size: 13)).foregroundStyle(p.ok.opacity(0.85))
        }
    }

    @ViewBuilder private var detail: some View {
        let d = item.detail ?? ""
        let truncated = item.detailTruncated == true
        switch item.detailKind ?? (item.kind == "shell" ? "output" : item.kind == "edit" ? "diff" : "text") {
        case "output":
            TerminalBlock(text: d, running: item.status == "running", exitCode: item.exitCode, truncated: truncated, p: p)
        case "diff":
            DiffBlock(text: d, truncated: truncated, p: p)
        default:
            TextDetailBlock(text: d, truncated: truncated, p: p)
        }
    }
}

/// 连续的几步合成一组：两步以上有个标题行（"5 步 · 读 2 · 改 1 · 跑 2"），能收起
struct StepsGroup: View {
    let items: [ChatItem]
    let open: Bool
    /// 小助手有没有完整内容可看（chatStream）
    let stream: Bool
    var masked = false
    let p: ChatPalette
    let isExpanded: (ChatItem) -> Bool
    var onToggleGroup: () -> Void = {}
    var onToggleStep: (ChatItem) -> Void = { _ in }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if items.count > 1 {
                Button {
                    Haptics.shared.tick()
                    onToggleGroup()
                } label: {
                    HStack(spacing: 9) {
                        Image(systemName: "square.stack.3d.up")
                            .font(.system(size: 11, weight: .bold))
                            .foregroundStyle(p.dim)
                            .frame(width: 24, height: 24)
                        Text(ChatSteps.summary(items))
                            .font(.system(size: 12.5, weight: .semibold))
                            .foregroundStyle(p.dim)
                            .lineLimit(1)
                        Spacer()
                        if items.contains(where: { $0.status == "running" }) {
                            ProgressView().controlSize(.mini).tint(p.accent)
                        }
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .bold))
                            .foregroundStyle(p.dim)
                            .rotationEffect(.degrees(open ? 90 : 0))
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                if open { Rectangle().fill(p.line).frame(height: 1).padding(.horizontal, 10) }
            }
            if open || items.count == 1 {
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(items) { it in
                        StepRow(item: it, expandable: ChatSteps.expandable(it, stream: stream), expanded: isExpanded(it),
                                masked: masked, p: p) { onToggleStep(it) }
                    }
                }
                .padding(10)
            }
        }
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(p.raised))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.line, lineWidth: 1))
    }
}

// MARK: - 待批准

/// 插在对话流里（也用在对话中心）的批准卡片：要跑的命令或要改的 diff，大的「同意」「拒绝」，
/// 能整个对话都同意的再给一个「这次对话都同意」
struct InlineApprovalCard: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false
    @ObservedObject private var feed: ControlFeed
    let approval: Approval
    let p: ChatPalette
    /// 对话中心里显示是哪个项目、哪个工具
    var showSource = false

    @State private var busy: String?
    @State private var error: String?

    init(approval: Approval, feed: ControlFeed, p: ChatPalette, showSource: Bool = false) {
        self.approval = approval
        self.feed = feed
        self.p = p
        self.showSource = showSource
    }

    var body: some View {
        let a = approval
        let expires = a.expiresAt.flatMap(parseISODate).map { $0.addingTimeInterval(feed.clockSkew) }
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            let left = expires.map { $0.timeIntervalSince(tl.date) }
            let expired = (left ?? 1) <= 0
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Image(systemName: "hand.raised.fill")
                        .font(.system(size: 12, weight: .bold))
                        .foregroundStyle(p.warn)
                    Text(a.title).font(.system(size: 15, weight: .bold)).foregroundStyle(p.text)
                    if showSource {
                        let tool = ApprovalSource.tool(a)
                        Circle().fill(Color(hex: ToolColor.hex(tool))).frame(width: 6, height: 6)
                        if ApprovalSource.fromTerminal(a) {
                            Image(systemName: "terminal").font(.system(size: 10, weight: .semibold)).foregroundStyle(p.dim)
                        }
                        Text(ApprovalSource.label(project: Privacy.project(a.project), tool: tool))
                            .font(.system(size: 12, weight: .semibold))
                            .foregroundStyle(p.dim)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 4)
                    if let left {
                        Text(expired ? String(localized: "已过期", bundle: AppLang.bundle) : SessionText.clock(left))
                            .font(.system(size: 12, weight: .semibold, design: .monospaced))
                            .foregroundStyle(expired || left < 30 ? p.warn : p.dim)
                    }
                }
                detail(a)
                if a.choices?.isEmpty == false {
                    Label("这个要在电脑上选", systemImage: "desktopcomputer")
                        .font(.system(size: 13))
                        .foregroundStyle(p.dim)
                } else {
                    buttons(a, expired: expired)
                    if feed.remoteOff {
                        Text("电脑上关掉了遥控，现在点不了。可以直接在电脑上处理。")
                            .font(.system(size: 12)).foregroundStyle(p.dim)
                    }
                }
                if let error {
                    Text(error).font(.system(size: 12)).foregroundStyle(p.warn)
                }
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(p.warn.opacity(0.07)))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(p.warn.opacity(0.45), lineWidth: 1))
        }
    }

    @ViewBuilder private func detail(_ a: Approval) -> some View {
        if Privacy.on {
            Text(ChatText.masked).font(.system(size: 12)).italic().foregroundStyle(p.dim)
        } else if !a.detail.isEmpty {
            if a.kind == "edit", a.detail.contains("\n+") || a.detail.contains("\n-") || a.detail.hasPrefix("---") {
                DiffBlock(text: a.detail, p: p)
            } else {
                HStack(alignment: .top, spacing: 6) {
                    Text(a.kind == "shell" ? "$" : "›")
                        .foregroundStyle(p.accent)
                    Text(a.detail)
                        .foregroundStyle(ChatPalette.termText)
                        .lineLimit(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .textSelection(.enabled)
                }
                .font(.system(size: 13, design: .monospaced))
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(ChatPalette.termBg))
            }
        }
    }

    private func buttons(_ a: Approval, expired: Bool) -> some View {
        let off = expired || busy != nil || feed.remoteOff
        return VStack(spacing: 8) {
            HStack(spacing: 10) {
                Button { tap("deny") } label: {
                    label("拒绝", for: "deny", fg: p.warn)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(p.warn.opacity(0.7), lineWidth: 1.5))
                }
                Button { tap("allow") } label: {
                    label("同意", for: "allow", fg: p.onAccent)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(p.accent))
                }
            }
            if a.canAllowForSession {
                Button { tap("allowSession") } label: {
                    HStack(spacing: 6) {
                        if busy == "allowSession" { ProgressView().controlSize(.mini) } else { Image(systemName: "checkmark.seal") }
                        Text("这次对话都同意")
                    }
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(p.accent)
                    .frame(maxWidth: .infinity)
                    .frame(height: 34)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(p.accent.opacity(0.1)))
                }
            }
        }
        .buttonStyle(.plain)
        .disabled(off)
        .opacity(off && busy == nil ? 0.5 : 1)
    }

    private func label(_ text: LocalizedStringKey, for decision: String, fg: Color) -> some View {
        ZStack {
            if busy == decision {
                ProgressView().controlSize(.small).tint(fg)
            } else {
                Text(text).font(.system(size: 16, weight: .bold)).foregroundStyle(fg)
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: 46)
        .contentShape(Rectangle())
    }

    private func tap(_ decision: String) {
        Haptics.shared.button()
        guard busy == nil, !feed.remoteOff else { return }
        busy = decision
        error = nil
        Task {
            let e = await feed.decide(approval, decision)
            busy = nil
            error = e
            if e == nil { decision == "deny" ? Haptics.shared.tick() : Haptics.shared.happy() }
        }
    }
}

/// 处理过的批准收成一行
struct DecidedLine: View {
    let decided: DecidedApproval
    var masked = false
    let p: ChatPalette

    var body: some View {
        let deny = decided.decision == "deny"
        HStack(spacing: 7) {
            Image(systemName: deny ? "hand.raised.slash.fill" : "checkmark.shield.fill")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(deny ? p.warn : p.ok)
            Text(decided.label)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundStyle(deny ? p.warn : p.ok)
                .fixedSize()
            if !masked, !decided.approval.detail.isEmpty, decided.approval.kind != "edit" {
                Text(decided.approval.detail.split(separator: "\n").first.map(String.init) ?? "")
                    .font(.system(size: 12, design: .monospaced))
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
                    .truncationMode(.middle)
            } else {
                Text(decided.approval.title).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Capsule().fill((deny ? p.warn : p.ok).opacity(0.07)))
    }
}

// MARK: - 状态胶囊

struct StatusPill: View {
    let status: ChatStatus
    let p: ChatPalette

    var body: some View {
        let color: Color = switch status.phase {
        case .waiting: p.warn
        case .done: p.ok
        case .stopped, .idle: p.dim
        default: p.accent
        }
        HStack(spacing: 7) {
            switch status.phase {
            case .thinking, .replying, .running: PulseDot(color: color, size: 6)
            case .waiting: Image(systemName: "hand.raised.fill").font(.system(size: 10, weight: .bold)).foregroundStyle(color)
            case .done: Image(systemName: "checkmark").font(.system(size: 10, weight: .heavy)).foregroundStyle(color)
            case .stopped: Image(systemName: "stop.fill").font(.system(size: 9)).foregroundStyle(color)
            case .idle: Circle().fill(color).frame(width: 6, height: 6)
            }
            Text(status.text)
                .font(.system(size: 12.5, weight: .semibold, design: status.phase == .running ? .monospaced : .default))
                .foregroundStyle(status.phase == .done || status.phase == .idle || status.phase == .stopped ? p.dim : p.text)
                .lineLimit(1)
                .truncationMode(.middle)
            if let since = status.since {
                TimelineView(.periodic(from: .now, by: 1)) { tl in
                    Text(SessionText.clock(tl.date.timeIntervalSince(since)))
                        .font(.system(size: 12, weight: .medium, design: .monospaced))
                        .foregroundStyle(p.dim)
                }
                .fixedSize()
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(Capsule().fill(p.theme.bgBottom.opacity(0.92)))
        .overlay(Capsule().stroke(color.opacity(0.4), lineWidth: 1))
        .animation(.easeInOut(duration: 0.2), value: status.phase)
        .frame(maxWidth: 340)
    }
}
