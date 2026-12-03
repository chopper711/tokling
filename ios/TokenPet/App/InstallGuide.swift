import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// 使用指引里新加的文字集中放这里（以后做中英双语从这里改）。
/// AI 工具的装法和小助手面板一致（helper/src/services.ts 的 TOOL_INSTALL），改了两边一起改
enum GuideText {
    // 装电脑端：电脑上打不开
    static var blockedTitle: String { String(localized: "电脑上打不开？", bundle: AppLang.bundle) }
    static var macBlocked: String { String(localized: "Mac 提示「无法验证开发者」或「已损坏」：打开「系统设置 → 隐私与安全性」，拉到最下面点「仍要打开」。", bundle: AppLang.bundle) }
    static var winBlocked: String { String(localized: "Windows 提示「Windows 已保护你的电脑」：点「更多信息」，再点「仍要运行」。", bundle: AppLang.bundle) }

    // 遥控：批准只发到开着 App 的手机
    static var approvalNeedsApp: String { String(localized: "批准只会发到正开着 Tokling 的手机。手机锁屏或切到别的 App 时，电脑上的 AI 会照常在电脑上问你。", bundle: AppLang.bundle) }

    // 电脑上没装 AI 工具
    static var noToolTitle: String { String(localized: "电脑上还没装能对话的 AI 编程工具（Claude Code、Codex、Grok、Cursor 等），装好并登录其中一个就能对话。", bundle: AppLang.bundle) }
    static var copied: String { String(localized: "已复制，到电脑终端里粘贴运行", bundle: AppLang.bundle) }
    static var tapToCopy: String { String(localized: "点一下复制", bundle: AppLang.bundle) }
    static var recheck: String { String(localized: "装好了，再检查一次", bundle: AppLang.bundle) }
    static var refreshTip: String { String(localized: "装好后回到这里点「装好了，再检查一次」。", bundle: AppLang.bundle) }
    static var panelTip: String { String(localized: "电脑上的小助手面板「遥控」里也有这些命令，在电脑上直接复制更方便。", bundle: AppLang.bundle) }
}

/// 一家 AI 工具在电脑上怎么装：先说什么、要复制到终端的命令（Antigravity 没有，要装桌面应用）、装完怎么登录
struct ToolInstallStep: Equatable {
    let tool: String
    let before: String
    let command: String?
    let after: String
}

enum ToolInstallGuide {
    /// 装法：电脑下发的名单里有就用它（老小助手用内置三家的，和以前一样）
    static func step(_ tool: String) -> ToolInstallStep? {
        guard let i = AgentTools.info(tool) else { return nil }
        return ToolInstallStep(tool: tool, before: i.install.before, command: i.install.command, after: i.install.after)
    }

    /// 电脑报上来的工具里没装、又建议装的（没装也要列的那几家），按名单顺序。清单为空（旧版不报）就当都没装
    static func missing(_ tools: [String: ToolInfo]) -> [String] {
        AgentTools.all.filter { id in
            guard let i = AgentTools.info(id) else { return false }
            let installed = AgentTools.fromHelper ? i.installed : tools[id]?.installed == true
            return !installed && (i.listWhenMissing || (!AgentTools.fromHelper && id == "antigravity"))
        }
    }

    /// 遥控设置页「电脑上装了」里列哪几家：新版小助手按下发的名单；
    /// 老小助手：装了的都列，Claude Code、Codex 没装也列，Antigravity 只在电脑报了它时才列
    static func listed(_ tools: [String: ToolInfo]) -> [String] {
        if AgentTools.fromHelper { return AgentTools.all }
        return AgentTools.all.filter { $0 != "antigravity" || tools[$0] != nil }
    }
}

/// 一条可复制的命令：点一下复制，下面提示去电脑终端粘贴
struct CopyCommandRow: View {
    let command: String
    var text: Color = .primary
    var dim: Color = .secondary
    var fill: Color = Color.secondary.opacity(0.12)
    @State private var copiedAt: Date?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button {
                #if canImport(UIKit)
                UIPasteboard.general.string = command
                #endif
                Haptics.shared.button()
                let now = Date()
                copiedAt = now
                Task {
                    try? await Task.sleep(nanoseconds: 2_500_000_000)
                    if copiedAt == now { copiedAt = nil }
                }
            } label: {
                HStack(spacing: 8) {
                    Text(command)
                        .font(.system(size: 13, design: .monospaced))
                        .foregroundStyle(text)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Image(systemName: copiedAt == nil ? "doc.on.doc" : "checkmark")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(dim)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 8, style: .continuous).fill(fill))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(GuideText.tapToCopy)
            if copiedAt != nil {
                Label(GuideText.copied, systemImage: "checkmark.circle.fill")
                    .font(.system(size: 12))
                    .foregroundStyle(dim)
                    .transition(.opacity)
            }
        }
        .animation(.easeOut(duration: 0.2), value: copiedAt)
    }
}

/// 一家工具的装法：名字 + 一句话 + 可复制的命令 + 装完怎么登录
struct ToolInstallLine: View {
    let tool: String
    /// 已经在上面写过名字（比如工具清单那一行）就不再写
    var showName = true
    var text: Color = .primary
    var dim: Color = .secondary
    var fill: Color = Color.secondary.opacity(0.12)

    var body: some View {
        if let s = ToolInstallGuide.step(tool) {
            VStack(alignment: .leading, spacing: 6) {
                if let cmd = s.command {
                    Text(lead(s) + AttributedString("：")).foregroundStyle(dim)
                    CopyCommandRow(command: cmd, text: text, dim: dim, fill: fill)
                    Text(s.after).foregroundStyle(dim)
                } else {
                    Text(lead(s) + AttributedString(s.after)).foregroundStyle(dim)
                }
            }
            .font(.system(size: 13))
        }
    }

    private func lead(_ s: ToolInstallStep) -> AttributedString {
        var a = AttributedString()
        if showName {
            var n = AttributedString(localized: "装 \(AgentTools.name(s.tool))：", bundle: AppLang.bundle)
            n.font = .system(size: 13, weight: .semibold)
            n.foregroundColor = text
            a += n
        }
        a += AttributedString(s.before)
        return a
    }
}

/// 没装的几家逐个给装法，最后说怎么刷新、电脑面板里也有
struct ToolInstallList: View {
    let tools: [String]
    var text: Color = .primary
    var dim: Color = .secondary
    var fill: Color = Color.secondary.opacity(0.12)

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(tools, id: \.self) { t in
                ToolInstallLine(tool: t, text: text, dim: dim, fill: fill)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(GuideText.refreshTip)
                Text(GuideText.panelTip)
            }
            .font(.system(size: 12))
            .foregroundStyle(dim)
        }
    }
}

/// 装电脑端时被系统拦住：折叠起来，点开才看
struct HelperBlockedTips: View {
    @State private var open = false

    var body: some View {
        DisclosureGroup(isExpanded: $open) {
            VStack(alignment: .leading, spacing: 6) {
                Text(GuideText.macBlocked)
                Text(GuideText.winBlocked)
            }
            .font(.footnote)
            .foregroundStyle(.secondary)
            .padding(.top, 4)
        } label: {
            Text(GuideText.blockedTitle).font(.footnote)
        }
    }
}
