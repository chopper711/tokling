import XCTest
@testable import TokenPet

/// 电脑上没装 AI 工具时的装法
final class InstallGuideTests: XCTestCase {
    // 测试宿主 App 配对过电脑时会收到电脑下发的名单，这里按内置三家测
    override func setUp() {
        super.setUp()
        AgentTools.update(nil)
    }

    func testStepsMatchHelperPanel() {
        // 和小助手面板（helper/src/services.ts 的 TOOL_INSTALL）同一套命令
        XCTAssertEqual(ToolInstallGuide.step("claude")?.command, "npm install -g @anthropic-ai/claude-code")
        XCTAssertEqual(ToolInstallGuide.step("codex")?.command, "npm install -g @openai/codex")
        XCTAssertTrue(ToolInstallGuide.step("codex")!.after.contains("codex login"))
        XCTAssertTrue(ToolInstallGuide.step("claude")!.after.contains("claude"))
        // Antigravity 装的是桌面应用：没有复制的命令，写下载地址和 agy 登录
        let agy = ToolInstallGuide.step("antigravity")!
        XCTAssertNil(agy.command)
        XCTAssertTrue(agy.before.contains("antigravity.google"))
        XCTAssertTrue(agy.before.contains("安装命令行工具"))
        XCTAssertTrue(agy.after.contains("agy"))
        XCTAssertNil(ToolInstallGuide.step("unknown"))
        for t in AgentTools.all { XCTAssertNotNil(ToolInstallGuide.step(t), t) }
    }

    func testMissing() {
        XCTAssertEqual(ToolInstallGuide.missing([:]), ["claude", "codex", "antigravity"])
        let partial: [String: ToolInfo] = ["claude": ToolInfo(installed: true, version: "2.3.1"),
                                           "codex": ToolInfo(installed: false)]
        XCTAssertEqual(ToolInstallGuide.missing(partial), ["codex", "antigravity"])
        let all = AgentTools.all.reduce(into: [String: ToolInfo]()) { $0[$1] = ToolInfo(installed: true) }
        XCTAssertEqual(ToolInstallGuide.missing(all), [])
    }

    func testListed() {
        // 旧版小助手不报 Antigravity：不列
        let old: [String: ToolInfo] = ["claude": ToolInfo(installed: true), "codex": ToolInfo(installed: false)]
        XCTAssertEqual(ToolInstallGuide.listed(old), ["claude", "codex"])
        // 新版没装也报：列出来，好给装法
        var new = old
        new["antigravity"] = ToolInfo(installed: false)
        XCTAssertEqual(ToolInstallGuide.listed(new), ["claude", "codex", "antigravity"])
    }

    func testGuideTexts() {
        XCTAssertTrue(GuideText.approvalNeedsApp.contains("正开着 Tokling"))
        XCTAssertTrue(GuideText.macBlocked.contains("仍要打开"))
        XCTAssertTrue(GuideText.winBlocked.contains("更多信息"))
        XCTAssertTrue(GuideText.winBlocked.contains("仍要运行"))
        XCTAssertEqual(GuideText.copied, "已复制，到电脑终端里粘贴运行")
    }
}
