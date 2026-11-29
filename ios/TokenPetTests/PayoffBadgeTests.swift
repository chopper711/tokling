import XCTest
@testable import TokenPet

final class PayoffBadgeTests: XCTestCase {
    func testText() {
        XCTAssertEqual(PayoffBadge.text(0.05), "×<0.1")
        XCTAssertEqual(PayoffBadge.text(0.37), "×0.3")
        XCTAssertEqual(PayoffBadge.text(1), "×1.0")
        XCTAssertEqual(PayoffBadge.text(9.96), "×9.9")
        XCTAssertEqual(PayoffBadge.text(10), "×10")
        XCTAssertEqual(PayoffBadge.text(98.6), "×98")
        XCTAssertEqual(PayoffBadge.text(99), "×99+")
        XCTAssertEqual(PayoffBadge.text(1234), "×99+")
        XCTAssertEqual(PayoffBadge.text(.infinity), "×99+")
    }

    func testTierGrows() {
        let ms: [Double] = [0.3, 1, 2, 5, 10, 30, 99]
        let tiers = ms.map(PayoffBadge.tier)
        XCTAssertEqual(tiers.map(\.rank), [0, 1, 2, 3, 4, 5, 6])
        XCTAssertEqual(tiers.first?.title, "热身中")
        XCTAssertEqual(tiers.last?.title, "传说级")
        for (a, b) in zip(tiers, tiers.dropFirst()) { XCTAssertLessThan(a.size, b.size) }
    }
}
