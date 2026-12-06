import XCTest
@testable import TokenPet

/// ControlStore：事件和全量列表的合并（不碰网络）
final class ControlFeedTests: XCTestCase {
    private let base: Int64 = 1_800_000_000_000

    private func approval(_ id: String, at: String, quiet: Bool? = nil) -> Approval {
        Approval(id: id, sessionKey: "claude:s1", source: "managed", tool: "Bash", kind: "shell", title: "跑命令", detail: "ls",
                 choices: nil, canAllowForSession: true, project: "token-pet", createdAt: at, expiresAt: nil, quiet: quiet)
    }

    private func chat(_ key: String, updated: String, running: Bool = false) -> ManagedChat {
        ManagedChat(key: key, tool: "claude", project: "token-pet", title: "对话", mode: "ask", running: running, updatedAt: updated)
    }

    private func item(_ n: Int, role: String = "assistant", text: String = "好", status: String? = nil, msg: String? = nil,
                      at: String = "2026-11-26T10:00:00.000Z") -> ChatItem {
        ChatItem(n: n, at: at, role: role, text: text, kind: role == "activity" ? "shell" : nil, status: status, clientMsgId: msg)
    }

    private func ev(_ s: Int64, _ k: ControlEvent.Kind) -> ControlEvent { ControlEvent(seq: base + s, kind: k) }

    // MARK: 待批准

    func testApprovalAddRemoveAndOrder() {
        var s = ControlStore()
        let fx = s.apply(ev(1, .approvalAdd(approval("b", at: "2026-11-26T10:00:02.000Z"))))
        XCTAssertEqual(fx, [.newApproval(approval("b", at: "2026-11-26T10:00:02.000Z"))])
        s.apply(ev(2, .approvalAdd(approval("a", at: "2026-11-26T10:00:01.000Z"))))
        XCTAssertEqual(s.approvals.map(\.id), ["a", "b"], "按 createdAt 排")
        // 同一个 id 再来一次是替换，不算新的
        XCTAssertEqual(s.apply(ev(3, .approvalAdd(approval("a", at: "2026-11-26T10:00:01.000Z")))), [])
        XCTAssertEqual(s.approvals.count, 2)
        s.apply(ev(4, .approvalRemove(id: "a")))
        XCTAssertEqual(s.approvals.map(\.id), ["b"])
        s.apply(ev(5, .approvalRemove(id: "nope")))
        XCTAssertEqual(s.approvals.map(\.id), ["b"])
        XCTAssertEqual(s.seq, base + 5)
    }

    func testOldSeqIgnored() {
        var s = ControlStore()
        s.apply(ev(5, .approvalAdd(approval("a", at: "1"))))
        s.apply(ev(6, .approvalRemove(id: "a")))
        // 续传重复收到的旧事件不再合并
        XCTAssertEqual(s.apply(ev(5, .approvalAdd(approval("a", at: "1")))), [])
        XCTAssertTrue(s.approvals.isEmpty)
    }

    // MARK: 全量

    func testSnapshotIsAuthoritative() {
        var s = ControlStore()
        s.apply(ev(1, .approvalAdd(approval("old", at: "1"))))
        s.apply(ev(2, .chatState(key: "claude:x", running: true, title: nil)))
        // resync 后以全量为准：旧的没了就没了
        s.beginSnapshot()
        s.applySnapshot(approvals: [approval("new", at: "2")], chats: [chat("claude:y", updated: "2")])
        XCTAssertEqual(s.approvals.map(\.id), ["new"])
        XCTAssertEqual(s.chats.map(\.key), ["claude:y"])
    }

    func testEventsDuringSnapshotNotLostNorDuplicated() {
        var s = ControlStore()
        s.beginSnapshot()
        // 列表在路上时来的事件：马上可见
        let fx = s.apply(ev(1, .approvalAdd(approval("c", at: "3"))))
        XCTAssertEqual(fx.count, 1)
        s.apply(ev(2, .approvalRemove(id: "a")))
        s.apply(ev(3, .chatState(key: "claude:x", running: false, title: "新标题")))
        XCTAssertEqual(s.approvals.map(\.id), ["c"])
        // 列表是在这些事件之前拍的：里面还有 a、没有 c、x 还在跑
        s.applySnapshot(approvals: [approval("a", at: "1"), approval("b", at: "2")],
                        chats: [chat("claude:x", updated: "1", running: true)])
        XCTAssertEqual(s.approvals.map(\.id), ["b", "c"], "a 被重放删掉，c 被重放加回，不重复")
        XCTAssertEqual(s.chats.first?.running, false)
        XCTAssertEqual(s.chats.first?.title, "新标题")
        // 攒的事件重放完就清掉：再来一次全量不会再重放
        s.beginSnapshot()
        s.applySnapshot(approvals: [approval("a", at: "1")], chats: nil)
        XCTAssertEqual(s.approvals.map(\.id), ["a"])
        XCTAssertEqual(s.chats.count, 1, "chats 传 nil 保留原样")
    }

    func testSnapshotAlreadyContainsEarlyEvent() {
        var s = ControlStore()
        s.beginSnapshot()
        s.apply(ev(1, .approvalAdd(approval("a", at: "1"))))
        // 列表是在事件之后拍的，也带着 a
        s.applySnapshot(approvals: [approval("a", at: "1")], chats: [])
        XCTAssertEqual(s.approvals.map(\.id), ["a"])
    }

    func testCancelSnapshotStopsBuffering() {
        var s = ControlStore()
        s.beginSnapshot()
        s.apply(ev(1, .approvalAdd(approval("a", at: "1"))))
        s.cancelSnapshot()
        s.apply(ev(2, .approvalRemove(id: "a")))
        s.beginSnapshot()
        s.applySnapshot(approvals: [approval("b", at: "2")], chats: nil)
        XCTAssertEqual(s.approvals.map(\.id), ["b"], "取消前攒的不再重放")
    }

    // MARK: 对话

    func testChatItemReplaceByN() {
        var s = ControlStore()
        s.beginSnapshot()
        s.applySnapshot(approvals: [], chats: [chat("claude:x", updated: "2026-11-26T09:00:00.000Z")])
        let gx = s.beginItems("claude:x")
        s.applyItems("claude:x", gen: gx, [item(1, role: "user", text: "你好"), item(2)])
        s.apply(ev(1, .chat(key: "claude:x", item: item(3, role: "activity", text: "ls", status: "running"))))
        s.apply(ev(2, .chat(key: "claude:x", item: item(3, role: "activity", text: "ls", status: "ok"))))
        XCTAssertEqual(s.items["claude:x"]?.map(\.n), [1, 2, 3])
        XCTAssertEqual(s.items["claude:x"]?.last?.status, "ok")
        XCTAssertEqual(s.chats.first?.updatedAt, "2026-11-26T10:00:00.000Z", "新消息顶上 updatedAt")
    }

    func testChatEventForClosedChatOnlyTouchesList() {
        var s = ControlStore()
        s.beginSnapshot()
        s.applySnapshot(approvals: [], chats: [chat("claude:x", updated: "1")])
        s.apply(ev(1, .chat(key: "claude:x", item: item(1))))
        XCTAssertNil(s.items["claude:x"], "没打开的对话不存消息")
        // 列表里没有的 key：要外面去拉一次对话列表
        XCTAssertEqual(s.apply(ev(2, .chatState(key: "codex:z", running: true, title: nil))), [.unknownChat("codex:z")])
        XCTAssertEqual(s.apply(ev(3, .chat(key: "codex:z", item: item(1)))), [.unknownChat("codex:z")])
    }

    func testChatsSortedNewestFirst() {
        var s = ControlStore()
        s.beginSnapshot()
        s.applySnapshot(approvals: [], chats: [chat("a", updated: "1"), chat("b", updated: "3"), chat("c", updated: "2")])
        XCTAssertEqual(s.chats.map(\.key), ["b", "c", "a"])
        s.apply(ev(1, .chat(key: "a", item: item(1, at: "4"))))
        XCTAssertEqual(s.chats.map(\.key), ["a", "b", "c"])
    }

    func testOptimisticSendNotDuplicated() {
        var s = ControlStore()
        let gk = s.beginItems("k")
        s.applyItems("k", gen: gk, [item(1)])
        s.insertPlaceholder("k", text: "继续", clientMsgId: "m1", at: "t")
        XCTAssertEqual(s.items["k"]?.map(\.n), [1, -1])
        // 事件带着同一个 clientMsgId 回来：替换占位
        s.apply(ev(1, .chat(key: "k", item: item(2, role: "user", text: "继续", msg: "m1"))))
        s.apply(ev(2, .chat(key: "k", item: item(3))))
        XCTAssertEqual(s.items["k"]?.map(\.n), [1, 2, 3])
        XCTAssertEqual(s.items["k"]?.filter { $0.clientMsgId == "m1" }.count, 1)
    }

    func testPlaceholderStaysLastAndSurvivesFullReload() {
        var s = ControlStore()
        let gk = s.beginItems("k")
        s.applyItems("k", gen: gk, [])
        s.insertPlaceholder("k", text: "一", clientMsgId: "m1", at: "t")
        s.insertPlaceholder("k", text: "二", clientMsgId: "m2", at: "t")
        s.apply(ev(1, .chat(key: "k", item: item(5))))
        XCTAssertEqual(s.items["k"]?.map(\.n), [5, -1, -2], "占位排在最后")
        // 全量重拉：m1 已经在里面，m2 还没回来
        let gk2 = s.beginItems("k")
        s.applyItems("k", gen: gk2, [item(5), item(6, role: "user", text: "一", msg: "m1")])
        XCTAssertEqual(s.items["k"]?.map(\.n), [5, 6, -2])
        s.removePlaceholder("k", clientMsgId: "m2")
        XCTAssertEqual(s.items["k"]?.map(\.n), [5, 6])
    }

    func testItemsDuringFetchMerged() {
        var s = ControlStore()
        let gk = s.beginItems("k")
        // 拉全量消息的时候来了新的，以及 activity 状态变化
        s.apply(ev(1, .chat(key: "k", item: item(3, role: "activity", status: "running"))))
        s.apply(ev(2, .chat(key: "k", item: item(3, role: "activity", status: "ok"))))
        s.apply(ev(3, .chat(key: "k", item: item(4))))
        // 全量是在第一条事件之后、第二条之前拍的
        s.applyItems("k", gen: gk, [item(1), item(2), item(3, role: "activity", status: "running")])
        XCTAssertEqual(s.items["k"]?.map(\.n), [1, 2, 3, 4])
        XCTAssertEqual(s.items["k"]?.first { $0.n == 3 }?.status, "ok")
    }

    func testCloseDropsItemsAndLateFetchIgnored() {
        var s = ControlStore()
        let gk = s.beginItems("k")
        s.close("k")
        s.applyItems("k", gen: gk, [item(1)])
        XCTAssertNil(s.items["k"])
    }

    func testRemovedChatDropsItems() {
        var s = ControlStore()
        let gk = s.beginItems("k")
        s.applyItems("k", gen: gk, [item(1)])
        s.beginSnapshot()
        s.applySnapshot(approvals: nil, chats: [])
        XCTAssertNil(s.items["k"])
    }

    func testSnapshotReplayDoesNotRealert() {
        var s = ControlStore()
        s.beginSnapshot()
        XCTAssertEqual(s.apply(ev(1, .approvalAdd(approval("a", at: "1")))).count, 1)
        s.applySnapshot(approvals: [], chats: nil)
        XCTAssertEqual(s.approvals.map(\.id), ["a"])
        // 之后同一条再来不算新的
        XCTAssertEqual(s.apply(ev(2, .approvalAdd(approval("a", at: "1")))), [])
    }

    // MARK: 分页、并发、本地已处理、刚发起的对话

    func testNextAfterPaging() {
        XCTAssertEqual(ControlStore.nextAfter(pageCount: 200, last: 200, pages: 1), 200)
        XCTAssertNil(ControlStore.nextAfter(pageCount: 199, last: 399, pages: 2), "不满一页就停")
        XCTAssertNil(ControlStore.nextAfter(pageCount: 200, last: 4000, pages: 20), "最多 20 页")
    }

    func testPagedItemsMergedWithEventsDuringFetch() {
        var s = ControlStore()
        let g = s.beginItems("k")
        XCTAssertTrue(s.addItemsPage("k", gen: g, (1...200).map { item($0) }))
        // 两页之间来了事件：一条改第 3 条的状态，一条新消息
        s.apply(ev(1, .chat(key: "k", item: item(3, role: "activity", status: "ok"))))
        s.apply(ev(2, .chat(key: "k", item: item(251))))
        XCTAssertTrue(s.addItemsPage("k", gen: g, (201...250).map { item($0) }))
        s.finishItems("k", gen: g)
        XCTAssertEqual(s.items["k"]?.map(\.n), Array(1...251))
        XCTAssertEqual(s.items["k"]?[2].status, "ok")
    }

    func testStaleOpenDiscarded() {
        var s = ControlStore()
        let old = s.beginItems("k")
        _ = s.addItemsPage("k", gen: old, [item(1)])
        // 又开了一次（resync / 回前台重拉）
        let new = s.beginItems("k")
        s.apply(ev(1, .chat(key: "k", item: item(9))))
        // 旧的那次回来：丢掉，不能清掉新的那次攒的事件
        XCTAssertFalse(s.addItemsPage("k", gen: old, [item(2)]))
        s.finishItems("k", gen: old)
        s.cancelItems("k", gen: old)
        XCTAssertTrue(s.addItemsPage("k", gen: new, [item(1), item(2)]))
        s.finishItems("k", gen: new)
        XCTAssertEqual(s.items["k"]?.map(\.n), [1, 2, 9])
    }

    func testDecidedNotReaddedByLateSnapshot() {
        var s = ControlStore()
        s.apply(ev(1, .approvalAdd(approval("a", at: "1"))))
        s.beginSnapshot()
        s.markDecided("a")
        XCTAssertTrue(s.approvals.isEmpty)
        // 迟到的全量还带着 a，攒的事件里也有 a 的 add
        s.apply(ev(2, .approvalAdd(approval("a", at: "1"))))
        s.applySnapshot(approvals: [approval("a", at: "1"), approval("b", at: "2")], chats: nil)
        XCTAssertEqual(s.approvals.map(\.id), ["b"])
        // 收到 remove 后集合清掉：同一个 id 再来（理论上不会）就照常显示
        s.apply(ev(3, .approvalRemove(id: "a")))
        s.apply(ev(4, .approvalAdd(approval("a", at: "1"))))
        XCTAssertEqual(s.approvals.map(\.id), ["a", "b"])
    }

    func testDecidedSetCapped() {
        var s = ControlStore()
        for i in 0..<201 { s.markDecided("d\(i)") }
        // 最早的那个被挤掉，又可以显示
        s.beginSnapshot()
        s.applySnapshot(approvals: [approval("d0", at: "1"), approval("d1", at: "2")], chats: nil)
        XCTAssertEqual(s.approvals.map(\.id), ["d0"])
    }

    func testStartedChatProtectedFromSnapshot() {
        var s = ControlStore()
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        s.addStarted(chat("claude:new", updated: "5"), now: t0)
        s.beginSnapshot()
        s.applySnapshot(approvals: nil, chats: [chat("claude:old", updated: "1")], now: t0.addingTimeInterval(10))
        XCTAssertEqual(s.chats.map(\.key), ["claude:new", "claude:old"], "保护期内全量里没有也留着")
        s.beginSnapshot()
        s.applySnapshot(approvals: nil, chats: [chat("claude:old", updated: "1")], now: t0.addingTimeInterval(31))
        XCTAssertEqual(s.chats.map(\.key), ["claude:old"], "过了 30 秒以全量为准")
    }

    func testChatStateUpdatesModeAndActiveModelIncrementally() {
        var s = ControlStore()
        s.beginSnapshot()
        s.applySnapshot(approvals: [], chats: [chat("claude:x", updated: "1", running: false)])
        s.apply(ev(1, .chatState(key: "claude:x", running: true, title: nil, mode: "bypass", activeModel: nil, activeModelName: nil)))
        XCTAssertEqual(s.chats.first?.mode, "bypass")
        XCTAssertNil(s.chats.first?.activeModel)
        // 只推 activeModel 时保留已改的 mode
        s.apply(ev(2, .chatState(key: "claude:x", running: true, title: nil, mode: nil, activeModel: "claude-opus-5-5", activeModelName: "Opus 5.5")))
        XCTAssertEqual(s.chats.first?.mode, "bypass")
        XCTAssertEqual(s.chats.first?.activeModel, "claude-opus-5-5")
        XCTAssertEqual(s.chats.first?.activeModelName, "Opus 5.5")
        // 带 modelMismatch 时写入，不带时保留，明确传 clearModelMismatch 时清掉
        let mm = ModelMismatch(pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5", pickId: "opus")
        s.apply(ev(3, .chatState(key: "claude:x", running: true, title: nil, modelMismatch: mm)))
        XCTAssertEqual(s.chats.first?.modelMismatch, mm)
        s.apply(ev(4, .chatState(key: "claude:x", running: false, title: nil)))
        XCTAssertEqual(s.chats.first?.modelMismatch, mm)
        s.apply(ev(5, .chatState(key: "claude:x", running: false, title: nil, clearModelMismatch: true)))
        XCTAssertNil(s.chats.first?.modelMismatch)
    }
}
