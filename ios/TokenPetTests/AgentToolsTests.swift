import XCTest
@testable import TokenPet

/// 工具名单由电脑下发（设计 2026-12-02-tool-list-grok-cursor 4.4）：老小助手退回内置三家，新小助手照名单显示
final class AgentToolsTests: XCTestCase {
    override func tearDown() {
        AgentTools.update(nil)
        super.tearDown()
    }

    private let grokJSON = #"""
    {"enabled":true,"granted":true,"scope":"full","tools":{"claude":{"installed":true}},
     "toolList":[
      {"id":"claude","name":"Claude Code","shortName":"Claude","color":"#FF8A3D","installed":true,"version":"2.0.0","listWhenMissing":true,
       "canFork":true,"hasHistory":true,"hasModels":true,"hasEffort":true,"resumeCommand":"claude --resume {id}",
       "install":{"before":"在终端里运行","command":"npm install -g @anthropic-ai/claude-code","after":"装完运行 claude 按提示登录"}},
      {"id":"grok","name":"Grok","color":"#E6E6E6","installed":true,"listWhenMissing":false,
       "canFork":false,"hasHistory":false,"hasModels":true,"hasEffort":true,"resumeCommand":"grok --resume {id}",
       "install":{"before":"装 Grok","after":"运行 grok login"}},
      {"id":"cursor","name":"Cursor","color":"#7AA2F7","installed":false,"listWhenMissing":false,
       "canFork":false,"hasHistory":true,"hasModels":true,"hasEffort":false,"asksBeforeEdits":false,
       "install":{"before":"装 Cursor","after":"运行 agent login"}}
     ]}
    """#

    func testFallbackMatchesBuiltins() {
        AgentTools.update(nil)
        XCTAssertEqual(AgentTools.all, ["claude", "codex", "antigravity"])
        XCTAssertEqual(AgentTools.name("claude"), "Claude Code")
        XCTAssertEqual(AgentTools.name("codex"), "Codex")
        XCTAssertEqual(AgentTools.name("antigravity"), "Antigravity")
        XCTAssertEqual(AgentTools.colorHex("claude"), 0xFF8A3D)
        XCTAssertEqual(AgentTools.colorHex("codex"), 0x2EE6C9)
        XCTAssertEqual(AgentTools.colorHex("antigravity"), 0x8B7CFF)
        XCTAssertTrue(AgentTools.canFork("claude"))
        XCTAssertFalse(AgentTools.canFork("codex"))
        XCTAssertFalse(AgentTools.canFork("antigravity"))
        XCTAssertEqual(AgentTools.resumeCommand("claude"), "claude --resume")
        XCTAssertEqual(AgentTools.resumeCommand("codex"), "codex resume")
        XCTAssertEqual(AgentTools.resumeCommand("antigravity"), "agy --conversation")
        XCTAssertEqual(AgentTools.resumeCommand("antigravity", sessionId: "abc"), "agy --conversation abc")
        // Antigravity 没装或旧小助手没报时不列；Claude、Codex 没装也列
        XCTAssertEqual(AgentTools.visible([:]), ["claude", "codex"])
        XCTAssertEqual(AgentTools.visible(["antigravity": ToolInfo(installed: true)]), ["claude", "codex", "antigravity"])
        // 锁住时能不能另开一份：老规矩是 Antigravity 以外都能
        XCTAssertTrue(AgentTools.forkWhenLocked("codex"))
        XCTAssertFalse(AgentTools.forkWhenLocked("antigravity"))
    }

    func testDecodesToolList() throws {
        let s = try JSONDecoder().decode(ControlStatus.self, from: Data(grokJSON.utf8))
        let list = try XCTUnwrap(s.toolList)
        XCTAssertEqual(list.map(\.id), ["claude", "grok", "cursor"])
        XCTAssertNil(list[1].shortName)
        XCTAssertNil(list[1].resumeHints)
        XCTAssertEqual(list[0].install.command, "npm install -g @anthropic-ai/claude-code")
        // 老字段还在
        XCTAssertEqual(s.allTools["claude"]?.installed, true)
    }

    func testListOrderAndVisibility() throws {
        let s = try JSONDecoder().decode(ControlStatus.self, from: Data(grokJSON.utf8))
        AgentTools.update(s.toolList)
        XCTAssertEqual(AgentTools.all, ["claude", "grok", "cursor"])
        XCTAssertEqual(AgentTools.name("grok"), "Grok")
        XCTAssertEqual(AgentTools.colorHex("cursor"), 0x7AA2F7)
        // 没装、又不用列的不显示
        XCTAssertEqual(AgentTools.visible(s.allTools), ["claude", "grok"])
        XCTAssertEqual(AgentTools.resumeCommand("grok", sessionId: "s1"), "grok --resume s1")
        XCTAssertEqual(AgentTools.resumeCommand("cursor"), "")
        XCTAssertFalse(AgentTools.forkWhenLocked("grok"))
        XCTAssertFalse(AgentTools.hasHistory("grok"))
        XCTAssertTrue(AgentTools.hasHistory("claude"))
        // 装法用下发的
        XCTAssertEqual(ToolInstallGuide.step("grok")?.before, "装 Grok")
    }

    func testUnknownToolFallback() {
        XCTAssertEqual(AgentTools.name("newtool"), "Newtool")
        XCTAssertEqual(AgentTools.colorHex("newtool"), 0xB0B8C8)
        XCTAssertEqual(ToolColor.hex("newtool"), 0xB0B8C8)
        XCTAssertFalse(AgentTools.canFork("newtool"))
    }

    func testSharedCacheForWidgets() throws {
        let s = try JSONDecoder().decode(ControlStatus.self, from: Data(grokJSON.utf8))
        AgentTools.update(s.toolList)
        // 灵动岛、小组件读这份缓存
        XCTAssertEqual(AgentToolCache.name("grok"), "Grok")
        XCTAssertEqual(AgentToolCache.colorHex("cursor"), 0x7AA2F7)
        AgentTools.update(nil)
        XCTAssertNil(AgentToolCache.name("grok"))
    }

    func testShortProviderName() {
        func p(_ id: String, _ name: String) -> ProviderSnapshot {
            ProviderSnapshot(id: id, name: name, kind: "subscription", status: "ok", windows: [], updatedAt: "")
        }
        XCTAssertEqual(shortProviderName(p("grok", "Grok")), "GK")
        XCTAssertEqual(shortProviderName(p("cursor", "Cursor")), "CU")
        XCTAssertEqual(shortProviderName(p("antigravity", "Antigravity")), "AG")
        XCTAssertEqual(shortProviderName(p("codex", "Codex")), "Codex")
    }

    func testWatchPayloadCarriesTools() throws {
        let s = try JSONDecoder().decode(ControlStatus.self, from: Data(grokJSON.utf8))
        AgentTools.update(s.toolList)
        let payload = PhoneSync.toolsPayload()
        let data = try XCTUnwrap(payload["agentTools"] as? Data)
        let entries = try JSONDecoder().decode([AgentToolCache.Entry].self, from: data)
        XCTAssertEqual(entries.map(\.id), ["claude", "grok", "cursor"])
        XCTAssertEqual(entries[1].name, "Grok")
        XCTAssertEqual(entries[2].color, "#7AA2F7")
        // 老小助手：发空名单，手表退回写死的颜色
        AgentTools.update(nil)
        let empty = try JSONDecoder().decode([AgentToolCache.Entry].self, from: XCTUnwrap(PhoneSync.toolsPayload()["agentTools"] as? Data))
        XCTAssertEqual(empty, [])
    }

    /// Cursor 改文件从不先问（真机 2026-12-02 核对）：新对话页的说明要照实说；没有这个字段的（老小助手、其他工具）照旧
    func testAsksBeforeEdits() throws {
        let s = try JSONDecoder().decode(ControlStatus.self, from: Data(grokJSON.utf8))
        AgentTools.update(s.toolList)
        XCTAssertFalse(AgentTools.asksBeforeEdits("cursor"))
        XCTAssertTrue(AgentTools.asksBeforeEdits("grok"))
        XCTAssertTrue(AgentTools.asksBeforeEdits("claude"))
        XCTAssertTrue(ChatComposer.heroNote(tool: "cursor").contains("Cursor"))
        XCTAssertNotEqual(ChatComposer.heroNote(tool: "cursor"), ChatComposer.heroNote(tool: "claude"))
        AgentTools.update(nil)
        XCTAssertTrue(AgentTools.asksBeforeEdits("antigravity"))
    }
}
