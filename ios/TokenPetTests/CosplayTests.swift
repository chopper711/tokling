import SwiftUI
import XCTest
@testable import TokenPet

/// AI 变装：左右眼各变哪家、停下后多留一会儿、同一家只算一次
@MainActor
final class CosplayTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    private func session(_ tool: String, _ state: String, start: Date) -> AISession {
        AISession(key: "\(tool):s", tool: tool, state: state, confidence: "high",
                  turn: SessionTurn(startedAt: iso(start), tokens: 0, costUSD: 0, toolCalls: 0, subagents: 0, queued: 0),
                  updatedAt: iso(start))
    }

    private func chat(_ tool: String, running: Bool, at: Date) -> ManagedChat {
        ManagedChat(key: "\(tool):c", tool: tool, project: "p", title: "t", mode: "ask", running: running, updatedAt: iso(at))
    }

    private func actor(_ tool: String, _ s: Double) -> CosplayActor { CosplayActor(tool: tool, since: t0.addingTimeInterval(s)) }

    func testSingleToolBothEyes() {
        XCTAssertEqual(CosplayPicker.pick([actor("claude", 0)], previous: .none), CosplayPair(left: "claude", right: "claude"))
    }

    func testTwoToolsOrderedBySince() {
        XCTAssertEqual(CosplayPicker.pick([actor("claude", 5), actor("codex", 1)], previous: .none), CosplayPair(left: "codex", right: "claude"))
    }

    func testThreeToolsKeepsLatestTwo() {
        let p = CosplayPicker.pick([actor("claude", 0), actor("codex", 1), actor("grok", 2)], previous: .none)
        XCTAssertEqual(p, CosplayPair(left: "codex", right: "grok"))
    }

    func testPairIsStableWhenOneStops() {
        // 同样两家，开始时间变了（比如又开了一轮），左右不换
        let p = CosplayPicker.pick([actor("claude", 5), actor("codex", 9)], previous: CosplayPair(left: "codex", right: "claude"))
        XCTAssertEqual(p, CosplayPair(left: "codex", right: "claude"))
    }

    func testDedupesSameTool() {
        let a = CosplayPicker.actors(sessions: [session("claude", "working", start: t0)],
                                     chats: [chat("claude", running: true, at: t0.addingTimeInterval(3))])
        XCTAssertEqual(a, [CosplayActor(tool: "claude", since: t0)])
    }

    func testFailedAndIdleIgnored() {
        let a = CosplayPicker.actors(sessions: [session("claude", "failed", start: t0), session("codex", "idle", start: t0),
                                                session("grok", "needsAction", start: t0)],
                                     chats: [chat("cursor", running: false, at: t0), chat("antigravity", running: true, at: t0)])
        XCTAssertEqual(Set(a.map(\.tool)), ["grok", "antigravity"])
    }

    func testLingersAfterIdle() {
        let hold = CosplayHold(linger: 4)
        hold.update([actor("claude", 0)], now: t0)
        XCTAssertEqual(hold.pair, CosplayPair(left: "claude", right: "claude"))
        hold.update([], now: t0.addingTimeInterval(1))
        XCTAssertEqual(hold.pair, CosplayPair(left: "claude", right: "claude"), "停下后还留一会儿，让完成表情演完")
        hold.update([], now: t0.addingTimeInterval(5.1))
        XCTAssertEqual(hold.pair, .none)
    }

    func testUnknownToolColorFallsBack() {
        XCTAssertNotNil(CosplayTool.color("claude"))
        XCTAssertTrue(CosplayTool.hasProps("grok"))
        XCTAssertFalse(CosplayTool.hasProps("foo-ai"))
        XCTAssertEqual(CosplayTool.known, ["claude", "codex", "antigravity", "grok", "cursor"])
    }

    /// 6 种眼睛 × 5 家 × 简洁 / 普通，再加左右两家不同、不认识的工具：都能画出来
    func testRendersEveryStyleAndTool() {
        let brain = PetBrain()
        let f = brain.step(to: 10)
        var pairs = CosplayTool.known.map { CosplayPair(left: $0, right: $0) }
        pairs += [CosplayPair(left: "claude", right: "grok"), CosplayPair(left: "foo-ai", right: "foo-ai"), .none]
        for style in PetStyle.allCases {
            for pair in pairs {
                for minimal in [false, true] {
                    let view = Canvas { ctx, size in
                        PetRenderer.draw(&ctx, size: size, f: f, theme: .neon, style: style, minimal: minimal, cosplay: pair)
                    }.frame(width: 200, height: 100)
                    let img = ImageRenderer(content: view).cgImage
                    XCTAssertNotNil(img, "\(style) \(pair) \(minimal)")
                }
            }
        }
    }

    func testAdjustOnlyTouchesCosplaySides() {
        let f = PetBrain().step(to: 10)
        let none = CosplayRenderer.adjust(f, pair: .none)
        XCTAssertEqual(none.open, f.open)
        XCTAssertEqual(none.wink, f.wink)
        let grok = CosplayRenderer.adjust(f, pair: CosplayPair(left: "grok", right: "grok"))
        XCTAssertNotEqual(grok.wink, 0, "Grok 一只眼半眯")
    }

    /// 旧版本存下来的灵动岛状态没有 cosplay 字段：照样解得出来，按没买处理
    func testOldContentStateDecodes() throws {
        let old = #"{"label":"Claude 5 小时","remain":60,"savedUSD":12,"todayTokens":100,"mood":0,"sessionTool":"claude","sessionState":"working"}"#
        let st = try JSONDecoder().decode(PetActivityAttributes.ContentState.self, from: Data(old.utf8))
        XCTAssertNil(st.cosplay)
        XCTAssertNil(st.costume)
        var bought = st
        bought.cosplay = true
        XCTAssertEqual(bought.costume, "claude")
        bought.sessionState = "failed"
        XCTAssertNil(bought.costume, "出错时不变装")
    }

    /// 手机经 WatchConnectivity 发给手表的格式：["l": 左, "r": 右]，空字符串表示不变
    func testCosplayPayloadRoundTrip() {
        for p in [CosplayPair(left: "claude", right: "grok"), CosplayPair(left: "codex", right: "codex"), .none] {
            XCTAssertEqual(CosplayPair(payload: p.payload), p)
        }
        XCTAssertEqual(CosplayPair(payload: ["l": "", "r": ""]), CosplayPair.none)
        XCTAssertNil(CosplayPair(payload: "乱的"))
    }

    /// 手机 App 重启后第一次推给手表的内容就要带上变装（没人干活就是 .none），不然手表会一直停在上次的装扮
    func testFreshPhoneSyncAlwaysCarriesCosplay() {
        let sync = PhoneSync()
        XCTAssertEqual(CosplayPair(payload: sync.pendingContext["cosplay"]), CosplayPair.none)
        sync.pushCosplay(CosplayPair(left: "claude", right: "claude"))
        XCTAssertEqual(CosplayPair(payload: sync.pendingContext["cosplay"]), CosplayPair(left: "claude", right: "claude"))
    }

    /// 选中另一张卡片时，旧卡片的 pickToken 变回 0：不能再震一下、演一遍开心
    func testOnlyNewPickCelebrates() {
        XCTAssertTrue(StylePreview.celebrates(pickToken: 3))
        XCTAssertFalse(StylePreview.celebrates(pickToken: 0))
    }
}
