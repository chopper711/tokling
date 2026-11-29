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
}
