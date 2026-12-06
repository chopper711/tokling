import Foundation

/// 买了什么。功能全部免费，唯一的买断商品是“AI 变装”（电脑上哪个 AI 在干活，宠物就变成它的样子）。
/// 成就奖励（眼睛、主题、饰品）只能靠成就解锁，花钱买不到。
/// 由 Store 按系统给的购买记录算出来写进 App Group，默认没买。设计见 docs/superpowers/specs/2026-12-03-ai-cosplay-design.md
enum Entitlements {
    static let cosplayKey = "cosplay"

    /// 付费入口开关。1.0、1.1 没卖东西；1.2 起卖 AI 变装（发版前要在 App Store Connect 建好内购、签付费协议）
    static let storeEnabled = true

    /// AI 变装：手机、手表（经同步）、灵动岛都按它决定变不变
    static var cosplay: Bool { SharedStore.defaults.bool(forKey: cosplayKey) }
}
