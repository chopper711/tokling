import Foundation
import StoreKit

/// 内购：功能全部免费，只有一个买断商品“外观全解锁”。
/// 有没有买以系统给的“当前有效权益”为准，启动时和每次交易变化时重算，结果写进 App Group（见 Shared/Entitlements.swift）。
/// 设计见 docs/superpowers/specs/2026-11-26-iap-design.md
@MainActor
final class Store: ObservableObject {
    static let shared = Store()

    static let skinsID = "com.tokling.ios.skins"

    /// 商品 ID → 商品（带当地价格）。空的说明还没加载到
    @Published private(set) var products: [String: Product] = [:]
    @Published private(set) var skins = Entitlements.skins
    /// 正在买哪个商品；"restore" 表示正在恢复购买
    @Published private(set) var busy: String?
    /// 商品加载失败（断网、后台还没建商品）
    @Published private(set) var loadFailed = false
    /// 给用户看的一句话：买不了、已恢复之类
    @Published var note: String?
    /// 刚买成功的商品，付费页据此演一下；看完置空
    @Published var justBought: String?

    private var updates: Task<Void, Never>?

    /// 应用启动时调一次
    func start() {
        guard updates == nil else { return }
        // 应用外发生的交易（退款、家长批准、别的设备上买的）
        updates = Task { [weak self] in
            for await result in Transaction.updates {
                var revoked = false
                if case let .verified(t) = result {
                    await t.finish()
                    revoked = t.productID == Store.skinsID && t.revocationDate != nil
                }
                await self?.refresh(revoked: revoked)
            }
        }
        Task {
            await refresh()
            await loadProducts()
        }
    }

    func loadProducts() async {
        guard products.isEmpty else { return }
        do {
            let list = try await Product.products(for: [Self.skinsID])
            products = Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) })
            loadFailed = list.isEmpty
        } catch {
            loadFailed = true
        }
    }

    func buy(_ id: String) async {
        guard busy == nil else { return }
        guard let product = products[id] else {
            note = String(localized: "暂时买不了，稍后再试", bundle: AppLang.bundle)
            return
        }
        busy = id
        note = nil
        defer { busy = nil }
        do {
            switch try await product.purchase() {
            case let .success(result):
                guard case let .verified(t) = result else {
                    note = String(localized: "这笔购买没通过系统校验，没有扣款的话请再试一次", bundle: AppLang.bundle)
                    return
                }
                await t.finish()
                await refresh()
                justBought = id
            case .pending:
                note = String(localized: "等待批准，批准后会自动解锁", bundle: AppLang.bundle)
            case .userCancelled:
                break
            @unknown default:
                break
            }
        } catch {
            note = String(localized: "没买成：\(Self.reason(error))", bundle: AppLang.bundle)
        }
    }

    func restore() async {
        guard busy == nil else { return }
        busy = "restore"
        defer { busy = nil }
        do {
            try await AppStore.sync()
            await refresh()
            note = skins ? String(localized: "已恢复购买", bundle: AppLang.bundle) : String(localized: "这个 Apple 账户下没有找到购买记录", bundle: AppLang.bundle)
        } catch {
            note = String(localized: "恢复失败：\(Self.reason(error))", bundle: AppLang.bundle)
        }
    }

    /// 按系统的购买记录重算一遍。退款、撤销的不算。
    /// revoked：确实收到了外观包的退款记录。只有这时才把正在用的付费外观换回默认；
    /// 平时重算偶尔拿到空记录（刚换 Apple 账户、系统还没同步好），只上锁、不动用户选好的外观，记录回来就恢复原样
    func refresh(revoked: Bool = false) async {
        var owned = Set<String>()
        for await result in Transaction.currentEntitlements {
            if case let .verified(t) = result, t.revocationDate == nil { owned.insert(t.productID) }
        }
        apply(skins: owned.contains(Self.skinsID) || Self.forced("skins.override"), revoked: revoked)
    }

    /// 买、恢复出错时给用户看的原因（系统自带的说明常是英文或错误码）
    static func reason(_ error: Error) -> String {
        if let e = error as? StoreKitError {
            switch e {
            case .networkError: return String(localized: "网络不通，连上网再试", bundle: AppLang.bundle)
            case .userCancelled: return String(localized: "已取消", bundle: AppLang.bundle)
            case .notAvailableInStorefront: return String(localized: "这个地区的 App Store 暂时买不了", bundle: AppLang.bundle)
            case .notEntitled: return String(localized: "这个 Apple 账户没有这项购买", bundle: AppLang.bundle)
            default: return String(localized: "App Store 暂时出了问题，稍后再试", bundle: AppLang.bundle)
            }
        }
        if let e = error as? Product.PurchaseError {
            switch e {
            case .purchaseNotAllowed: return String(localized: "这台设备不允许购买，看看「屏幕使用时间」里的购买限制", bundle: AppLang.bundle)
            case .productUnavailable: return String(localized: "商品暂时下架了，稍后再试", bundle: AppLang.bundle)
            default: return String(localized: "App Store 暂时出了问题，稍后再试", bundle: AppLang.bundle)
            }
        }
        if (error as NSError).domain == NSURLErrorDomain { return String(localized: "网络不通，连上网再试", bundle: AppLang.bundle) }
        return String(localized: "App Store 暂时出了问题，稍后再试", bundle: AppLang.bundle)
    }

    /// 调试用：启动参数 -skins.override 1 强制解锁，只在 Debug 编译里生效。
    /// 带参数启动一次就记住，之后直接点图标打开也保持解锁；传 0 关掉
    private static func forced(_ key: String) -> Bool {
        #if DEBUG
        let d = UserDefaults.standard
        if ProcessInfo.processInfo.arguments.contains("-\(key)") { d.set(d.bool(forKey: key), forKey: key) }
        return d.bool(forKey: key)
        #else
        return false
        #endif
    }

    private func apply(skins newSkins: Bool, revoked: Bool = false) {
        let d = SharedStore.defaults
        let changed = d.bool(forKey: Entitlements.skinsKey) != newSkins
        d.set(newSkins, forKey: Entitlements.skinsKey)
        skins = newSkins
        if !newSkins && revoked { dropLockedLooks() }
        guard changed else { return }
        GrowthStore.shared.objectWillChange.send() // 眼睛、主题、饰品的锁重新画
    }

    /// 外观包退款后：正在用的眼睛、主题、饰品要是没靠成就解锁（也不是老用户保留的），换回默认的
    private func dropLockedLooks() {
        let d = UserDefaults.standard
        let growth = GrowthStore.shared
        if let t = d.string(forKey: "theme"), !growth.isUnlocked(theme: t) { d.set(Theme.neon.id, forKey: "theme") }
        if let st = d.string(forKey: "petStyle").flatMap(PetStyle.init(rawValue:)), !growth.isUnlocked(st) {
            d.set(PetStyle.visor.rawValue, forKey: "petStyle")
        }
        if let a = d.string(forKey: "accessory").flatMap(Accessory.init(rawValue:)), !growth.isUnlocked(a) {
            d.set(Accessory.none.rawValue, forKey: "accessory")
        }
    }
}
