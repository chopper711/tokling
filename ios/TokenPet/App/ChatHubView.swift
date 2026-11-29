import SwiftUI

/// 对话中心：主屏「对话」按钮、「现场」卡片的「让 AI 干活」点进来。
/// 没开通遥控 / 只能批准时就是遥控设置引导，获准后原地变成空白的新对话页（ChatComposeView）；
/// 手机上聊过的对话在左上角「最近」里
struct ChatHubView: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false
    @EnvironmentObject private var feed: ControlFeed
    @EnvironmentObject private var control: ControlClient
    @Environment(\.dismiss) private var dismiss
    let theme: Theme

    @State private var path: [ChatRoute] = []

    private var full: Bool { control.state == .granted(.full) }

    var body: some View {
        NavigationStack(path: $path) {
            Group {
                if full {
                    ChatComposeView(onOpen: { c in path = [.chat(c)] }, onAdopt: { t in path = [.adopt(t)] })
                } else {
                    ControlSettingsView(client: control, feed: feed)
                }
            }
            .animation(.easeInOut(duration: 0.25), value: full)
            .navigationTitle(full ? "新对话" : "遥控")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(theme.bgTop, for: .navigationBar)
            .toolbarBackground(full ? .visible : .automatic, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
                if full, !feed.chats.isEmpty {
                    ToolbarItem(placement: .topBarLeading) { recentMenu }
                }
            }
            .navigationDestination(for: ChatRoute.self) { r in
                switch r {
                case .new:
                    ChatComposeView(onOpen: { c in path = [.chat(c)] }, onAdopt: { t in path = [.adopt(t)] })
                        .navigationTitle("新对话")
                case let .chat(c):
                    ChatView(chat: c, feed: feed)
                case .control:
                    ControlSettingsView(client: control, feed: feed)
                case let .adopt(t):
                    AdoptView(target: t) { c in path = [.chat(c)] }
                }
            }
        }
        .tint(theme.dataColor)
        #if DEBUG
        // 截图用：-open hubchat 进对话中心后直接进第一个对话；hubadopt / hubadopted 进"接着聊"
        // （窗口开着的 / 没开的那个电脑会话，配 -adoptAuto 1 自动发出第一句）
        .task {
            let open = UserDefaults.standard.string(forKey: "open")
            guard open == "hubchat" || open == "hubadopt" || open == "hubadopted" else { return }
            try? await Task.sleep(nanoseconds: 600_000_000)
            if open == "hubchat" {
                if let c = feed.chats.first { path = [.chat(c)] }
                return
            }
            let tool = UserDefaults.standard.string(forKey: ChatComposer.toolKey) ?? "claude"
            let list = ControlDemo.history(tool: tool, projectId: "demo-my-app")
            guard let h = open == "hubadopt" ? list.first : list.dropFirst().first else { return }
            path = [.adopt(AdoptTarget(key: h.key, tool: tool, project: "my-app", title: h.title, open: h.open))]
        }
        #endif
    }

    /// 左上角「最近」：手机上聊过的对话，在跑的、等批准的在前
    private var recentMenu: some View {
        let waiting = Set(PendingApprovals.list(feed, control).map(\.sessionKey))
        let list = ChatEntry.recent(feed.chats, waiting: waiting, limit: 10)
        return Menu {
            Section("最近的对话") {
                ForEach(list, id: \.key) { c in
                    Button {
                        Haptics.shared.tick()
                        path = [.chat(c)]
                    } label: {
                        Label {
                            Text(ChatText.title(c))
                            Text(recentNote(c, waiting: waiting.contains(c.key)))
                        } icon: {
                            Image(systemName: waiting.contains(c.key) ? "hand.raised.fill" : c.running ? "ellipsis.bubble.fill" : "text.bubble")
                        }
                    }
                }
            }
        } label: {
            Label("最近的对话", systemImage: "clock.arrow.circlepath")
        }
    }

    /// 菜单里一行的小字：在跑 / 等你批准 / 多久以前 · 项目 · 工具
    private func recentNote(_ c: ManagedChat, waiting: Bool) -> String {
        let state = waiting ? String(localized: "等你批准", bundle: AppLang.bundle) : c.running ? String(localized: "在干活", bundle: AppLang.bundle) : Fmt.ago(parseISODate(c.updatedAt))
        return state + " · " + ChatText.subtitle(c)
    }
}
