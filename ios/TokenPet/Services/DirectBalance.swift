import Foundation

/// 不装电脑端时的轻量模式：在手机上填 API Key，直接调官方余额接口
/// 只做按 Key 计费、官方提供余额接口的服务；Claude、Codex 的订阅额度要靠电脑端读
enum DirectBalance {
    struct Service: Identifiable {
        let id: String
        let name: String
        let hint: String
    }

    static let services: [Service] = [
        Service(id: "deepseek", name: "DeepSeek", hint: "platform.deepseek.com → API keys"),
        Service(id: "kimi", name: String(localized: "Kimi 开放平台", bundle: AppLang.bundle), hint: String(localized: "platform.moonshot.cn → API Key 管理", bundle: AppLang.bundle)),
    ]

    private static func account(_ id: String) -> String { "direct.\(id)" }

    static func key(_ id: String) -> String? { Keychain.get(account(id)) }
    static func setKey(_ id: String, _ key: String?) {
        if let key, !key.isEmpty { Keychain.set(key, for: account(id)) } else { Keychain.delete(account(id)) }
    }
    static var hasAnyKey: Bool { services.contains { key($0.id) != nil } }

    private static let session: URLSession = {
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = 15
        return URLSession(configuration: c)
    }()

    private static func getJSON(_ url: String, key: String) async throws -> [String: Any] {
        var req = URLRequest(url: URL(string: url)!)
        req.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, resp) = try await session.data(for: req)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if code == 401 || code == 403 { throw Failure(String(localized: "API Key 无效或没有权限", bundle: AppLang.bundle)) }
        if code == 429 { throw Failure(String(localized: "请求太频繁，过一会儿再试", bundle: AppLang.bundle)) }
        guard code == 200, let j = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw Failure(String(localized: "接口返回 \(code)", bundle: AppLang.bundle)) }
        return j
    }

    struct Failure: LocalizedError {
        let message: String
        init(_ m: String) { message = m }
        var errorDescription: String? { message }
    }

    private static func num(_ v: Any?) -> Double? {
        if let d = v as? Double { return d }
        if let s = v as? String { return Double(s) }
        if let n = v as? NSNumber { return n.doubleValue }
        return nil
    }

    static func fetch(_ id: String) async -> ProviderSnapshot {
        let name = services.first { $0.id == id }?.name ?? id
        let now = ISO8601DateFormatter().string(from: Date())
        var p = ProviderSnapshot(id: id, name: name, kind: "balance", status: "notConfigured", windows: [], updatedAt: now)
        guard let k = key(id) else {
            p.error = String(localized: "还没填 API Key", bundle: AppLang.bundle)
            return p
        }
        do {
            switch id {
            case "deepseek":
                // https://api-docs.deepseek.com/zh-cn/api/get-user-balance
                let j = try await getJSON("https://api.deepseek.com/user/balance", key: k)
                let infos = j["balance_infos"] as? [[String: Any]] ?? []
                guard let b = infos.first(where: { $0["currency"] as? String == "CNY" }) ?? infos.first,
                      let amount = num(b["total_balance"]) else { throw Failure(String(localized: "接口没返回余额", bundle: AppLang.bundle)) }
                p.balance = Balance(amount: amount, currency: b["currency"] as? String ?? "CNY",
                                    detail: String(localized: "充值 \(String(describing: num(b["topped_up_balance"]) ?? 0)) · 赠送 \(String(describing: num(b["granted_balance"]) ?? 0))", bundle: AppLang.bundle))
                p.source = String(localized: "DeepSeek 官方余额接口 · 手机直连", bundle: AppLang.bundle)
            case "kimi":
                var last: Error = Failure(String(localized: "连不上", bundle: AppLang.bundle))
                for host in ["https://api.moonshot.cn", "https://api.moonshot.ai"] {
                    do {
                        let j = try await getJSON("\(host)/v1/users/me/balance", key: k)
                        let d = j["data"] as? [String: Any] ?? j
                        guard let amount = num(d["available_balance"]) else { throw Failure(String(localized: "接口没返回余额", bundle: AppLang.bundle)) }
                        p.balance = Balance(amount: amount, currency: host.hasSuffix(".cn") ? "CNY" : "USD",
                                            detail: String(localized: "现金 \(String(describing: num(d["cash_balance"]) ?? 0)) · 代金券 \(String(describing: num(d["voucher_balance"]) ?? 0))", bundle: AppLang.bundle))
                        p.source = String(localized: "Kimi 官方余额接口 · 手机直连", bundle: AppLang.bundle)
                        last = Failure("")
                        break
                    } catch { last = error }
                }
                if p.balance == nil { throw last }
            default:
                throw Failure(String(localized: "不支持", bundle: AppLang.bundle))
            }
            p.status = "ok"
        } catch {
            p.status = "error"
            p.error = error.localizedDescription
        }
        return p
    }

    /// 只含填了 Key 的服务
    static func snapshot() async -> Snapshot {
        var list: [ProviderSnapshot] = []
        for s in services where key(s.id) != nil { list.append(await fetch(s.id)) }
        return Snapshot(version: 1, generatedAt: ISO8601DateFormatter().string(from: Date()),
                        host: HostInfo(id: "phone", name: String(localized: "这台手机", bundle: AppLang.bundle)), providers: list,
                        totals: Totals(last30dCostUSD: 0, subscriptionUSD: 0, savedUSD: 0, todayTokens: 0, todayCostUSD: 0))
    }
}
