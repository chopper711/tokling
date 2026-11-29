import StoreKitTest
import XCTest
@testable import TokenPet

/// 用本地商品配置（Products.storekit）走一遍内购：不联网、不用开发者账号
@MainActor
final class StoreTests: XCTestCase {
    private var session: SKTestSession!
    /// 调试用的强制解锁（-skins.override 1 启动一次就记住）会让"默认锁定"这些用例失败：测试期间先拿掉，结束后放回去
    private static let overrideKeys = ["skins.override"]
    private var savedOverrides: [String: Any] = [:]

    override func setUp() async throws {
        let d = UserDefaults.standard
        savedOverrides = [:]
        for k in Self.overrideKeys {
            if let v = d.object(forKey: k) { savedOverrides[k] = v }
            d.removeObject(forKey: k)
        }
        session = try SKTestSession(configurationFileNamed: "Products")
        session.disableDialogs = true
        session.clearTransactions()
        await Store.shared.refresh()
    }

    override func tearDown() async throws {
        session.clearTransactions()
        let d = UserDefaults.standard
        for (k, v) in savedOverrides { d.set(v, forKey: k) }
        await Store.shared.refresh()
    }

    func testSkinsLockedByDefault() async {
        XCTAssertFalse(Store.shared.skins)
        XCTAssertFalse(Entitlements.skins)
        XCTAssertFalse(GrowthStore.shared.isUnlocked(.theme(Growth.lockedThemes.first!)) && GrowthStore.shared.stats.unlocked.isEmpty)
    }

    func testProductsLoadWithPrice() async {
        await Store.shared.loadProducts()
        XCTAssertEqual(Store.shared.products.count, 1)
        XCTAssertFalse(Store.shared.products[Store.skinsID]?.displayPrice.isEmpty ?? true)
    }

    func testBuySkinsUnlocksAllLooksButNotAchievements() async throws {
        let before = GrowthStore.shared.stats.unlocked
        await Store.shared.loadProducts()
        await Store.shared.buy(Store.skinsID)
        XCTAssertTrue(Store.shared.skins)
        XCTAssertTrue(Entitlements.skins) // App Group 里也写了
        XCTAssertEqual(Store.shared.justBought, Store.skinsID)
        for id in Growth.lockedThemes { XCTAssertTrue(GrowthStore.shared.isUnlocked(theme: id)) }
        for st in PetStyle.allCases { XCTAssertTrue(GrowthStore.shared.isUnlocked(st)) }
        for a in Accessory.allCases { XCTAssertTrue(GrowthStore.shared.isUnlocked(a)) }
        XCTAssertEqual(GrowthStore.shared.stats.unlocked, before) // 成就进度不变
    }

    func testRefundLocksAgain() async throws {
        await Store.shared.loadProducts()
        await Store.shared.buy(Store.skinsID)
        XCTAssertTrue(Store.shared.skins)
        let t = try XCTUnwrap(session.allTransactions().first)
        try session.refundTransaction(identifier: t.identifier)
        // 退款要过一会儿才反映到购买记录里
        for _ in 0..<50 where Store.shared.skins {
            try await Task.sleep(nanoseconds: 100_000_000)
            await Store.shared.refresh()
        }
        XCTAssertFalse(Store.shared.skins)
        XCTAssertFalse(Entitlements.skins)
    }

    /// 平时重算拿到“没买”（比如系统记录还没同步好）：只上锁，不动用户选好的外观；真退款才换回默认
    func testOnlyRealRefundDropsChosenLook() async throws {
        let d = UserDefaults.standard
        let saved = d.string(forKey: "theme")
        defer { if let saved { d.set(saved, forKey: "theme") } else { d.removeObject(forKey: "theme") } }
        let locked = try XCTUnwrap(Growth.lockedThemes.first { !GrowthStore.shared.isUnlocked(theme: $0) })
        await Store.shared.loadProducts()
        await Store.shared.buy(Store.skinsID)
        XCTAssertTrue(Store.shared.skins)
        d.set(locked, forKey: "theme")
        session.clearTransactions()
        await Store.shared.refresh()
        XCTAssertFalse(Store.shared.skins)
        XCTAssertEqual(d.string(forKey: "theme"), locked, "普通重算不换掉用户的外观")
        await Store.shared.refresh(revoked: true)
        XCTAssertEqual(d.string(forKey: "theme"), Theme.neon.id, "收到退款才换回默认")
    }

    func testPurchaseErrorTextIsChinese() {
        XCTAssertEqual(Store.reason(StoreKitError.networkError(URLError(.notConnectedToInternet))), "网络不通，连上网再试")
        XCTAssertTrue(Store.reason(Product.PurchaseError.purchaseNotAllowed).contains("屏幕使用时间"))
        XCTAssertEqual(Store.reason(NSError(domain: "x", code: 2)), "App Store 暂时出了问题，稍后再试")
    }

    /// 功能全部免费：没买任何东西，录屏模式和自定义提醒档位也生效
    func testFeaturesWorkWithoutPurchase() async {
        SharedStore.defaults.set(true, forKey: Privacy.key)
        defer { SharedStore.defaults.removeObject(forKey: Privacy.key) }
        XCTAssertTrue(Privacy.on)
        let d = UserDefaults.standard
        let saved = d.string(forKey: Reminders.thresholdsKey)
        d.set("50,90", forKey: Reminders.thresholdsKey)
        defer { if let saved { d.set(saved, forKey: Reminders.thresholdsKey) } else { d.removeObject(forKey: Reminders.thresholdsKey) } }
        XCTAssertEqual(Reminders.thresholds, [50, 90])
    }
}

/// 新手引导和连接排查：报错分类、版本判断、配对提示这些纯函数
@MainActor
final class GuideTextTests: XCTestCase {
    func testProviderTroubleClassify() {
        XCTAssertEqual(ProviderTrouble.classify("Claude 登录已过期，打开一次 Claude Code 会自动续上"), .auth)
        XCTAssertEqual(ProviderTrouble.classify("Claude 用量接口返回 401"), .auth)
        XCTAssertEqual(ProviderTrouble.classify("没找到 API Key：tokenpet key deepseek <key>"), .auth)
        XCTAssertEqual(ProviderTrouble.classify("接口限流，稍后再试"), .temporary)
        XCTAssertEqual(ProviderTrouble.classify("ChatGPT 用量接口返回 503"), .temporary)
        XCTAssertEqual(ProviderTrouble.classify("Claude 用量接口连不上：fetch failed"), .network)
        XCTAssertEqual(ProviderTrouble.classify("request timed out"), .network)
        XCTAssertEqual(ProviderTrouble.classify("没找到 Antigravity 的命令行工具"), .other)
        XCTAssertEqual(ProviderTrouble.classify(nil), .other)
        // 每一类都告诉人去哪修
        for k in [ProviderTrouble.auth, .network, .other] { XCTAssertTrue(k.hint.contains("小助手面板「服务」"), "\(k)") }
    }

    func testVersionMismatchPicksSide() {
        XCTAssertEqual(ConnectionIssue.versionMismatch(helperVersion: nil), .helperTooOld, "读不到版本：当作电脑旧")
        XCTAssertEqual(ConnectionIssue.versionMismatch(helperVersion: "0.1.9"), .helperTooOld)
        XCTAssertEqual(ConnectionIssue.versionMismatch(helperVersion: Snapshot.minHelperVersion), .phoneTooOld)
        XCTAssertEqual(ConnectionIssue.versionMismatch(helperVersion: "9.0.0"), .phoneTooOld)
    }

    func testIssueTextsHaveNoRawCodes() {
        for i in [ConnectionIssue.unreachable, .pairingLost, .helperError, .helperTooOld, .phoneTooOld] {
            XCTAssertNil(i.message.range(of: #"\d{3}"#, options: .regularExpression), "不显示状态码：\(i)")
            XCTAssertLessThanOrEqual(i.short.count, 15, "主屏一行放得下：\(i.short)")
        }
    }

    func testConfirmWordFollowsPlatform() {
        XCTAssertEqual(HelperClient.confirmWord("win"), "是")
        XCTAssertEqual(HelperClient.confirmWord("mac"), "允许")
        XCTAssertEqual(HelperClient.confirmWord(nil), "允许", "旧版小助手不带 platform")
        XCTAssertTrue(HelperClient.expiredText("win").contains("「是」"))
        XCTAssertTrue(HelperClient.expiredText(nil).contains("挡住"))
    }

    func testManualAddress() {
        XCTAssertEqual(HelperClient.manualURL("192.168.1.18")?.absoluteString, "http://192.168.1.18:47615")
        XCTAssertEqual(HelperClient.manualURL(" 192.168.1.18:5000 ")?.absoluteString, "http://192.168.1.18:5000")
        XCTAssertNil(HelperClient.manualURL("192。168。1。18"), "中文句号")
        XCTAssertNil(HelperClient.manualURL("我的电脑"))
        XCTAssertNil(HelperClient.manualURL(""))
    }

    @MainActor
    func testPairingMissingHint() {
        XCTAssertEqual(PairingView.missing(code: "", address: "", hostPicked: false), "还差 6 位配对码和电脑地址")
        XCTAssertEqual(PairingView.missing(code: "123456", address: "", hostPicked: false), "还差电脑地址")
        XCTAssertEqual(PairingView.missing(code: "123", address: "192.168.1.18", hostPicked: false), "还差 6 位配对码")
        XCTAssertNil(PairingView.missing(code: "123456", address: "", hostPicked: true), "点了电脑就不用填地址")
    }
}
