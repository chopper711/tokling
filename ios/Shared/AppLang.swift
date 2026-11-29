import Foundation

/// 界面语言：只有中文和英文两种。系统语言是中文（简体、繁体都算）时用中文，其他一律英文
enum AppLang {
    /// App 实际用的语言（按包里有的本地化和系统偏好算出来的）是不是中文
    static var isChinese: Bool {
        let lang = Bundle.main.preferredLocalizations.first ?? Locale.preferredLanguages.first ?? "en"
        return lang.hasPrefix("zh")
    }

    /// 发给小助手的 Accept-Language：只要 zh 或 en
    static var code: String { isChinese ? "zh" : "en" }

    /// 发给小助手的每个请求都带上（放在 URLSessionConfiguration.httpAdditionalHeaders 里，盖掉系统默认的 Accept-Language）
    static var headers: [AnyHashable: Any] { ["Accept-Language": code] }
}
