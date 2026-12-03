import Foundation

/// 工具名单的精简缓存（名字、颜色），存在 App Group 里：灵动岛、小组件、手表这些看不到遥控状态的地方从这里查。
/// 手机收到遥控状态时由 AgentTools.update 写入；查不到时用兜底（名字首字母大写、灰色）
enum AgentToolCache {
    struct Entry: Codable, Equatable {
        let id: String
        let name: String
        var shortName: String?
        let color: String
    }

    static let key = "agentToolBrief"
    static let fallbackColor: UInt32 = 0xB0B8C8

    static func save(_ entries: [Entry]?) {
        let d = SharedStore.defaults
        if let entries, let data = try? JSONEncoder().encode(entries) { d.set(data, forKey: key) } else { d.removeObject(forKey: key) }
    }

    static func load() -> [Entry] {
        guard let data = SharedStore.defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }

    static func entry(_ id: String) -> Entry? { load().first { $0.id == id } }
    static func name(_ id: String) -> String? { entry(id)?.name }
    static func shortName(_ id: String) -> String? { entry(id).map { $0.shortName ?? $0.name } }
    static func colorHex(_ id: String) -> UInt32? { entry(id).flatMap { parseHex($0.color) } }

    static func fallbackName(_ id: String) -> String { id.isEmpty ? "AI" : id.prefix(1).uppercased() + id.dropFirst() }

    /// "#RRGGBB" → 0xRRGGBB
    static func parseHex(_ s: String) -> UInt32? {
        let h = s.hasPrefix("#") ? String(s.dropFirst()) : s
        guard h.count == 6 else { return nil }
        return UInt32(h, radix: 16)
    }
}
