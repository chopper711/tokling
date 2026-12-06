import XCTest
@testable import TokenPet

/// 对话第三版的纯逻辑：能力判断、项目按工具分、模型和强度、接着聊电脑上的会话
final class ChatPickerTests: XCTestCase {

    // MARK: 能力

    func testCaps() {
        XCTAssertTrue(ChatCaps.has(ChatCaps.picker, caps: [], isDemo: true), "演示里都有")
        XCTAssertFalse(ChatCaps.has(ChatCaps.picker, caps: ["control", "chatStream"], isDemo: false))
        XCTAssertTrue(ChatCaps.has(ChatCaps.adopt, caps: ["chatAdopt"], isDemo: false))
        XCTAssertFalse(ChatCaps.has(ChatCaps.adopt, caps: ["chatPicker"], isDemo: false), "两个能力分开判断")
        XCTAssertTrue(ChatCaps.has(ChatCaps.bypassMode, caps: [], isDemo: true), "演示里支持 bypassMode")
        XCTAssertFalse(ChatCaps.has(ChatCaps.bypassMode, caps: ["control", "chatPicker"], isDemo: false))
        XCTAssertTrue(ChatCaps.has(ChatCaps.bypassMode, caps: ["bypassMode"], isDemo: false))
    }

    // MARK: 项目按工具分

    private func proj(_ id: String, _ tools: [String]?, manual: Bool? = nil) -> ControlProject {
        ControlProject(id: id, name: id, lastUsedAt: nil, tools: tools, manual: manual)
    }

    func testProjectsForTool() {
        let list = [proj("both", ["claude", "codex"]), proj("c", ["claude"]), proj("x", ["codex"]),
                    proj("manual", [], manual: true), proj("orphan", [])]
        XCTAssertEqual(ChatProjects.forTool(list, tool: "claude").map(\.id), ["both", "c", "manual"])
        XCTAssertEqual(ChatProjects.forTool(list, tool: "codex").map(\.id), ["both", "x", "manual"])
    }

    func testOldHelperWithoutToolsShowsAll() {
        let list = [proj("a", nil), proj("b", nil)]
        XCTAssertEqual(ChatProjects.forTool(list, tool: "codex").map(\.id), ["a", "b"])
    }

    func testCacheKey() {
        XCTAssertEqual(ChatProjects.cacheKey(tool: "codex", picker: true), "codex")
        XCTAssertEqual(ChatProjects.cacheKey(tool: "codex", picker: false), ChatProjects.cacheKey(tool: "claude", picker: false),
                       "旧版小助手两个工具共用一份")
    }

    func testEmptyText() {
        XCTAssertEqual(ChatProjects.emptyText(tool: "codex", picker: true),
                       "电脑上还没用 Codex 干过活。先在电脑上用一次，或者在电脑的 Tokling 面板里「遥控 → 添加文件夹」。")
        XCTAssertTrue(ChatProjects.emptyText(tool: "claude", picker: true).contains("Claude Code"))
        XCTAssertTrue(ChatProjects.emptyText(tool: "codex", picker: false).contains("Claude Code / Codex"), "旧版不按工具说")
    }

    func testDemoProjectsDifferByTool() {
        let all = ControlClient.demoProjects
        let c = Set(ChatProjects.forTool(all, tool: "claude").map(\.name))
        let x = Set(ChatProjects.forTool(all, tool: "codex").map(\.name))
        XCTAssertNotEqual(c, x)
        XCTAssertTrue(c.contains("scripts") && x.contains("scripts"), "手动加的两边都有")
        XCTAssertFalse(x.contains("tokling"))
        XCTAssertFalse(c.contains("video-studio"))
    }

    // MARK: 强度

    func testEffortNames() {
        XCTAssertEqual(["low", "medium", "high", "xhigh", "max"].map(ChatModels.effortName), ["低", "中", "高", "很高", "最高"])
        XCTAssertEqual(ChatModels.effortName("minimal"), "极低")
        XCTAssertEqual(ChatModels.effortName("turbo"), "turbo", "认不出的原样显示")
    }

    private func model(_ id: String, efforts: [String]?, def: String? = nil, isDefault: Bool? = nil) -> ControlModel {
        ControlModel(id: id, name: id.capitalized, description: nil, efforts: efforts, defaultEffort: def, isDefault: isDefault)
    }

    func testEffortsSortedAndDeduped() {
        let m = model("x", efforts: ["max", "low", "turbo", "high", "low"])
        XCTAssertEqual(ChatModels.efforts(m), ["low", "high", "max", "turbo"])
        XCTAssertEqual(ChatModels.efforts(model("y", efforts: nil)), [])
    }

    func testPickUsesDefaultEffortWhenValid() {
        XCTAssertEqual(ChatModels.pick(model("opus", efforts: ["low", "high"], def: "high")), ModelChoice(model: "opus", effort: "high"))
        XCTAssertEqual(ChatModels.pick(model("opus", efforts: ["low", "high"], def: "max")), ModelChoice(model: "opus", effort: nil))
        XCTAssertEqual(ChatModels.pick(model("haiku", efforts: nil, def: "high")), ModelChoice(model: "haiku", effort: nil))
    }

    func testResolveSavedChoice() {
        let list = ControlModelList(models: [model("opus", efforts: ["low", "high"], def: "high"), model("haiku", efforts: nil)],
                                    default: nil, error: nil)
        XCTAssertEqual(ChatModels.resolve(.pc, in: list), .pc)
        XCTAssertEqual(ChatModels.resolve(ModelChoice(model: "opus", effort: "low"), in: list), ModelChoice(model: "opus", effort: "low"))
        XCTAssertEqual(ChatModels.resolve(ModelChoice(model: "opus", effort: "max"), in: list), ModelChoice(model: "opus", effort: "high"),
                       "强度不支持换成默认")
        XCTAssertEqual(ChatModels.resolve(ModelChoice(model: "gone", effort: "high"), in: list), .pc, "模型没了回到跟电脑上一样")
        XCTAssertEqual(ChatModels.resolve(ModelChoice(model: "opus", effort: "low"), in: .empty), .pc, "拉失败只有跟电脑上一样")
    }

    func testLabels() {
        let list = ControlModelList(models: [model("opus", efforts: ["high"], def: "high", isDefault: true)],
                                    default: .init(model: "opus", effort: "high"), error: nil)
        XCTAssertEqual(ChatModels.label(.pc, in: list), "跟电脑上一样")
        XCTAssertEqual(ChatModels.label(.pc, in: list, activeModel: "Opus 5.5"), "跟电脑上一样（Opus 5.5）")
        XCTAssertEqual(ChatModels.label(ModelChoice(model: "opus", effort: "high"), in: list, activeModel: "Opus 5.5"), "Opus · 高")
        XCTAssertEqual(ChatModels.label(ModelChoice(model: "opus", effort: "high"), in: list), "Opus · 高")
        XCTAssertEqual(ChatModels.label(ModelChoice(model: "opus", effort: nil), in: list), "Opus")
        XCTAssertEqual(ChatModels.label(ModelChoice(model: "x1", effort: "low"), in: nil), "x1 · 低", "列表没到时用 id")
        XCTAssertEqual(ChatModels.pcNote(list), "电脑上现在用 Opus · 高")
        let noDefault = ControlModelList(models: [model("opus", efforts: nil, isDefault: true)], default: nil, error: nil)
        XCTAssertEqual(ChatModels.pcNote(noDefault), "电脑上现在用 Opus", "没 default 时用 isDefault 那项")
        XCTAssertNil(ChatModels.pcNote(.empty))
    }

    func testCurrentChoiceInChat() {
        var c = ManagedChat(key: "claude:a", tool: "claude", project: "p", title: "", mode: "ask", running: false, updatedAt: "")
        XCTAssertEqual(ChatModels.current(next: nil, chat: c), .pc)
        c.model = "opus"
        c.effort = "high"
        XCTAssertEqual(ChatModels.current(next: nil, chat: c), ModelChoice(model: "opus", effort: "high"))
        XCTAssertEqual(ChatModels.current(next: ModelChoice(model: "sonnet", effort: "low"), chat: c), ModelChoice(model: "sonnet", effort: "low"),
                       "改过的优先")
    }

    func testSaveAndLoadPerTool() {
        let d = UserDefaults(suiteName: "ChatPickerTests")!
        d.removePersistentDomain(forName: "ChatPickerTests")
        XCTAssertEqual(ChatModels.saved(tool: "claude", defaults: d), .pc)
        ChatModels.save(ModelChoice(model: "opus", effort: "max"), tool: "claude", defaults: d)
        ChatModels.save(ModelChoice(model: "terra", effort: nil), tool: "codex", defaults: d)
        XCTAssertEqual(ChatModels.saved(tool: "claude", defaults: d), ModelChoice(model: "opus", effort: "max"))
        XCTAssertEqual(ChatModels.saved(tool: "codex", defaults: d), ModelChoice(model: "terra", effort: nil))
        ChatModels.save(.pc, tool: "claude", defaults: d)
        XCTAssertEqual(ChatModels.saved(tool: "claude", defaults: d), .pc)
    }

    func testModelListDecodes() throws {
        let json = #"""
        {"models":[{"id":"opus","name":"Opus","description":"强","efforts":["low","high"],"defaultEffort":"high","isDefault":true}],
         "default":{"model":"opus","effort":"high"}}
        """#
        let l = try JSONDecoder().decode(ControlModelList.self, from: Data(json.utf8))
        XCTAssertEqual(l.models.first?.efforts, ["low", "high"])
        XCTAssertEqual(l.default?.effort, "high")
        let fail = try JSONDecoder().decode(ControlModelList.self, from: Data(#"{"models":[],"default":null,"error":"没装"}"#.utf8))
        XCTAssertEqual(fail.error, "没装")
        XCTAssertNil(fail.default)
    }

    func testManagedChatNewFieldsOptional() throws {
        let old = #"{"key":"claude:a","tool":"claude","project":"p","title":"t","mode":"ask","running":false,"updatedAt":"x"}"#
        let c = try JSONDecoder().decode(ManagedChat.self, from: Data(old.utf8))
        XCTAssertNil(c.origin)
        XCTAssertFalse(c.fromPC)
        let new = #"{"key":"claude:b","tool":"claude","project":"p","title":"t","mode":"ask","running":false,"updatedAt":"x","origin":"pc","forked":true,"model":"opus","effort":"max"}"#
        let d = try JSONDecoder().decode(ManagedChat.self, from: Data(new.utf8))
        XCTAssertTrue(d.fromPC)
        XCTAssertEqual(d.forked, true)
        XCTAssertEqual(d.model, "opus")
        XCTAssertNil(d.activeModel)
        XCTAssertNil(d.activeModelName)
        let active = #"{"key":"claude:c","tool":"claude","project":"p","title":"t","mode":"bypass","running":false,"updatedAt":"x","activeModel":"claude-opus-5-5","activeModelName":"Opus 5.5"}"#
        let e = try JSONDecoder().decode(ManagedChat.self, from: Data(active.utf8))
        XCTAssertEqual(e.mode, "bypass")
        XCTAssertEqual(e.activeModel, "claude-opus-5-5")
        XCTAssertEqual(e.activeModelName, "Opus 5.5")
        XCTAssertEqual(ChatModels.activeModelLabel(for: e), "Opus 5.5")
        var onlyId = e
        onlyId.activeModelName = nil
        XCTAssertEqual(ChatModels.activeModelLabel(for: onlyId), "claude-opus-5-5", "没有 activeModelName 时退回 activeModel")
        var none = onlyId
        none.activeModel = nil
        XCTAssertNil(ChatModels.activeModelLabel(for: none))
        let p = try JSONDecoder().decode(ControlProject.self, from: Data(#"{"id":"a","name":"a","tools":["codex"],"manual":true}"#.utf8))
        XCTAssertEqual(p.tools, ["codex"])
        XCTAssertEqual(p.manual, true)
    }

    // MARK: 接着聊

    func testAdoptConflictAsksToFork() {
        let open = ControlError(code: "sessionOpen", message: "电脑上这个会话的窗口还开着", status: 409)
        XCTAssertEqual(AdoptFlow.after(open, forked: false), .confirmFork)
        XCTAssertEqual(AdoptFlow.after(open, forked: true), .fail("电脑上这个会话的窗口还开着"), "已经 fork 了还 409 就不再问")
        XCTAssertEqual(AdoptFlow.after(ControlError(code: nil, message: "冲突", status: 409), forked: false), .confirmFork)
        XCTAssertEqual(AdoptFlow.after(ControlError(code: "notFound", message: "没找到", status: 404), forked: false), .fail("没找到"))
        XCTAssertEqual(AdoptFlow.after(.offline, forked: false), .fail(ControlError.offline.message))
    }

    func testAdoptEntry() {
        let caps: Set<String> = ["control", "chatAdopt"]
        XCTAssertEqual(AdoptFlow.entry(tool: "claude", key: "claude:a", caps: [], isDemo: false, full: true, chats: []), .hidden,
                       "小助手不支持就不显示")
        XCTAssertEqual(AdoptFlow.entry(tool: "gemini", key: "gemini:a", caps: caps, isDemo: false, full: true, chats: []), .hidden)
        XCTAssertEqual(AdoptFlow.entry(tool: "claude", key: "claude:a", caps: caps, isDemo: false, full: false, chats: []), .setup)
        XCTAssertEqual(AdoptFlow.entry(tool: "codex", key: "codex:a", caps: caps, isDemo: false, full: true, chats: []), .adopt)
        let c = ManagedChat(key: "claude:a", tool: "claude", project: "p", title: "", mode: "ask", running: false, updatedAt: "", origin: "pc")
        XCTAssertEqual(AdoptFlow.entry(tool: "claude", key: "claude:a", caps: caps, isDemo: false, full: true, chats: [c]), .open(c),
                       "已经接着聊着的直接打开")
        XCTAssertEqual(AdoptFlow.entry(tool: "claude", key: "claude:a", caps: [], isDemo: true, full: true, chats: []), .adopt)
    }

    func testDividerAndHints() {
        let div = ChatItem(n: 5, at: "2026-11-26T10:00:00Z", role: "system", text: "前面是电脑上的对话", kind: nil, status: nil, clientMsgId: nil)
        let stop = ChatItem(n: 6, at: "2026-11-26T10:00:01Z", role: "system", text: "已停止", kind: nil, status: nil, clientMsgId: nil)
        XCTAssertTrue(AdoptFlow.isDivider(div))
        XCTAssertFalse(AdoptFlow.isDivider(stop))
        let u = ChatItem(n: 1, at: "2026-11-26T09:00:00Z", role: "user", text: "hi", kind: nil, status: nil, clientMsgId: nil)
        let blocks = ChatFlow.blocks([u, div, stop])
        XCTAssertEqual(AdoptFlow.dividerIndex(blocks), 1)
        XCTAssertNil(AdoptFlow.dividerIndex(ChatFlow.blocks([u, stop])))

        var c = ManagedChat(key: "codex:a", tool: "codex", project: "p", title: "", mode: "ask", running: false, updatedAt: "")
        XCTAssertNil(AdoptFlow.resumeHint(c), "手机发起的没有")
        XCTAssertNil(AdoptFlow.originNote(c))
        c.origin = "pc"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上用 `codex resume` 能看到手机上聊的内容")
        c.tool = "claude"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上用 `claude --resume` 能看到手机上聊的内容")
        c.forked = true
        XCTAssertNil(AdoptFlow.resumeHint(c), "fork 的回电脑也看不到")
        XCTAssertEqual(AdoptFlow.originNote(c), "复制自电脑上的对话")
        XCTAssertTrue(ChatText.subtitle(c).hasSuffix("复制自电脑上的对话"))
    }

    // MARK: 对话第四版：接管前先选、Codex 写锁、按 client 写提示

    func testAdoptPlan() {
        let new: Set<String> = ["chatAdopt", "adoptChoice"]
        XCTAssertEqual(AdoptFlow.plan(tool: "claude", caps: ["chatAdopt"], isDemo: false), .legacy, "旧小助手走原来的流程")
        XCTAssertEqual(AdoptFlow.plan(tool: "codex", caps: ["chatAdopt"], isDemo: false), .legacy)
        XCTAssertEqual(AdoptFlow.plan(tool: "claude", caps: new, isDemo: false), .choose)
        XCTAssertEqual(AdoptFlow.plan(tool: "codex", caps: new, isDemo: false), .direct)
        XCTAssertEqual(AdoptFlow.plan(tool: "claude", caps: [], isDemo: true), .choose, "演示里什么都有")
    }

    func testAdoptLockedOnNewHelper() {
        let msg = "电脑上的 Codex 桌面端正开着这个对话，Codex 同一时间只让一个地方写。先在电脑上退出它，再点重试；或者另开一份接着聊。"
        let e = ControlError(code: "sessionOpen", message: msg, status: 409)
        XCTAssertEqual(AdoptFlow.after(e, forked: false, plan: .direct), .locked(msg), "弹窗显示小助手给的那句话")
        XCTAssertEqual(AdoptFlow.after(e, forked: false, plan: .choose), .locked(msg))
        XCTAssertEqual(AdoptFlow.after(e, forked: false, plan: .legacy), .confirmFork, "旧小助手照旧问要不要另开一份")
        XCTAssertEqual(AdoptFlow.after(e, forked: true, plan: .direct), .fail(msg), "另开一份还冲突就不再问")
        XCTAssertEqual(AdoptFlow.after(.offline, forked: false, plan: .direct), .fail(ControlError.offline.message))
    }

    func testAdoptChoiceText() {
        XCTAssertEqual(AdoptFlow.chooseTitle, "怎么接着聊？")
        XCTAssertEqual(AdoptFlow.sameNote(clientName: "终端里的 Claude Code"),
                       "电脑上要把终端里的 Claude Code 里的这个对话关掉再重新打开，才看得到手机上聊的。在没关的旧窗口里接着打字，会和手机这边岔开。")
        XCTAssertEqual(AdoptFlow.sameNote(clientName: "Claude 桌面端"),
                       "电脑上要把Claude 桌面端里的这个对话关掉再重新打开，才看得到手机上聊的。在没关的旧窗口里接着打字，会和手机这边岔开。")
        XCTAssertEqual(AdoptFlow.forkNote, "复制一份接着聊，电脑上原来的不受影响，两边各聊各的。")
        XCTAssertEqual(AdoptFlow.clientName(nil, tool: "claude"), "电脑上的 Claude Code")
        XCTAssertEqual(AdoptFlow.clientName(AdoptInfo(tool: "codex", client: "unknown", clientName: " "), tool: "codex"), "电脑上的 Codex")
        XCTAssertEqual(AdoptFlow.clientName(AdoptInfo(tool: "codex", client: "desktop", clientName: "Codex 桌面端"), tool: "codex"), "Codex 桌面端")
        XCTAssertEqual(AdoptFlow.joinMixed("电脑上的", "Codex"), "电脑上的 Codex")
        XCTAssertEqual(AdoptFlow.joinMixed("Codex", "，好"), "Codex，好")
        XCTAssertEqual(AdoptFlow.joinMixed("", "好"), "好")
    }

    func testAdoptInfoAndChatDecode() throws {
        let i = try JSONDecoder().decode(AdoptInfo.self, from: Data(#"{"tool":"claude","client":"desktop","clientName":"Claude 桌面端"}"#.utf8))
        XCTAssertEqual(i.client, "desktop")
        let c = try JSONDecoder().decode(ManagedChat.self, from: Data(#"""
        {"key":"claude:a","tool":"claude","project":"p","title":"t","mode":"ask","running":false,"updatedAt":"","origin":"pc","client":"terminal","clientName":"终端里的 Claude Code"}
        """#.utf8))
        XCTAssertEqual(c.client, "terminal")
        XCTAssertEqual(c.clientName, "终端里的 Claude Code")
        let it = try JSONDecoder().decode(ChatItem.self, from: Data(#"{"n":3,"at":"","role":"user","text":"hi","status":"failed","failReason":"locked","clientMsgId":"x"}"#.utf8))
        XCTAssertTrue(ChatFailed.isFailed(it))
        XCTAssertEqual(it.failReason, "locked")
        let old = try JSONDecoder().decode(ChatItem.self, from: Data(#"{"n":3,"at":"","role":"user","text":"hi"}"#.utf8))
        XCTAssertNil(old.failReason)
        XCTAssertFalse(ChatFailed.isFailed(old))
    }

    func testResumeHintByClient() {
        var c = ManagedChat(key: "claude:a", tool: "claude", project: "p", title: "", mode: "ask", running: false, updatedAt: "", origin: "pc")
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上用 `claude --resume` 能看到手机上聊的内容", "旧小助手不给 client，照旧")
        c.client = "terminal"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，退出旧窗口后用 `claude --resume` 重新打开，才看得到手机上聊的")
        c.client = "desktop"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，在 Claude 桌面端把这个对话关掉再打开，才看得到手机上聊的")
        c.client = "ide"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，在编辑器里把这个对话关掉再打开，才看得到手机上聊的")
        c.client = "unknown"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上用 `claude --resume` 能看到手机上聊的内容")
        c.tool = "codex"
        c.client = "terminal"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上用 `codex resume` 能看到手机上聊的内容")
        c.client = "desktop"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，在 Codex 桌面端重新打开这个对话，才看得到手机上聊的")
        c.forked = true
        XCTAssertNil(AdoptFlow.resumeHint(c))
    }

    func testResumeHintAntigravityHasRealId() {
        let id = "8f3a2c1e-0b7d-4e6a-9c55-1234567890ab"
        let c = ManagedChat(key: "antigravity:\(id)", tool: "antigravity", project: "p", title: "", mode: "ask", running: false, updatedAt: "", origin: "pc")
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，用 `agy --conversation \(id)` 接着聊，能看到手机上聊的内容")
    }

    func testLaterDivider() {
        func sys(_ n: Int, _ t: String) -> ChatItem {
            ChatItem(n: n, at: "2026-11-26T10:00:0\(n)Z", role: "system", text: t, kind: nil, status: nil, clientMsgId: nil)
        }
        let first = sys(1, "前面是电脑上的对话")
        let later = sys(2, "下面是电脑上后来聊的")
        XCTAssertTrue(AdoptFlow.isLaterDivider(later))
        XCTAssertFalse(AdoptFlow.isLaterDivider(first))
        XCTAssertFalse(AdoptFlow.isDivider(later), "后来聊的不算接管那条，前面的不压暗")
        XCTAssertNil(AdoptFlow.dividerIndex(ChatFlow.blocks([later])))
        XCTAssertEqual(AdoptFlow.dividerIndex(ChatFlow.blocks([first, later])), 0)
    }

    func testRestoreFailedText() {
        XCTAssertEqual(ChatFailed.restore("再跑一遍测试", into: ""), "再跑一遍测试")
        XCTAssertEqual(ChatFailed.restore("再跑一遍测试", into: "  "), "再跑一遍测试")
        XCTAssertEqual(ChatFailed.restore("再跑一遍测试", into: "顺便"), "顺便\n再跑一遍测试", "已有内容时接在后面")
        XCTAssertEqual(ChatFailed.restore("再跑一遍测试", into: "顺便\n"), "顺便\n再跑一遍测试")
        XCTAssertEqual(ChatFailed.restore("  ", into: "顺便"), "顺便")
        let u = ChatItem(n: 1, at: "", role: "user", text: "hi", kind: nil, status: "failed", clientMsgId: "x")
        let a = ChatItem(n: 2, at: "", role: "activity", text: "npm test", kind: "shell", status: "failed", clientMsgId: nil)
        XCTAssertTrue(ChatFailed.isFailed(u))
        XCTAssertFalse(ChatFailed.isFailed(a), "只看用户消息")
    }

    func testDemoAdoptText() {
        XCTAssertEqual(ControlDemo.lockedError(clientName: "Codex 桌面端"),
                       "电脑上的 Codex 桌面端正开着这个对话，Codex 同一时间只让一个地方写。先在电脑上退出它，再点重试；或者另开一份接着聊。")
        XCTAssertEqual(ControlDemo.lockedNote(clientName: "终端里的 Codex"),
                       "电脑上的终端里的 Codex 正开着这个对话，先在电脑上退出它，再重新发")
        XCTAssertEqual(ControlDemo.adoptInfo(key: "codex:x").client, "desktop")
        XCTAssertEqual(ControlDemo.adoptInfo(key: "claude:x").clientName, "终端里的 Claude Code")
        XCTAssertTrue(AdoptFlow.isLaterDivider(ControlDemo.pcLater()[0]))
    }

    // MARK: 演示

    func testDemoModelsAndHistory() {
        for tool in ["claude", "codex"] {
            let l = ControlDemo.models(tool)
            XCTAssertGreaterThanOrEqual(l.models.count, 2)
            XCTAssertNotNil(ChatModels.pcNote(l))
            XCTAssertTrue(l.models.contains { !ChatModels.efforts($0).isEmpty })
        }
        let h = ControlDemo.history(tool: "claude", projectId: "demo-my-app")
        XCTAssertGreaterThanOrEqual(h.count, 2)
        XCTAssertTrue(h[0].open, "第一个窗口开着，演示确认框")
        XCTAssertFalse(h[1].open)
        XCTAssertTrue(ControlDemo.history(tool: "codex", projectId: "demo-tokling").isEmpty, "Codex 没用过这个项目")
        let ctx = ControlDemo.pcContext(tool: "claude", title: "修个按钮")
        XCTAssertEqual(ctx.map(\.n), Array(1...ctx.count))
        XCTAssertEqual(ctx.first?.role, "user")
        XCTAssertEqual(ctx.last?.role, "assistant")
    }

    // MARK: Antigravity 遥控

    func testAntigravityNamesAndHints() {
        XCTAssertEqual(AgentTools.all, ["claude", "codex", "antigravity"])
        XCTAssertEqual(AgentTools.name("antigravity"), "Antigravity")
        XCTAssertEqual(AgentTools.name("claude"), "Claude Code")
        XCTAssertEqual(AgentTools.name("other"), "Other") // 不认识的工具首字母大写（设计 2026-12-02 4.4）
        XCTAssertEqual(AgentTools.resumeCommand("antigravity"), "agy --conversation")
        XCTAssertFalse(AgentTools.canFork("antigravity"))
        XCTAssertFalse(AgentTools.canFork("codex"))
        XCTAssertTrue(AgentTools.canFork("claude"))
        XCTAssertEqual(ChatText.toolName("antigravity"), "Antigravity")
    }

    func testAntigravityResumeGoesDirect() {
        let new: Set<String> = ["chatAdopt", "adoptChoice"]
        XCTAssertEqual(AdoptFlow.plan(tool: "antigravity", caps: new, isDemo: false), .direct)
        XCTAssertEqual(AdoptFlow.entry(tool: "antigravity", key: "antigravity:a", caps: ["chatAdopt"], isDemo: false, full: true, chats: []), .adopt)
        XCTAssertEqual(AdoptFlow.clientName(nil, tool: "antigravity"), "电脑上的 Antigravity")
        var c = ManagedChat(key: "antigravity:a", tool: "antigravity", project: "p", title: "", mode: "ask", running: false, updatedAt: "", origin: "pc")
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，用 `agy --conversation a` 接着聊，能看到手机上聊的内容")
        c.client = "terminal"
        XCTAssertEqual(AdoptFlow.resumeHint(c), "回到电脑上，用 `agy --conversation a` 接着聊，能看到手机上聊的内容")
    }

    func testAntigravityHistoryNotHidden() {
        let caps: Set<String> = ["control", ChatCaps.history]
        XCTAssertEqual(PCHistoryFlow.mode(tool: "antigravity", caps: caps, isDemo: false, state: .granted(.full)), .show)
        XCTAssertEqual(PCHistoryFlow.mode(tool: "gemini", caps: caps, isDemo: false, state: .granted(.full)), .hidden)
    }

    func testNoToolInstalledCountsAntigravity() {
        let off = ToolInfo(installed: false), on = ToolInfo(installed: true)
        XCTAssertFalse(ControlGuide.noToolInstalled(["claude": off, "codex": off, "antigravity": on]))
        XCTAssertTrue(ControlGuide.noToolInstalled(["claude": off, "codex": off, "antigravity": off]))
        XCTAssertTrue(ControlGuide.noToolInstalled(["claude": off, "codex": off]), "旧小助手没有 antigravity 键")
    }

    func testVisibleToolsHidesUninstalledAntigravity() {
        let off = ToolInfo(installed: false), on = ToolInfo(installed: true)
        XCTAssertEqual(AgentTools.visible(["claude": on, "codex": on, "antigravity": on]), ["claude", "codex", "antigravity"])
        XCTAssertEqual(AgentTools.visible(["claude": on, "codex": on, "antigravity": off]), ["claude", "codex"])
        XCTAssertEqual(AgentTools.visible(["claude": on, "codex": on]), ["claude", "codex"], "键缺失不显示")
        XCTAssertEqual(AgentTools.visible(["claude": off, "codex": off]), ["claude", "codex"], "Claude、Codex 没装仍在")
        XCTAssertEqual(AgentTools.visible([:]), ["claude", "codex"], "没报工具清单")
    }

    // MARK: 模型不一致提醒

    func testModelMismatchFlowVisibilityAndDismiss() {
        let suite = "ModelMismatchFlowTests"
        let d = UserDefaults(suiteName: suite)!
        d.removePersistentDomain(forName: suite)
        let mm = ModelMismatch(pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5", pickId: "opus")
        var c = ManagedChat(key: "claude:s1", tool: "claude", project: "p", title: "t", mode: "ask", running: false, updatedAt: "",
                            activeModel: "claude-opus-5", activeModelName: "Opus 5", modelMismatch: mm)

        XCTAssertEqual(ModelMismatchFlow.visible(for: c, nextChoice: nil, defaults: d), mm)
        // 本地改用 pickId 后立即隐藏
        let picked = ModelMismatchFlow.choice(for: "opus", in: ControlDemo.models("claude"))
        XCTAssertEqual(picked, ModelChoice(model: "opus", effort: "high"))
        XCTAssertNil(ModelMismatchFlow.visible(for: c, nextChoice: picked, defaults: d))

        // 点 × 关掉后按会话 key + pcModel 记住
        ModelMismatchFlow.dismiss(sessionKey: c.key, pcModel: mm.pcModel, defaults: d)
        XCTAssertNil(ModelMismatchFlow.visible(for: c, nextChoice: nil, defaults: d))

        // 电脑端模型变了再提醒
        c.modelMismatch = ModelMismatch(pcModel: "claude-sonnet-5", pcModelName: "Sonnet 5", pickId: "sonnet")
        XCTAssertEqual(ModelMismatchFlow.visible(for: c, nextChoice: nil, defaults: d), c.modelMismatch)

        // 会话本身已指定模型时不显示
        c.model = "sonnet"
        XCTAssertNil(ModelMismatchFlow.visible(for: c, nextChoice: nil, defaults: d))
    }
}
