import XCTest
@testable import TokenPet

/// 界面语言和发给小助手的 Accept-Language（测试方案固定用中文跑）
final class AppLangTests: XCTestCase {
    func testChineseRunSendsZh() {
        XCTAssertTrue(AppLang.isChinese)
        XCTAssertEqual(AppLang.code, "zh")
        XCTAssertEqual(AppLang.headers["Accept-Language"] as? String, "zh")
    }

    func testCatalogHasEnglish() throws {
        // 英文翻译确实打进了包里：同一个 key 在 en.lproj 里是英文
        let path = try XCTUnwrap(Bundle.main.path(forResource: "en", ofType: "lproj"))
        let en = try XCTUnwrap(Bundle(path: path))
        XCTAssertEqual(en.localizedString(forKey: "遥控", value: nil, table: nil), "Remote Control")
        XCTAssertEqual(String(localized: "遥控"), "遥控")
    }
}
