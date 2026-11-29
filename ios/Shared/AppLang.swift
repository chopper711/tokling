import Foundation
import Combine

/// 界面语言：英文、简体、繁体三份翻译。用户可以在设置里手动选，选完马上生效，不用重开 App。
///
/// 做法：iOS 只在启动时按 AppleLanguages 挑一次语言，之后不会再变。所以：
/// - 代码里的 String(localized:) 一律带 bundle: AppLang.bundle（当前语言的 .lproj）
/// - SwiftUI 的 Text 靠根视图上的 \.locale 跟着变
/// - Bundle.main 换成 LangBundle，其余直接问 Bundle.main 要文字的地方也转到当前语言
/// - 根视图按 AppLang.State 重建一遍，已经算好的文字也重新算
/// 小组件、手表不调 install()，照旧跟随系统。
enum AppLang {
    /// 实际在用的本地化：zh-Hans / zh-Hant / en
    static var resolved: String {
        if let r = current { return r }
        let r = resolve()
        current = r
        return r
    }

    private nonisolated(unsafe) static var current: String?
    private nonisolated(unsafe) static var lproj: Bundle?

    /// 是不是中文（简繁都算）
    static var isChinese: Bool { resolved.hasPrefix("zh") }

    /// 发给小助手的 Accept-Language：只要 zh 或 en
    static var code: String { isChinese ? "zh" : "en" }

    /// 发给小助手的每个请求都带上（盖掉系统默认的 Accept-Language）
    static var headers: [AnyHashable: Any] { ["Accept-Language": code] }

    /// 给 SwiftUI 的 \.locale：语言跟着选的走，地区仍用系统的（日期、数字格式不变）
    static var locale: Locale {
        let region = Locale.current.region?.identifier
        return Locale(identifier: region.map { "\(resolved)_\($0)" } ?? resolved)
    }

    /// 用户在设置里选的界面语言："auto" 跟随系统，"zh" 简体中文，"en" English。
    /// 存在本 App 自己的 AppleLanguages 里，和系统「设置 → Tokling → 语言」是同一个值，两边改哪边都算
    static var choice: String {
        // 启动参数 -AppleLanguages (…) 优先（测试方案、调试时指定语言用），和系统的规则一致
        let args = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)["AppleLanguages"] as? [String]
        let saved = Bundle.main.bundleIdentifier.flatMap { UserDefaults.standard.persistentDomain(forName: $0)?["AppleLanguages"] as? [String] }
        guard let first = (args ?? saved)?.first else { return "auto" }
        return first.hasPrefix("zh") ? "zh" : "en"
    }

    /// 改界面语言：存下来（下次启动系统也认），并马上切过去
    static func choose(_ value: String) {
        switch value {
        case "zh": UserDefaults.standard.set(["zh-Hans"], forKey: "AppleLanguages")
        case "en": UserDefaults.standard.set(["en"], forKey: "AppleLanguages")
        default: UserDefaults.standard.removeObject(forKey: "AppleLanguages")
        }
        apply()
        State.shared.lang = resolved
    }

    /// 主 App 启动时调一次：之后查文字都走当前语言
    static func install() {
        if !(Bundle.main is LangBundle) { object_setClass(Bundle.main, LangBundle.self) }
        apply()
    }

    /// 根视图盯着它：语言一变就整棵重建
    final class State: ObservableObject {
        static let shared = State()
        @Published var lang = AppLang.resolved
        /// 在设置页里换的语言：界面重建后要把设置页再打开
        var reopenSettings = false

        func takeReopenSettings() -> Bool {
            defer { reopenSettings = false }
            return reopenSettings
        }
    }

    private static func apply() {
        current = resolve()
        lproj = Bundle.main.path(forResource: current, ofType: "lproj").flatMap(Bundle.init(path:))
    }

    /// 按选的语言（跟随系统时按系统语言列表）在包里有的翻译中挑一个
    private static func resolve() -> String {
        let prefs: [String]
        switch choice {
        case "zh": prefs = ["zh-Hans"]
        case "en": prefs = ["en"]
        default:
            // 自己的 AppleLanguages 删掉后，这里读到的是系统的语言列表
            prefs = UserDefaults.standard.stringArray(forKey: "AppleLanguages") ?? Locale.preferredLanguages
        }
        let have = Bundle.main.localizations.filter { $0 != "Base" }
        return Bundle.preferredLocalizations(from: have, forPreferences: prefs).first ?? "en"
    }

    fileprivate static var overrideBundle: Bundle? { lproj }

    /// 查文字用的包：所有 String(localized:) 都带 bundle: AppLang.bundle。
    /// String(localized:) 不认 Bundle.main 上的替换，只有显式给它当前语言的 .lproj 才会马上换语言。
    /// 小组件、手表没 install，用 Bundle.main，照旧跟随系统
    static var bundle: Bundle { lproj ?? .main }

    /// 带当前语言 Accept-Language 的 URLSession：语言变了下次取就换一个新的（正在跑的请求不受影响）
    final class Session: @unchecked Sendable {
        private let configure: (URLSessionConfiguration) -> Void
        private let lock = NSLock()
        private var cached: (code: String, session: URLSession)?

        init(_ configure: @escaping (URLSessionConfiguration) -> Void) { self.configure = configure }

        var current: URLSession {
            lock.lock(); defer { lock.unlock() }
            let code = AppLang.code
            if let c = cached, c.code == code { return c.session }
            let c = URLSessionConfiguration.ephemeral
            configure(c)
            c.httpAdditionalHeaders = AppLang.headers // 小助手按这个语言出报错、提醒等文字
            let s = URLSession(configuration: c)
            cached = (code, s)
            return s
        }
    }
}

/// 换掉 Bundle.main 的类，查文字时转到当前语言的 .lproj
private final class LangBundle: Bundle, @unchecked Sendable {
    override func localizedString(forKey key: String, value: String?, table tableName: String?) -> String {
        if let b = AppLang.overrideBundle { return b.localizedString(forKey: key, value: value, table: tableName) }
        return super.localizedString(forKey: key, value: value, table: tableName)
    }
}
