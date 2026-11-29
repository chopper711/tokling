import CryptoKit
import Foundation

// 遥控加密信封：手机这一侧。算法和小助手 helper/src/control/secure.ts 逐步对应，改任何细节都要两边一起改，
// 并重新生成 helper/test/fixtures/control-vectors.json。
// 公钥、私钥、共享密钥都是 32 字节原始值，对外一律用 base64url（不带填充），和小助手一致。

/// 信封方向：手机发的请求 / 小助手的回应 / 小助手推的事件
enum ControlDir: String { case req, res, evt }

/// n = 12 字节随机数，c = 密文 + 16 字节标签，都是 base64url
struct ControlEnvelope: Codable { var v: Int; var ts: Int64; var n: String; var c: String }

/// 协商结果：key 是 AES-256-GCM 密钥，code 是两边屏幕上核对的 4 位数字
struct ControlSecret { let key: SymmetricKey; let code: String }

enum ControlCryptoError: Error { case badKey, badEnvelope }

enum ControlCrypto {
    private static let infoKey = Data("tokenpet-control-v1 key".utf8)
    private static let infoCode = Data("tokenpet-control-v1 code".utf8)
    private static let nonceLen = 12
    private static let tagLen = 16

    /// 新密钥对。priv 是 32 字节原始私钥（存钥匙串），pub 是 32 字节原始公钥的 base64url，直接发给小助手 enroll
    static func newKeyPair() -> (priv: Data, pub: String) {
        let k = Curve25519.KeyAgreement.PrivateKey()
        return (k.rawRepresentation, k.publicKey.rawRepresentation.base64URLEncoded())
    }

    /// 手机一侧：对方是小助手
    static func derive(myPriv: Data, helperPub: String, phonePub: String) throws -> ControlSecret {
        try derive(myPriv: myPriv, peerPub: helperPub, phonePub: phonePub, helperPub: helperPub)
    }

    /// 通用形式（测试里也用来扮小助手）。salt = SHA-256(手机公钥 | 小助手公钥)，顺序固定不能换
    static func derive(myPriv: Data, peerPub: String, phonePub: String, helperPub: String) throws -> ControlSecret {
        let peer = try raw32(peerPub)
        let phone = try raw32(phonePub)
        let helper = try raw32(helperPub)
        guard myPriv.count == 32 else { throw ControlCryptoError.badKey }
        let ss: SharedSecret
        do {
            let priv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: myPriv)
            let pub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: peer)
            ss = try priv.sharedSecretFromKeyAgreement(with: pub)
        } catch {
            throw ControlCryptoError.badKey
        }
        var h = SHA256()
        h.update(data: phone)
        h.update(data: helper)
        let salt = Data(h.finalize())
        let key = ss.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: infoKey, outputByteCount: 32)
        let codeKey = ss.hkdfDerivedSymmetricKey(using: SHA256.self, salt: salt, sharedInfo: infoCode, outputByteCount: 4)
        let n = codeKey.withUnsafeBytes { b in b.reduce(UInt32(0)) { $0 << 8 | UInt32($1) } }   // 大端
        return ControlSecret(key: key, code: String(format: "%04u", n % 10000))
    }

    static func seal(_ plain: Data, key: SymmetricKey, dir: ControlDir, method: String, path: String, now: Date) throws -> ControlEnvelope {
        // 和 Node 的 Date.now() 一样取整毫秒
        let ts = Int64((now.timeIntervalSince1970 * 1000).rounded(.down))
        let nonce = AES.GCM.Nonce().withUnsafeBytes { Data($0) }   // 12 字节系统随机数
        return try seal(plain, key: key, dir: dir, method: method, path: path, ts: ts, nonce: nonce)
    }

    /// 只给测试用：指定时间戳和随机数，好和向量逐字节比较
    static func seal(_ plain: Data, key: SymmetricKey, dir: ControlDir, method: String, path: String, ts: Int64, nonce: Data) throws -> ControlEnvelope {
        guard key.bitCount == 256 else { throw ControlCryptoError.badKey }
        guard nonce.count == nonceLen, let n = try? AES.GCM.Nonce(data: nonce) else { throw ControlCryptoError.badEnvelope }
        let box: AES.GCM.SealedBox
        do {
            box = try AES.GCM.seal(plain, using: key, nonce: n, authenticating: aad(dir, method, path, ts))
        } catch {
            throw ControlCryptoError.badKey
        }
        return ControlEnvelope(v: 1, ts: ts, n: nonce.base64URLEncoded(), c: (box.ciphertext + box.tag).base64URLEncoded())
    }

    /// 解不开、方向 / 方法 / 路径 / 时间戳对不上都抛 badEnvelope。不查时间窗口（防重放是小助手那边的事）
    static func open(_ env: ControlEnvelope, key: SymmetricKey, dir: ControlDir, method: String, path: String) throws -> Data {
        guard key.bitCount == 256 else { throw ControlCryptoError.badKey }
        guard env.v == 1,
              let n = Data(base64URL: env.n), n.count == nonceLen,
              let c = Data(base64URL: env.c), c.count >= tagLen
        else { throw ControlCryptoError.badEnvelope }
        do {
            let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: n), ciphertext: c.prefix(c.count - tagLen), tag: c.suffix(tagLen))
            return try AES.GCM.open(box, using: key, authenticating: aad(dir, method, path, env.ts))
        } catch {
            throw ControlCryptoError.badEnvelope
        }
    }

    /// GET 用：信封 JSON 的 base64url，不带填充，放在 x-tp-env 请求头里
    static func header(_ env: ControlEnvelope) -> String {
        let enc = JSONEncoder()
        enc.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return ((try? enc.encode(env)) ?? Data()).base64URLEncoded()
    }

    /// 附加认证数据：方向|大写方法|路径（去掉查询串）|时间戳
    private static func aad(_ dir: ControlDir, _ method: String, _ path: String, _ ts: Int64) -> Data {
        let p = path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? ""
        return Data("\(dir.rawValue)|\(method.uppercased())|\(p)|\(ts)".utf8)
    }

    private static func raw32(_ b64: String) throws -> Data {
        guard let d = Data(base64URL: b64), d.count == 32 else { throw ControlCryptoError.badKey }
        return d
    }
}

extension Data {
    /// base64url，不带填充
    func base64URLEncoded() -> String {
        base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }

    /// 解 base64url，带不带填充都行；混进别的字符返回 nil
    init?(base64URL s: String) {
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        if t.count % 4 == 1 { return nil }   // 余 1 一定不合法
        if !t.contains("=") { t += String(repeating: "=", count: (4 - t.count % 4) % 4) }
        self.init(base64Encoded: t)
    }
}
