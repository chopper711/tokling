import ServiceManagement
import SwiftUI
import WebKit

@main
struct TokenPetHelperApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    init() {
        // 在读任何文字之前按面板上选的语言设好，菜单栏应用自己的文字（启动中、报错、弹窗按钮）跟着变
        HelperRunner.applyChosenLanguage(HelperRunner.chosenLanguage())
    }

    var body: some Scene {
        MenuBarExtra {
            PanelView()
        } label: {
            Image(systemName: "eyes")
        }
        .menuBarExtraStyle(.window)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    /// 第一次启动时自动弹出的面板窗口
    private var welcome: NSWindow?

    func applicationDidFinishLaunching(_ notification: Notification) {
        Task { @MainActor in
            HelperRunner.shared.start()
            // 菜单栏应用没有程序坞图标，装好后双击打开什么都看不到：还没配对过手机时，直接把面板弹出来
            if HelperRunner.shared.pairedDeviceCount() == 0 { showWelcome() }
        }
    }

    @MainActor private func showWelcome() {
        if welcome == nil {
            let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 380, height: 640), styleMask: [.titled, .closable], backing: .buffered, defer: false)
            w.title = String(localized: "Tokling 小助手")
            w.isReleasedWhenClosed = false
            w.contentView = NSHostingView(rootView: PanelView())
            w.center()
            welcome = w
        }
        welcome?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationWillTerminate(_ notification: Notification) {
        MainActor.assumeIsolated { HelperRunner.shared.stop() }
    }
}

/// 菜单栏弹出来的窗口：整块都是小助手的本机面板（网页，和 Windows 版同一页）。
/// 开机自动运行、退出这两件只有 App 能做的事，网页通过 PanelWebView 的桥让 App 来做，样式和面板其余部分一致
struct PanelView: View {
    @ObservedObject private var runner = HelperRunner.shared

    var body: some View {
        Group {
            switch runner.phase {
            case .running:
                PanelWebView(url: runner.panelURL)
            case .starting:
                VStack(spacing: 10) {
                    ProgressView()
                    Text("正在启动小助手…").foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            case let .failed(msg):
                VStack(spacing: 10) {
                    Image(systemName: "exclamationmark.triangle").font(.title)
                    Text(msg).multilineTextAlignment(.center)
                    HStack {
                        Button("重试") { runner.start() }
                        Button("打开日志文件夹") { runner.revealLog() }
                        Button("退出") { NSApp.terminate(nil) }
                    }
                }
                .padding()
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(width: 380, height: 640)
        .background(Color(red: 10 / 255, green: 15 / 255, blue: 21 / 255))
        .preferredColorScheme(.dark)
    }
}

struct PanelWebView: NSViewRepresentable {
    let url: URL

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let cfg = WKWebViewConfiguration()
        // 网页发 {state} / {autostart: Bool} / {quit} 过来，App 做完后调 window.macState 回报
        cfg.userContentController.add(context.coordinator, name: "tokenpet")
        let web = WKWebView(frame: .zero, configuration: cfg)
        web.setValue(false, forKey: "drawsBackground")
        web.uiDelegate = context.coordinator
        context.coordinator.web = web
        web.load(URLRequest(url: url))
        return web
    }

    func updateNSView(_ web: WKWebView, context: Context) {}

    static func dismantleNSView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "tokenpet")
    }

    /// 网页里的 confirm / alert 换成系统弹窗，否则点了没反应；另外接网页发来的开机自动运行、退出
    final class Coordinator: NSObject, WKUIDelegate, WKScriptMessageHandler {
        weak var web: WKWebView?

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            let body = message.body as? [String: Any] ?? [:]
            var failure: String?
            if let lang = body["lang"] as? String {
                // 面板上改了语言：App 自己的文字下次启动生效，面板网页已经自己刷新了
                HelperRunner.applyChosenLanguage(lang)
                return
            }
            if body["quit"] != nil {
                NSApp.terminate(nil)
                return
            }
            if let on = body["autostart"] as? Bool {
                do {
                    if on { try SMAppService.mainApp.register() } else { try SMAppService.mainApp.unregister() }
                } catch {
                    failure = String(localized: "开机自动运行没设成功：\(error.localizedDescription)")
                }
            }
            report(error: failure)
        }

        /// 把开机自动运行的实际状态告诉网页
        private func report(error: String?) {
            let st = SMAppService.mainApp.status
            var s: [String: Any] = ["autostart": st == .enabled, "needsApproval": st == .requiresApproval]
            if let error { s["error"] = error }
            guard let d = try? JSONSerialization.data(withJSONObject: s), let j = String(data: d, encoding: .utf8) else { return }
            web?.evaluateJavaScript("window.macState && window.macState(\(j))")
        }
        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
            let a = NSAlert()
            a.messageText = message
            a.addButton(withTitle: String(localized: "确定"))
            a.addButton(withTitle: String(localized: "取消"))
            completionHandler(a.runModal() == .alertFirstButtonReturn)
        }

        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
            let a = NSAlert()
            a.messageText = message
            a.runModal()
            completionHandler()
        }
    }
}
