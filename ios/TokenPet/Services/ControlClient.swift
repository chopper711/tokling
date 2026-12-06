import Combine
import CryptoKit
import Foundation

/// 遥控：授权状态、申请流程、所有 /v1/control/* 请求。事件流的连接循环在 ControlFeed，界面只跟这里打交道。
/// 协议照 helper/scripts/fake-phone.ts：GET 的信封放 x-tp-env 头，POST / DELETE 的信封是请求体；
/// 成功回复是 res 信封，出错回复是明文 { error, code } 加状态码，按 code 处理（计划"协议上先定下来的事"第 8 条）
@MainActor
final class ControlClient: ObservableObject {
    enum State: Equatable {
        /// 小助手不支持遥控（hello 的 caps 里没有 control），或者没配对
        case unsupported
        /// 电脑上没打开遥控总开关
        case off
        /// 还没获准（或被收回了），要申请
        case notGranted
        /// 申请中：两边屏幕上核对这 4 位数字
        case enrolling(code: String)
        case granted(ControlScope)
    }

    @Published private(set) var state: State = .unsupported
    @Published private(set) var tools: [String: ToolInfo] = [:]
    /// 给人看的最近一个问题（申请失败、被收回、总开关关着…）；成功后清掉
    @Published private(set) var lastError: String?
    /// 遥控接口回了 unpaired（电脑上的配对失效了）：状态是 unsupported，但遥控页要说清楚是配对的问题
    @Published private(set) var pairingLost = false
    /// 点了「开始设置」，但电脑上的旧版小助手要先手动打开遥控（回了 notEnabled）：记下要申请的范围，
    /// 遥控页显示"去电脑上打开"并每 3 秒查一次，查到打开了就用它接着申请
    @Published private(set) var resumeScope: ControlScope?
    /// 申请被拒或没人点之后，电脑要求等一分钟才能再申请：这之前按钮禁用、显示倒计时
    @Published private(set) var cooldownUntil: Date?

    private unowned let helper: HelperClient
    /// 遥控页要用：配对失效时推到连接电脑的页面、连不上时重试、显示电脑端更新提示
    var helperClient: HelperClient { helper }
    private var cancellables: Set<AnyCancellable> = []
    private var enrollTask: Task<Void, Never>?
    /// 申请前的状态，取消或失败时回到这里（升级范围被拒时原来的授权还在）
    private var stateBeforeEnroll: State?
    private var offWatch: Task<Void, Never>?
    private var offWatchId: UUID?
    /// 密钥代数：每次存新密钥、删密钥都加一。事件流的请求记下造它时的代数，
    /// 回错误时代数已经变了，就说明错误针对的是旧密钥，不降级
    private var keyGen = 0
    private var eventsGen = 0
    /// 手机时间 - 电脑时间，从回复的 Date 头算；封信封时用电脑的时间，批准卡片的倒计时也用它换成手机时间
    private(set) var clockSkew: TimeInterval = 0
    /// 语言改了会换成带新 Accept-Language 的会话
    private let langSession = AppLang.Session { c in
        c.timeoutIntervalForRequest = 20
        c.timeoutIntervalForResource = 60
        c.waitsForConnectivity = false
    }
    private var session: URLSession { langSession.current }

    init(helper: HelperClient) {
        self.helper = helper
        helper.control = self
        // 没连电脑：一开始就是演示的"已获准"，不用等谁来刷新
        if isDemo { applyDemo() }
        // 配对状态变了：先回到"不支持"把上一台（或演示）的东西清掉，再按现在的情况查；
        // 找到电脑（hello 读完）由 HelperClient 直接调 refreshStatus
        helper.$paired
            .map { $0?.id }
            .removeDuplicates()
            .dropFirst()
            .sink { [weak self] _ in
                Task { @MainActor in
                    guard let self else { return }
                    self.cancelEnroll()
                    self.setState(.unsupported)
                    self.pairingLost = false
                    self.tools = [:]
                    self.lastError = nil
                    self.resumeScope = nil
                    self.cooldownUntil = nil
                    await self.refreshStatus()
                }
            }
            .store(in: &cancellables)
        // 填了 API Key 的轻量模式不放演示，切换时重新看一下
        helper.$lightMode
            .removeDuplicates()
            .dropFirst()
            .sink { [weak self] _ in Task { @MainActor in await self?.refreshStatus() } }
            .store(in: &cancellables)
    }

    // MARK: 演示

    /// 演示模式：没配对电脑（填了 API Key 的轻量模式不算），或者带了启动参数 -demoSessions（和 SessionFeed 一样，已配对的设备截图用）。
    /// 这时状态是假的"已获准、可以对话"，数据由 ControlFeed 在本地造，一个请求都不发
    var isDemo: Bool {
        ProcessInfo.processInfo.arguments.contains("-demoSessions") || (helper.isDemo && !helper.lightMode)
    }

    /// 演示、没配对、或者这次还没连上电脑（caps 是上次存下的兜底）：一个遥控请求都不发
    private var noRequests: Bool { isDemo || helper.isDemo || !helper.capsLive }

    /// 上次连上时这台电脑支持遥控，但现在还没连上：设置里的「遥控」入口留着，进去显示连不上
    var waitingForHelper: Bool { !isDemo && !helper.isDemo && helper.caps.contains("control") && !helper.capsLive }

    static let demoTools: [String: ToolInfo] = [
        "claude": ToolInfo(installed: true, version: "2.3.1"),
        "codex": ToolInfo(installed: true, version: "0.98.0"),
    ]

    /// 演示用的工具清单。调试包可以用启动参数 -demoTools none|partial 看"没装"时的装法提示（截图用）
    static var launchDemoTools: [String: ToolInfo] {
        #if DEBUG
        switch UserDefaults.standard.string(forKey: "demoTools") {
        case "none":
            return AgentTools.all.reduce(into: [:]) { $0[$1] = ToolInfo(installed: false) }
        case "partial":
            return ["claude": ToolInfo(installed: true, version: "2.3.1"), "codex": ToolInfo(installed: false),
                    "antigravity": ToolInfo(installed: false)]
        default: break
        }
        #endif
        return demoTools
    }

    nonisolated static var demoProjects: [ControlProject] {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: Date().addingTimeInterval(-s)) }
        // 两个工具各有自己用过的项目；scripts 是电脑面板里手动加的，两边都列
        return [
            ControlProject(id: "demo-my-app", name: "my-app", lastUsedAt: ago(180), tools: ["claude", "codex"]),
            ControlProject(id: "demo-tokling", name: "tokling", lastUsedAt: ago(1500), tools: ["claude"]),
            ControlProject(id: "demo-video-studio", name: "video-studio", lastUsedAt: ago(3 * 3600), tools: ["codex"]),
            ControlProject(id: "demo-blog", name: "blog", lastUsedAt: ago(2 * 86400), tools: ["claude"]),
            ControlProject(id: "demo-scripts", name: "scripts", lastUsedAt: nil, tools: [], manual: true),
        ]
    }

    private func applyDemo() {
        cancelEnroll()
        tools = Self.launchDemoTools
        lastError = nil
        setState(.granted(.full))
    }

    // MARK: 钥匙串

    private var hostId: String? { helper.paired?.id }
    private static func privAccount(_ hostId: String) -> String { "control.priv.\(hostId)" }
    private static func keyAccount(_ hostId: String) -> String { "control.key.\(hostId)" }

    private func loadKeyData() -> Data? {
        guard let id = hostId, let d = Keychain.getData(Self.keyAccount(id)), d.count == 32 else { return nil }
        return d
    }

    private func loadKey() -> SymmetricKey? { loadKeyData().map { SymmetricKey(data: $0) } }

    /// 删掉某台电脑的遥控私钥和密钥
    func forgetKeys(hostId: String) {
        Keychain.delete(Self.privAccount(hostId))
        Keychain.delete(Self.keyAccount(hostId))
        keyGen += 1
    }

    /// 失败的那次请求用的密钥还是不是钥匙串里现在这把。不是（比如升级授权后存了新密钥，旧请求的 403 才回来），
    /// 这个错误就和现在的授权无关，不能删密钥、不能降级
    nonisolated static func keyStillCurrent(used: Data, current: Data?) -> Bool {
        current == used
    }

    private var isEnrolling: Bool {
        if case .enrolling = state { return true }
        return false
    }

    // MARK: 状态

    /// GET /v1/control：只要令牌不要信封。caps 里没有 control 时是 unsupported
    func refreshStatus() async {
        await checkStatus(retry: true)
    }

    /// retry：回复回来时密钥代数变了（期间申请刚被允许、存了新密钥），这份回复已经过时，再查一次
    private func checkStatus(retry: Bool) async {
        if isDemo {
            applyDemo()
            return
        }
        guard !noRequests, helper.caps.contains("control") else {
            cancelEnroll()
            setState(.unsupported)
            tools = [:]
            return
        }
        guard let req = helper.authorizedRequest("v1/control") else { return }
        let gen = keyGen
        guard let (data, resp) = try? await session.data(for: req), let http = resp as? HTTPURLResponse else { return }
        noteClock(http)
        if keyGen != gen {
            // 不删、不降级；再查一次以现在的密钥为准
            if retry { await checkStatus(retry: false) }
            return
        }
        guard http.statusCode == 200 else {
            let e = ControlError.parse(status: http.statusCode, data: data)
            if http.statusCode == 404 { setState(.unsupported) } else { apply(e) }
            return
        }
        guard let s = try? JSONDecoder().decode(ControlStatus.self, from: data) else { return }
        tools = s.allTools
        AgentTools.update(s.toolList)
        if case .enrolling = state { return }   // 申请的结果由申请流程自己定
        if !s.granted {
            // 先按"未获准"处理：本地密钥已经没用了
            if let id = hostId { forgetKeys(hostId: id) }
            setState(s.enabled ? .notGranted : .off)
        } else if !s.enabled {
            setState(.off)
        } else if loadKey() == nil {
            // 电脑认这台手机，但手机上的密钥没了（重装、钥匙串被清）：只能重新申请
            setState(.notGranted)
        } else {
            setState(.granted(s.scope ?? .approve))
            lastError = nil
        }
    }

    private func setState(_ s: State) {
        if state != s { state = s }
        if s != .unsupported, pairingLost { pairingLost = false }
        // 已经获准了，就不用再等电脑上打开遥控
        if case .granted = s, resumeScope != nil { resumeScope = nil }
        // 总开关关着：每 30 秒看一次，开了就恢复
        if s == .off {
            guard offWatch == nil else { return }
            let token = UUID()
            offWatchId = token
            offWatch = Task { [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(nanoseconds: 30_000_000_000)
                    guard let self, !Task.isCancelled, self.state == .off else { break }
                    await self.refreshStatus()
                }
                // 只清自己：期间可能已经被停掉、又起了一个新的
                if let self, self.offWatchId == token {
                    self.offWatch = nil
                    self.offWatchId = nil
                }
            }
        } else {
            offWatch?.cancel()
            offWatch = nil
            offWatchId = nil
        }
    }

    // MARK: 申请

    /// 申请 → 显示核对数字 → 每秒问一次电脑，直到有结果。可以用 cancelEnroll() 取消
    func enroll(scope: ControlScope) async {
        guard !noRequests, helper.caps.contains("control") else { return }
        guard enrollTask == nil else { return }
        let t = Task { await self.runEnroll(scope: scope) }
        enrollTask = t
        await t.value
        if enrollTask == t { enrollTask = nil }
    }

    /// 不再等电脑上打开遥控（用户点了取消，或者离开了遥控页）
    func clearResume() {
        resumeScope = nil
    }

    func cancelEnroll() {
        guard let t = enrollTask else { return }
        enrollTask = nil
        t.cancel()
        if case .enrolling = state { setState(stateBeforeEnroll ?? .notGranted) }
        stateBeforeEnroll = nil
    }

    private func runEnroll(scope: ControlScope) async {
        guard let id = hostId, var req = helper.authorizedRequest("v1/control/enroll") else {
            lastError = String(localized: "还没连上电脑。确认电脑开着、和手机连着同一个 Wi-Fi，再点一次。", bundle: AppLang.bundle)
            return
        }
        let upgrading = state == .granted(.approve)
        stateBeforeEnroll = state
        lastError = nil
        resumeScope = nil
        let kp = ControlCrypto.newKeyPair()
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["pub": kp.pub, "scope": scope.rawValue])
        let helperPub: String
        let enrollId: String
        do {
            let (data, resp) = try await session.data(for: req)
            let http = resp as? HTTPURLResponse
            let status = http?.statusCode ?? 0
            if let http { noteClock(http) }
            guard status == 200 else {
                if Task.isCancelled { return }
                let e = ControlError.parse(status: status, data: data)
                apply(e)
                if e.code == "notEnabled" || status == 409 {
                    // 旧版小助手：要先在电脑上手动打开遥控。页面改成"去电脑上打开"，打开后接着申请
                    if state == .notGranted { setState(.off) }
                    lastError = nil
                    resumeScope = scope
                    return
                }
                if e.code == "cooldown", (cooldownUntil ?? .distantPast) < Date() {
                    // 不知道电脑上是什么时候拒的（比如手机重启过），按最长的一分钟算
                    cooldownUntil = Date().addingTimeInterval(Self.cooldownSec)
                }
                lastError = Self.enrollErrorText(code: e.code, message: e.message, upgrading: upgrading) ?? lastError
                return
            }
            struct R: Decodable { var id: String; var pub: String }
            let r = try JSONDecoder().decode(R.self, from: data)
            enrollId = r.id
            helperPub = r.pub
        } catch {
            if !Task.isCancelled { lastError = Self.enrollFailureText("offline", upgrading: upgrading) }
            return
        }
        // 手机这边：自己的私钥 + 小助手的公钥；盐的顺序固定是 手机公钥、小助手公钥
        let secret: ControlSecret
        do {
            secret = try ControlCrypto.derive(myPriv: kp.priv, helperPub: helperPub, phonePub: kp.pub)
        } catch {
            lastError = String(localized: "电脑回的数据手机看不懂，这次没开成。把电脑上的 Tokling 更新到最新版再试。", bundle: AppLang.bundle)
            return
        }
        if Task.isCancelled { return }
        setState(.enrolling(code: secret.code))

        // 每秒问一次：pending 继续，allow 成功，别的（包括 404 申请没了）都算失败
        var result = "timeout"
        var netFailures = 0
        let deadline = Date().addingTimeInterval(11 * 60)   // 小助手那边申请 10 分钟作废
        while Date() < deadline {
            try? await Task.sleep(nanoseconds: 1_000_000_000)
            if Task.isCancelled { return }
            guard let r = helper.authorizedRequest("v1/control/enroll/\(Self.segment(enrollId))") else { result = "lost"; break }
            guard let (data, resp) = try? await session.data(for: r), let http = resp as? HTTPURLResponse else {
                netFailures += 1
                if netFailures >= 10 { result = "lost"; break }
                continue
            }
            netFailures = 0
            if Task.isCancelled { return }
            let st = http.statusCode == 200
                ? ((try? JSONSerialization.jsonObject(with: data)) as? [String: Any])?["status"] as? String ?? "timeout"
                : "timeout"
            if st == "pending" { continue }
            result = st
            break
        }
        if Task.isCancelled { return }
        guard result == "allow" else {
            setState(stateBeforeEnroll ?? .notGranted)
            stateBeforeEnroll = nil
            // 被拒和没人点，电脑都要求等一分钟才能再申请；断开的不一定，不拦
            if result != "lost" { cooldownUntil = Date().addingTimeInterval(Self.cooldownSec) }
            lastError = Self.enrollFailureText(result, upgrading: upgrading)
            return
        }
        // 等确认期间换了电脑（取消配对又配了别的）：这个结果不属于现在这台，丢掉
        guard hostId == id else {
            stateBeforeEnroll = nil
            setState(helper.isDemo || !helper.caps.contains("control") ? .unsupported : .notGranted)
            return
        }
        // 存私钥和密钥；钥匙串写失败是静默的，读回来确认
        let keyData = secret.key.withUnsafeBytes { Data($0) }
        Keychain.setData(kp.priv, for: Self.privAccount(id))
        Keychain.setData(keyData, for: Self.keyAccount(id))
        keyGen += 1
        guard Keychain.getData(Self.privAccount(id)) == kp.priv, Keychain.getData(Self.keyAccount(id)) == keyData else {
            forgetKeys(hostId: id)
            setState(.notGranted)
            stateBeforeEnroll = nil
            lastError = String(localized: "手机没能把遥控存下来，这次没开成。重启手机后再点一次。", bundle: AppLang.bundle)
            return
        }
        stateBeforeEnroll = nil
        lastError = nil
        cooldownUntil = nil
        setState(.granted(scope))
    }

    // MARK: 申请出错时给人看的话

    /// 电脑上拒绝 / 没人点之后要等多久才能再申请（小助手的 DENY_COOLDOWN_MS）
    nonisolated static let cooldownSec: TimeInterval = 60

    /// 申请按钮叫什么：已经能批准、在升级时是「升级为可以对话」，其余是「开始设置」
    nonisolated static func retryButton(upgrading: Bool) -> String {
        upgrading ? String(localized: "「升级为可以对话」", bundle: AppLang.bundle) : String(localized: "「开始设置」", bundle: AppLang.bundle)
    }

    /// 申请没成（等过电脑确认之后，或者压根没连上）：说清楚现在怎样、接下来做什么
    nonisolated static func enrollFailureText(_ result: String, upgrading: Bool) -> String {
        let btn = retryButton(upgrading: upgrading)
        switch result {
        case "deny":
            return String(localized: "电脑上点了「拒绝」，这次没开成。要用的话，等一分钟再点\(btn)，然后在电脑上点「允许」。", bundle: AppLang.bundle)
        case "lost":
            return String(localized: "等确认时和电脑断开了，这次没开成。确认电脑开着、和手机连着同一个 Wi-Fi，再点\(btn)。", bundle: AppLang.bundle)
        case "offline":
            return String(localized: "连不上电脑。确认电脑开着、Tokling 在运行、和手机连着同一个 Wi-Fi，再点\(btn)。", bundle: AppLang.bundle)
        default:
            return String(localized: "电脑上的确认框一直没人点，已经作废了。等一分钟再点\(btn)，然后马上去电脑上点「允许」。", bundle: AppLang.bundle)
        }
    }

    /// 申请请求直接被电脑挡回来（还没弹确认框）时的话；nil = 用原来的错误文字
    nonisolated static func enrollErrorText(code: String?, message: String, upgrading: Bool) -> String? {
        let btn = retryButton(upgrading: upgrading)
        switch code {
        case "busy":
            return String(localized: "电脑上已经有一个确认框在等人点。先到电脑上把它点掉（允许或拒绝都行），再回来点\(btn)。", bundle: AppLang.bundle)
        case "cooldown":
            return String(localized: "刚才的申请没通过，电脑要求等一分钟才能再申请。倒计时结束后再点\(btn)。", bundle: AppLang.bundle)
        case "unpaired":
            return nil   // apply 里已经写了配对失效的话，页面也会换成"重新连接电脑"
        case "badRequest":
            return String(localized: "电脑没听懂这次申请，可能是电脑上的 Tokling 版本和手机对不上。两边都更新到最新版再试。", bundle: AppLang.bundle)
        default:
            let m = message.trimmingCharacters(in: CharacterSet(charactersIn: "。！，, "))
            if m.isEmpty { return String(localized: "这次没开成，过一会儿再点\(btn)。", bundle: AppLang.bundle) }
            // 电脑的原话里已经说了"再试"就不重复
            return m.contains("再") || m.lowercased().contains("again") ? String(localized: "这次没开成：\(m)。", bundle: AppLang.bundle) : String(localized: "这次没开成：\(m)。过一会儿再点\(btn)。", bundle: AppLang.bundle)
        }
    }

    /// 手机这边放弃授权：只删本地密钥（电脑上的授权记录在电脑的面板里收回）
    func revoke() async {
        if isDemo { return }   // 演示里没有密钥可删，入口也不显示
        cancelEnroll()
        lastError = nil   // 旧的错误（比如"电脑上收回了…"）和放弃授权后的页面无关
        if let id = hostId { forgetKeys(hostId: id) }
        if helper.isDemo || !helper.caps.contains("control") { setState(.unsupported) } else { setState(.notGranted) }
    }

    // MARK: 接口

    private struct OK: Decodable { var ok: Bool; var error: String? }

    func approvals() async throws -> [Approval] {
        if noRequests { return [] }
        struct R: Decodable { var approvals: [Approval] }
        return try await call("GET", "/v1/control/approvals", as: R.self).approvals
    }

    /// allow / deny / allowSession。返回 false = 已经被别处处理了（HTTP 200 的 {ok:false}），卡片直接消失
    func decide(_ id: String, _ decision: String) async throws -> Bool {
        if noRequests { throw ControlError.demo }
        return try await call("POST", "/v1/control/approvals/\(Self.segment(id))", body: ["decision": decision], as: OK.self).ok
    }

    /// 电脑上的小助手有没有某个能力（chatPicker / chatAdopt…）；演示里全都有
    func has(_ cap: String) -> Bool {
        ChatCaps.has(cap, caps: helper.caps, isDemo: isDemo)
    }

    /// tool 不为 nil 且小助手有 chatPicker 时按工具要；否则照旧要全部
    func projects(tool: String? = nil) async throws -> [ControlProject] {
        if isDemo { return Self.demoProjects }
        if noRequests { return [] }
        struct R: Decodable { var projects: [ControlProject] }
        let q = tool.flatMap { has(ChatCaps.picker) ? [URLQueryItem(name: "tool", value: $0)] : nil } ?? []
        return try await call("GET", "/v1/control/projects", query: q, as: R.self).projects
    }

    /// 某个工具能用的模型；失败时小助手回 { models: [], error }，连不上时这里抛错
    func models(tool: String) async throws -> ControlModelList {
        if isDemo { return ControlDemo.models(tool) }
        if noRequests { return .empty }
        return try await call("GET", "/v1/control/models", query: [URLQueryItem(name: "tool", value: tool)],
                              as: ControlModelList.self, timeout: 25)
    }

    /// 某个项目里电脑上最近的会话
    func history(tool: String, projectId: String) async throws -> [PCHistoryItem] {
        if isDemo { return ControlDemo.history(tool: tool, projectId: projectId) }
        if noRequests { return [] }
        struct R: Decodable { var sessions: [PCHistoryItem] }
        let q = [URLQueryItem(name: "tool", value: tool), URLQueryItem(name: "projectId", value: projectId)]
        return try await call("GET", "/v1/control/history", query: q, as: R.self).sessions
    }

    /// 电脑上某个会话最近的对话（只读，不接管）：before 之前（不含）最近 limit 条；演示里用假的，不发请求
    func pcHistory(key: String, title: String = "", limit: Int = PCHistoryFlow.pageSize, before: Int? = nil) async throws -> PCHistoryPage {
        if isDemo {
            let tool = key.hasPrefix("codex") ? "codex" : "claude"
            return PCHistoryFlow.page(ControlDemo.pcTranscript(tool: tool, title: title), limit: limit, before: before)
        }
        if noRequests { throw ControlError.demo }
        var q = [URLQueryItem(name: "limit", value: "\(limit)")]
        if let before { q.append(URLQueryItem(name: "before", value: "\(before)")) }
        return try await call("GET", "/v1/control/history/" + Self.segment(key) + "/items", query: q, as: PCHistoryPage.self, timeout: 30)
    }

    /// 接管前先问：这个会话在电脑上是用什么开的。演示里用假的，不发请求
    func adoptInfo(key: String) async throws -> AdoptInfo {
        if isDemo { return ControlDemo.adoptInfo(key: key) }
        if noRequests { throw ControlError.demo }
        return try await call("GET", "/v1/control/adopt/info", query: [URLQueryItem(name: "key", value: key)], as: AdoptInfo.self)
    }

    /// 接着聊电脑上的会话。窗口还开着（旧版）/ Codex 写锁被占（新版）又没带 fork 时抛 409 sessionOpen
    func adopt(key: String, text: String, clientMsgId: String, mode: String, model: String?, effort: String?,
               fork: Bool) async throws -> ManagedChat {
        if noRequests { throw ControlError.demo }
        struct R: Decodable { var session: ManagedChat }
        var body: [String: Any] = ["key": key, "text": text, "clientMsgId": clientMsgId, "mode": mode]
        if let model { body["model"] = model }
        if let effort { body["effort"] = effort }
        if fork { body["fork"] = true }
        return try await call("POST", "/v1/control/sessions/adopt", body: body, as: R.self, timeout: 60).session
    }

    func chats() async throws -> [ManagedChat] {
        if noRequests { return [] }
        struct R: Decodable { var sessions: [ManagedChat] }
        return try await call("GET", "/v1/control/sessions", as: R.self).sessions
    }

    /// tool：claude / codex；mode：ask / edits / bypass
    /// clientMsgId 不传就自己生成
    /// model / effort 不传 = 跟电脑上平时一样
    func startChat(tool: String, projectId: String, mode: String, text: String, clientMsgId: String? = nil,
                   model: String? = nil, effort: String? = nil) async throws -> ManagedChat {
        if noRequests { throw ControlError.demo }
        struct R: Decodable { var session: ManagedChat }
        var body: [String: Any] = ["tool": tool, "projectId": projectId, "mode": mode, "text": text, "clientMsgId": clientMsgId ?? UUID().uuidString]
        if let model { body["model"] = model }
        if let effort { body["effort"] = effort }
        return try await call("POST", "/v1/control/sessions", body: body, as: R.self, timeout: 60).session
    }

    func send(_ key: String, text: String, clientMsgId: String, model: String? = nil, effort: String? = nil, mode: String? = nil) async throws {
        if noRequests { throw ControlError.demo }
        var body: [String: Any] = ["text": text, "clientMsgId": clientMsgId]
        if let model { body["model"] = model }
        if let effort { body["effort"] = effort }
        if let mode { body["mode"] = mode }
        _ = try await call("POST", Self.sessionPath(key, "/messages"), body: body, as: OK.self)
    }

    func interrupt(_ key: String) async throws {
        if noRequests { throw ControlError.demo }
        _ = try await call("POST", Self.sessionPath(key, "/interrupt"), as: OK.self)
    }

    func deleteChat(_ key: String) async throws {
        if noRequests { throw ControlError.demo }
        _ = try await call("DELETE", Self.sessionPath(key), as: OK.self)
    }

    /// 一个对话里 n 大于 after 的消息；last 是目前最后一条的 n
    func items(_ key: String, after: Int?) async throws -> (items: [ChatItem], last: Int) {
        if noRequests { return ([], 0) }
        struct R: Decodable { var items: [ChatItem]; var last: Int }
        let q = after.map { [URLQueryItem(name: "after", value: "\($0)")] } ?? []
        let r = try await call("GET", Self.sessionPath(key, "/messages"), query: q, as: R.self)
        return (r.items, r.last)
    }

    // MARK: 事件流（连接循环在 ControlFeed）

    /// 封好信封的事件流（SSE）或长轮询请求；演示模式、没获准、没找到电脑时是 nil。每次连接都重新调一次
    func eventsRequest(since: Int64?, poll: Bool) -> URLRequest? {
        guard !noRequests, let key = loadKey() else { return nil }
        let path = poll ? "/v1/control/events/poll" : "/v1/control/events"
        var q: [URLQueryItem] = []
        if let since { q.append(URLQueryItem(name: "since", value: "\(since)")) }
        if poll { q.append(URLQueryItem(name: "wait", value: "25")) }
        guard var req = request("GET", path, query: q, plain: Data("{}".utf8), key: key) else { return nil }
        eventsGen = keyGen
        if poll {
            req.timeoutInterval = 40
        } else {
            req.setValue("text/event-stream", forHTTPHeaderField: "Accept")
            req.timeoutInterval = 60   // 15 秒一个心跳，60 秒没字节就算断了
        }
        return req
    }

    /// 拆一条 SSE 的 data（evt 方向的信封 JSON）。control 事件顺手更新授权状态
    func openEvent(_ data: Data, path: String) throws -> ControlEvent {
        guard let key = loadKey() else { throw ControlError(code: "notGranted", message: String(localized: "这台手机还没开通遥控。到「设置 → 遥控」里点「开始设置」。", bundle: AppLang.bundle), status: 0) }
        let e = try Self.openEvent(data, key: key, path: path)
        if case let .control(enabled, granted) = e.kind { applyControl(enabled: enabled, granted: granted) }
        return e
    }

    /// 拆长轮询的回复（res 方向的信封）
    func openPoll(_ data: Data, path: String) throws -> ControlPoll {
        guard let key = loadKey() else { throw ControlError(code: "notGranted", message: String(localized: "这台手机还没开通遥控。到「设置 → 遥控」里点「开始设置」。", bundle: AppLang.bundle), status: 0) }
        let env = try JSONDecoder().decode(ControlEnvelope.self, from: data)
        let plain = try ControlCrypto.open(env, key: key, dir: .res, method: "GET", path: path)
        let p = try JSONDecoder().decode(ControlPoll.self, from: plain)
        if case let .events(_, evs) = p {
            for e in evs { if case let .control(enabled, granted) = e.kind { applyControl(enabled: enabled, granted: granted) } }
        }
        return p
    }

    /// 事件流 / 长轮询回了非 2xx：解出错误并按 code 更新状态，返回给 ControlFeed 决定怎么重连
    /// 造请求之后密钥换过（代数变了），说明错误针对的是旧密钥：不降级，Feed 照常重连就会用上新密钥
    func handleFailure(status: Int, data: Data) async -> ControlError {
        let e = ControlError.parse(status: status, data: data)
        let stale = eventsGen != keyGen
        if !stale, Self.onFailure(code: e.code, verifying: false) == .verify {
            // 先用同一把密钥复核一次，别因为一次偶然的解不开就把密钥删了
            if await verifyKey() == .keepKey { return ControlError(code: e.code, message: Self.notAcceptedMessage, status: e.status) }
        }
        apply(e, staleKey: stale || eventsGen != keyGen)
        return e
    }

    nonisolated static func openEvent(_ data: Data, key: SymmetricKey, path: String) throws -> ControlEvent {
        let env = try JSONDecoder().decode(ControlEnvelope.self, from: data)
        let plain = try ControlCrypto.open(env, key: key, dir: .evt, method: "GET", path: path)
        return try JSONDecoder().decode(ControlEvent.self, from: plain)
    }

    private func applyControl(enabled: Bool, granted: Bool) {
        if isEnrolling { return }   // 申请的结果由申请流程自己定
        if !granted {
            if let id = hostId { forgetKeys(hostId: id) }
            setState(enabled ? .notGranted : .off)
            lastError = String(localized: "电脑上停掉了这台手机的遥控。要继续用，点「开始设置」重新开通。", bundle: AppLang.bundle)
        } else if !enabled {
            setState(.off)
            lastError = String(localized: "电脑上把遥控关掉了。要继续用，点「开始设置」，电脑上点「允许」就会重新打开。", bundle: AppLang.bundle)
        } else if case .off = state {
            Task { await refreshStatus() }
        }
    }

    // MARK: badEnvelope 复核

    /// 请求回了错误之后下一步怎么走
    enum FailureStep: Equatable {
        /// 回的是 badEnvelope：先用同一把密钥发一个最简单的请求复核
        case verify
        /// 照原逻辑按 code 处理
        case asIs
    }

    /// 复核的结果
    enum VerifyOutcome: Equatable {
        /// 密钥没问题：不删，把原请求的错误抛回去让用户重试
        case keepKey
        /// 密钥确实不认了：删密钥、回到未获准
        case forgetKey
    }

    static var notAcceptedMessage: String { String(localized: "电脑这次没接受，再试一次。", bundle: AppLang.bundle) }

    /// badEnvelope 才复核；复核请求自己回 badEnvelope 不再复核（防递归），照原逻辑处理
    nonisolated static func onFailure(code: String?, verifying: Bool) -> FailureStep {
        code == "badEnvelope" && !verifying ? .verify : .asIs
    }

    /// 复核成功 → 留着密钥；复核也回 badEnvelope 或 notGranted → 删；连不上、忙之类说明不了密钥坏了 → 留着
    nonisolated static func afterVerify(succeeded: Bool, code: String?) -> VerifyOutcome {
        if succeeded { return .keepKey }
        return code == "badEnvelope" || code == "notGranted" ? .forgetKey : .keepKey
    }

    /// 用钥匙串里现在这把密钥发 GET /v1/control/approvals。复核请求失败时 call 里已经按原逻辑处理过了
    private func verifyKey() async -> VerifyOutcome {
        struct R: Decodable { var approvals: [Approval] }
        do {
            _ = try await call("GET", "/v1/control/approvals", as: R.self, verifying: true)
            return Self.afterVerify(succeeded: true, code: nil)
        } catch let e as ControlError {
            return Self.afterVerify(succeeded: false, code: e.code)
        } catch {
            return Self.afterVerify(succeeded: false, code: nil)
        }
    }

    // MARK: 公共部分

    /// 封信封 → 发 → 拆回复 → 按 code 处理。expired 重新对时、replay 重新封，各重试一次。
    /// badEnvelope 先复核再决定删不删密钥；verifying 表示这就是复核请求，不再复核
    private func call<T: Decodable>(_ method: String, _ path: String, query: [URLQueryItem] = [],
                                    body: [String: Any]? = nil, as: T.Type, timeout: TimeInterval = 20,
                                    verifying: Bool = false) async throws -> T {
        var retried = false
        while true {
            guard let keyData = loadKeyData() else {
                let e = ControlError(code: "notGranted", message: String(localized: "这台手机还没开通遥控。到「设置 → 遥控」里点「开始设置」。", bundle: AppLang.bundle), status: 0)
                apply(e)
                throw e
            }
            let key = SymmetricKey(data: keyData)
            let plain = (try? JSONSerialization.data(withJSONObject: body ?? [:])) ?? Data("{}".utf8)
            guard var req = request(method, path, query: query, plain: plain, key: key) else { throw ControlError.offline }
            req.timeoutInterval = timeout
            let data: Data
            let http: HTTPURLResponse
            do {
                let (d, r) = try await session.data(for: req)
                guard let h = r as? HTTPURLResponse else { throw ControlError.offline }
                data = d
                http = h
            } catch let e as ControlError {
                throw e
            } catch {
                throw ControlError(code: nil, message: String(localized: "连不上电脑。确认电脑开着、和手机连着同一个 Wi-Fi，再试一次。", bundle: AppLang.bundle), status: 0)
            }
            let prevSkew = clockSkew
            noteClock(http)
            if (200..<300).contains(http.statusCode) {
                do {
                    let env = try JSONDecoder().decode(ControlEnvelope.self, from: data)
                    let out = try ControlCrypto.open(env, key: key, dir: .res, method: method, path: path)
                    return try JSONDecoder().decode(T.self, from: out)
                } catch {
                    throw ControlError(code: nil, message: String(localized: "手机看不懂电脑的回复，可能是电脑上的 Tokling 版本和手机对不上。两边都更新到最新版再试。", bundle: AppLang.bundle), status: http.statusCode)
                }
            }
            let e = ControlError.parse(status: http.statusCode, data: data)
            if !retried, e.code == "replay" {
                retried = true
                continue
            }
            if !retried, e.code == "expired" {
                retried = true
                // 这条回复的 Date 头已经更新了时间差；没带 Date 头就另外对一次
                if clockSkew == prevSkew { await syncClock() }
                continue
            }
            if Self.keyStillCurrent(used: keyData, current: loadKeyData()),
               Self.onFailure(code: e.code, verifying: verifying) == .verify,
               await verifyKey() == .keepKey {
                throw ControlError(code: e.code, message: Self.notAcceptedMessage, status: e.status)
            }
            apply(e, staleKey: !Self.keyStillCurrent(used: keyData, current: loadKeyData()))
            throw e
        }
    }

    /// 按 code 更新状态（第 8 条）；busy / cooldown / rateLimited / notFound / badRequest / agentFailed 只抛给调用方显示
    /// staleKey：失败的请求用的是旧密钥（已经换过了），授权相关的错误就不算数
    private func apply(_ e: ControlError, staleKey: Bool = false) {
        if staleKey, ["notGranted", "badEnvelope", "scopeTooLow", "expired", "replay"].contains(e.code ?? "") { return }
        switch e.code {
        case "unpaired":
            // 配对失效：遥控整个停掉（事件流跟着停，不再每 5 秒重试），等重新配对
            helper.tokenRejected()
            cancelEnroll()
            setState(.unsupported)
            pairingLost = true
            lastError = String(localized: "电脑那边已经不认这台手机了，要重新连接电脑", bundle: AppLang.bundle)
        case "notGranted", "badEnvelope":
            if let id = hostId { forgetKeys(hostId: id) }
            // 申请中只改"申请结束后要回到的状态"：密钥已经没了，被拒也回不到旧授权
            if isEnrolling { stateBeforeEnroll = .notGranted } else { setState(.notGranted) }
            lastError = e.message
        case "notEnabled":
            if !isEnrolling { setState(.off) }
            lastError = String(localized: "电脑上把遥控关掉了。要继续用，点「开始设置」，电脑上点「允许」就会重新打开。", bundle: AppLang.bundle)
        case "scopeTooLow":
            if !isEnrolling { setState(.granted(.approve)) }
            lastError = String(localized: "现在只能批准，不能在手机上发起对话。点「升级为可以对话」，电脑上点「允许」就行。", bundle: AppLang.bundle)
        case "expired":
            lastError = String(localized: "手机和电脑的时间对不上。到手机和电脑的系统设置里打开「自动设置时间」，再试一次。", bundle: AppLang.bundle)
        default:
            break
        }
    }

    /// 造一个带令牌、带信封的请求。path 是已经百分号编码好的路径（不含查询串），信封的附加认证数据用的就是它
    private func request(_ method: String, _ path: String, query: [URLQueryItem], plain: Data, key: SymmetricKey) -> URLRequest? {
        guard var req = helper.authorizedRequest("v1"), let u = req.url,
              var c = URLComponents(url: u, resolvingAgainstBaseURL: false) else { return nil }
        // 走中转时地址前面多一段 /h/<编号>：拼在前面，信封里绑的仍是电脑上的路径 path
        let prefix = c.percentEncodedPath.hasSuffix("/v1") ? String(c.percentEncodedPath.dropLast(3)) : ""
        c.percentEncodedPath = prefix + path
        c.queryItems = query.isEmpty ? nil : query
        guard let url = c.url else { return nil }
        let now = Date().addingTimeInterval(-clockSkew)   // 电脑的时间
        guard let env = try? ControlCrypto.seal(plain, key: key, dir: .req, method: method, path: path, now: now) else { return nil }
        req.url = url
        req.httpMethod = method
        if method == "GET" {
            req.setValue(ControlCrypto.header(env), forHTTPHeaderField: "x-tp-env")
        } else {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONEncoder().encode(env)
        }
        return req
    }

    /// 从回复的 Date 头算时间差（秒级精度，离 2 分钟的窗口很远）
    private func noteClock(_ http: HTTPURLResponse) {
        guard let s = http.value(forHTTPHeaderField: "Date"), let d = Self.httpDate.date(from: s) else { return }
        clockSkew = Date().timeIntervalSince(d)
    }

    private func syncClock() async {
        guard let req = helper.authorizedRequest("v1/control"),
              let (_, resp) = try? await session.data(for: req), let http = resp as? HTTPURLResponse else { return }
        noteClock(http)
    }

    private static let httpDate: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(identifier: "GMT")
        f.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
        return f
    }()

    // MARK: 路径

    /// 一段路径的百分号编码：会话 key 里的冒号要编码成 %3A（照 SessionFeed.sessionRequest）
    nonisolated static func segment(_ s: String) -> String {
        var allowed = CharacterSet.urlPathAllowed
        allowed.remove(charactersIn: ":/?#")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? s
    }

    nonisolated static func sessionPath(_ key: String, _ suffix: String = "") -> String {
        "/v1/control/sessions/" + segment(key) + suffix
    }
}
