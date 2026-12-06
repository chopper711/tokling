import SwiftUI

// 对话第三版的界面零件：「模型 · 强度」胶囊和选择弹层、"前面是电脑上的对话"分隔线、
// 对话中心里"电脑上最近的对话"、接着聊电脑上会话的页面。逻辑在 ChatPicker.swift。

// MARK: - 模型胶囊

/// 「模型 · 强度」小胶囊：跟电脑上一样时是淡的，选了别的模型时用主题色描边
struct ModelCapsule: View {
    let choice: ModelChoice
    let list: ControlModelList?
    var activeModel: String? = nil
    let p: ChatPalette
    var compact = false
    let action: () -> Void

    var body: some View {
        let custom = !choice.followsPC
        let text = ChatModels.label(choice, in: list, activeModel: activeModel)
        Button {
            Haptics.shared.tick()
            action()
        } label: {
            HStack(spacing: 5) {
                Image(systemName: custom ? "cpu.fill" : "cpu")
                Text(text).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .bold))
            }
            .font(.system(size: compact ? 11 : 12, weight: .semibold))
            .foregroundStyle(custom ? p.accent : p.dim)
            .padding(.horizontal, compact ? 8 : 10)
            .frame(height: compact ? 24 : 28)
            .background(Capsule().fill(custom ? p.accent.opacity(0.1) : .clear))
            .overlay(Capsule().stroke(custom ? p.accent.opacity(0.5) : p.line, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("模型和推理强度：\(text)")
    }
}

// MARK: - 权限模式胶囊

/// 权限模式小胶囊：每步都问我 / 改文件不用问 / 全部放行。
/// 选"全部放行"前弹一次确认，确认后才生效；当前是全部放行时用警示色
struct ModeCapsule: View {
    let mode: ChatMode
    let canBypass: Bool
    let p: ChatPalette
    var compact = false
    /// 新对话页底栏和其他 ComposerChip 排在一起时用浅底和主字色，和 ModelCapsule 排在一起时透明底
    var raised = false
    let onSelect: (ChatMode) -> Void

    @State private var confirmBypass = false

    var body: some View {
        let bypass = mode.isBypass
        let custom = mode == .edits
        let fg = bypass ? p.warn : custom ? p.accent : (raised ? p.text : p.dim)
        let bg = bypass ? p.warn.opacity(0.14) : custom ? p.accent.opacity(0.1) : (raised ? p.raised : .clear)
        let stroke = bypass ? p.warn.opacity(0.6) : custom ? p.accent.opacity(0.5) : p.line
        Menu {
            ForEach(ChatModes.available(canBypass: canBypass)) { item in
                Button {
                    Haptics.shared.tick()
                    if item == .bypass, mode != .bypass {
                        confirmBypass = true
                    } else if item != mode {
                        onSelect(item)
                    }
                } label: {
                    if item == mode {
                        Label(item.label, systemImage: "checkmark")
                    } else {
                        Text(item.label)
                    }
                }
            }
        } label: {
            HStack(spacing: 5) {
                Image(systemName: mode.icon)
                    .font(.system(size: compact ? 10 : 10.5, weight: .semibold))
                Text(mode.label).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 9, weight: .bold))
            }
            .font(.system(size: compact ? 11 : 12, weight: .semibold))
            .foregroundStyle(fg)
            .padding(.horizontal, compact ? 8 : 10)
            .frame(height: compact ? 24 : 28)
            .background(Capsule().fill(bg))
            .overlay(Capsule().stroke(stroke, lineWidth: 1))
            .contentShape(Capsule())
        }
        .accessibilityLabel(String(localized: "权限模式：\(mode.label)", bundle: AppLang.bundle))
        .alert(ChatModes.bypassTitle, isPresented: $confirmBypass) {
            Button(ChatModes.bypassConfirm, role: .destructive) {
                Haptics.shared.warning()
                onSelect(.bypass)
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text(ChatModes.bypassMessage)
        }
    }
}

// MARK: - 选模型和强度的弹层

struct ModelPickerSheet: View {
    @EnvironmentObject private var feed: ControlFeed
    @Environment(\.dismiss) private var dismiss
    let tool: String
    let theme: Theme
    @Binding var choice: ModelChoice
    /// 顶上的小字：新对话里不用写，对话页里写"从下一条消息起生效"
    var note: String?

    @State private var loading = false

    private var p: ChatPalette { ChatPalette(theme: theme) }
    private var list: ControlModelList? { feed.modelLists[tool] }

    var body: some View {
        let p = p
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 10) {
                    if let note {
                        Label(note, systemImage: "info.circle")
                            .font(.system(size: 12))
                            .foregroundStyle(p.dim)
                            .padding(.horizontal, 4)
                    }
                    row(title: String(localized: "跟电脑上一样", bundle: AppLang.bundle), detail: ChatModels.pcNote(list) ?? String(localized: "不指定，用电脑上平时的设置", bundle: AppLang.bundle),
                        on: choice.followsPC, p: p) {
                        choice = .pc
                    }
                    if let list {
                        ForEach(list.models) { m in
                            modelRow(m, p: p)
                        }
                        if let e = list.error, list.models.isEmpty {
                            errorBox(e, p: p)
                        }
                    } else {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small)
                            Text("正在问电脑上有哪些模型…").font(.system(size: 13)).foregroundStyle(p.dim)
                        }
                        .padding(14)
                    }
                }
                .padding(16)
                .animation(.easeInOut(duration: 0.2), value: choice)
            }
            .background(p.background)
            .navigationTitle("模型和强度 · \(ChatText.toolName(tool))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(theme.bgTop, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("好") { dismiss() } }
            }
            .task { await feed.loadModels(tool: tool) }
        }
        .tint(theme.dataColor)
        .presentationDetents([.medium, .large])
        .presentationDragIndicator(.visible)
    }

    private func row(title: String, detail: String?, on: Bool, p: ChatPalette, tap: @escaping () -> Void) -> some View {
        Button {
            Haptics.shared.tick()
            tap()
        } label: {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(title).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.text)
                    if let detail {
                        Text(detail).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
                    }
                }
                Spacer(minLength: 8)
                Image(systemName: on ? "checkmark.circle.fill" : "circle")
                    .font(.system(size: 19))
                    .foregroundStyle(on ? p.accent : p.dim.opacity(0.5))
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(on ? p.accent.opacity(0.08) : p.raised))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(on ? p.accent.opacity(0.55) : p.line, lineWidth: 1))
    }

    private func modelRow(_ m: ControlModel, p: ChatPalette) -> some View {
        let on = choice.model == m.id
        let efforts = ChatModels.efforts(m)
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                Haptics.shared.tick()
                if !on { choice = ChatModels.pick(m) }
            } label: {
                HStack(alignment: .center, spacing: 12) {
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(m.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(p.text)
                            if m.isDefault == true {
                                Text("电脑默认")
                                    .font(.system(size: 10, weight: .bold))
                                    .foregroundStyle(p.dim)
                                    .padding(.horizontal, 5)
                                    .padding(.vertical, 1)
                                    .background(Capsule().stroke(p.line, lineWidth: 1))
                            }
                        }
                        if let d = m.description, !d.isEmpty {
                            Text(d).font(.system(size: 12)).foregroundStyle(p.dim).lineLimit(2)
                        }
                    }
                    Spacer(minLength: 8)
                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 19))
                        .foregroundStyle(on ? p.accent : p.dim.opacity(0.5))
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if on, !efforts.isEmpty {
                VStack(alignment: .leading, spacing: 7) {
                    Text("推理强度").font(.system(size: 11, weight: .semibold)).foregroundStyle(p.dim)
                    EffortBar(efforts: efforts, selected: choice.effort, p: p) { e in
                        Haptics.shared.tick()
                        choice.effort = e
                    }
                }
                .padding(.horizontal, 14)
                .padding(.bottom, 12)
                .transition(.opacity.combined(with: .move(edge: .top)))
            }
        }
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(on ? p.accent.opacity(0.08) : p.raised))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(on ? p.accent.opacity(0.55) : p.line, lineWidth: 1))
    }

    private func errorBox(_ e: String, p: ChatPalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(e, systemImage: "exclamationmark.triangle")
                .font(.system(size: 12.5))
                .foregroundStyle(p.warn)
            Text("现在只能跟电脑上一样。").font(.system(size: 12)).foregroundStyle(p.dim)
            Button {
                Haptics.shared.button()
                loading = true
                Task {
                    await feed.loadModels(tool: tool, force: true)
                    loading = false
                }
            } label: {
                if loading { ProgressView().controlSize(.small) } else { Text("再试一次").font(.system(size: 13, weight: .semibold)) }
            }
            .disabled(loading)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(p.warn.opacity(0.08)))
    }
}

/// 强度一排：低 → 高，选中的填色，前面的几格淡淡地亮起来，像一根刻度条
private struct EffortBar: View {
    let efforts: [String]
    let selected: String?
    let p: ChatPalette
    let pick: (String) -> Void

    var body: some View {
        let idx = selected.flatMap { efforts.firstIndex(of: $0) }
        HStack(spacing: 6) {
            ForEach(Array(efforts.enumerated()), id: \.element) { i, e in
                let on = i == idx
                let lit = idx.map { i <= $0 } ?? false
                Button { pick(e) } label: {
                    Text(ChatModels.effortName(e))
                        .font(.system(size: 13, weight: on ? .bold : .medium))
                        .foregroundStyle(on ? p.onAccent : lit ? p.text : p.dim)
                        .frame(maxWidth: .infinity)
                        .frame(height: 32)
                        .background(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .fill(on ? p.accent : lit ? p.accent.opacity(0.16) : p.raised)
                        )
                        .overlay(
                            RoundedRectangle(cornerRadius: 9, style: .continuous)
                                .stroke(on ? .clear : p.line, lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
            }
        }
    }
}

// MARK: - 电脑上文的分隔线

/// "前面是电脑上的对话"：两边细线，中间一个电脑 → 手机的小标签。和普通 system 小条区分开。
/// later：发消息前对账插进来的"下面是电脑上后来聊的"，标签换成电脑 ↓
struct PCDivider: View {
    var later = false
    let p: ChatPalette

    var body: some View {
        HStack(spacing: 10) {
            line(leading: true)
            HStack(spacing: 6) {
                Image(systemName: "desktopcomputer").font(.system(size: 11, weight: .semibold))
                Text(later ? AdoptFlow.laterDivider : AdoptFlow.divider).font(.system(size: 11.5, weight: .semibold))
                if later {
                    Image(systemName: "arrow.down").font(.system(size: 8, weight: .heavy)).opacity(0.7)
                } else {
                    Image(systemName: "arrow.right").font(.system(size: 8, weight: .heavy)).opacity(0.7)
                    Image(systemName: "iphone").font(.system(size: 11, weight: .semibold))
                }
            }
            .foregroundStyle(p.accent)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(Capsule().fill(p.accent.opacity(0.1)))
            .overlay(Capsule().stroke(p.accent.opacity(0.35), lineWidth: 1))
            .fixedSize()
            line(leading: false)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(later ? AdoptFlow.laterDivider : String(localized: "前面是电脑上的对话，后面是手机上接着聊的", bundle: AppLang.bundle))
    }

    private func line(leading: Bool) -> some View {
        Rectangle()
            .fill(LinearGradient(colors: [p.accent.opacity(0), p.accent.opacity(0.45)],
                                 startPoint: leading ? .leading : .trailing, endPoint: leading ? .trailing : .leading))
            .frame(height: 1)
    }
}

/// 对话行里"从电脑上接过来的"小标记
struct PCBadge: View {
    let forked: Bool
    let color: Color

    var body: some View {
        Image(systemName: forked ? "desktopcomputer.and.arrow.down" : "desktopcomputer")
            .font(.system(size: 10.5, weight: .semibold))
            .foregroundStyle(color)
            .accessibilityLabel(forked ? "复制自电脑上的对话" : "电脑上的对话")
    }
}

// MARK: - 对话中心：电脑上最近的对话

struct PCHistorySection: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false
    @EnvironmentObject private var control: ControlClient
    @ObservedObject var feed: ControlFeed
    let tool: String
    let project: ControlProject
    let p: ChatPalette
    let onPick: (AdoptTarget) -> Void

    @State private var items: [PCHistoryItem]?
    @State private var failed: String?
    @State private var showAll = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 6) {
                Image(systemName: "desktopcomputer").font(.system(size: 11, weight: .semibold))
                Text("电脑上最近的对话").font(.system(size: 13, weight: .bold))
                Text("· \(Privacy.project(project.name) ?? project.name)").font(.system(size: 12)).lineLimit(1)
                Spacer()
            }
            .foregroundStyle(p.dim)
            .padding(.leading, 2)
            content
        }
        .task(id: "\(tool)|\(project.id)") { await load() }
    }

    @ViewBuilder private var content: some View {
        if let items {
            if items.isEmpty {
                Text("这个项目里电脑上还没有 \(ChatText.toolName(tool)) 的对话。")
                    .font(.system(size: 12.5))
                    .foregroundStyle(p.dim)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(p.raised))
            } else {
                let shown = showAll ? items : Array(items.prefix(3))
                VStack(spacing: 0) {
                    ForEach(Array(shown.enumerated()), id: \.element.key) { i, h in
                        Button {
                            Haptics.shared.tick()
                            onPick(AdoptTarget(key: h.key, tool: tool, project: project.name, title: h.title, open: h.open))
                        } label: {
                            row(h)
                        }
                        .buttonStyle(.plain)
                        if i < shown.count - 1 {
                            Rectangle().fill(p.line).frame(height: 1).padding(.leading, 40)
                        }
                    }
                    if items.count > 3 {
                        Rectangle().fill(p.line).frame(height: 1)
                        Button {
                            Haptics.shared.tick()
                            withAnimation(.easeInOut(duration: 0.2)) { showAll.toggle() }
                        } label: {
                            Text(showAll ? "收起" : "再看 \(items.count - 3) 个")
                                .font(.system(size: 12.5, weight: .semibold))
                                .foregroundStyle(p.accent)
                                .frame(maxWidth: .infinity)
                                .frame(height: 38)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(p.raised))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(p.line, lineWidth: 1))
            }
        } else if let failed {
            HStack(spacing: 8) {
                Text(failed).font(.system(size: 12.5)).foregroundStyle(p.dim)
                Button("重试") { Task { await load() } }.font(.system(size: 13, weight: .semibold))
            }
        } else {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("正在读电脑上的对话…").font(.system(size: 12.5)).foregroundStyle(p.dim)
            }
            .frame(height: 32)
        }
    }

    private func row(_ h: PCHistoryItem) -> some View {
        HStack(spacing: 12) {
            Image(systemName: "text.bubble")
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Color(hex: ToolColor.hex(tool)))
                .frame(width: 16)
            VStack(alignment: .leading, spacing: 3) {
                Text(Privacy.on ? String(localized: "对话", bundle: AppLang.bundle) : (h.title.isEmpty ? String(localized: "（没有标题）", bundle: AppLang.bundle) : h.title))
                    .font(.system(size: 14.5, weight: .semibold))
                    .foregroundStyle(p.text)
                    .lineLimit(1)
                HStack(spacing: 6) {
                    Text(Fmt.ago(parseISODate(h.updatedAt)))
                    if h.open {
                        HStack(spacing: 3) {
                            Circle().fill(p.ok).frame(width: 5, height: 5)
                            Text(control.has(ChatCaps.adoptChoice) ? "电脑上可能还开着" : "窗口开着")
                        }
                    }
                }
                .font(.system(size: 11.5))
                .foregroundStyle(p.dim)
            }
            Spacer(minLength: 8)
            Text("接着聊")
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(p.accent)
            Image(systemName: "chevron.right")
                .font(.system(size: 11, weight: .bold))
                .foregroundStyle(p.dim.opacity(0.7))
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 11)
        .contentShape(Rectangle())
    }

    private func load() async {
        failed = nil
        do {
            let list = try await feed.history(tool: tool, projectId: project.id)
            withAnimation(.easeInOut(duration: 0.2)) { items = list }
        } catch {
            if items == nil { failed = (error as? ControlError)?.message ?? String(localized: "没读到电脑上的对话", bundle: AppLang.bundle) }
        }
    }
}

// MARK: - 接着聊电脑上的会话

/// Claude 接管前的"怎么接着聊？"：接在原对话上 / 另开一份 / 取消
struct AdoptChoiceSheet: View {
    let clientName: String
    let p: ChatPalette
    let onPick: (_ fork: Bool) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(AdoptFlow.chooseTitle)
                .font(.system(size: 18, weight: .bold))
                .foregroundStyle(p.text)
                .padding(.bottom, 2)
            option(icon: "arrow.triangle.2.circlepath", title: AdoptFlow.sameTitle,
                   note: AdoptFlow.sameNote(clientName: clientName)) {
                onPick(false)
            }
            option(icon: "doc.on.doc", title: AdoptFlow.forkTitle, note: AdoptFlow.forkNote) {
                onPick(true)
            }
            Button {
                Haptics.shared.tick()
                dismiss()
            } label: {
                Text("取消")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .frame(maxWidth: .infinity)
                    .frame(height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 18)
        .padding(.top, 22)
        .padding(.bottom, 8)
        .frame(maxHeight: .infinity, alignment: .top)
        .background(p.background)
        .presentationDetents([.height(400), .large])
        .presentationDragIndicator(.visible)
    }

    private func option(icon: String, title: String, note: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.shared.tick()
            action()
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: icon)
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(p.accent)
                    .frame(width: 32, height: 32)
                    .background(Circle().fill(p.accent.opacity(0.1)))
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.system(size: 15.5, weight: .semibold)).foregroundStyle(p.text)
                    Text(note)
                        .font(.system(size: 12.5))
                        .foregroundStyle(p.dim)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(p.dim.opacity(0.7))
                    .padding(.top, 9)
            }
            .padding(14)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(p.raised))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(p.line, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// 先说一句：上面是要接的那个电脑会话，下面是模型、权限模式和输入框。发出时调 adopt；成功后由 onDone 跳进对话页。
/// 新小助手（adoptChoice）：Claude 先问接原对话还是另开一份；Codex 直接接，电脑上开着时弹窗问重试还是另开一份。
/// 旧小助手：窗口还开着时弹确认，确认后另开一份。不管哪种失败，输入框里的话都留着
struct AdoptView: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false
    @AppStorage("theme") private var themeId = Theme.neon.id
    @EnvironmentObject private var feed: ControlFeed
    @EnvironmentObject private var control: ControlClient

    let target: AdoptTarget
    let onDone: (ManagedChat) -> Void

    @State private var text = ""
    @State private var sending = false
    @State private var error: String?
    @State private var confirmFork = false
    /// Claude 的"怎么接着聊？"
    @State private var showChoice = false
    /// Codex 撞上写锁：小助手给的那句话
    @State private var locked: String?
    @State private var info: AdoptInfo?
    @State private var showModels = false
    @State private var choice: ModelChoice = .pc
    @State private var mode: ChatMode = .ask
    @State private var visible = false
    /// 失败后重试沿用；改了话或者转去 fork 就换新的
    @State private var pendingMsgId: String?
    @FocusState private var focused: Bool

    private var p: ChatPalette { ChatPalette(theme: Theme.byId(themeId)) }
    private var picker: Bool { control.has(ChatCaps.picker) }
    private var canBypass: Bool { control.has(ChatCaps.bypassMode) }
    private var effectiveMode: ChatMode { ChatModes.resolve(mode.rawValue, canBypass: canBypass) }
    private var plan: AdoptFlow.Plan {
        AdoptFlow.plan(tool: target.tool, caps: control.helperClient.caps, isDemo: control.isDemo)
    }

    var body: some View {
        let p = p
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                header(p)
                VStack(alignment: .leading, spacing: 12) {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            if picker {
                                ModelCapsule(choice: choice, list: feed.modelLists[target.tool], p: p) { showModels = true }
                            }
                            ModeCapsule(mode: effectiveMode, canBypass: canBypass, p: p) { m in
                                mode = m
                                ChatModes.save(m, tool: target.tool)
                            }
                        }
                        .padding(.vertical, 1)
                    }
                    input(p)
                    if let error {
                        Label(error, systemImage: "exclamationmark.circle.fill")
                            .font(.system(size: 12))
                            .foregroundStyle(p.warn)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 14)
            .padding(.bottom, 30)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(p.background)
        .navigationTitle("在手机上接着聊")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(p.theme.bgTop, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .alert(AdoptFlow.confirmTitle, isPresented: $confirmFork) {
            Button("另开一份接着聊") { send(fork: true) }
            Button("取消", role: .cancel) {}
        } message: {
            Text(AdoptFlow.confirmText)
        }
        .alert(AdoptFlow.lockedTitle, isPresented: Binding(get: { locked != nil }, set: { if !$0 { locked = nil } })) {
            Button("重试") { send(fork: false) }
            if AgentTools.forkWhenLocked(target.tool) {  // Antigravity 等不支持另开一份
                Button("另开一份") { send(fork: true) }
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text(locked ?? "")
        }
        .sheet(isPresented: $showChoice) {
            AdoptChoiceSheet(clientName: AdoptFlow.clientName(info, tool: target.tool), p: p) { fork in
                showChoice = false
                send(fork: fork)
            }
        }
        .sheet(isPresented: $showModels) {
            ModelPickerSheet(tool: target.tool, theme: p.theme, choice: $choice)
        }
        .onChange(of: choice) { _, c in ChatModels.save(c, tool: target.tool) }
        .onChange(of: canBypass) { _, _ in mode = ChatModes.saved(tool: target.tool, canBypass: canBypass) }
        .onChange(of: text) { _, _ in pendingMsgId = nil }
        .onChange(of: feed.modelLists[target.tool]) { _, l in
            if let l { choice = ChatModels.resolve(choice, in: l) }
        }
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .task {
            choice = ChatModels.saved(tool: target.tool)
            mode = ChatModes.saved(tool: target.tool, canBypass: canBypass)
            await feed.loadModels(tool: target.tool)
            if plan != .legacy, info == nil, case let .success(i) = await feed.adoptInfo(target) { info = i }
            #if DEBUG
            // 截图用：-adoptAuto 1 自动写一句并点「接着聊」；-adoptPick same|fork 再替你在"怎么接着聊？"里选，
            // -adoptPick retry 在 Codex 撞锁的弹窗里点「重试」
            if UserDefaults.standard.bool(forKey: "adoptAuto") {
                text = String(localized: "接着把列表页也换成骨架屏", bundle: AppLang.bundle)
                try? await Task.sleep(nanoseconds: 700_000_000)
                tapSend()
                let pick = UserDefaults.standard.string(forKey: "adoptPick")
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if showChoice, pick == "same" || pick == "fork" {
                    showChoice = false
                    send(fork: pick == "fork")
                } else if locked != nil, pick == "retry" {
                    try? await Task.sleep(nanoseconds: 1_000_000_000)
                    locked = nil
                    send(fork: false)
                }
            }
            #endif
        }
    }

    private func header(_ p: ChatPalette) -> some View {
        let color = Color(hex: ToolColor.hex(target.tool))
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 6) {
                Circle().fill(color).frame(width: 7, height: 7).shadow(color: color.opacity(0.8), radius: 3)
                Text([Privacy.project(target.project) ?? target.project, ChatText.toolName(target.tool)].joined(separator: " · "))
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(p.dim)
                    .lineLimit(1)
                Spacer(minLength: 6)
                if target.open {
                    HStack(spacing: 4) {
                        Circle().fill(p.ok).frame(width: 6, height: 6)
                        Text(plan == .legacy ? "电脑上窗口开着" : "电脑上可能还开着")
                    }
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(p.dim)
                }
            }
            Text(Privacy.on ? String(localized: "电脑上的对话", bundle: AppLang.bundle) : (target.title.isEmpty ? String(localized: "电脑上的对话", bundle: AppLang.bundle) : target.title))
                .font(.system(size: 19, weight: .bold))
                .foregroundStyle(p.text)
                .lineLimit(3)
            HStack(spacing: 10) {
                flowIcon("desktopcomputer", p: p)
                Rectangle()
                    .fill(LinearGradient(colors: [p.accent.opacity(0.2), p.accent.opacity(0.7)], startPoint: .leading, endPoint: .trailing))
                    .frame(height: 1.5)
                    .overlay(Image(systemName: "chevron.right").font(.system(size: 9, weight: .heavy)).foregroundStyle(p.accent))
                flowIcon("iphone", p: p)
            }
            .padding(.vertical, 2)
            Text("发出第一句后，电脑上这段对话的上文会接过来，接着在手机上聊。电脑上的原会话不会被删。")
                .font(.system(size: 12.5))
                .foregroundStyle(p.dim)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(16)
        .background(RoundedRectangle(cornerRadius: 22, style: .continuous).fill(p.card))
        .overlay(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .stroke(LinearGradient(colors: [p.accent.opacity(0.4), p.accent.opacity(0.06)], startPoint: .top, endPoint: .bottom), lineWidth: 1)
        )
    }

    private func flowIcon(_ name: String, p: ChatPalette) -> some View {
        Image(systemName: name)
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(p.accent)
            .frame(width: 34, height: 34)
            .background(Circle().fill(p.accent.opacity(0.1)))
            .overlay(Circle().stroke(p.accent.opacity(0.35), lineWidth: 1))
    }

    private func input(_ p: ChatPalette) -> some View {
        let empty = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let ready = !empty && !sending && !feed.remoteOff
        return HStack(alignment: .bottom, spacing: 8) {
            TextField("接着说点什么…", text: $text, axis: .vertical)
                .font(.system(size: 15.5))
                .foregroundStyle(p.text)
                .lineLimit(2...6)
                .focused($focused)
                .padding(.horizontal, 14)
                .padding(.vertical, 11)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(p.raised))
                .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(focused ? p.accent.opacity(0.5) : p.line, lineWidth: 1))
            Button { tapSend() } label: {
                ZStack {
                    Circle().fill(ready ? p.accent : p.dim.opacity(0.3))
                    if sending {
                        ProgressView().tint(p.onAccent)
                    } else {
                        Image(systemName: "arrow.up").font(.system(size: 18, weight: .bold)).foregroundStyle(p.onAccent)
                    }
                }
                .frame(width: 44, height: 44)
                .shadow(color: ready ? p.accent.opacity(0.45) : .clear, radius: 8)
            }
            .buttonStyle(.plain)
            .disabled(!ready)
            .accessibilityLabel("接着聊")
        }
    }

    /// 点「接着聊」：Claude 先问怎么接，其余直接发
    private func tapSend() {
        let first = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !first.isEmpty, !sending, !feed.remoteOff else { return }
        guard plan == .choose else { return send(fork: false) }
        Haptics.shared.button()
        error = nil
        focused = false
        if info != nil { showChoice = true; return }
        // 进页面时没问到：再问一次，问不到就说清楚，话留在输入框里
        sending = true
        Task {
            let r = await feed.adoptInfo(target)
            sending = false
            switch r {
            case let .success(i):
                info = i
                showChoice = true
            case let .failure(e):
                error = e.message
                Haptics.shared.warning()
            }
        }
    }

    private func send(fork: Bool) {
        let first = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !first.isEmpty, !sending, !feed.remoteOff else { return }
        Haptics.shared.button()
        // fork 是另一个请求，换个新的 clientMsgId，免得小助手按旧的去重回 409
        let msgId = fork ? UUID().uuidString : (pendingMsgId ?? UUID().uuidString)
        pendingMsgId = msgId
        sending = true
        error = nil
        focused = false
        let c = picker ? choice : .pc
        let sendMode = effectiveMode.rawValue
        Task {
            let r = await feed.adopt(target, text: first, clientMsgId: msgId, mode: sendMode, choice: c, fork: fork)
            sending = false
            switch r {
            case let .success(chat):
                text = ""
                pendingMsgId = nil
                guard visible else { return }
                Haptics.shared.taskStarted()
                onDone(chat)
            case let .failure(e):
                switch AdoptFlow.after(e, forked: fork, plan: plan) {
                case .confirmFork:
                    Haptics.shared.warning()
                    confirmFork = true
                case let .locked(m):
                    Haptics.shared.warning()
                    locked = m
                case let .fail(m):
                    error = m
                    Haptics.shared.warning()
                }
            }
        }
    }
}
