import SwiftUI

/// 界面上该显示哪些待批准：遥控获准（granted）时显示；电脑上关掉了遥控（off）时留着只读，按钮禁用；其余状态一律当作没有
enum PendingApprovals {
    @MainActor static func list(_ feed: ControlFeed, _ control: ControlClient) -> [Approval] {
        switch control.state {
        case .granted, .off: return feed.approvals
        default: return []
        }
    }
}

/// 一张待批准卡片：电脑上的 AI 要运行命令、改文件，等手机上点同意或拒绝。
/// 点了按钮转圈；成功后这条从 feed.approvals 里拿掉，卡片随之消失；失败在卡片下方显示原因。
/// 选项题（choices 有值）只能在电脑上答。
struct ApprovalCard: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    let approval: Approval
    @ObservedObject private var feed: ControlFeed

    /// 正在提交的决定（allow / deny / allowSession）；nil = 没在提交
    @State private var busy: String?
    @State private var error: String?
    @State private var expanded = false
    /// 命令框显示出来的高度和不限行数时的高度，后者大说明超过 6 行被截了
    @State private var shownHeight: CGFloat = 0
    @State private var fullHeight: CGFloat = 0

    init(approval: Approval, feed: ControlFeed) {
        self.approval = approval
        self.feed = feed
    }

    var body: some View {
        let a = approval
        // 过期时间是电脑的钟，加上时间差换成手机的钟
        let expires = a.expiresAt.flatMap(parseISODate).map { $0.addingTimeInterval(feed.clockSkew) }
        TimelineView(.periodic(from: .now, by: 1)) { tl in
            let left = expires.map { $0.timeIntervalSince(tl.date) }
            let expired = (left ?? 1) <= 0
            VStack(alignment: .leading, spacing: 8) {
                header(a)
                detail(a)
                if let left {
                    Text(expired ? "已过期" : "\(SessionText.clock(left)) 后过期")
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(expired || left < 30 ? Color.orange : .secondary)
                }
                if a.choices?.isEmpty == false {
                    Label("这个要在电脑上选", systemImage: "desktopcomputer")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                } else {
                    buttons(a, expired: expired)
                    if feed.remoteOff {
                        Text("电脑上关掉了遥控，现在点不了。到「设置 → 遥控」点「开始设置」，电脑上点「允许」后就能批准；也可以直接在电脑上处理。")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                if let error {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
            }
            .padding(.vertical, 4)
        }
    }

    // MARK: 各部分

    private func header(_ a: Approval) -> some View {
        // 工具按 ApprovalSource 认：终端里直接开的 Codex、Antigravity 会话也显示对的名字和颜色
        let tool = ApprovalSource.tool(a)
        return HStack(spacing: 7) {
            Circle().fill(Color(hex: ToolColor.hex(tool))).frame(width: 9, height: 9)
            Text(ApprovalSource.label(project: Privacy.project(a.project), tool: tool))
                .font(.subheadline.weight(.semibold)).lineLimit(1)
            if ApprovalSource.fromTerminal(a) {
                Image(systemName: "terminal").font(.caption).foregroundStyle(.secondary)
                    .accessibilityLabel("电脑上直接开的会话")
            }
            Text(a.title).font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
        }
    }

    @ViewBuilder private func detail(_ a: Approval) -> some View {
        if Privacy.on {
            Text("（录屏模式下不显示）").font(.caption).foregroundStyle(.secondary)
        } else if !a.detail.isEmpty {
            let text = Text(a.detail).font(.system(.caption, design: .monospaced))
            VStack(alignment: .leading, spacing: 4) {
                text
                    .lineLimit(expanded ? nil : 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { shownHeight = $0 }
                    // 同样宽度下不限行数有多高：比显示出来的高，就是被截了
                    .background(alignment: .topLeading) {
                        text
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .hidden()
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { fullHeight = $0 }
                    }
                if expanded || fullHeight > shownHeight + 1 {
                    Text(expanded ? "收起" : "点开看全部")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .padding(8)
            .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.12)))
            .contentShape(Rectangle())
            .onTapGesture {
                // 没被截的短命令点了不动
                guard expanded || fullHeight > shownHeight + 1 else { return }
                withAnimation(.easeInOut(duration: 0.2)) { expanded.toggle() }
            }
        }
    }

    private func buttons(_ a: Approval, expired: Bool) -> some View {
        HStack(spacing: 10) {
            Button { tap("deny") } label: { label("拒绝", for: "deny") }
                .buttonStyle(.bordered)
                .tint(.red)
            Button { tap("allow") } label: { label("同意", for: "allow") }
                .buttonStyle(.borderedProminent)
            if a.canAllowForSession {
                Menu {
                    Button { tap("allowSession") } label: { Label("这次会话都同意", systemImage: "checkmark.seal") }
                } label: {
                    if busy == "allowSession" {
                        ProgressView().controlSize(.small).frame(width: 28)
                    } else {
                        Image(systemName: "ellipsis.circle").font(.title3).frame(width: 28)
                    }
                }
                .menuStyle(.button)
                .buttonStyle(.borderless)
            }
            Spacer(minLength: 0)
        }
        .disabled(expired || busy != nil || feed.remoteOff)
    }

    @ViewBuilder private func label(_ text: LocalizedStringKey, for decision: String) -> some View {
        if busy == decision {
            ProgressView().controlSize(.small).frame(minWidth: 44)
        } else {
            Text(text).frame(minWidth: 44)
        }
    }

    // MARK: 操作

    private func tap(_ decision: String) {
        Haptics.shared.button()
        guard busy == nil, !feed.remoteOff else { return }
        busy = decision
        error = nil
        Task {
            let e = await feed.decide(approval, decision)
            busy = nil
            error = e
        }
    }
}

#if DEBUG
#Preview("待批准卡片") {
    let feed = ControlFeed(client: ControlClient(helper: HelperClient()))
    let soon = ISO8601DateFormatter().string(from: Date().addingTimeInterval(95))
    let now = ISO8601DateFormatter().string(from: Date())
    return List {
        Section("普通") {
            ApprovalCard(approval: Approval(
                id: "a1", sessionKey: "claude:1", source: "hook", tool: "claude", kind: "shell",
                title: String(localized: "要运行命令", bundle: AppLang.bundle), detail: "rm -rf build && xcodebuild -project Tokling.xcodeproj -scheme Tokling build",
                choices: nil, canAllowForSession: false, project: "tokling", createdAt: now, expiresAt: soon, quiet: nil), feed: feed)
        }
        Section("可整会话同意") {
            ApprovalCard(approval: Approval(
                id: "a2", sessionKey: "codex:2", source: "managed", tool: "codex", kind: "edit",
                title: String(localized: "要改文件", bundle: AppLang.bundle), detail: (1...12).map { String(localized: "+ 第 \($0) 行改动", bundle: AppLang.bundle) }.joined(separator: "\n"),
                choices: nil, canAllowForSession: true, project: "helper", createdAt: now, expiresAt: nil, quiet: nil), feed: feed)
        }
        Section("选项题") {
            ApprovalCard(approval: Approval(
                id: "a3", sessionKey: "claude:3", source: "hook", tool: "claude", kind: "other",
                title: String(localized: "有个问题要你选", bundle: AppLang.bundle), detail: String(localized: "用哪种数据库？", bundle: AppLang.bundle),
                choices: [.init(question: String(localized: "用哪种数据库？", bundle: AppLang.bundle), options: ["SQLite", "Postgres"])],
                canAllowForSession: false, project: "tokling", createdAt: now, expiresAt: soon, quiet: nil), feed: feed)
        }
    }
}
#endif
