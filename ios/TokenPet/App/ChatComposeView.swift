import SwiftUI

/// 空白的新对话页：上面是待批准和"电脑上最近的对话"（点了接着聊），下面是输入框，
/// 输入框上方一排小胶囊选工具、项目、权限模式、模型、强度，都记着上次选的。写一句话发出去就开聊，成功后由 onOpen 进对话页。
/// 逻辑在 ChatComposer / ChatModes（ChatPicker.swift）
struct ChatComposeView: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false
    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage(ChatComposer.toolKey) private var tool = "claude"
    @EnvironmentObject private var feed: ControlFeed
    @EnvironmentObject private var control: ControlClient
    @Environment(\.verticalSizeClass) private var vSize

    let onOpen: (ManagedChat) -> Void
    let onAdopt: (AdoptTarget) -> Void

    @State private var projectId = ""
    /// 按工具记着的出错文字；项目清单本身在 feed 里按工具缓存
    @State private var loadErrors: [String: String] = [:]
    @State private var loading = false
    @State private var choice: ModelChoice = .pc
    @State private var mode: ChatMode = .ask
    @State private var text = ""
    @State private var starting = false
    @State private var startError: String?
    /// 发送失败后重试沿用的 clientMsgId；改了话、工具、项目就作废
    @State private var pendingMsgId: String?
    /// 点了发送又返回上一页的，请求回来后不再把人拉进对话页
    @State private var visible = false
    @FocusState private var focused: Bool

    private var p: ChatPalette { ChatPalette(theme: Theme.byId(themeId)) }
    private var tools: [String] { ChatComposer.tools(control.tools) }
    private var noTool: Bool { tools.isEmpty }
    private var projects: [ControlProject]? { feed.cachedProjects(tool: tool) }
    private var models: ControlModelList? { feed.modelLists[tool] }
    private var picker: Bool { control.has(ChatCaps.picker) }
    private var canBypass: Bool { control.has(ChatCaps.bypassMode) }
    private var effectiveMode: ChatMode { ChatModes.resolve(mode.rawValue, canBypass: canBypass) }
    private var selectedProject: ControlProject? { projects?.first { $0.id == projectId } }
    private var canSend: Bool {
        ChatComposer.canSend(text: text, starting: starting, remoteOff: feed.remoteOff, toolOK: tools.contains(tool),
                             projects: projects, projectId: projectId)
    }

    var body: some View {
        let p = p
        VStack(spacing: 0) {
            ScrollView {
                top(p)
                    .padding(.horizontal, 16)
                    .padding(.top, 12)
                    .padding(.bottom, 20)
                    .frame(maxWidth: SheetLayout.maxContentWidth)
                    .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            bottomBar(p)
        }
        .background(p.background)
        .toolbarBackground(p.theme.bgTop, for: .navigationBar)
        .toolbarBackground(.visible, for: .navigationBar)
        .task {
            tool = ChatComposer.tool(last: tool, available: tools)
            apply(tool)
            await reload()
        }
        .onChange(of: tool) { _, t in
            pendingMsgId = nil
            startError = nil
            apply(t)
            Task { await loadForTool(t) }
        }
        .onChange(of: control.tools) { _, _ in
            let t = ChatComposer.tool(last: tool, available: tools)
            if t != tool { tool = t }
        }
        .onChange(of: projectId) { _, id in
            pendingMsgId = nil
            ChatComposer.saveProject(id, tool: tool)
        }
        .onChange(of: choice) { _, c in ChatModels.save(c, tool: tool) }
        .onChange(of: canBypass) { _, _ in mode = ChatModes.saved(tool: tool, canBypass: canBypass) }
        .onChange(of: models) { _, l in
            if let l { choice = ChatModels.resolve(choice, in: l) }
        }
        .onChange(of: text) { _, _ in pendingMsgId = nil }
        .onAppear { visible = true }
        .onDisappear { visible = false }
    }

    // MARK: 上面：空白处

    @ViewBuilder private func top(_ p: ChatPalette) -> some View {
        let pending = PendingApprovals.list(feed, control)
        VStack(alignment: .leading, spacing: 20) {
            if control.isDemo {
                Label("这是演示，连上电脑后是你电脑上的真实对话", systemImage: "sparkles")
                    .font(.system(size: 12))
                    .foregroundStyle(p.dim)
            }
            if !pending.isEmpty {
                VStack(alignment: .leading, spacing: 10) {
                    HStack(spacing: 6) {
                        Text("等你批准").font(.system(size: 13, weight: .bold)).foregroundStyle(p.warn)
                        Text("\(pending.count)")
                            .font(.system(size: 11, weight: .heavy, design: .rounded))
                            .foregroundStyle(.white)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 1)
                            .background(Capsule().fill(p.warn))
                    }
                    .padding(.leading, 2)
                    ForEach(pending) { a in
                        InlineApprovalCard(approval: a, feed: feed, p: p, showSource: true)
                    }
                }
            }
            // 有待批准、或者横屏矮：省掉中间的大提示，把卡片和"电脑上最近的对话"让上来
            if pending.isEmpty, vSize != .compact { hero(p) }
            if noTool {
                notice(GuideText.noToolTitle, button: GuideText.recheck, p: p) {
                    ToolInstallList(tools: ToolInstallGuide.missing(control.tools), text: p.text, dim: p.dim,
                                    fill: p.text.opacity(0.06))
                }
            } else if let projects, projects.isEmpty {
                notice(ChatProjects.emptyText(tool: tool, picker: picker), button: String(localized: "重新读取", bundle: AppLang.bundle), p: p)
            } else if projects == nil, let e = loadErrors[tool] {
                notice(e, button: String(localized: "重试", bundle: AppLang.bundle), p: p)
            } else if control.has(ChatCaps.adopt), let pr = selectedProject {
                PCHistorySection(feed: feed, tool: tool, project: pr, p: p, onPick: onAdopt)
                    .id("\(tool)|\(pr.id)")
            }
        }
        // 不给整块加隐式动画：卡片淡入时别的块还停在旧位置，会叠在一起
    }

    private func hero(_ p: ChatPalette) -> some View {
        let color = Color(hex: ToolColor.hex(tool))
        return VStack(spacing: 8) {
            Image(systemName: "sparkles")
                .font(.system(size: 22, weight: .semibold))
                .foregroundStyle(color)
                .frame(width: 52, height: 52)
                .background(Circle().fill(color.opacity(0.12)))
                .overlay(Circle().stroke(color.opacity(0.4), lineWidth: 1))
                .shadow(color: color.opacity(0.35), radius: 10)
            Text("想让电脑上的 AI 做什么？")
                .font(.system(size: 17, weight: .bold))
                .foregroundStyle(p.text)
            Text(ChatComposer.heroNote(tool: tool))
                .font(.system(size: 12.5))
                .foregroundStyle(p.dim)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 14)
    }

    private func notice(_ text: String, button: String, p: ChatPalette) -> some View {
        notice(text, button: button, p: p) { EmptyView() }
    }

    /// 提示卡片：一句话 + 中间可选的内容（比如装法） + 一个重试按钮
    private func notice<Extra: View>(_ text: String, button: String, p: ChatPalette,
                                     @ViewBuilder extra: () -> Extra) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(text, systemImage: "exclamationmark.triangle")
                .font(.system(size: 13))
                .foregroundStyle(p.dim)
            extra()
            Button {
                Haptics.shared.button()
                Task { await reload() }
            } label: {
                if loading { ProgressView().controlSize(.small) } else { Text(button).font(.system(size: 13, weight: .semibold)) }
            }
            .disabled(loading || feed.remoteOff)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(p.raised))
    }

    // MARK: 下面：胶囊和输入框

    private func bottomBar(_ p: ChatPalette) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !noTool {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        toolChip(p)
                        projectChip(p)
                        ModeCapsule(mode: effectiveMode, canBypass: canBypass, p: p, raised: true) { m in
                            mode = m
                            ChatModes.save(m, tool: tool)
                        }
                        if picker {
                            modelChip(p)
                            if !ChatComposer.efforts(choice, in: models).isEmpty { effortChip(p) }
                        }
                    }
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                }
                .defaultScrollMargins()
            }
            if let startError {
                Label(startError, systemImage: "exclamationmark.circle.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(p.warn)
                    .padding(.horizontal, 4)
            }
            HStack(alignment: .bottom, spacing: 8) {
                TextField("想让它做什么？", text: $text, axis: .vertical)
                    .font(.system(size: 15.5))
                    .foregroundStyle(p.text)
                    .lineLimit(1...6)
                    .focused($focused)
                    .disabled(noTool)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 11)
                    .background(RoundedRectangle(cornerRadius: 20, style: .continuous).fill(p.raised))
                    .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).stroke(focused ? p.accent.opacity(0.5) : p.line, lineWidth: 1))
                Button { start() } label: {
                    ZStack {
                        Circle().fill(canSend ? p.accent : p.dim.opacity(0.3))
                        if starting {
                            ProgressView().tint(p.onAccent)
                        } else {
                            Image(systemName: "arrow.up").font(.system(size: 17, weight: .bold)).foregroundStyle(p.onAccent)
                        }
                    }
                    .frame(width: 42, height: 42)
                    .shadow(color: canSend ? p.accent.opacity(0.45) : .clear, radius: 8)
                }
                .buttonStyle(.plain)
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || starting || noTool)
                .accessibilityLabel("开始对话")
            }
        }
        .padding(.horizontal, 12)
        .frame(maxWidth: SheetLayout.maxContentWidth)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .background(
            p.theme.bgBottom
                .overlay(alignment: .top) { Rectangle().fill(p.line).frame(height: 1) }
                .ignoresSafeArea()
        )
    }

    private func toolChip(_ p: ChatPalette) -> some View {
        Menu {
            Picker("工具", selection: $tool) {
                ForEach(tools, id: \.self) { t in Text(AgentTools.name(t)).tag(t) }
            }
        } label: {
            ComposerChip(text: AgentTools.name(tool), dot: Color(hex: ToolColor.hex(tool)), p: p)
        }
        .accessibilityLabel("工具：\(AgentTools.name(tool))")
    }

    private func projectChip(_ p: ChatPalette) -> some View {
        let name = ChatComposer.projectName(projectId, in: projects)
        let label = name.map { Privacy.project($0) ?? $0 } ?? (projects == nil && loadErrors[tool] == nil ? String(localized: "读项目…", bundle: AppLang.bundle) : String(localized: "选项目", bundle: AppLang.bundle))
        return Menu {
            if let projects, !projects.isEmpty {
                Picker("项目", selection: $projectId) {
                    ForEach(ChatEntry.sortedProjects(projects)) { pr in
                        Text(Privacy.project(pr.name) ?? pr.name).tag(pr.id)
                    }
                }
            } else if projects != nil {
                Text(ChatProjects.emptyText(tool: tool, picker: picker))
            }
            Button { Task { await reload() } } label: { Label("重新读取", systemImage: "arrow.clockwise") }
        } label: {
            ComposerChip(text: label, icon: "folder", warn: name == nil && projects != nil, p: p)
        }
        .accessibilityLabel("项目：\(label)")
    }

    private func modelChip(_ p: ChatPalette) -> some View {
        let label = ChatComposer.modelLabel(choice, in: models)
        return Menu {
            Picker("模型", selection: Binding(
                get: { choice.model ?? "" },
                set: { id in choice = ChatComposer.setModel(models?.models.first { $0.id == id }) }
            )) {
                Text("跟电脑上一样").tag("")
                ForEach(models?.models ?? []) { m in Text(m.name).tag(m.id) }
            }
            if models == nil {
                Text("正在问电脑上有哪些模型…")
            } else if let e = models?.error, models?.models.isEmpty == true {
                Text(e)
                Button { Task { await feed.loadModels(tool: tool, force: true) } } label: {
                    Label("再试一次", systemImage: "arrow.clockwise")
                }
            } else if let note = ChatModels.pcNote(models) {
                Text(note)
            }
        } label: {
            ComposerChip(text: label, icon: "cpu", on: !choice.followsPC, p: p)
        }
        .accessibilityLabel("模型：\(label)")
    }

    private func effortChip(_ p: ChatPalette) -> some View {
        let label = ChatComposer.effortLabel(choice, in: models)
        return Menu {
            Picker("推理强度", selection: Binding(
                get: { ChatComposer.effort(choice, in: models) ?? "" },
                set: { e in choice = ChatComposer.setEffort(e, on: choice, in: models) }
            )) {
                ForEach(ChatComposer.efforts(choice, in: models), id: \.self) { e in
                    Text(ChatModels.effortName(e)).tag(e)
                }
            }
        } label: {
            ComposerChip(text: label, icon: "gauge.with.dots.needle.50percent", on: choice.effort != nil, p: p)
        }
        .accessibilityLabel("推理强度：\(label)")
    }

    // MARK: 状态和操作

    /// 换了工具：项目、模型、权限模式先按缓存里这个工具的清单校验一遍，拉到新的后再校验
    private func apply(_ t: String) {
        let r = ChatComposer.reconcile(projects: feed.cachedProjects(tool: t), lastProject: ChatComposer.lastProject(tool: t),
                                       saved: ChatModels.saved(tool: t), models: feed.modelLists[t])
        projectId = r.project
        choice = r.choice
        mode = ChatModes.saved(tool: t, canBypass: canBypass)
    }

    private func reload() async {
        guard !loading else { return }
        loading = true
        await control.refreshStatus()
        let t = ChatComposer.tool(last: tool, available: tools)
        if t != tool { tool = t }
        await loadForTool(tool)
        loading = false
    }

    /// 拉这个工具的项目和模型；拉回来时已经切到别的工具了就不动选中的项目
    private func loadForTool(_ t: String) async {
        loadErrors[t] = nil
        async let list: Void = feed.loadModels(tool: t)
        do {
            let all = ChatProjects.forTool(try await feed.loadProjects(tool: t), tool: t)
            if tool == t { projectId = ChatEntry.defaultProject(all, last: ChatComposer.lastProject(tool: t)) }
        } catch {
            if feed.cachedProjects(tool: t) == nil {
                loadErrors[t] = (error as? ControlError)?.message ?? String(localized: "没读到电脑上的项目。确认电脑开着、和手机连着同一个 Wi-Fi，再点「重试」。", bundle: AppLang.bundle)
            }
        }
        await list
    }

    private func start() {
        Haptics.shared.button()
        guard canSend else {
            if !feed.remoteOff, selectedProject == nil { startError = String(localized: "先在下面选一个项目", bundle: AppLang.bundle) }
            return
        }
        let first = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let msgId = pendingMsgId ?? UUID().uuidString
        pendingMsgId = msgId
        starting = true
        startError = nil
        focused = false
        let sendMode = effectiveMode.rawValue
        Task {
            let r = await feed.startChat(tool: tool, projectId: projectId, mode: sendMode, text: first,
                                         clientMsgId: msgId, choice: picker ? choice : .pc)
            starting = false
            switch r {
            case let .success(chat):
                text = ""
                pendingMsgId = nil
                guard visible else { return }
                Haptics.shared.taskStarted()
                onOpen(chat)
            case let .failure(e):
                startError = e.message
                Haptics.shared.warning()
            }
        }
    }
}

/// 底栏上的一个小胶囊：左边色点或图标，右边字。on：选了非默认的值，用主题色描边
private struct ComposerChip: View {
    let text: String
    var icon: String?
    var dot: Color?
    var on = false
    var warn = false
    let p: ChatPalette

    var body: some View {
        let fg = warn ? p.warn : on ? p.accent : p.text
        HStack(spacing: 5) {
            if let dot {
                Circle().fill(dot).frame(width: 7, height: 7).shadow(color: dot.opacity(0.8), radius: 3)
            } else if let icon {
                Image(systemName: icon).font(.system(size: 10.5, weight: .semibold))
            }
            Text(text).lineLimit(1)
        }
        .font(.system(size: 12, weight: .semibold))
        .foregroundStyle(fg)
        .padding(.horizontal, 9)
        .frame(height: 28)
        .background(Capsule().fill(on ? p.accent.opacity(0.1) : p.raised))
        .overlay(Capsule().stroke(on ? p.accent.opacity(0.5) : warn ? p.warn.opacity(0.5) : p.line, lineWidth: 1))
        .contentShape(Capsule())
    }
}
