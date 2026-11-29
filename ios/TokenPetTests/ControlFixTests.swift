import XCTest
@testable import TokenPet

/// 最终修复波：遥控状态变化时清不清内存、打开着的对话、badEnvelope 复核
final class ControlFixTests: XCTestCase {
    private func chat(_ key: String) -> ManagedChat {
        ManagedChat(key: key, tool: "claude", project: "token-pet", title: "对话", mode: "ask", running: false, updatedAt: "2026-11-26T10:00:00.000Z")
    }

    private func filledStore() -> ControlStore {
        let a = Approval(id: "a1", sessionKey: "claude:s1", source: "managed", tool: "Bash", kind: "shell", title: "跑命令", detail: "ls",
                         choices: nil, canAllowForSession: true, project: "token-pet", createdAt: "2026-11-26T10:00:00.000Z", expiresAt: nil, quiet: nil)
        let it = ChatItem(n: 1, at: "2026-11-26T10:00:00.000Z", role: "user", text: "你好", kind: nil, status: nil, clientMsgId: nil)
        return .fixed(approvals: [a], chats: [chat("claude:c1")], items: ["claude:c1": [it]])
    }

    /// 照 ControlFeed.reconcile：状态变了按 storeAfter 决定留什么
    private func step(_ s: ControlStore, _ state: ControlClient.State) -> ControlStore {
        ControlFeed.storeAfter(state, s)
    }

    // MARK: A2 电脑关了遥控不清内容

    func testOffThenGrantedKeepsContent() {
        var s = filledStore()
        s = step(s, .granted(.full))
        s = step(s, .off)
        XCTAssertTrue(s.approvals.isEmpty, "电脑关了遥控：待批准全部作废")
        XCTAssertEqual(s.chats.map(\.key), ["claude:c1"], "对话还在")
        XCTAssertEqual(s.items["claude:c1"]?.count, 1, "消息还在")
        s = step(s, .granted(.full))
        XCTAssertEqual(s.chats.map(\.key), ["claude:c1"], "重新打开后对话还在，重连时再全量重拉")
        XCTAssertEqual(s.items["claude:c1"]?.count, 1)
    }

    func testEnrollingKeepsContent() {
        XCTAssertEqual(ControlFeed.storeAfter(.enrolling(code: "1234"), filledStore()), filledStore(), "升级授权中：只断开")
    }

    func testNotGrantedClears() {
        var s = filledStore()
        s = step(s, .granted(.full))
        s = step(s, .notGranted)
        XCTAssertEqual(s, ControlStore(), "授权没了：清空")
        XCTAssertEqual(ControlFeed.storeAfter(.unsupported, filledStore()), ControlStore())
    }

    // MARK: A3 打开着的对话

    func testOpenChatsCountsOpensAndCloses() {
        var o = OpenChats()
        o.open("claude:c1")
        o.open("claude:c1")
        XCTAssertFalse(o.close("claude:c1"), "开了两次，关一次还开着")
        XCTAssertTrue(o.isOpen("claude:c1"))
        XCTAssertTrue(o.close("claude:c1"), "关第二次才算关")
        XCTAssertFalse(o.isOpen("claude:c1"))
        XCTAssertFalse(o.close("claude:c1"), "没开着的关了也没事")
    }

    func testRefetchKeysOnlyOpenAndListed() {
        var o = OpenChats()
        o.open("claude:b")
        o.open("claude:a")
        o.open("claude:gone")
        o.open("claude:closed")
        o.close("claude:closed")
        let keys = OpenChats.refetchKeys(open: o, chats: [chat("claude:a"), chat("claude:b"), chat("claude:closed"), chat("claude:other")])
        XCTAssertEqual(keys, ["claude:a", "claude:b"], "关掉的、列表里没了的、没打开的都不重拉")
    }

    // MARK: A4 badEnvelope 先复核

    func testBadEnvelopeVerifiesFirst() {
        XCTAssertEqual(ControlClient.onFailure(code: "badEnvelope", verifying: false), .verify)
        XCTAssertEqual(ControlClient.onFailure(code: "badEnvelope", verifying: true), .asIs, "复核请求自己不再复核")
        XCTAssertEqual(ControlClient.onFailure(code: "notGranted", verifying: false), .asIs, "notGranted 照旧")
        XCTAssertEqual(ControlClient.onFailure(code: "busy", verifying: false), .asIs)
        XCTAssertEqual(ControlClient.onFailure(code: nil, verifying: false), .asIs)
    }

    func testVerifyOutcome() {
        XCTAssertEqual(ControlClient.afterVerify(succeeded: true, code: nil), .keepKey, "复核成功：不删密钥")
        XCTAssertEqual(ControlClient.afterVerify(succeeded: false, code: "badEnvelope"), .forgetKey)
        XCTAssertEqual(ControlClient.afterVerify(succeeded: false, code: "notGranted"), .forgetKey)
        XCTAssertEqual(ControlClient.afterVerify(succeeded: false, code: nil), .keepKey, "连不上说明不了密钥坏了")
        XCTAssertEqual(ControlClient.afterVerify(succeeded: false, code: "busy"), .keepKey)
    }
}

/// 顺手修的几条里能测的
final class ControlFixMiscTests: XCTestCase {
    @MainActor
    func testHelperCapsFallbackFromDefaults() {
        let name = "tokenpet.tests.caps"
        let ud = UserDefaults(suiteName: name)!
        ud.removePersistentDomain(forName: name)
        defer { ud.removePersistentDomain(forName: name) }
        ud.set(["control", "sessions"], forKey: HelperClient.capsKey("host-1"))
        XCTAssertEqual(HelperClient.cachedCaps(ud, hostId: "host-1"), ["control", "sessions"])
        XCTAssertEqual(HelperClient.cachedCaps(ud, hostId: "host-2"), [], "按电脑 id 分开存")
        let h = HelperClient(defaults: ud)
        XCTAssertTrue(h.isDemo, "独立 suite 里没有配对记录")
        XCTAssertFalse(h.capsLive)
    }
}

// MARK: - 遥控引导：页面和卡片按状态走

final class ControlGuideTests: XCTestCase {
    private func page(_ s: ControlClient.State, lost: Bool = false, waiting: Bool = false,
                      resume: ControlScope? = nil) -> ControlGuide.Page {
        ControlGuide.page(s, pairingLost: lost, waitingForHelper: waiting, resumeScope: resume)
    }

    func testPageFollowsState() {
        XCTAssertEqual(page(.off), .start, "电脑上关着遥控也先给「开始设置」")
        XCTAssertEqual(page(.notGranted), .start)
        XCTAssertEqual(page(.off, resume: .full), .switchOn, "旧版电脑端回了 notEnabled：等电脑上打开")
        XCTAssertEqual(page(.notGranted, resume: .full), .start, "打开了就不再停在等开关的页面")
        XCTAssertEqual(page(.enrolling(code: "1234")), .waiting(code: "1234"))
        XCTAssertEqual(page(.granted(.approve)), .approveOnly)
        XCTAssertEqual(page(.granted(.full)), .full)
    }

    func testUnsupportedPagesEachHaveANextStep() {
        XCTAssertEqual(page(.unsupported, lost: true, waiting: true), .pairingLost, "配对失效优先")
        XCTAssertEqual(page(.unsupported, waiting: true), .offline)
        XCTAssertEqual(page(.unsupported), .outdated)
    }

    func testCardOnlyWhenControlSupportedAndNotFull() {
        let caps: Set<String> = ["control"]
        XCTAssertEqual(ControlGuide.card(.notGranted, caps: caps, isDemo: false), .setup)
        XCTAssertEqual(ControlGuide.card(.off, caps: caps, isDemo: false), .setup)
        XCTAssertEqual(ControlGuide.card(.enrolling(code: "0420"), caps: caps, isDemo: false), .waiting)
        XCTAssertEqual(ControlGuide.card(.granted(.approve), caps: caps, isDemo: false), .upgrade)
        XCTAssertEqual(ControlGuide.card(.granted(.full), caps: caps, isDemo: false), .hidden, "获准后卡片消失")
        XCTAssertEqual(ControlGuide.card(.unsupported, caps: caps, isDemo: false), .hidden, "连不上电脑不打扰")
        XCTAssertEqual(ControlGuide.card(.notGranted, caps: ["sessions"], isDemo: false), .hidden, "电脑不支持遥控")
        XCTAssertEqual(ControlGuide.card(.notGranted, caps: caps, isDemo: true), .hidden, "演示模式不显示")
    }

    func testNoToolInstalled() {
        XCTAssertFalse(ControlGuide.noToolInstalled([:]), "旧版不报工具清单，不算没装")
        XCTAssertTrue(ControlGuide.noToolInstalled(["claude": ToolInfo(installed: false), "codex": ToolInfo(installed: false)]))
        XCTAssertFalse(ControlGuide.noToolInstalled(["claude": ToolInfo(installed: false), "codex": ToolInfo(installed: true)]))
        XCTAssertTrue(ControlGuide.noToolInstalled(["other": ToolInfo(installed: true)]))
    }

    func testCooldownLeft() {
        let now = Date()
        XCTAssertNil(ControlGuide.cooldownLeft(until: nil, now: now))
        XCTAssertNil(ControlGuide.cooldownLeft(until: now.addingTimeInterval(-1), now: now))
        XCTAssertEqual(ControlGuide.cooldownLeft(until: now.addingTimeInterval(41.2), now: now), 42, "往上取整，不出现 0 秒")
    }

    func testEnrollTextsSayWhatToDoNext() {
        for r in ["deny", "timeout", "lost", "offline"] {
            let t = ControlClient.enrollFailureText(r, upgrading: false)
            XCTAssertTrue(t.contains("「开始设置」"), "\(r) 要告诉用户点哪个按钮：\(t)")
        }
        XCTAssertTrue(ControlClient.enrollFailureText("deny", upgrading: true).contains("「升级为可以对话」"))
        XCTAssertTrue(ControlClient.enrollFailureText("deny", upgrading: false).contains("一分钟"))
        XCTAssertTrue(ControlClient.enrollErrorText(code: "cooldown", message: "", upgrading: false)!.contains("倒计时"))
        XCTAssertTrue(ControlClient.enrollErrorText(code: "busy", message: "", upgrading: false)!.contains("电脑上"))
        XCTAssertNil(ControlClient.enrollErrorText(code: "unpaired", message: "x", upgrading: false))
        XCTAssertEqual(ControlClient.enrollErrorText(code: nil, message: "电脑那边出了点问题（500），过一会儿再试", upgrading: false),
                       "这次没开成：电脑那边出了点问题（500），过一会儿再试。")
        XCTAssertEqual(ControlClient.enrollErrorText(code: "x", message: "公钥不对", upgrading: true),
                       "这次没开成：公钥不对。过一会儿再点「升级为可以对话」。")
    }
}
