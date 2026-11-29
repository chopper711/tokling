import Foundation

/// 买了什么。功能全部免费，唯一的买断商品是“外观全解锁”。
/// 由 Store 按系统给的购买记录算出来写进 App Group，默认没买。
enum Entitlements {
    static let skinsKey = "skins"

    /// 付费入口开关。首发版先不卖（不用等付费协议、税务和银行信息），外观只靠成就解锁；
    /// 第二版在 App Store Connect 建好内购后改成 true 即可恢复所有入口。
    static let storeEnabled = false

    /// 外观全解锁：眼睛、主题和饰品不用做成就直接全开
    static var skins: Bool { SharedStore.defaults.bool(forKey: skinsKey) }
}
