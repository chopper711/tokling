import XCTest
@testable import TokenPet

/// 遥控页“出门在外”那一栏显示哪种状态，和经中转的地址怎么拼
final class RelayStatusTests: XCTestCase {
    func testStatus() {
        XCTAssertEqual(AwayAccessSection.status(viaRelay: true, relayKnown: true, helperSupports: true), .viaRelay)
        XCTAssertEqual(AwayAccessSection.status(viaRelay: false, relayKnown: true, helperSupports: true), .ready)
        XCTAssertEqual(AwayAccessSection.status(viaRelay: false, relayKnown: false, helperSupports: true), .off)
        XCTAssertEqual(AwayAccessSection.status(viaRelay: false, relayKnown: false, helperSupports: false), .oldHelper)
    }

    func testRelayBase() {
        var p = PairedHost(id: "h", name: "Mac", lastURL: "http://192.168.1.2:47615")
        XCTAssertNil(p.relayBase)
        p.relayURL = "https://relay.example"
        p.relayId = "abc_0123456789abcdef"
        XCTAssertEqual(p.relayBase?.absoluteString, "https://relay.example/h/abc_0123456789abcdef")
        // 只认 HTTPS，免得令牌明文经过公网
        p.relayURL = "http://relay.example"
        XCTAssertNil(p.relayBase)
    }

    func testOldRecordsDecode() throws {
        // 老版本存的配对记录没有中转字段，照样能读
        let old = #"{"id":"h","name":"Mac","lastURL":"http://192.168.1.2:47615"}"#
        let p = try JSONDecoder().decode(PairedHost.self, from: Data(old.utf8))
        XCTAssertNil(p.relayURL)
        XCTAssertNil(p.relayBase)
    }
}
