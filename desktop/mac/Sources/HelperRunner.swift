import AppKit
import Foundation

/// 管着 App 里打包的小助手进程：没在跑就拉起来，意外退出就重启，App 退出时一起关掉
@MainActor
final class HelperRunner: ObservableObject {
    static let shared = HelperRunner()

    enum Phase: Equatable { case starting, running, failed(String) }

    @Published private(set) var phase: Phase = .starting
    let port: Int
    private var process: Process?
    private var quitting = false
    private var restarts = 0
    /// 这一轮启动前日志有多长：找原因时只看这之后写的，不被以前的报错带偏
    private var logStart: UInt64 = 0

    nonisolated private static let dataDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".tokenpet")
    nonisolated private static let configURL = dataDir.appendingPathComponent("config.json")
    static let logURL = dataDir.appendingPathComponent("helper.log")

    private init() {
        // 端口跟着小助手的配置走，默认 47615
        port = (Self.readConfig()?["port"] as? Int) ?? 47615
    }

    nonisolated private static func readConfig() -> [String: Any]? {
        guard let d = try? Data(contentsOf: configURL) else { return nil }
        return (try? JSONSerialization.jsonObject(with: d)) as? [String: Any]
    }

    /// 面板上选的电脑端语言：zh / en，没选过（跟随系统）是 auto
    nonisolated static func chosenLanguage() -> String {
        (readConfig()?["lang"] as? String) ?? "auto"
    }

    /// 把语言写进本 App 的 AppleLanguages：系统按它挑本地化；跟随系统就删掉，回到系统设置
    nonisolated static func applyChosenLanguage(_ lang: String) {
        switch lang {
        case "zh": UserDefaults.standard.set(["zh-Hans"], forKey: "AppleLanguages")
        case "en": UserDefaults.standard.set(["en"], forKey: "AppleLanguages")
        default: UserDefaults.standard.removeObject(forKey: "AppleLanguages")
        }
    }

    /// 配对过几台手机（读小助手的配置文件）。用来决定第一次启动要不要自动弹出面板、要不要提示开机自动运行
    func pairedDeviceCount() -> Int {
        (Self.readConfig()?["devices"] as? [Any])?.count ?? 0
    }

    /// 在访达里显示日志文件；还没有日志就打开数据文件夹
    func revealLog() {
        if FileManager.default.fileExists(atPath: Self.logURL.path) {
            NSWorkspace.shared.activateFileViewerSelecting([Self.logURL])
        } else {
            NSWorkspace.shared.open(Self.dataDir)
        }
    }

    /// 起不来时，看日志最后一段猜原因，换成用户看得懂的话
    private func failureMessage(_ fallback: String) -> String {
        var tail = ""
        if let h = try? FileHandle(forReadingFrom: Self.logURL) {
            let size = (try? h.seekToEnd()) ?? 0
            try? h.seek(toOffset: max(logStart, size > 8192 ? size - 8192 : 0))
            tail = String(decoding: h.readDataToEndOfFile(), as: UTF8.self)
            try? h.close()
        }
        if tail.contains("EADDRINUSE") || tail.contains("Is port") {
            return String(localized: "端口 \(port) 被别的程序占着。可能已经开着另一个 Tokling 小助手（比如以前用命令行装的），先退出那个，再点「重试」。")
        }
        return fallback + String(localized: "可以先点「重试」；还不行的话点「打开日志文件夹」，把里面的 helper.log 发给开发者。")
    }

    var panelURL: URL { URL(string: "http://127.0.0.1:\(port)/ui?embed=mac")! }

    func start() {
        // 用户点“重试”：重新计数
        if case .failed = phase { restarts = 0 }
        Task {
            if await alive() {
                // 已经有一个在跑（比如以前用命令行装过开机自启），直接用它
                phase = .running
                return
            }
            launch()
        }
    }

    private func launch() {
        guard let exe = Bundle.main.url(forResource: "tokenpet", withExtension: nil) else {
            phase = .failed(String(localized: "App 里没找到小助手程序，重新下载安装一下"))
            return
        }
        try? FileManager.default.createDirectory(at: Self.dataDir, withIntermediateDirectories: true)
        let logURL = Self.logURL
        if !FileManager.default.fileExists(atPath: logURL.path) { FileManager.default.createFile(atPath: logURL.path, contents: nil) }
        let log = try? FileHandle(forWritingTo: logURL)
        let end = log?.seekToEndOfFile() ?? 0
        if restarts == 0 { logStart = end }

        let p = Process()
        p.executableURL = exe
        p.arguments = ["serve", "--quiet"]
        var env = ProcessInfo.processInfo.environment
        env["TOKENPET_APP"] = Bundle.main.bundlePath
        p.environment = env
        if let log { p.standardOutput = log; p.standardError = log }
        p.terminationHandler = { [weak self] _ in
            Task { @MainActor in self?.exited() }
        }
        do {
            try p.run()
            process = p
            phase = .starting
            Task { await waitUntilUp() }
        } catch {
            phase = .failed(failureMessage(String(localized: "小助手没能启动（\(error.localizedDescription)）。")))
        }
    }

    private func exited() {
        process = nil
        guard !quitting else { return }
        // 意外退出：隔几秒重启，连续失败 5 次就停下来报错
        restarts += 1
        if restarts > 5 {
            phase = .failed(failureMessage(String(localized: "小助手启动后反复退出。")))
            return
        }
        phase = .starting
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.start() }
    }

    private func waitUntilUp() async {
        for _ in 0..<40 {
            if await alive() {
                phase = .running
                restarts = 0
                return
            }
            try? await Task.sleep(nanoseconds: 300_000_000)
        }
        if process != nil { phase = .failed(failureMessage(String(localized: "小助手启动太久没反应。"))) }
    }

    func alive() async -> Bool {
        var req = URLRequest(url: URL(string: "http://127.0.0.1:\(port)/v1/hello")!)
        req.timeoutInterval = 1
        let cfg = URLSessionConfiguration.ephemeral
        cfg.connectionProxyDictionary = [:] // 本机地址不走代理
        guard let (_, resp) = try? await URLSession(configuration: cfg).data(for: req) else { return false }
        return (resp as? HTTPURLResponse)?.statusCode == 200
    }

    /// App 退出：只关自己拉起来的那个进程，用 SIGTERM 让它给手机发一声“已退出”
    func stop() {
        quitting = true
        guard let p = process, p.isRunning else { return }
        p.terminate()
        let deadline = Date().addingTimeInterval(2.5)
        while p.isRunning && Date() < deadline { usleep(50_000) }
        if p.isRunning { kill(p.processIdentifier, SIGKILL) }
    }
}
