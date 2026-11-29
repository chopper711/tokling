import Foundation

/// App Group 里的共享数据：手机 App、手表 App、桌面/StandBy 小组件、表盘小组件都从这里读
enum SharedStore {
    static let group = "group.com.tokenpet.app.shared"
    static var defaults: UserDefaults { UserDefaults(suiteName: group) ?? .standard }

    static func save(_ data: Data, theme: String?, style: String?) {
        let d = defaults
        d.set(data, forKey: "snapshot")
        if let theme { d.set(theme, forKey: "theme") }
        if let style { d.set(style, forKey: "style") }
        d.set(Date().timeIntervalSince1970, forKey: "receivedAt")
    }

    static func save(snapshot: Snapshot, theme: String, style: String) {
        guard let data = try? JSONEncoder().encode(snapshot) else { return }
        save(data, theme: theme, style: style)
    }

    static func load() -> Snapshot? {
        guard let data = defaults.data(forKey: "snapshot") else { return nil }
        return try? JSONDecoder().decode(Snapshot.self, from: data)
    }

    static var themeId: String { defaults.string(forKey: "theme") ?? "neon" }
    static var styleRaw: String { defaults.string(forKey: "style") ?? "visor" }

    /// 成长等级，小组件和灵动岛上显示
    static var level: Int {
        get { max(1, defaults.integer(forKey: "level")) }
        set { defaults.set(newValue, forKey: "level") }
    }
}
