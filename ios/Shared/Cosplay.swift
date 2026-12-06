import SwiftUI

/// AI 变装：左右眼各变成哪家 AI（工具 id，见 helper/src/control/registry.ts）。nil 表示这只眼不变装。
/// 手机算好，主屏、手表、灵动岛只管照着画。设计见 docs/superpowers/specs/2026-12-03-ai-cosplay-design.md
struct CosplayPair: Codable, Equatable, Hashable {
    var left: String?
    var right: String?

    static let none = CosplayPair(left: nil, right: nil)
    var isEmpty: Bool { left == nil && right == nil }

    /// 发给手表的格式（WatchConnectivity 只收属性列表类型）：["l": 左, "r": 右]，空字符串表示这只眼不变
    var payload: [String: String] { ["l": left ?? "", "r": right ?? ""] }

    init(left: String?, right: String?) {
        self.left = left
        self.right = right
    }

    init?(payload: Any?) {
        guard let d = payload as? [String: String] else { return nil }
        left = d["l"].flatMap { $0.isEmpty ? nil : $0 }
        right = d["r"].flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// 各家装扮共用的东西。装扮是原创造型，只借各家的颜色和气质，不用 Logo、不用真人形象
enum CosplayTool {
    /// 有专门配件和神态的工具，也是设置页预览条的顺序
    static let known = ["claude", "codex", "antigravity", "grok", "cursor"]

    private static let colors: [String: UInt32] = [
        "claude": 0xFF8A3D, "codex": 0x2EE6C9, "antigravity": 0x8B7CFF, "grok": 0xE8E8E8, "cursor": 0x4C8DFF,
    ]

    /// 眼睛颜色：5 家固定；登记表新增的工具用小助手下发的颜色；都没有返回 nil（用主题色）
    static func color(_ tool: String) -> Color? {
        if let hex = colors[tool] ?? AgentToolCache.colorHex(tool) { return Color(hex: hex) }
        return nil
    }

    /// 不认识的工具只换颜色，不加配件
    static func hasProps(_ tool: String) -> Bool { known.contains(tool) }
}
