import XCTest
@testable import TokenPet

/// 电脑会话详情页「最近的对话」的规则：什么时候显示、分页合并、跟到底、演示数据
@MainActor
final class PCHistoryTests: XCTestCase {

    private func items(_ range: ClosedRange<Int>, text: (Int) -> String = { "第\($0)条" }) -> [ChatItem] {
        range.map { ChatItem(n: $0, at: "2026-11-27T01:00:00Z", role: $0 % 2 == 1 ? "user" : "assistant", text: text($0)) }
    }

    func testMode() {
        let caps: Set<String> = ["control", "chatHistory"]
        XCTAssertEqual(PCHistoryFlow.mode(tool: "claude", caps: caps, isDemo: false, state: .granted(.full)), .show)
        XCTAssertEqual(PCHistoryFlow.mode(tool: "codex", caps: caps, isDemo: false, state: .granted(.approve)), .needFull)
        XCTAssertEqual(PCHistoryFlow.mode(tool: "codex", caps: caps, isDemo: false, state: .notGranted), .needGrant)
        XCTAssertEqual(PCHistoryFlow.mode(tool: "claude", caps: caps, isDemo: false, state: .off), .needGrant)
        XCTAssertEqual(PCHistoryFlow.mode(tool: "claude", caps: ["control", "chatAdopt"], isDemo: false, state: .granted(.full)), .oldHelper,
                       "旧版小助手没有 chatHistory")
        XCTAssertEqual(PCHistoryFlow.mode(tool: "gemini", caps: caps, isDemo: false, state: .granted(.full)), .hidden)
        XCTAssertEqual(PCHistoryFlow.mode(tool: "claude", caps: [], isDemo: true, state: .unsupported), .show, "演示里都能看")
        XCTAssertNil(PCHistoryFlow.hint(.show))
        XCTAssertEqual(PCHistoryFlow.hint(.needGrant), "开通遥控后能在这里看到对话内容")
        XCTAssertTrue(PCHistoryFlow.canSetup(.needFull))
        XCTAssertFalse(PCHistoryFlow.canSetup(.oldHelper))
    }

    func testPageSlicesLikeHelper() {
        let all = items(1...130)
        let p1 = PCHistoryFlow.page(all)
        XCTAssertEqual(p1.items.map(\.n), Array(91...130))
        XCTAssertEqual(p1.total, 130)
        XCTAssertTrue(p1.more)
        let p2 = PCHistoryFlow.page(all, limit: 500, before: 11)
        XCTAssertEqual(p2.items.map(\.n), Array(1...10), "limit 最多 100")
        XCTAssertFalse(p2.more)
        XCTAssertEqual(PCHistoryFlow.page([]).items, [])
    }

    func testLatestThenOlder() {
        let all = items(1...100)
        var s = PCHistoryFlow.applyLatest(PCHistoryState(), PCHistoryFlow.page(all))
        XCTAssertTrue(s.loaded)
        XCTAssertEqual(s.items.map(\.n), Array(61...100))
        XCTAssertEqual(PCHistoryFlow.before(s), 61)
        s = PCHistoryFlow.applyOlder(s, PCHistoryFlow.page(all, before: 61))
        XCTAssertEqual(s.items.map(\.n), Array(21...100))
        XCTAssertTrue(s.more)
        s = PCHistoryFlow.applyOlder(s, PCHistoryFlow.page(all, before: 21))
        XCTAssertEqual(s.items.first?.n, 1)
        XCTAssertFalse(s.more)
        XCTAssertNil(PCHistoryFlow.before(s), "翻到头了")
    }

    func testLatestKeepsOlderPagesWhenContiguous() {
        let all = items(1...100)
        var s = PCHistoryFlow.applyLatest(PCHistoryState(), PCHistoryFlow.page(all))
        s = PCHistoryFlow.applyOlder(s, PCHistoryFlow.page(all, before: 61))
        // 会话在跑：多了 3 条，最后一条的文字也变了
        let grown = items(1...103) { $0 == 100 ? "第100条（改过）" : "第\($0)条" }
        let s2 = PCHistoryFlow.applyLatest(s, PCHistoryFlow.page(grown))
        XCTAssertEqual(s2.items.map(\.n), Array(21...103), "前面翻出来的留着")
        XCTAssertEqual(s2.items.first { $0.n == 100 }?.text, "第100条（改过）")
        XCTAssertTrue(s2.more)
        XCTAssertEqual(s2.total, 103)
    }

    func testLatestResetsWhenGapOrShrunk() {
        let s = PCHistoryFlow.applyLatest(PCHistoryState(), PCHistoryFlow.page(items(1...50)))
        // 一下多了一整页以上：接不上，整个换掉
        let jumped = PCHistoryFlow.applyLatest(s, PCHistoryFlow.page(items(1...200)))
        XCTAssertEqual(jumped.items.map(\.n), Array(161...200))
        XCTAssertTrue(jumped.more)
        // 会话被压缩，变短了
        let shrunk = PCHistoryFlow.applyLatest(s, PCHistoryFlow.page(items(1...20)))
        XCTAssertEqual(shrunk.items.map(\.n), Array(1...20))
        XCTAssertFalse(shrunk.more)
        // 空的
        let empty = PCHistoryFlow.applyLatest(s, PCHistoryPage(items: [], total: 0, more: false))
        XCTAssertTrue(empty.items.isEmpty)
        XCTAssertTrue(empty.loaded)
    }

    func testShouldFollow() {
        let a = PCHistoryFlow.applyLatest(PCHistoryState(), PCHistoryFlow.page(items(1...5)))
        let b = PCHistoryFlow.applyLatest(a, PCHistoryFlow.page(items(1...6)))
        XCTAssertTrue(PCHistoryFlow.shouldFollow(atBottom: true, old: a, new: b))
        XCTAssertFalse(PCHistoryFlow.shouldFollow(atBottom: false, old: a, new: b), "用户往上翻着就不拽回去")
        XCTAssertFalse(PCHistoryFlow.shouldFollow(atBottom: true, old: a, new: a), "没变化不滚")
    }

    func testPageDecodesWithoutTotal() throws {
        let json = #"{"items":[{"n":3,"at":"2026-11-27T01:00:00Z","role":"activity","text":"跑了 ls","kind":"shell","status":"ok","detail":"a\nb","detailKind":"output","exitCode":0}],"more":true}"#
        let p = try JSONDecoder().decode(PCHistoryPage.self, from: Data(json.utf8))
        XCTAssertNil(p.total)
        XCTAssertEqual(p.items.first?.detailKind, "output")
        let s = PCHistoryFlow.applyLatest(PCHistoryState(), p)
        XCTAssertEqual(s.total, 3, "没有 total 就按最后一条的 n")
        XCTAssertTrue(s.more)
    }

    func testDemoTranscript() {
        let list = ControlDemo.pcTranscript(tool: "claude", title: "修登录按钮")
        XCTAssertEqual(list.map(\.n), Array(1...list.count), "编号连续")
        XCTAssertTrue(list.first?.text.hasPrefix("修登录按钮") == true)
        XCTAssertGreaterThanOrEqual(list.filter { $0.role == "user" }.count, 2, "多轮")
        XCTAssertTrue(list.contains { $0.detailKind == "diff" })
        XCTAssertTrue(list.contains { $0.detailKind == "output" })
        let blocks = ChatFlow.blocks(list)
        XCTAssertTrue(blocks.contains { if case .steps = $0 { return true } else { return false } })
    }
}
