import XCTest
@testable import TokenPet

final class ChatTextTests: XCTestCase {
    // MARK: 录屏模式下 system 文字放不放行

    func testFixedSystemTextsAllowed() {
        XCTAssertTrue(ChatText.systemAllowedWhenRecording("已停止"))
        XCTAssertTrue(ChatText.systemAllowedWhenRecording("小助手重启了，这一轮没跑完"))
        XCTAssertTrue(ChatText.systemAllowedWhenRecording("还有 3 条消息没有发出"))
        XCTAssertTrue(ChatText.systemAllowedWhenRecording("还有 12 条消息没有发出"))
        XCTAssertTrue(ChatText.systemAllowedWhenRecording("电脑上关掉了遥控"))
    }

    func testOtherSystemTextsMasked() {
        XCTAssertFalse(ChatText.systemAllowedWhenRecording("出错了：/Users/me/project/build.sh: Permission denied"))
        XCTAssertFalse(ChatText.systemAllowedWhenRecording("还有 3 条消息没有发出：/Users/me/secret"))
        XCTAssertFalse(ChatText.systemAllowedWhenRecording("已停止 rm -rf /tmp/x"))
        XCTAssertFalse(ChatText.systemAllowedWhenRecording(""))
    }

    // MARK: 围栏代码块切分

    func testPlainTextIsOneSegment() {
        XCTAssertEqual(ChatText.segments("你好\n**粗体**"), [.text("你好\n**粗体**")])
    }

    func testFencedCodeSplit() {
        let s = "改成这样：\n```swift\nlet a = 1\nlet b = 2\n```\n再跑一次。"
        XCTAssertEqual(ChatText.segments(s), [
            .text("改成这样："),
            .code("let a = 1\nlet b = 2"),
            .text("再跑一次。"),
        ])
    }

    func testUnclosedFenceRunsToEnd() {
        XCTAssertEqual(ChatText.segments("看这里\n```\nfoo\nbar"), [.text("看这里"), .code("foo\nbar")])
    }

    func testOnlyCodeAndEmptyCode() {
        XCTAssertEqual(ChatText.segments("```bash\nls -la\n```"), [.code("ls -la")])
        XCTAssertEqual(ChatText.segments("```\n```"), [.code("")])
    }

    func testIndentedFenceAndBlankTextDropped() {
        XCTAssertEqual(ChatText.segments("  ```\nx\n  ```\n\n"), [.code("x")])
    }
}
