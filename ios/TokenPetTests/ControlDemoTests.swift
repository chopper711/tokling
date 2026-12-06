import XCTest
@testable import TokenPet

/// 遥控的演示数据、演示模式下的本地操作、"等批准"提醒去重
@MainActor
final class ControlDemoTests: XCTestCase {

    // MARK: 演示数据

    func testDemoChatLooksReal() {
        let d = ControlDemo.data()
        XCTAssertEqual(d.chats.count, 1)
        let c = d.chats[0]
        XCTAssertEqual(c.tool, "claude")
        XCTAssertEqual(c.project, "my-app")
        let items = d.items[c.key] ?? []
        XCTAssertTrue((6...7).contains(items.count), "六七条消息")
        XCTAssertEqual(items.first?.role, "user")
        XCTAssertEqual(items.last?.role, "assistant")
        XCTAssertTrue(items.contains { $0.role == "activity" && $0.kind == "read" })
        XCTAssertTrue(items.contains { $0.role == "activity" && $0.kind == "edit" })
        XCTAssertTrue(items.contains { $0.role == "activity" && $0.kind == "shell" })
        XCTAssertEqual(items.map(\.n), items.map(\.n).sorted(), "按 n 排")
        XCTAssertEqual(Set(items.map(\.n)).count, items.count, "n 不重复")
        XCTAssertTrue(d.approvals.isEmpty, "待批准由会话剧本按时喂进来")
    }

    func testDemoProjectsAndTools() {
        XCTAssertEqual(ControlClient.demoProjects.map(\.name), ["my-app", "tokling", "video-studio", "blog", "scripts"])
        XCTAssertEqual(ControlClient.demoTools["claude"]?.installed, true)
        XCTAssertEqual(ControlClient.demoTools["codex"]?.installed, true)
    }

    func testDemoApprovalShape() {
        let a = ControlDemo.approval(id: "x", sessionKey: "claude:demo-a")
        XCTAssertEqual(a.title, "要运行命令")
        XCTAssertEqual(a.detail, "npm test")
        XCTAssertEqual(a.sessionKey, "claude:demo-a")
        XCTAssertNil(a.choices)
    }

    // MARK: 本地加对话

    func testAddLocalChatThenAppend() {
        var s = ControlStore()
        let c = ManagedChat(key: "claude:local", tool: "claude", project: "blog", title: "写个脚本", mode: "ask",
                            running: true, updatedAt: "2026-11-26T10:00:00.000Z")
        let first = ChatItem(n: 1, at: "2026-11-26T10:00:00.000Z", role: "user", text: "写个脚本", kind: nil, status: nil, clientMsgId: "m1")
        s.addLocalChat(c, items: [first])
        XCTAssertEqual(s.chats.map(\.key), ["claude:local"])
        XCTAssertEqual(s.items["claude:local"]?.map(\.n), [1])
        s.appendLocal("claude:local", ChatItem(n: 0, at: "2026-11-26T10:00:01.000Z", role: "assistant", text: "好", kind: nil, status: nil, clientMsgId: nil))
        XCTAssertEqual(s.items["claude:local"]?.map(\.n), [1, 2])
        XCTAssertEqual(s.items["claude:local"]?.last?.role, "assistant")
    }

    // MARK: 提醒去重

    func testNeedsActionDedupWithinWindow() {
        var d = NeedsActionDedup()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(d.claim("claude:a", now: t0), "第一次：震")
        XCTAssertFalse(d.claim("claude:a", now: t0.addingTimeInterval(3)), "另一路几秒后又来：不震")
        XCTAssertTrue(d.claim("claude:b", now: t0.addingTimeInterval(3)), "别的会话不受影响")
        XCTAssertTrue(d.claim("claude:a", now: t0.addingTimeInterval(NeedsActionDedup.window + 1)), "过了窗口：是新的一次")
    }

    func testNeedsActionDedupForgetsOldKeys() {
        var d = NeedsActionDedup()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        for i in 0..<50 { _ = d.claim("k\(i)", now: t0) }
        _ = d.claim("new", now: t0.addingTimeInterval(NeedsActionDedup.window + 1))
        XCTAssertEqual(d.count, 1, "过期的记录顺手清掉")
    }

    func testNeedsActionSameApprovalTwoPathsOnce() {
        var d = NeedsActionDedup()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(d.claim("claude:a", approvalId: "ap1", now: t0), "卡片先到：震")
        XCTAssertFalse(d.claim("claude:a", now: t0.addingTimeInterval(8)), "会话事件后到：同一条，不震")
        XCTAssertFalse(d.claim("claude:a", approvalId: "ap1", now: t0.addingTimeInterval(9)), "同一张卡片又来：不震")
        var e = NeedsActionDedup()
        XCTAssertTrue(e.claim("claude:a", now: t0), "会话事件先到：震")
        XCTAssertFalse(e.claim("claude:a", approvalId: "ap1", now: t0.addingTimeInterval(2)), "卡片后到：同一条，不震")
    }

    func testNeedsActionDifferentApprovalsBothAlert() {
        var d = NeedsActionDedup()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(d.claim("claude:a", approvalId: "ap1", now: t0))
        XCTAssertTrue(d.claim("claude:a", approvalId: "ap2", now: t0.addingTimeInterval(5)), "同一会话另一条待批准：照样震")
    }

    func testNeedsActionClearAfterResolved() {
        var d = NeedsActionDedup()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(d.claim("claude:a", now: t0))
        XCTAssertTrue(NeedsActionDedup.clearing.contains("resolved"))
        d.clearEvent("claude:a")
        XCTAssertTrue(d.claim("claude:a", now: t0.addingTimeInterval(3)), "批准完了紧接着又要批准：要震")
    }

    func testLateResolvedKeepsUnpairedCard() {
        var d = NeedsActionDedup()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        XCTAssertTrue(d.claim("claude:a", approvalId: "ap1", now: t0), "第一轮卡片：震")
        XCTAssertFalse(d.claim("claude:a", now: t0.addingTimeInterval(3)), "第一轮会话事件：配上，不震")
        XCTAssertTrue(d.claim("claude:a", approvalId: "ap2", now: t0.addingTimeInterval(10)), "第二轮卡片：震")
        d.clearEvent("claude:a") // 第一轮的 resolved 晚到
        XCTAssertFalse(d.claim("claude:a", now: t0.addingTimeInterval(14)), "第二轮会话事件：和还没配上的卡片配对，不再震")
    }

    @MainActor
    func testSessionAlertsResolvedClearsDedup() {
        let alerts = SessionAlerts.shared
        let key = "claude:dedup-test-\(UUID().uuidString)"
        XCTAssertTrue(alerts.claimNeedsAction(key))
        XCTAssertFalse(alerts.claimNeedsAction(key))
        let s = AISession(key: key, tool: "claude", entry: nil, project: nil, title: nil, branch: nil, model: nil,
                          state: "working", phase: nil, need: nil, confidence: "high", source: nil, action: nil,
                          turn: nil, last: nil, contextPercent: nil, updatedAt: "2026-11-26T10:00:00.000Z", acked: nil)
        alerts.handle(SessionEvent(seq: 1, at: "2026-11-26T10:00:00.000Z", key: key, type: "resolved",
                                   replayed: nil, quiet: nil, session: s))
        XCTAssertTrue(alerts.claimNeedsAction(key), "resolved 之后第二次批准要震")
    }

    // MARK: 演示模式下的 ControlFeed（没配对时才跑）

    /// 造一个没配对的 HelperClient：配对记录读独立的空 suite，不碰这台模拟器上真实的配对
    private func unpairedHelper() -> HelperClient {
        // 固定的名字：每次先清空，不会一次测试留一个文件
        let name = "tokenpet.tests.helper"
        let ud = UserDefaults(suiteName: name)!
        ud.removePersistentDomain(forName: name)
        return HelperClient(defaults: ud)
    }

    func testDemoFeedLocalOperations() async throws {
        let helper = unpairedHelper()
        let client = ControlClient(helper: helper)
        XCTAssertTrue(helper.isDemo)
        guard client.isDemo else { throw XCTSkip("轻量模式（手机上填了 API Key），不放演示") }
        let feed = ControlFeed(client: client)
        XCTAssertEqual(client.state, .granted(.full))
        XCTAssertTrue(feed.connected)
        XCTAssertEqual(feed.chats.count, 1)

        // 待批准：喂进来、本地同意后消失、剧本再拿掉也不出错
        let a = ControlDemo.approval(id: "demo-1", sessionKey: "claude:demo-a")
        feed.demoAddApproval(a)
        XCTAssertEqual(feed.approvals.map(\.id), ["demo-1"])
        let err = await feed.decide(a, "allow")
        XCTAssertNil(err)
        XCTAssertTrue(feed.approvals.isEmpty)
        XCTAssertEqual(feed.decided["claude:demo-a"]?.map(\.decision), ["allow"], "记下来，对话流里收成一行")
        feed.demoRemoveApproval("demo-1")
        XCTAssertTrue(feed.approvals.isEmpty)

        // 发消息：马上出现自己的一条，半秒后演示回复逐字长出来，两秒多吐完；顺带测试中途切模式
        let key = feed.chats[0].key
        let before = feed.items[key]?.count ?? 0
        let sendErr = await feed.send(key, "再补一条测试", mode: "bypass")
        XCTAssertNil(sendErr)
        XCTAssertEqual(feed.chats.first { $0.key == key }?.mode, "bypass", "演示里中途切模式也要更新本地会话")
        XCTAssertEqual(feed.items[key]?.count, before + 1)
        XCTAssertEqual(feed.items[key]?.last?.role, "user")
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(feed.items[key]?.last?.role, "assistant", "回复已经开始长")
        XCTAssertEqual(feed.items[key]?.last?.streaming, true)
        try await Task.sleep(nanoseconds: 2_000_000_000)
        XCTAssertNil(feed.items[key]?.last?.streaming, "吐完了")
        XCTAssertEqual(feed.items[key]?.count, before + 2)
        XCTAssertEqual(feed.items[key]?.last?.role, "assistant")
        XCTAssertEqual(feed.items[key]?.last?.text, ControlDemo.reply)
        XCTAssertEqual(feed.chats.first { $0.key == key }?.running, false)

        // 新对话：本地造一个，带上第一句话和所选模式
        let r = await feed.startChat(tool: "codex", projectId: "demo-blog", mode: "bypass", text: "把文章列表按日期倒序")
        guard case let .success(c) = r else { return XCTFail("演示里新对话应该成功") }
        XCTAssertEqual(c.project, "blog")
        XCTAssertEqual(c.tool, "codex")
        XCTAssertEqual(c.mode, "bypass")
        XCTAssertTrue(feed.chats.contains { $0.key == c.key })
        XCTAssertEqual(feed.items[c.key]?.first?.text, "把文章列表按日期倒序")
    }
}
