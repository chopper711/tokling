import Foundation
import Network
import Security
#if canImport(UIKit)
import UIKit
#endif

/// 局域网里找到的一台装了小助手的电脑
struct FoundHost: Identifiable, Equatable {
    var id: String // 小助手的 hostId（TXT 里带），没有就用服务名
    var name: String
    var endpoint: NWEndpoint
}

/// 已配对的电脑，存在 UserDefaults；令牌存钥匙串
struct PairedHost: Codable, Equatable {
    var id: String
    var name: String
    var lastURL: String? // 上次连通的地址，Bonjour 找不到时先试它
    /// 中转服务器地址和这台电脑在中转上的编号：在同一个 Wi-Fi 里连上时从电脑读来，出门连不上局域网时改走它
    var relayURL: String?
    var relayId: String?

    /// 经中转访问这台电脑的地址：https://中转/h/<编号>
    var relayBase: URL? {
        guard let u = relayURL, let id = relayId, !id.isEmpty, let base = URL(string: u), base.scheme == "https" || base.host == "127.0.0.1" else { return nil }
        return base.appendingPathComponent("h").appendingPathComponent(id)
    }
}

enum ConnectionState: Equatable {
    case demo // 没配对，演示数据
    case searching // 已配对，正在找电脑
    case connected
    case offline(String)
}

/// 已配对但用不了的具体原因：决定主屏状态行写什么、点开后给哪一步
enum ConnectionIssue: Equatable {
    case unreachable // 找不到或连不上电脑
    case pairingLost // 电脑不认这部手机了（401）
    case helperError // 电脑上的小助手出错（返回 500 之类）
    case helperTooOld // 电脑上的小助手太旧
    case phoneTooOld // 手机上的 Tokling 太旧

    /// 主屏状态行用的短句，一行放得下
    var short: String {
        switch self {
        case .unreachable: return String(localized: "连不上电脑 · 点这里看看", bundle: AppLang.bundle)
        case .pairingLost: return String(localized: "配对失效了 · 点这里重连", bundle: AppLang.bundle)
        case .helperError: return String(localized: "小助手出错了 · 点这里看看", bundle: AppLang.bundle)
        case .helperTooOld: return String(localized: "电脑上的小助手要更新", bundle: AppLang.bundle)
        case .phoneTooOld: return String(localized: "手机上的应用要更新", bundle: AppLang.bundle)
        }
    }

    /// 完整的一句话，设置页和排查卡片用
    var message: String {
        switch self {
        case .unreachable: return String(localized: "电脑没响应。看看小助手是不是开着、手机和电脑是不是同一个 Wi-Fi", bundle: AppLang.bundle)
        case .pairingLost: return String(localized: "这台电脑不认这部手机了（可能在电脑面板里点了「断开」）", bundle: AppLang.bundle)
        case .helperError: return String(localized: "电脑上的小助手出错了，在电脑上退出小助手再重新打开", bundle: AppLang.bundle)
        case .helperTooOld: return String(localized: "电脑上的小助手太旧了，需要更新", bundle: AppLang.bundle)
        case .phoneTooOld: return String(localized: "手机上的 Tokling 需要更新，到 App Store 更新", bundle: AppLang.bundle)
        }
    }

    /// 数据对不上时判断是哪边旧：小助手版本读不到或低于手机要求的最低版本，就是电脑旧；否则是手机旧
    static func versionMismatch(helperVersion: String?) -> ConnectionIssue {
        guard let v = helperVersion, Snapshot.compareVersions(v, Snapshot.minHelperVersion) >= 0 else { return .helperTooOld }
        return .phoneTooOld
    }
}

@MainActor
final class HelperClient: ObservableObject {
    /// 电脑发来的原始数据（全部服务）
    @Published private(set) var raw: Snapshot = DemoData.snapshot() {
        didSet { snapshot = ProviderPrefs.apply(raw) }
    }
    /// 按“服务显示和顺序”过滤排好的数据，界面都用这个
    @Published private(set) var snapshot: Snapshot = ProviderPrefs.apply(DemoData.snapshot())

    /// 改了服务开关或顺序后重新套一遍
    func reapplyProviderPrefs() { snapshot = ProviderPrefs.apply(raw) }
    @Published private(set) var state: ConnectionState = .demo
    @Published private(set) var found: [FoundHost] = []
    @Published private(set) var paired: PairedHost?
    /// 没连电脑、但在手机上填了 API Key：只显示真实的余额，不放演示数据
    @Published private(set) var lightMode = false
    @Published private(set) var refreshing = false
    /// 小助手 hello 里的能力清单（有 "control" 才显示遥控入口）；每次找到电脑时刷新。
    /// 电脑暂时连不上时先用上次存下的（capsLive 为 false），遥控入口还在，但不发遥控请求
    @Published private(set) var caps: Set<String> = []
    /// caps 是这次连上电脑、hello 读到的（true），还是上次存下的兜底（false）
    @Published private(set) var capsLive = false
    /// 遥控：取消配对时让它清掉这台电脑的密钥
    weak var control: ControlClient?
    /// hello 第一次没连上后的重试任务
    private var helloRetry: Task<Void, Never>?
    @Published var lastError: String?
    /// 已配对但用不了时的原因；连上了就清掉
    @Published private(set) var issue: ConnectionIssue?
    /// 手机没给 Tokling「本地网络」权限：局域网里什么都找不到
    @Published private(set) var localNetworkDenied = false
    /// 正在等确认的那台电脑是什么系统（"mac" / "win" / "other"），旧版小助手不告诉就是 nil
    @Published private(set) var pairingPlatform: String?
    /// hello 里读到的小助手版本，数据解不开时用它判断哪边旧
    private var helloVersion: String?
    /// 手动刷新后的一句话结果：拉到新的就说已更新，没拉到就说先显示旧的
    @Published var refreshNote: String?

    private var browser: NWBrowser?
    private var baseURL: URL?
    /// 现在走的是中转（手机不在电脑的 Wi-Fi 里）
    @Published private(set) var viaRelay = false
    /// 调试：启动参数 -forceRelay 1 时一记下中转地址就只走中转（模拟器、在家里测出门的情况）
    private let forceRelay: Bool = {
        #if DEBUG
        return UserDefaults.standard.bool(forKey: "forceRelay")
        #else
        return false
        #endif
    }()
    private var pollTask: Task<Void, Never>?
    /// 语言改了会换成带新 Accept-Language 的会话
    private let langSession = AppLang.Session { c in
        c.timeoutIntervalForRequest = 15
        c.timeoutIntervalForResource = 60
        c.waitsForConnectivity = false
    }
    private var session: URLSession { langSession.current }

    private static let pairedKey = "tokenpet.paired"
    /// 上次成功拿到的 caps，按电脑 id 存
    static func capsKey(_ hostId: String) -> String { "tokenpet.caps.\(hostId)" }

    /// 配对记录、caps 兜底存在哪里；测试传独立的 suite，不动真实的配对
    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        if let data = defaults.data(forKey: Self.pairedKey),
           let p = try? JSONDecoder().decode(PairedHost.self, from: data),
           Keychain.get(p.id) != nil {
            paired = p
            state = .searching
            if let s = p.lastURL { baseURL = URL(string: s) }
            caps = Self.cachedCaps(defaults, hostId: p.id)
        }
    }

    static func cachedCaps(_ defaults: UserDefaults, hostId: String) -> Set<String> {
        Set(defaults.stringArray(forKey: capsKey(hostId)) ?? [])
    }

    var isDemo: Bool { paired == nil }

    /// 没连电脑时取数：填了 Key 就直连官方余额接口，否则放演示数据
    func loadUnpaired() async {
        if DirectBalance.hasAnyKey {
            let s = await DirectBalance.snapshot()
            guard paired == nil else { return }
            lightMode = true
            raw = s
        } else {
            lightMode = false
            raw = DemoData.snapshot()
        }
    }

    /// 带令牌的请求，给会话事件流用；还没找到电脑时返回 nil
    func authorizedRequest(_ path: String, query: [URLQueryItem] = []) -> URLRequest? {
        guard let p = paired, let token = Keychain.get(p.id), let base = baseURL else { return nil }
        var c = URLComponents(url: base.appendingPathComponent(path), resolvingAgainstBaseURL: false)
        if !query.isEmpty { c?.queryItems = query }
        guard let url = c?.url else { return nil }
        var req = URLRequest(url: url)
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return req
    }

    // MARK: 发现

    func startBrowsing() {
        guard browser == nil else { return }
        let params = NWParameters.tcp
        let b = NWBrowser(for: .bonjourWithTXTRecord(type: "_tokenpet._tcp", domain: nil), using: params)
        b.browseResultsChangedHandler = { [weak self] results, _ in
            let hosts: [FoundHost] = results.compactMap { r in
                guard case let .service(name, _, _, _) = r.endpoint else { return nil }
                var id = name
                var display = name.replacingOccurrences(of: #"^(Tokling|TokenPet) "#, with: "", options: .regularExpression) // 老版本小助手的服务名前缀是 TokenPet
                if case let .bonjour(txt) = r.metadata {
                    if let v = txt["id"] { id = v }
                    if let v = txt["name"] { display = v }
                }
                return FoundHost(id: id, name: display, endpoint: r.endpoint)
            }
            Task { @MainActor in self?.foundChanged(hosts) }
        }
        b.stateUpdateHandler = { [weak self] st in
            Task { @MainActor in self?.browserStateChanged(st) }
        }
        b.start(queue: .main)
        browser = b
    }

    /// 搜索状态：被拒了「本地网络」权限时系统不报失败，只停在 waiting，这里单独接住
    private func browserStateChanged(_ st: NWBrowser.State) {
        switch st {
        case .ready:
            localNetworkDenied = false
            lastError = nil
        case let .waiting(err), let .failed(err):
            if Self.isPolicyDenied(err) {
                localNetworkDenied = true
            } else if case .failed = st {
                lastError = String(localized: "在局域网里找电脑时出错了。退出 Tokling 再打开试试", bundle: AppLang.bundle)
                browser?.cancel()
                browser = nil
            }
        default: break
        }
    }

    static func isPolicyDenied(_ err: NWError) -> Bool {
        if case let .dns(code) = err { return code == -65570 } // kDNSServiceErr_PolicyDenied
        return false
    }

    /// 从系统设置回来：权限可能刚打开，重新找一遍
    func restartBrowsingIfBlocked() {
        guard localNetworkDenied || browser == nil else { return }
        browser?.cancel()
        browser = nil
        startBrowsing()
    }

    /// 排查卡片里点「再试一次」：重新找电脑、重新取数
    func retryNow() async {
        restartBrowsingIfBlocked()
        if let p = paired, let h = found.first(where: { $0.id == p.id }) {
            await connect(to: h)
        } else {
            await fetchSnapshot(refresh: false)
        }
    }

    private func foundChanged(_ hosts: [FoundHost]) {
        found = hosts
        if !hosts.isEmpty { localNetworkDenied = false }
        if let p = paired, let h = hosts.first(where: { $0.id == p.id }), state != .connected || (viaRelay && !forceRelay) {
            Task { await connect(to: h) }
        }
    }

    /// 把 Bonjour 服务解析成 http://IP:端口
    private func resolve(_ endpoint: NWEndpoint) async -> URL? {
        await withCheckedContinuation { cont in
            let params = NWParameters.tcp
            if let ip = params.defaultProtocolStack.internetProtocol as? NWProtocolIP.Options {
                ip.version = .v4 // 只要 IPv4，免得拿到带网卡后缀的 IPv6 地址
            }
            let conn = NWConnection(to: endpoint, using: params)
            var done = false
            let finish: (URL?) -> Void = { url in
                guard !done else { return }
                done = true
                conn.cancel()
                cont.resume(returning: url)
            }
            conn.stateUpdateHandler = { st in
                switch st {
                case .ready:
                    if case let .hostPort(host, port) = conn.currentPath?.remoteEndpoint {
                        var h = "\(host)"
                        if let i = h.firstIndex(of: "%") { h = String(h[..<i]) }
                        if h.contains(":") { h = "[\(h)]" }
                        finish(URL(string: "http://\(h):\(port.rawValue)"))
                    } else { finish(nil) }
                case .failed, .cancelled: finish(nil)
                default: break
                }
            }
            conn.start(queue: .main)
            DispatchQueue.main.asyncAfter(deadline: .now() + 8) { finish(nil) }
        }
    }

    private func connect(to host: FoundHost) async {
        if forceRelay, viaRelay { return }
        guard let url = await resolve(host.endpoint) else { return }
        let wasRelay = viaRelay
        baseURL = url
        viaRelay = false
        // 从中转换回局域网：事件流要按新地址重连，当成刚找到电脑
        if wasRelay { state = .searching }
        await fetchSnapshot(refresh: false)
    }

    /// 局域网连不上时改走中转；电脑没开“出门在外也能连”、或者已经在走中转时返回 false
    private func switchToRelay() -> Bool {
        guard !viaRelay, let r = paired?.relayBase else { return false }
        baseURL = r
        viaRelay = true
        return true
    }

    /// 在局域网里连上后问一下电脑的中转地址，记下来出门用；电脑关了这个开关就忘掉
    private func syncRelayInfo() async {
        guard !viaRelay, caps.contains("relay"), let req = authorizedRequest("v1/relay"),
              let (data, resp) = try? await session.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return }
        struct Info: Decodable { var enabled: Bool; var url: String?; var id: String? }
        guard let info = try? JSONDecoder().decode(Info.self, from: data), var p = paired else { return }
        let url = info.enabled ? info.url : nil
        let id = info.enabled ? info.id : nil
        guard p.relayURL != url || p.relayId != id else { return }
        p.relayURL = url
        p.relayId = id
        savePaired(p)
        if forceRelay, p.relayBase != nil { Task { await fetchSnapshot(refresh: false) } }
    }

    /// GET /v1/hello（不要令牌）：读 caps。旧版没有 caps 就是空的。读完让遥控重新看一下状态（caps 没变也看：可能是断线后重新连上）。
    /// 第一次连不上时，重试放进独立任务（隔 3 秒，最多 3 次，同一时间只留一个），不卡住取数据
    private func fetchHello() async {
        helloRetry?.cancel()
        helloRetry = nil
        if await tryHello() {
            await control?.refreshStatus()
            return
        }
        helloRetry = Task { [weak self] in
            for _ in 0..<3 {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard let self, !Task.isCancelled else { return }
                if await self.tryHello() { break }
            }
            guard let self, !Task.isCancelled else { return }
            self.helloRetry = nil
            await self.control?.refreshStatus()
        }
    }

    /// 问一次 hello；连上了（不管支不支持）返回 true
    private func tryHello() async -> Bool {
        guard let base = baseURL else { return false }
        var req = URLRequest(url: base.appendingPathComponent("v1/hello"))
        req.timeoutInterval = 10
        guard let (data, resp) = try? await session.data(for: req), let code = (resp as? HTTPURLResponse)?.statusCode else { return false }
        if Task.isCancelled { return false }
        struct Hello: Decodable { var caps: [String]?; var appVersion: String? }
        let h = code == 200 ? try? JSONDecoder().decode(Hello.self, from: data) : nil
        helloVersion = h?.appVersion
        let c = Set(h?.caps ?? [])
        if c != caps { caps = c }
        if !capsLive { capsLive = true }
        if let p = paired { defaults.set(c.sorted(), forKey: Self.capsKey(p.id)) }
        return true
    }

    /// 遥控接口回了 unpaired：和令牌失效一样提示重新配对
    func tokenRejected() {
        issue = .pairingLost
        state = .offline(ConnectionIssue.pairingLost.message)
    }

    // MARK: 配对

    func pair(with host: FoundHost, code: String) async -> String? {
        guard let url = await resolve(host.endpoint) else { return unreachableText }
        return await pair(baseURL: url, code: code, fallbackName: host.name)
    }

    /// 手动输入地址配对（Bonjour 被路由器挡住时用）
    func pair(address: String, code: String) async -> String? {
        guard let url = Self.manualURL(address) else { return Self.badAddressText }
        return await pair(baseURL: url, code: code, fallbackName: url.host ?? String(localized: "computer.fallbackName", defaultValue: "电脑", bundle: AppLang.bundle))
    }

    private func pair(baseURL url: URL, code: String, fallbackName: String) async -> String? {
        var req = URLRequest(url: url.appendingPathComponent("v1/pair"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["code": code, "deviceName": Self.deviceName, "installId": Self.installId])
        do {
            let (data, resp) = try await session.data(for: req)
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            guard (resp as? HTTPURLResponse)?.statusCode == 200, let token = j["token"] as? String else {
                return j["error"] as? String ?? String(localized: "没配上。配对码可能输错了或过期了，在电脑的小助手面板里点「用配对码连接」重新拿一个", bundle: AppLang.bundle)
            }
            await finishPair(url: url, token: token, host: j["host"] as? [String: Any], fallbackName: fallbackName)
            return nil
        } catch {
            return unreachableText
        }
    }

    /// 连不上电脑时给用户看的话：没有「本地网络」权限时直接说权限，别让人去查 Wi-Fi
    private var unreachableText: String {
        localNetworkDenied ? Self.localNetworkText : ConnectionIssue.unreachable.message
    }

    static var localNetworkText: String { String(localized: "Tokling 没有「本地网络」权限，找不到电脑", bundle: AppLang.bundle) }
    static var badAddressText: String { String(localized: "地址只填数字和点，比如 192.168.1.18", bundle: AppLang.bundle) }

    /// 电脑确认框上那个同意按钮叫什么：Windows 是「是」，Mac 是「允许」
    static func confirmWord(_ platform: String?) -> String { platform == "win" ? String(localized: "是", bundle: AppLang.bundle) : String(localized: "允许", bundle: AppLang.bundle) }

    /// 确认框过期的提示
    static func expiredText(_ platform: String?) -> String {
        String(localized: "60 秒内没人点「\(confirmWord(platform))」，确认框可能被别的窗口挡住了，再点一次试试", bundle: AppLang.bundle)
    }

    // MARK: 点一下确认

    /// 点一下电脑：电脑上弹“允许 / 拒绝”，点允许就连上。返回 nil 表示成功，否则是给用户看的原因
    func requestPair(with host: FoundHost) async -> String? {
        guard let url = await resolve(host.endpoint) else { return unreachableText }
        return await requestPair(baseURL: url, fallbackName: host.name)
    }

    func requestPair(address: String) async -> String? {
        guard let url = Self.manualURL(address) else { return Self.badAddressText }
        return await requestPair(baseURL: url, fallbackName: url.host ?? String(localized: "computer.fallbackName", defaultValue: "电脑", bundle: AppLang.bundle))
    }

    private func requestPair(baseURL url: URL, fallbackName: String) async -> String? {
        var req = URLRequest(url: url.appendingPathComponent("v1/pair/request"))
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["deviceName": Self.deviceName, "installId": Self.installId])
        let id: String
        pairingPlatform = nil
        do {
            let (data, resp) = try await session.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
            if code == 404 { return String(localized: "这台电脑上的小助手版本旧，不支持点一下就连。先用下面的配对码连上，之后记得更新小助手", bundle: AppLang.bundle) }
            guard code == 200, let rid = j["id"] as? String else { return j["error"] as? String ?? ConnectionIssue.helperError.message }
            id = rid
            pairingPlatform = j["platform"] as? String
        } catch {
            return unreachableText
        }
        // 每秒问一次电脑：点了没有。电脑那边的框 60 秒后自己消失
        let statusURL = url.appendingPathComponent("v1/pair/request/\(id)")
        for _ in 0..<70 {
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            if Task.isCancelled { return String(localized: "已取消", bundle: AppLang.bundle) }
            guard let (data, _) = try? await session.data(from: statusURL),
                  let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                  let st = j["status"] as? String else { continue }
            switch st {
            case "pending": continue
            case "allow":
                guard let token = j["token"] as? String else { return String(localized: "配对失败", bundle: AppLang.bundle) }
                await finishPair(url: url, token: token, host: j["host"] as? [String: Any], fallbackName: fallbackName)
                return nil
            case "deny": return pairingPlatform == "win" ? String(localized: "电脑上点了「否」。想连的话再点一次电脑，这次点「是」", bundle: AppLang.bundle) : String(localized: "电脑上点了「拒绝」。想连的话再点一次电脑，这次点「允许」", bundle: AppLang.bundle)
            case "timeout": return Self.expiredText(pairingPlatform)
            default: return String(localized: "这次请求失效了，再点一次电脑试试", bundle: AppLang.bundle)
            }
        }
        return Self.expiredText(pairingPlatform)
    }

    static func manualURL(_ address: String) -> URL? {
        var a = address.trimmingCharacters(in: .whitespaces)
        // 只认 IP、主机名和端口这几种字符；中文句号、空格之类说明填错了
        let bare = a.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
        guard !bare.isEmpty, bare.range(of: #"^[A-Za-z0-9.\-:\[\]/]+$"#, options: .regularExpression) != nil else { return nil }
        if !a.hasPrefix("http") { a = "http://" + a }
        if URL(string: a)?.port == nil { a += ":47615" }
        return URL(string: a)
    }

    private func finishPair(url: URL, token: String, host: [String: Any]?, fallbackName: String) async {
        helloRetry?.cancel() // 换了电脑，旧的重试作废
        helloRetry = nil
        let p = PairedHost(id: host?["id"] as? String ?? fallbackName, name: host?["name"] as? String ?? fallbackName, lastURL: url.absoluteString)
        Keychain.set(token, for: p.id)
        savePaired(p)
        baseURL = url
        viaRelay = false
        state = .searching
        issue = nil
        // 取电脑上缓存好的那份，立刻有数据；完整刷新要几十秒，交给后面的轮询
        await fetchSnapshot(refresh: false)
        startPolling()
    }

    func unpair() {
        if let p = paired {
            Keychain.delete(p.id)
            control?.forgetKeys(hostId: p.id)
            defaults.removeObject(forKey: Self.capsKey(p.id))
        }
        helloRetry?.cancel()
        helloRetry = nil
        caps = []
        capsLive = false
        defaults.removeObject(forKey: Self.pairedKey)
        paired = nil
        baseURL = nil
        viaRelay = false
        state = .demo
        issue = nil
        raw = DemoData.snapshot()
        Task { await loadUnpaired() }
    }

    private func savePaired(_ p: PairedHost) {
        if paired?.id != p.id {
            // 换了电脑：先用这台上次存下的 caps，等 hello 再更新
            caps = Self.cachedCaps(defaults, hostId: p.id)
            capsLive = false
        }
        paired = p
        lightMode = false
        if let d = try? JSONEncoder().encode(p) { defaults.set(d, forKey: Self.pairedKey) }
    }

    /// 这台手机上 Tokling 的固定编号：重复配对同一台电脑时，电脑靠它认出是同一台手机，替换旧记录而不是再加一条
    private static var installId: String {
        let key = "pair.installId"
        if let v = UserDefaults.standard.string(forKey: key), !v.isEmpty { return v }
        let v = UUID().uuidString
        UserDefaults.standard.set(v, forKey: key)
        return v
    }

    private static var deviceName: String {
        #if canImport(UIKit)
        return UIDevice.current.name
        #else
        return Host.current().localizedName ?? "iPhone"
        #endif
    }

    // MARK: 取数据

    func startPolling() {
        startBrowsing()
        pollTask?.cancel()
        pollTask = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if self.paired == nil {
                    // 演示模式也让数字慢慢动一动；轻量模式按 Key 直连拉余额
                    await self.loadUnpaired()
                } else {
                    await self.fetchSnapshot(refresh: false)
                }
                try? await Task.sleep(nanoseconds: 60 * 1_000_000_000)
            }
        }
    }

    /// 换了界面语言：按新语言重新取一次（电脑给的文字、演示数据都跟着换），不让电脑去各家重新拉额度
    func reloadForLanguage() async {
        refreshNote = nil // 旧语言写的提示条不留
        if paired == nil { await loadUnpaired() } else { await fetchSnapshot(refresh: false) }
    }

    /// 让电脑立刻刷新一次再取回来
    func refreshNow() async {
        guard paired != nil else {
            refreshing = true
            try? await Task.sleep(nanoseconds: 300_000_000)
            await loadUnpaired()
            refreshing = false
            return
        }
        let before = snapshot
        let ok = await fetchSnapshot(refresh: true)
        refreshNote = Self.describeRefresh(ok: ok, before: before, after: snapshot)
    }

    static func describeRefresh(ok: Bool, before: Snapshot, after: Snapshot) -> String {
        let time = before.generatedDate.map { $0.formatted(date: .omitted, time: .shortened) } ?? String(localized: "上次", bundle: AppLang.bundle)
        guard ok else { return String(localized: "没连上电脑，先显示 \(time) 的数据", bundle: AppLang.bundle) }
        guard let r = after.refresh else { return String(localized: "已更新", bundle: AppLang.bundle) }
        if r.stale.isEmpty { return String(localized: "已更新到最新", bundle: AppLang.bundle) }
        let names = r.stale.prefix(2).joined(separator: String(localized: "、", bundle: AppLang.bundle)) + (r.stale.count > 2 ? String(localized: " 等", bundle: AppLang.bundle) : "")
        if r.fresh.isEmpty { return String(localized: "这次没拉到新额度，显示的还是之前的数据", bundle: AppLang.bundle) }
        return String(localized: "\(names) 这次没拉到新额度，其他已更新", bundle: AppLang.bundle)
    }

    /// 改电脑多久自动拉一次额度
    func setRefreshMinutes(_ m: Int) async -> String? {
        guard let p = paired, let token = Keychain.get(p.id), let base = baseURL else { return String(localized: "还没连上电脑", bundle: AppLang.bundle) }
        var req = URLRequest(url: base.appendingPathComponent("v1/settings"))
        req.httpMethod = "POST"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["refreshMinutes": m])
        guard let (data, resp) = try? await session.data(for: req) else { return String(localized: "连不上电脑", bundle: AppLang.bundle) }
        guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            return j?["error"] as? String ?? (((resp as? HTTPURLResponse)?.statusCode == 404) ? String(localized: "电脑上的小助手版本旧，先更新它", bundle: AppLang.bundle) : String(localized: "没改成", bundle: AppLang.bundle))
        }
        raw.refreshMinutes = m
        return nil
    }

    /// 让电脑把各家官方状态页查一遍（force 时不用 5 分钟缓存）。旧版小助手返回 nil
    func fetchStatus(force: Bool) async -> ServiceStatusReport? {
        if isDemo {
            try? await Task.sleep(nanoseconds: 600_000_000)
            return ServiceStatusReport(checkedAt: ISO8601DateFormatter().string(from: Date()), services: DemoData.serviceStatus())
        }
        guard var req = authorizedRequest("v1/status", query: force ? [URLQueryItem(name: "refresh", value: "1")] : []) else { return nil }
        req.timeoutInterval = 30
        guard let (data, resp) = try? await session.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200,
              let r = try? JSONDecoder().decode(ServiceStatusReport.self, from: data) else { return nil }
        raw.serviceStatus = r.services
        return r
    }

    /// 花费分析：最近 days 天（1 = 今天）按项目、按时间、按模型。旧版小助手返回 nil
    func fetchInsights(days: Int) async -> Insights? {
        if isDemo { return DemoData.insights(days: days) }
        guard var req = authorizedRequest("v1/insights", query: [URLQueryItem(name: "days", value: "\(days)")]) else { return nil }
        req.timeoutInterval = 30
        guard let (data, resp) = try? await session.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(Insights.self, from: data)
    }

    /// 某个额度窗口的历史采样，画消耗曲线用
    func fetchQuotaHistory(provider: String, window: QuotaWindow) async -> QuotaHistory? {
        if isDemo { return DemoData.quotaHistory(provider: provider, window: window) }
        guard var req = authorizedRequest("v1/history/quota", query: [URLQueryItem(name: "provider", value: provider), URLQueryItem(name: "window", value: window.id)]) else { return nil }
        req.timeoutInterval = 20
        guard let (data, resp) = try? await session.data(for: req), (resp as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(QuotaHistory.self, from: data)
    }

    /// 改电脑上的会话内容档位：tool / project / detail
    /// 开关某家服务：关掉后电脑不再取它的数（省请求、少被限流），打开马上刷一次。
    /// 返回 nil 表示电脑上也改好了；旧版小助手不认这个设置时返回原因，手机这边照样隐藏
    func setProviderEnabled(_ id: String, _ on: Bool) async -> String? {
        guard var req = authorizedRequest("v1/settings") else { return String(localized: "还没连上电脑", bundle: AppLang.bundle) }
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["enabled": [id: on]])
        guard let (data, resp) = try? await session.data(for: req) else { return String(localized: "连不上电脑", bundle: AppLang.bundle) }
        guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            return j?["error"] as? String ?? String(localized: "电脑上的小助手版本旧，只在手机上隐藏", bundle: AppLang.bundle)
        }
        await refreshNow()
        return nil
    }

    func setContentLevel(_ level: String) async -> String? {
        guard var req = authorizedRequest("v1/settings") else { return String(localized: "还没连上电脑", bundle: AppLang.bundle) }
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["contentLevel": level])
        guard let (data, resp) = try? await session.data(for: req) else { return String(localized: "连不上电脑", bundle: AppLang.bundle) }
        guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            return j?["error"] as? String ?? String(localized: "电脑上的小助手版本旧，先更新它", bundle: AppLang.bundle)
        }
        return nil
    }

    /// 接口拿不到档位的订阅（Antigravity）由用户选档位，电脑按档位算月费；改完马上拉一次新数据
    func setPlan(_ provider: String, _ plan: String?) async -> String? {
        guard var req = authorizedRequest("v1/settings") else { return String(localized: "还没连上电脑", bundle: AppLang.bundle) }
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["plans": [provider: plan.map { $0 as Any } ?? NSNull()]])
        guard let (data, resp) = try? await session.data(for: req) else { return String(localized: "连不上电脑", bundle: AppLang.bundle) }
        guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
            let j = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
            return j?["error"] as? String ?? String(localized: "电脑上的小助手版本旧，先更新它", bundle: AppLang.bundle)
        }
        await fetchSnapshot(refresh: false)
        return nil
    }

    private func setIssue(_ i: ConnectionIssue) {
        issue = i
        state = .offline(i.message)
    }

    /// 主屏和手表要提示的问题：连不上的原因，或者连上了但小助手版本太旧
    var effectiveIssue: ConnectionIssue? {
        if let issue { return issue }
        if state == .connected, Snapshot.compareVersions(raw.helperVersion ?? "0", Snapshot.minHelperVersion) < 0 { return .helperTooOld }
        return nil
    }

    @discardableResult
    private func fetchSnapshot(refresh: Bool, retried: Bool = false) async -> Bool {
        guard let p = paired, let token = Keychain.get(p.id) else { return false }
        if forceRelay, !viaRelay, p.relayBase != nil {
            _ = switchToRelay()
            state = .searching // 事件流按中转地址重连
        }
        guard let base = baseURL ?? (switchToRelay() ? baseURL : nil) else {
            state = .searching
            return false
        }
        var req = URLRequest(url: base.appendingPathComponent(refresh ? "v1/refresh" : "v1/snapshot"))
        req.httpMethod = refresh ? "POST" : "GET"
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if refresh { req.timeoutInterval = 60 }
        if refresh { refreshing = true }
        defer { if refresh { refreshing = false } }
        do {
            let (data, resp) = try await session.data(for: req)
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            if code == 401 {
                setIssue(.pairingLost)
                return false
            }
            // 中转回 502 / 503 / 504：电脑没连着中转（关机、断网、小助手没开），不是小助手出错
            if viaRelay, [502, 503, 504].contains(code) {
                issue = .unreachable
                state = .offline(String(localized: "在外网连不上 \(Privacy.host(p.name))。看看电脑是不是开着、能不能上网", bundle: AppLang.bundle))
                return false
            }
            guard code == 200 else {
                setIssue(.helperError)
                return false
            }
            let s: Snapshot
            do {
                s = try JSONDecoder().decode(Snapshot.self, from: data)
            } catch {
                // 数据解不开：问一下小助手版本，分清是电脑旧还是手机旧
                _ = await tryHello()
                setIssue(ConnectionIssue.versionMismatch(helperVersion: helloVersion))
                return false
            }
            raw = s
            let justFound = state != .connected
            state = .connected
            issue = nil
            if justFound {
                await fetchHello() // 刚找到电脑（或换了地址）：看看它支持什么
                await syncRelayInfo()
            }
            lastError = nil
            // 走中转时不改“上次连通的局域网地址”
            let lastURL = viaRelay ? p.lastURL : base.absoluteString
            if let cur = paired, cur.lastURL != lastURL || cur.name != s.host.name {
                var np = cur
                np.name = s.host.name
                np.lastURL = lastURL
                savePaired(np)
            }
            return true
        } catch {
            // 局域网连不上：电脑开了“出门在外也能连”就马上改走中转再试一次
            if !retried, !refresh, switchToRelay() {
                return await fetchSnapshot(refresh: refresh, retried: true)
            }
            issue = .unreachable
            state = .offline(viaRelay
                ? String(localized: "在外网连不上 \(Privacy.host(p.name))。看看电脑是不是开着、能不能上网", bundle: AppLang.bundle)
                : String(localized: "连不上 \(Privacy.host(p.name))。看看小助手是不是开着、手机和电脑是不是同一个 Wi-Fi", bundle: AppLang.bundle))
            // 地址可能变了（DHCP），交给 Bonjour 重新找
            if let h = found.first(where: { $0.id == p.id }) { Task { await connect(to: h) } }
            return false
        }
    }
}

// MARK: - 钥匙串

enum Keychain {
    private static let service = "com.tokling.ios.host-token"

    /// 钥匙串写不进去时（比如没签名的模拟器包）退回 UserDefaults，免得配对后令牌丢失
    private static func fallbackKey(_ account: String) -> String { "tokenpet.token.\(account)" }

    static func set(_ value: String, for account: String) {
        delete(account)
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
        ]
        if SecItemAdd(q as CFDictionary, nil) != errSecSuccess {
            UserDefaults.standard.set(value, forKey: fallbackKey(account))
        }
    }

    static func get(_ account: String) -> String? {
        if let v = keychainGet(account) { return v }
        return UserDefaults.standard.string(forKey: fallbackKey(account))
    }

    private static func keychainGet(_ account: String) -> String? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    /// 二进制值（遥控私钥、密钥）。只放钥匙串，写不进去也不退回 UserDefaults。
    /// 账户名约定：私钥 "control.priv.<hostId>"，密钥 "control.key.<hostId>"
    static func setData(_ value: Data, for account: String) {
        delete(account)
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecValueData as String: value,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        SecItemAdd(q as CFDictionary, nil)
    }

    static func getData(_ account: String) -> Data? {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess else { return nil }
        return out as? Data
    }

    static func delete(_ account: String) {
        let q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
        SecItemDelete(q as CFDictionary)
        UserDefaults.standard.removeObject(forKey: fallbackKey(account))
    }
}
