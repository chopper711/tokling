import Foundation

/// 录屏模式（参考 CodexBar 的 Hide personal info）：拍视频、截图时把项目名、电脑名换成代号。
/// 项目按第一次出现的先后叫“项目 A、项目 B……”，同一个项目每次都是同一个代号，画面前后对得上。
/// 只改显示，静音、隐藏这些设置仍然按真名记。开关存在 App Group，灵动岛、小组件、手表都跟着变。
enum Privacy {
    static let key = "recordingMode"
    private static let aliasKey = "recordingAliases"

    static var on: Bool { SharedStore.defaults.bool(forKey: key) }

    static func project(_ name: String?) -> String? {
        guard on, let name, !name.isEmpty else { return name }
        let d = SharedStore.defaults
        var map = d.dictionary(forKey: aliasKey) as? [String: String] ?? [:]
        if let a = map[name] { return alias(a) }
        let a = letters(map.count)
        map[name] = a
        d.set(map, forKey: aliasKey)
        return alias(a)
    }

    static func host(_ name: String) -> String { on ? String(localized: "我的电脑", bundle: AppLang.bundle) : name }

    /// 存的是字母代号，显示时按当前语言加前缀（旧版本存过“项目 A”整串，去掉前缀再用）
    private static func alias(_ stored: String) -> String {
        let letter = stored.hasPrefix("项目 ") ? String(stored.dropFirst(3)) : stored
        return String(localized: "项目 \(letter)", bundle: AppLang.bundle)
    }

    /// 0 → A，25 → Z，26 → AA
    private static func letters(_ n: Int) -> String {
        let s = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ")
        return n < 26 ? String(s[n]) : String(s[n / 26 - 1]) + String(s[n % 26])
    }
}
