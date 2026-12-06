import XCTest
@testable import TokenPet

/// 新对话页底栏（工具 / 项目 / 模型 / 强度）和待批准来源的纯逻辑
final class ChatComposerTests: XCTestCase {
    private let on = ToolInfo(installed: true), off = ToolInfo(installed: false)

    private func defaults() -> UserDefaults {
        let name = "tokenpet.tests.composer"
        UserDefaults().removePersistentDomain(forName: name)
        return UserDefaults(suiteName: name)!
    }

    private func proj(_ id: String, _ at: String?) -> ControlProject {
        ControlProject(id: id, name: id, lastUsedAt: at, tools: ["claude"])
    }

    private var codexModels: ControlModelList {
        ControlModelList(models: [
            ControlModel(id: "a", name: "A", efforts: ["high", "low", "medium"], defaultEffort: "medium", isDefault: true),
            ControlModel(id: "b", name: "B", efforts: nil, defaultEffort: nil),
        ], default: .init(model: "a", effort: "high"), error: nil)
    }

    // MARK: 工具

    func testToolsOnlyInstalled() {
        XCTAssertEqual(ChatComposer.tools(["claude": on, "codex": off, "antigravity": on]), ["claude", "antigravity"])
        XCTAssertEqual(ChatComposer.tools(["claude": off, "codex": off]), [], "都没装就一个都不列")
        XCTAssertEqual(ChatComposer.tools([:]), ["claude", "codex"], "旧小助手不报清单：Claude Code、Codex 都列")
        XCTAssertEqual(ChatComposer.tools(["claude": on, "codex": on]), ["claude", "codex"], "没有 antigravity 键就不列")
    }

    func testToolFallsBackWhenLastGone() {
        XCTAssertEqual(ChatComposer.tool(last: "codex", available: ["claude", "codex"]), "codex")
        XCTAssertEqual(ChatComposer.tool(last: "codex", available: ["antigravity"]), "antigravity")
        XCTAssertEqual(ChatComposer.tool(last: "codex", available: []), "codex")
    }

    // MARK: 项目记忆

    func testProjectRememberedPerTool() {
        let d = defaults()
        XCTAssertEqual(ChatComposer.lastProject(tool: "claude", defaults: d), "")
        d.set("old", forKey: ChatComposer.projectKey)
        XCTAssertEqual(ChatComposer.lastProject(tool: "claude", defaults: d), "old", "上一版只存了一个，先用它")
        ChatComposer.saveProject("p1", tool: "claude", defaults: d)
        ChatComposer.saveProject("p2", tool: "codex", defaults: d)
        XCTAssertEqual(ChatComposer.lastProject(tool: "claude", defaults: d), "p1")
        XCTAssertEqual(ChatComposer.lastProject(tool: "codex", defaults: d), "p2")
        XCTAssertEqual(ChatComposer.lastProject(tool: "antigravity", defaults: d), "p2", "没记过的工具用最后选的")
        ChatComposer.saveProject("", tool: "claude", defaults: d)
        XCTAssertEqual(ChatComposer.lastProject(tool: "claude", defaults: d), "p1", "空的不存")
    }

    // MARK: 换工具后重新校验

    func testReconcile() {
        let list = [proj("x", "2026-11-01T00:00:00Z"), proj("y", "2026-11-20T00:00:00Z")]
        var r = ChatComposer.reconcile(projects: list, lastProject: "x", saved: .pc, models: nil)
        XCTAssertEqual(r.project, "x")
        r = ChatComposer.reconcile(projects: list, lastProject: "gone", saved: .pc, models: nil)
        XCTAssertEqual(r.project, "y", "上次的不在这个工具里就挑最近用过的")
        r = ChatComposer.reconcile(projects: nil, lastProject: "gone", saved: .pc, models: nil)
        XCTAssertEqual(r.project, "gone", "还没拉到清单先留着")
        r = ChatComposer.reconcile(projects: [], lastProject: "x", saved: .pc, models: nil)
        XCTAssertEqual(r.project, "")

        let saved = ModelChoice(model: "zzz", effort: "high")
        r = ChatComposer.reconcile(projects: list, lastProject: "x", saved: saved, models: nil)
        XCTAssertEqual(r.choice, saved, "模型清单没到先用存下的")
        r = ChatComposer.reconcile(projects: list, lastProject: "x", saved: saved, models: codexModels)
        XCTAssertEqual(r.choice, .pc, "这个工具没有这个模型：回到跟电脑上一样")
        r = ChatComposer.reconcile(projects: list, lastProject: "x", saved: ModelChoice(model: "a", effort: "max"), models: codexModels)
        XCTAssertEqual(r.choice, ModelChoice(model: "a", effort: "medium"), "强度不支持换成模型默认")
    }

    // MARK: 模型和强度胶囊

    func testModelChip() {
        XCTAssertEqual(ChatComposer.modelLabel(.pc, in: codexModels), "默认模型")
        XCTAssertEqual(ChatComposer.modelLabel(ModelChoice(model: "b"), in: codexModels), "B")
        XCTAssertEqual(ChatComposer.modelLabel(ModelChoice(model: "q"), in: nil), "q")
        XCTAssertEqual(ChatComposer.setModel(nil), .pc)
        XCTAssertEqual(ChatComposer.setModel(codexModels.models[0]), ModelChoice(model: "a", effort: "medium"))
    }

    func testEffortChipFollowsPC() {
        // 跟电脑上一样：强度按电脑默认模型列，现在的强度看电脑上的
        XCTAssertEqual(ChatComposer.efforts(.pc, in: codexModels), ["low", "medium", "high"])
        XCTAssertEqual(ChatComposer.effort(.pc, in: codexModels), "high")
        XCTAssertEqual(ChatComposer.effortLabel(.pc, in: codexModels), "高")
        // 选了强度就把电脑默认的模型定下来
        XCTAssertEqual(ChatComposer.setEffort("low", on: .pc, in: codexModels), ModelChoice(model: "a", effort: "low"))
        XCTAssertEqual(ChatComposer.efforts(.pc, in: nil), [], "清单没到不显示强度")
        XCTAssertEqual(ChatComposer.effortLabel(.pc, in: nil), "默认强度")
        XCTAssertEqual(ChatComposer.setEffort("low", on: .pc, in: nil), .pc, "不知道模型就不动")
    }

    func testEffortChipWithModel() {
        let b = ModelChoice(model: "b")
        XCTAssertEqual(ChatComposer.efforts(b, in: codexModels), [], "不能调强度的模型不显示强度胶囊")
        let a = ModelChoice(model: "a", effort: "low")
        XCTAssertEqual(ChatComposer.effort(a, in: codexModels), "low")
        XCTAssertEqual(ChatComposer.setEffort("high", on: a, in: codexModels), ModelChoice(model: "a", effort: "high"))
        // 没有 default 字段时看标了 isDefault 的模型
        var l = codexModels
        l.default = nil
        XCTAssertEqual(ChatComposer.pcModel(l)?.id, "a")
        XCTAssertEqual(ChatComposer.effort(.pc, in: l), "medium")
    }

    // MARK: 能不能发

    func testCanSend() {
        let list = [proj("x", nil)]
        XCTAssertTrue(ChatComposer.canSend(text: " 修一下 ", starting: false, remoteOff: false, toolOK: true, projects: list, projectId: "x"))
        XCTAssertFalse(ChatComposer.canSend(text: "  ", starting: false, remoteOff: false, toolOK: true, projects: list, projectId: "x"))
        XCTAssertFalse(ChatComposer.canSend(text: "a", starting: false, remoteOff: false, toolOK: true, projects: list, projectId: "y"))
        XCTAssertFalse(ChatComposer.canSend(text: "a", starting: false, remoteOff: false, toolOK: true, projects: nil, projectId: "x"))
        XCTAssertFalse(ChatComposer.canSend(text: "a", starting: true, remoteOff: false, toolOK: true, projects: list, projectId: "x"))
        XCTAssertFalse(ChatComposer.canSend(text: "a", starting: false, remoteOff: true, toolOK: true, projects: list, projectId: "x"))
        XCTAssertFalse(ChatComposer.canSend(text: "a", starting: false, remoteOff: false, toolOK: false, projects: list, projectId: "x"))
    }

    // MARK: 权限模式

    func testModeRememberedPerToolAndFallbackWithoutCap() {
        let d = defaults()
        XCTAssertEqual(ChatModes.modeKey("claude"), "chat.mode.claude")
        XCTAssertEqual(ChatModes.saved(tool: "claude", canBypass: true, defaults: d), .ask, "默认每步都问我")
        XCTAssertEqual(ChatModes.available(canBypass: false), [.ask, .edits])
        XCTAssertEqual(ChatModes.available(canBypass: true), [.ask, .edits, .bypass])

        ChatModes.save(.edits, tool: "claude", defaults: d)
        ChatModes.save(.bypass, tool: "codex", defaults: d)
        XCTAssertEqual(ChatModes.saved(tool: "claude", canBypass: false, defaults: d), .edits, "老小助手也支持 edits")
        XCTAssertEqual(ChatModes.saved(tool: "codex", canBypass: true, defaults: d), .bypass)
        XCTAssertEqual(ChatModes.saved(tool: "codex", canBypass: false, defaults: d), .ask, "无 bypassMode 时退回 ask")
        XCTAssertEqual(ChatModes.resolve("unknown", canBypass: true), .ask, "不认识的值退回 ask")

        let c = ManagedChat(key: "claude:a", tool: "claude", project: "p", title: "", mode: "edits", running: false, updatedAt: "")
        XCTAssertEqual(ChatModes.current(next: nil, chat: c), .edits)
        XCTAssertEqual(ChatModes.current(next: .bypass, chat: c), .bypass)
    }

    // MARK: 待批准来源

    private func approval(_ key: String, tool: String, source: String = "hook") -> Approval {
        Approval(id: "1", sessionKey: key, source: source, tool: tool, kind: "shell", title: "要运行命令", detail: "ls",
                 choices: nil, canAllowForSession: false, project: "p", createdAt: "", expiresAt: nil, quiet: nil)
    }

    func testApprovalSourceTool() {
        XCTAssertEqual(ApprovalSource.tool(approval("codex:t1", tool: "codex")), "codex")
        XCTAssertEqual(ApprovalSource.tool(approval("antigravity:s1", tool: "antigravity")), "antigravity")
        XCTAssertEqual(ApprovalSource.tool(approval("codex:t1", tool: "")), "codex", "tool 没填看 key 前缀")
        XCTAssertEqual(ApprovalSource.tool(approval("antigravity:s1", tool: "agy")), "antigravity")
        XCTAssertEqual(ApprovalSource.tool(approval("x:1", tool: "gemini")), "gemini", "都认不出就原样")
        XCTAssertTrue(ApprovalSource.fromTerminal(approval("codex:t1", tool: "codex")))
        XCTAssertFalse(ApprovalSource.fromTerminal(approval("codex:t1", tool: "codex", source: "managed")))
    }

    func testApprovalSourceLabel() {
        XCTAssertEqual(ApprovalSource.label(project: "my-app", tool: "codex"), "my-app · Codex")
        XCTAssertEqual(ApprovalSource.label(project: nil, tool: "antigravity"), "Antigravity")
        XCTAssertEqual(ApprovalSource.label(project: "my-app", tool: ""), "my-app")
    }
}
