import XCTest
@testable import TokenPet

/// 对话页上面自动拉出来的「之前聊的」：从哪拉、编号不和对话撞、拉到了就不再显示那几条上文
@MainActor
final class ChatEarlierTests: XCTestCase {

    private func chat(_ key: String = "claude:s1", origin: String? = "pc", earlier: ManagedChat.Earlier? = nil) -> ManagedChat {
        var c = ManagedChat(key: key, tool: String(key.split(separator: ":")[0]), project: "p", title: "t", mode: "ask", running: false, updatedAt: "")
        c.origin = origin
        c.earlier = earlier
        return c
    }

    func testSource() {
        // 接过来的：按小助手给的原会话和位置拉
        let e = ManagedChat.Earlier(key: "claude:orig", before: 37)
        XCTAssertEqual(ChatEarlier.source(chat(earlier: e), listEmpty: false, loaded: true, mode: .show), ChatEarlier.Source(key: "claude:orig", before: 37))
        // 没有 earlier（旧小助手、手机发起的）而对话有内容：不拉
        XCTAssertNil(ChatEarlier.source(chat(origin: "phone"), listEmpty: false, loaded: true, mode: .show))
        // 对话拉完是空的（小助手那边没有记录了）：从电脑上的会话记录拉最新的
        XCTAssertEqual(ChatEarlier.source(chat(origin: "phone"), listEmpty: true, loaded: true, mode: .show), ChatEarlier.Source(key: "claude:s1", before: nil))
        XCTAssertNil(ChatEarlier.source(chat(origin: "phone"), listEmpty: true, loaded: false, mode: .show), "还在拉对话时先别判断")
        // 没开通对话、旧小助手：不拉
        XCTAssertNil(ChatEarlier.source(chat(earlier: e), listEmpty: false, loaded: true, mode: .needFull))
        XCTAssertNil(ChatEarlier.source(chat(earlier: e), listEmpty: false, loaded: true, mode: .oldHelper))
    }

    func testShiftKeepsOrderAndAvoidsClash() {
        let items = [ChatItem(n: 1, at: "", role: "user", text: "a"), ChatItem(n: 2, at: "", role: "assistant", text: "b")]
        let s = ChatEarlier.shift(items)
        XCTAssertEqual(s.map(\.text), ["a", "b"])
        XCTAssertTrue(s.allSatisfy { $0.n < 0 }, "编号挪到负数，不和对话里的 1、2 撞")
        XCTAssertLessThan(s[0].n, s[1].n)
    }

    func testPhoneBlocksDropPrefaceWhenEarlierShown() {
        let items = [
            ChatItem(n: 1, at: "", role: "user", text: "电脑上问的"),
            ChatItem(n: 2, at: "", role: "system", text: AdoptFlow.divider),
            ChatItem(n: 3, at: "", role: "user", text: "手机上问的"),
        ]
        let blocks = ChatFlow.blocks(items, approvals: [], decided: [])
        XCTAssertEqual(ChatEarlier.phoneBlocks(blocks, earlierShown: true).map(\.id), ["u3"], "上文和分隔线换成上面拉出来的完整内容")
        XCTAssertEqual(ChatEarlier.phoneBlocks(blocks, earlierShown: false).map(\.id), blocks.map(\.id), "没拉到就照旧显示上文")
    }
}
