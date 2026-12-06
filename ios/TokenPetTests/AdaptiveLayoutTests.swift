import XCTest
@testable import TokenPet

final class AdaptiveLayoutTests: XCTestCase {
    func testPhoneLandscapeIsWide() {
        // iPhone 17 Pro 横放，去掉安全区后大约 750 × 381
        XCTAssertEqual(HomeLayout.of(CGSize(width: 750, height: 381)), .wide)
        XCTAssertEqual(HomeLayout.of(CGSize(width: 874, height: 402)), .wide)
    }

    func testPhonePortraitIsTall() {
        XCTAssertEqual(HomeLayout.of(CGSize(width: 402, height: 778)), .tall)
        XCTAssertEqual(HomeLayout.of(CGSize(width: 320, height: 568)), .tall)
    }

    func testNearSquareIsTall() {
        // Duo 内屏接近方形：左右排两边都太窄，按上下排
        XCTAssertEqual(HomeLayout.of(CGSize(width: 700, height: 760)), .tall)
        XCTAssertEqual(HomeLayout.of(CGSize(width: 760, height: 700)), .tall)
        XCTAssertEqual(HomeLayout.of(CGSize(width: 500, height: 500)), .tall)
    }

    func testThreshold() {
        XCTAssertEqual(HomeLayout.of(CGSize(width: 115, height: 100)), .wide)
        XCTAssertEqual(HomeLayout.of(CGSize(width: 114.9, height: 100)), .tall)
    }

    func testUnmeasuredDefaultsToWide() {
        XCTAssertEqual(HomeLayout.of(.zero), .wide)
        XCTAssertEqual(HomeLayout.of(CGSize(width: 400, height: 0)), .wide)
    }

    func testPetHeightShareStaysInRange() {
        let phone = HomeLayout.petHeightShare(CGSize(width: 402, height: 778))
        let square = HomeLayout.petHeightShare(CGSize(width: 700, height: 760))
        XCTAssertEqual(phone, 0.44, accuracy: 0.001)
        XCTAssertEqual(square, 0.38, accuracy: 0.001)
        XCTAssertGreaterThan(phone, square) // 越接近方形，宠物区越让给面板
        for h in stride(from: 300.0, through: 1200, by: 50) {
            let k = HomeLayout.petHeightShare(CGSize(width: 400, height: h))
            XCTAssert((0.38...0.44).contains(k))
        }
        XCTAssertEqual(HomeLayout.petHeightShare(.zero), 0.42)
    }

    func testSheetSideInset() {
        XCTAssertEqual(SheetLayout.sideInset(width: 402), 0) // 竖屏手机：不加边距
        XCTAssertEqual(SheetLayout.sideInset(width: 560), 0)
        XCTAssertEqual(SheetLayout.sideInset(width: 750), 95) // 横屏手机：内容收成 560 宽的一栏
        XCTAssertEqual(SheetLayout.sideInset(width: 751), 95)
    }

    func testSheetScrollMargin() {
        XCTAssertNil(SheetLayout.scrollMargin(width: 402, safe: 0)) // 竖屏：用系统默认
        XCTAssertEqual(SheetLayout.scrollMargin(width: 874, safe: 62), 157) // 横屏：内容 560 宽
        XCTAssertEqual(SheetLayout.scrollMargin(width: 600, safe: 62), 82) // 刚好宽一点：至少离安全区 20
    }

    // MARK: - 无限循环翻页

    func testCircularPagerWrapAroundMultiPage() {
        let ids = ["__live__", "codex", "claude", "antigravity"]
        var m = CircularPagerModel()
        m.sync(ids: ids, page: 0)
        // 第 0 页向右滑（dir = -1）直接回到最后一页，且轨道只移动 1 格
        let p1 = m.advance(by: -1, ids: ids, page: 0)
        XCTAssertEqual(p1, 3)
        XCTAssertEqual(m.track, -1)
        XCTAssertEqual(m.slots["antigravity"], -1)
        XCTAssertEqual(m.slots["__live__"], 0)
        XCTAssertTrue(m.isVisible(slot: m.slots["antigravity"]!))
        XCTAssertTrue(m.isVisible(slot: m.slots["__live__"]!))

        // 最后一页再向左滑（dir = +1）回到第 0 页，只前进 1 格
        let p2 = m.advance(by: 1, ids: ids, page: p1)
        XCTAssertEqual(p2, 0)
        XCTAssertEqual(m.track, 0)
        XCTAssertEqual(m.slots["__live__"], 0)
        XCTAssertEqual(m.slots["antigravity"], -1)
    }

    func testCircularPagerTwoPagesSeamless() {
        let ids = ["__live__", "codex"]
        var m = CircularPagerModel()
        m.sync(ids: ids, page: 0)
        // 连续往同一个方向循环翻 4 次，轨道单调递增、每次都只移动 1 格
        var page = 0
        for step in 1...4 {
            let prevId = ids[page]
            let prevTrack = m.track
            page = m.advance(by: 1, ids: ids, page: page)
            XCTAssertEqual(page, step % 2)
            XCTAssertEqual(m.track, step)
            XCTAssertEqual(m.slots[ids[page]], step)
            XCTAssertEqual(m.slots[prevId], prevTrack)
        }
    }

    func testCircularPagerSinglePageStaysFixed() {
        let ids = ["grok"]
        var m = CircularPagerModel()
        m.sync(ids: ids, page: 0)
        XCTAssertEqual(m.advance(by: 1, ids: ids, page: 0), 0)
        XCTAssertEqual(m.advance(by: -1, ids: ids, page: 0), 0)
        XCTAssertEqual(m.track, 0)
    }

    // MARK: - 额度环自适应布局

    private func win(_ id: String, _ label: String) -> QuotaWindow {
        QuotaWindow(id: id, label: label, usedPercent: 30, resetsAt: nil, windowMinutes: 300)
    }

    func testQuotaLayoutFourWindowsFitOneScreenNoPaging() {
        let ws = [
            win("g5", "Gemini 5 小时"),
            win("gw", "Gemini 本周"),
            win("c5", "Claude/GPT 5 小时"),
            win("cw", "Claude/GPT 本周"),
        ]
        // iPhone SE 横屏 (288×144) 到 iPhone 17 Pro 横屏 (331×150) 都一屏排 4 个不分页，且总宽不超出卡片
        for (w, h) in [(CGFloat(288), CGFloat(144)), (308, 123), (331, 150), (372, 188)] {
            let fit = QuotaRingLayout.compute(width: w, height: h, windows: ws, hasUsage: false)
            XCTAssertFalse(fit.paged, "width \(w) 下 4 个窗口不应分页")
            XCTAssertEqual(fit.groups.first?.count, 4)
            let totalW = 4 * fit.slotWidth + 3 * fit.spacing
            XCTAssertLessThanOrEqual(totalW, w + 0.5, "width \(w) 下总宽不能溢出")
            XCTAssertGreaterThanOrEqual(fit.diameter, 50)
        }
    }

    func testQuotaLayoutOneWindowCenteredAndLarge() {
        let ws = [win("w1", "本周")]
        let noUsage = QuotaRingLayout.compute(width: 331, height: 150, windows: ws, hasUsage: false)
        XCTAssertFalse(noUsage.paged)
        XCTAssertFalse(noUsage.showSide)
        XCTAssertGreaterThanOrEqual(noUsage.diameter, 90)

        let withUsage = QuotaRingLayout.compute(width: 331, height: 150, windows: ws, hasUsage: true)
        XCTAssertTrue(withUsage.showUsageStrip)
        XCTAssertFalse(withUsage.showTodayLine)
    }

    func testQuotaLayoutTwoWindowsUsageStripAndFallback() {
        let ws = [win("5h", "5 小时"), win("7d", "本周")]
        // iPhone 17 Pro 横屏：保留右侧 30 天柱状图
        let pro = QuotaRingLayout.compute(width: 331, height: 150, windows: ws, hasUsage: true)
        XCTAssertTrue(pro.showUsageStrip)
        XCTAssertFalse(pro.showTodayLine)
        XCTAssertGreaterThanOrEqual(pro.diameter, 64)

        // iPhone SE 横屏：自动收掉柱状图、显示底部 TodayLine，避免挤压
        let se = QuotaRingLayout.compute(width: 288, height: 144, windows: ws, hasUsage: true)
        XCTAssertFalse(se.showUsageStrip)
        XCTAssertTrue(se.showTodayLine)
    }

    func testQuotaLayoutFivePlusPagesEvenlyAndIPadKeepsSide() {
        let ws5 = (1...5).map { win("w\($0)", "窗口 \($0)") }
        let phone = QuotaRingLayout.compute(width: 331, height: 150, windows: ws5, hasUsage: false)
        XCTAssertTrue(phone.paged)
        XCTAssertEqual(phone.groups.map(\.count), [3, 2])

        let ws4 = (1...4).map { win("w\($0)", "模型\($0) 本周") }
        let ipad = QuotaRingLayout.compute(width: 562, height: 480, windows: ws4, hasUsage: true)
        XCTAssertFalse(ipad.paged)
        XCTAssertTrue(ipad.showUsageStrip, "iPad 宽屏下 4 个环也应保留右侧柱状图")
    }
}
