import CryptoKit
import XCTest
@testable import TokenPet

/// 遥控加密：用小助手生成的测试向量（helper/test/fixtures/control-vectors.json）核对逐字节互通
final class ControlCryptoTests: XCTestCase {
    private struct Vector: Decodable {
        let phonePriv: String
        let phonePub: String
        let helperPriv: String
        let helperPub: String
        let key: String
        let code: String
        let dir: String
        let method: String
        let path: String
        let ts: Int64
        let envelope: ControlEnvelope
    }

    private func vectors() throws -> [Vector] {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "control-vectors", withExtension: "json"))
        let list = try JSONDecoder().decode([Vector].self, from: Data(contentsOf: url))
        XCTAssertEqual(list.count, 3)
        return list
    }

    /// 向量里的 plain 按原样取出来（JSON 对象），用来和解出的内容比较
    private func plains() throws -> [NSDictionary] {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "control-vectors", withExtension: "json"))
        let arr = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [[String: Any]])
        return try arr.map { try XCTUnwrap($0["plain"] as? NSDictionary) }
    }

    private func b64url(_ s: String) throws -> Data { try XCTUnwrap(Data(base64URL: s)) }

    func testDeriveMatchesVectorsFromBothSides() throws {
        for v in try vectors() {
            let phone = try ControlCrypto.derive(myPriv: b64url(v.phonePriv), helperPub: v.helperPub, phonePub: v.phonePub)
            XCTAssertEqual(phone.key.withUnsafeBytes { Data($0) }.base64URLEncoded(), v.key)
            XCTAssertEqual(phone.code, v.code)
            XCTAssertEqual(phone.code.count, 4)
            let helper = try ControlCrypto.derive(myPriv: b64url(v.helperPriv), peerPub: v.phonePub,
                                                  phonePub: v.phonePub, helperPub: v.helperPub)
            XCTAssertEqual(helper.key.withUnsafeBytes { Data($0) }.base64URLEncoded(), v.key)
            XCTAssertEqual(helper.code, v.code)
        }
    }

    func testOpenVectorEnvelopes() throws {
        for (v, plain) in zip(try vectors(), try plains()) {
            let key = SymmetricKey(data: try b64url(v.key))
            let dir = try XCTUnwrap(ControlDir(rawValue: v.dir))
            let data = try ControlCrypto.open(v.envelope, key: key, dir: dir, method: v.method, path: v.path)
            let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? NSDictionary)
            XCTAssertEqual(obj, plain)
        }
    }

    /// 用向量的时间和随机数重新封小助手封过的那段明文，结果应和向量逐字节相同
    func testSealIsByteIdenticalWithVectors() throws {
        for v in try vectors() {
            let key = SymmetricKey(data: try b64url(v.key))
            let dir = try XCTUnwrap(ControlDir(rawValue: v.dir))
            let plain = try ControlCrypto.open(v.envelope, key: key, dir: dir, method: v.method, path: v.path)
            let env = try ControlCrypto.seal(plain, key: key, dir: dir, method: v.method, path: v.path,
                                             ts: v.ts, nonce: b64url(v.envelope.n))
            XCTAssertEqual(env.v, 1)
            XCTAssertEqual(env.ts, v.envelope.ts)
            XCTAssertEqual(env.n, v.envelope.n)
            XCTAssertEqual(env.c, v.envelope.c)
        }
    }

    func testKeyPairRoundTrip() throws {
        let phone = ControlCrypto.newKeyPair()
        let helper = ControlCrypto.newKeyPair()
        XCTAssertEqual(phone.priv.count, 32)
        XCTAssertEqual(try b64url(phone.pub).count, 32)
        XCTAssertFalse(phone.pub.contains("="))
        let a = try ControlCrypto.derive(myPriv: phone.priv, helperPub: helper.pub, phonePub: phone.pub)
        // 小助手一侧：用自己的私钥和手机公钥，salt 顺序仍是 手机公钥 | 小助手公钥
        let b = try ControlCrypto.derive(myPriv: helper.priv, peerPub: phone.pub, phonePub: phone.pub, helperPub: helper.pub)
        XCTAssertEqual(a.code, b.code)
        XCTAssertEqual(a.key, b.key)
    }

    func testDeriveRejectsBadKeys() {
        let p = ControlCrypto.newKeyPair()
        XCTAssertThrowsError(try ControlCrypto.derive(myPriv: Data(count: 31), helperPub: p.pub, phonePub: p.pub))
        XCTAssertThrowsError(try ControlCrypto.derive(myPriv: p.priv, helperPub: "abc", phonePub: p.pub))
        XCTAssertThrowsError(try ControlCrypto.derive(myPriv: p.priv, helperPub: p.pub, phonePub: "!!!"))
    }

    func testSealOpenAndTamper() throws {
        let key = SymmetricKey(size: .bits256)
        let path = "/v1/control/approvals/abc"
        let plain = Data(#"{"decision":"allow"}"#.utf8)
        let env = try ControlCrypto.seal(plain, key: key, dir: .req, method: "post", path: path + "?x=1", now: Date())
        // 方法大小写不敏感、查询串不参与
        XCTAssertEqual(try ControlCrypto.open(env, key: key, dir: .req, method: "POST", path: path), plain)

        func expectBad(_ e: ControlEnvelope, dir: ControlDir = .req, method: String = "POST", path p: String = path,
                       key k: SymmetricKey? = nil, line: UInt = #line) {
            XCTAssertThrowsError(try ControlCrypto.open(e, key: k ?? key, dir: dir, method: method, path: p), line: line) {
                XCTAssertEqual($0 as? ControlCryptoError, .badEnvelope, line: line)
            }
        }
        var c = try b64url(env.c)
        c[0] ^= 0x01
        var tampered = env
        tampered.c = c.base64URLEncoded()
        expectBad(tampered)
        expectBad(env, dir: .res)
        expectBad(env, path: "/v1/control/approvals/abd")
        expectBad(env, method: "GET")
        expectBad(env, key: SymmetricKey(size: .bits256))
        var ts = env; ts.ts += 1; expectBad(ts)
        var v2 = env; v2.v = 2; expectBad(v2)
        var shortN = env; shortN.n = "AAAA"; expectBad(shortN)
        var junk = env; junk.c = "@@"; expectBad(junk)
    }

    func testHeaderIsUnpaddedBase64URL() throws {
        let key = SymmetricKey(size: .bits256)
        for i in 0..<20 {
            let env = try ControlCrypto.seal(Data(String(repeating: "?>", count: i).utf8), key: key, dir: .req,
                                             method: "GET", path: "/v1/control/events", now: Date())
            let h = ControlCrypto.header(env)
            XCTAssertFalse(h.contains("=") || h.contains("+") || h.contains("/"), h)
            let back = try JSONDecoder().decode(ControlEnvelope.self, from: b64url(h))
            XCTAssertEqual(back.v, env.v)
            XCTAssertEqual(back.ts, env.ts)
            XCTAssertEqual(back.n, env.n)
            XCTAssertEqual(back.c, env.c)
        }
    }

    func testKeychainData() {
        let account = "control.test.\(UUID().uuidString)"
        XCTAssertNil(Keychain.getData(account))
        let a = Data((0..<32).map { UInt8($0) })
        Keychain.setData(a, for: account)
        XCTAssertEqual(Keychain.getData(account), a)
        let b = Data([0xff, 0x00, 0x10])
        Keychain.setData(b, for: account)
        XCTAssertEqual(Keychain.getData(account), b)
        Keychain.delete(account)
        XCTAssertNil(Keychain.getData(account))
    }
}
