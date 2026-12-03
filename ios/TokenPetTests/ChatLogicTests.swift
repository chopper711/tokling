import XCTest
@testable import TokenPet

/// 对话第二版的纯逻辑：分块、步骤、Markdown、diff、滚动、状态胶囊、首页入口
final class ChatLogicTests: XCTestCase {

    private func item(_ n: Int, _ role: String, _ text: String = "", at sec: Int = 0, kind: String? = nil, status: String? = nil) -> ChatItem {
        ChatItem(n: n, at: String(format: "2026-11-26T10:00:%02dZ", sec), role: role, text: text, kind: kind, status: status, clientMsgId: nil)
    }

    private func approval(_ id: String, at sec: Int) -> Approval {
        Approval(id: id, sessionKey: "claude:x", source: "managed", tool: "claude", kind: "shell", title: "要运行命令",
                 detail: "npm test", choices: nil, canAllowForSession: true, project: "p",
                 createdAt: String(format: "2026-11-26T10:00:%02d.500Z", sec), expiresAt: nil, quiet: nil)
    }

    // MARK: 新字段

    func testChatItemDecodesNewFields() throws {
        let json = #"{"n":3,"at":"2026-11-26T10:00:00Z","role":"activity","text":"npm test","kind":"shell","status":"ok","detail":"ok\n","detailKind":"output","detailTruncated":true,"exitCode":1,"durationMs":1520}"#
        let it = try JSONDecoder().decode(ChatItem.self, from: Data(json.utf8))
        XCTAssertEqual(it.detailKind, "output")
        XCTAssertEqual(it.detailTruncated, true)
        XCTAssertEqual(it.exitCode, 1)
        XCTAssertEqual(it.durationMs, 1520)
        let old = try JSONDecoder().decode(ChatItem.self, from: Data(#"{"n":1,"at":"x","role":"assistant","text":"hi"}"#.utf8))
        XCTAssertNil(old.streaming)
        XCTAssertNil(old.detail)
    }

    func testSameNOverwritesInPlace() {
        var s = ControlStore()
        _ = s.beginItems("k")
        var a = item(2, "assistant", "你")
        a.streaming = true
        s.apply(ControlEvent(seq: 0, kind: .chat(key: "k", item: item(1, "user", "问"))))
        s.apply(ControlEvent(seq: 0, kind: .chat(key: "k", item: a)))
        a.text = "你好，世界"
        s.apply(ControlEvent(seq: 0, kind: .chat(key: "k", item: a)))
        a.streaming = nil
        s.apply(ControlEvent(seq: 0, kind: .chat(key: "k", item: a)))
        XCTAssertEqual(s.items["k"]?.map(\.n), [1, 2])
        XCTAssertEqual(s.items["k"]?.last?.text, "你好，世界")
        XCTAssertNil(s.items["k"]?.last?.streaming)
    }

    func testSameShapeForThrottle() {
        let a = ["k": [item(1, "user"), item(2, "assistant", "a")]]
        var b = a
        b["k"]![1].text = "ab"
        XCTAssertTrue(ControlFeed.sameShape(a, b), "只是内容变了")
        b["k"]!.append(item(3, "activity"))
        XCTAssertFalse(ControlFeed.sameShape(a, b), "多了一条")
        XCTAssertFalse(ControlFeed.sameShape(a, ["k": a["k"]!, "j": []]), "多了一个对话")
    }

    // MARK: 分块

    func testBlocksGroupConsecutiveActivities() {
        let items = [
            item(1, "user", "修一下", at: 1),
            item(2, "activity", "a.ts", at: 2, kind: "read", status: "ok"),
            item(3, "activity", "b", at: 3, kind: "search", status: "ok"),
            item(4, "assistant", "找到了", at: 4),
            item(5, "activity", "a.ts", at: 5, kind: "edit", status: "ok"),
            item(6, "system", "已停止", at: 6),
        ]
        let b = ChatFlow.blocks(items)
        XCTAssertEqual(b.map(\.id), ["u1", "s2", "r4", "s5", "y6"])
        if case let .steps(list) = b[1] { XCTAssertEqual(list.map(\.n), [2, 3]) } else { XCTFail() }
    }

    func testApprovalInsertedWhereItAppearsAndSplitsSteps() {
        let items = [
            item(1, "user", "跑测试", at: 1),
            item(2, "activity", "a.ts", at: 2, kind: "edit", status: "ok"),
            item(3, "activity", "npm test", at: 3, kind: "shell", status: "running"),
            item(4, "activity", "b.ts", at: 8, kind: "read", status: "ok"),
        ]
        let b = ChatFlow.blocks(items, approvals: [approval("ap", at: 3)])
        XCTAssertEqual(b.map(\.id), ["u1", "s2", "aap", "s4"], "卡片插在命令后面，后面的步骤另起一组")
    }

    func testDecidedReplacesPendingAndPlaceholdersStayLast() {
        let ap = approval("ap", at: 2)
        var ph = item(-1, "user", "接着改")
        ph.at = "2026-11-26T09:00:00Z"   // 占位用手机时间，可能比电脑早
        let items = [item(1, "user", "问", at: 1), item(2, "assistant", "答", at: 5), ph]
        let b = ChatFlow.blocks(items, approvals: [ap], decided: [DecidedApproval(approval: ap, decision: "deny")])
        XCTAssertEqual(b.map(\.id), ["u1", "dap", "r2", "u-1"])
        XCTAssertEqual(DecidedApproval(approval: ap, decision: "deny").label, "已拒绝")
        XCTAssertEqual(DecidedApproval(approval: ap, decision: "allowSession").label, "这次对话都同意了")
    }

    func testApprovalWithoutItemsGoesEnd() {
        XCTAssertEqual(ChatFlow.blocks([], approvals: [approval("x", at: 1)]).map(\.id), ["ax"])
    }

    // MARK: 步骤

    /// 小助手发来的那一行自带动词（“跑了 ls”“Ran `ls`”“Denied: rm x”），行首已经有加粗的动词，再显示一遍就成了“Ran Ran …”（2026-12-02）
    func testTargetDropsHelperVerb() {
        XCTAssertEqual(ChatSteps.target("Ran `touch x`"), "`touch x`")
        XCTAssertEqual(ChatSteps.target("Running npm test"), "npm test")
        XCTAssertEqual(ChatSteps.target("Looked up example.com"), "example.com")
        XCTAssertEqual(ChatSteps.target("Denied: rm x"), "rm x")
        XCTAssertEqual(ChatSteps.target("Used server.tool"), "server.tool")
        XCTAssertEqual(ChatSteps.target("跑了 ls"), "ls")
        XCTAssertEqual(ChatSteps.target("正在读 a.swift"), "a.swift")
        XCTAssertEqual(ChatSteps.target("拒绝了：rm x"), "rm x")
        XCTAssertEqual(ChatSteps.target("用了 server.tool"), "server.tool")
        // 演示数据和旧小助手只给对象，原样留着
        XCTAssertEqual(ChatSteps.target("npm test"), "npm test")
        XCTAssertEqual(ChatSteps.target("Readme.md"), "Readme.md")
    }

    func testVerbAndSummary() {
        XCTAssertEqual(ChatSteps.verb("shell", status: "running"), "在跑")
        XCTAssertEqual(ChatSteps.verb("shell", status: "ok"), "跑了")
        XCTAssertEqual(ChatSteps.verb("read", status: "ok"), "读了")
        XCTAssertEqual(ChatSteps.verb("edit", status: "denied"), "拒绝了")
        XCTAssertEqual(ChatSteps.verb("shell", status: "denied"), "拒绝了")
        XCTAssertEqual(ChatSteps.verb(nil, status: "ok"), "用了工具")
        let done = [item(1, "activity", kind: "read", status: "ok"), item(2, "activity", kind: "read", status: "ok"),
                    item(3, "activity", kind: "shell", status: "ok"), item(4, "activity", kind: "mcp", status: "ok")]
        XCTAssertEqual(ChatSteps.summary(done), "4 步 · 读 2 · 跑 1 · 其它 1")
        XCTAssertEqual(ChatSteps.summary(done + [item(5, "activity", kind: "edit", status: "running")]), "正在干活 · 第 5 步")
    }

    func testExpandRules() {
        var run = item(1, "activity", "npm test", kind: "shell", status: "running")
        XCTAssertFalse(ChatSteps.autoExpanded(run), "还没输出不展开")
        XCTAssertFalse(ChatSteps.expandable(run, stream: true))
        run.detail = "> test"
        run.detailKind = "output"
        XCTAssertTrue(ChatSteps.autoExpanded(run), "在跑、有输出：展开看实时输出")
        XCTAssertTrue(ChatSteps.expandable(run, stream: true))
        XCTAssertFalse(ChatSteps.expandable(run, stream: false), "旧版小助手不给展开箭头")
        var done = run
        done.status = "ok"
        XCTAssertFalse(ChatSteps.isExpanded(done, override: nil), "跑完自动收起")
        XCTAssertTrue(ChatSteps.isExpanded(done, override: true), "手动展开的保持展开")
        XCTAssertFalse(ChatSteps.isExpanded(run, override: false), "手动收起的不再自动展开")
        XCTAssertTrue(ChatSteps.groupAutoOpen([done, run]))
        XCTAssertFalse(ChatSteps.groupAutoOpen([done, done]))
        XCTAssertTrue(ChatSteps.groupAutoOpen([done]), "只有一步就直接显示")
    }

    func testDurationAndTail() {
        XCTAssertNil(ChatSteps.duration(nil))
        XCTAssertEqual(ChatSteps.duration(300), "<1 秒")
        XCTAssertEqual(ChatSteps.duration(4200), "4.2 秒")
        XCTAssertEqual(ChatSteps.duration(42_000), "42 秒")
        XCTAssertEqual(ChatSteps.duration(65_000), "1 分 5 秒")
        XCTAssertEqual(ChatSteps.duration(120_000), "2 分")
        let text = (1...20).map { "l\($0)" }.joined(separator: "\n") + "\n\n"
        let t = ChatSteps.tail(text, lines: 3)
        XCTAssertEqual(t.text, "l18\nl19\nl20")
        XCTAssertEqual(t.hidden, 17)
        XCTAssertEqual(ChatSteps.tail("a\nb", lines: 3).hidden, 0)
        let h = ChatSteps.head(text, lines: 2)
        XCTAssertEqual(h.text, "l1\nl2")
        XCTAssertEqual(h.hidden, 18)
    }

    // MARK: Markdown

    func testMarkdownBlocks() {
        let s = """
        ### 跑完了

        第一段
        第二行

        - 一
        - 二
          续行
        1. 甲
        2) 乙

        > 引用

        ---
        ```bash
        npm test
        ```
        """
        XCTAssertEqual(ChatMarkdown.blocks(s), [
            .heading(level: 3, text: "跑完了"),
            .paragraph("第一段\n第二行"),
            .list([MDListItem(indent: 0, marker: "•", text: "一"), MDListItem(indent: 0, marker: "•", text: "二\n续行"),
                   MDListItem(indent: 0, marker: "1.", text: "甲"), MDListItem(indent: 0, marker: "2.", text: "乙")]),
            .quote("引用"),
            .rule,
            .code(lang: "bash", text: "npm test", closed: true),
        ])
    }

    func testMarkdownUnclosedFenceWhileStreaming() {
        XCTAssertEqual(ChatMarkdown.blocks("看这里\n```swift\nlet a = 1"), [
            .paragraph("看这里"),
            .code(lang: "swift", text: "let a = 1", closed: false),
        ])
    }

    func testMarkdownNotHeadingOrList() {
        XCTAssertEqual(ChatMarkdown.blocks("#没空格\n**粗体** 开头\n2026.11 发布"), [.paragraph("#没空格\n**粗体** 开头\n2026.11 发布")])
        XCTAssertEqual(ChatMarkdown.blocks("  - 缩进"), [.list([MDListItem(indent: 1, marker: "•", text: "缩进")])])
        XCTAssertEqual(ChatMarkdown.blocks(""), [])
    }

    // MARK: diff

    func testDiffParse() {
        let d = """
        diff --git a/src/a.ts b/src/a.ts
        index 123..456 100644
        --- a/src/a.ts
        +++ b/src/a.ts
        @@ -1,3 +1,3 @@
         keep
        -old
        +new
        +more
        \\ No newline at end of file

        """
        let info = ChatDiff.parse(d)
        XCTAssertEqual(info.file, "src/a.ts")
        XCTAssertEqual(info.added, 2)
        XCTAssertEqual(info.removed, 1)
        XCTAssertEqual(info.lines.map(\.kind), [.hunk, .ctx, .del, .add, .add])
        XCTAssertEqual(info.lines[1].text, "keep")
        XCTAssertEqual(info.lines[3].text, "new")
    }

    func testDiffNewAndDeletedFile() {
        XCTAssertEqual(ChatDiff.parse("--- /dev/null\n+++ b/new.md\n@@ -0,0 +1 @@\n+hi").file, "new.md")
        let del = ChatDiff.parse("--- a/old.md\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye")
        XCTAssertEqual(del.file, "old.md")
        XCTAssertEqual(del.removed, 1)
        XCTAssertNil(ChatDiff.parse("+x").file)
    }

    // MARK: 滚动

    func testScrollFollow() {
        XCTAssertTrue(ChatScroll.nearBottom(sentinelMinY: 700, viewportHeight: 700))
        XCTAssertTrue(ChatScroll.nearBottom(sentinelMinY: 760, viewportHeight: 700), "差一点也算")
        XCTAssertFalse(ChatScroll.nearBottom(sentinelMinY: 1200, viewportHeight: 700))
        XCTAssertTrue(ChatScroll.shouldFollow(atBottom: true, dragging: false, mine: false))
        XCTAssertFalse(ChatScroll.shouldFollow(atBottom: false, dragging: false, mine: false), "往上翻了不抢")
        XCTAssertFalse(ChatScroll.shouldFollow(atBottom: true, dragging: true, mine: false), "手指按着不抢")
        XCTAssertTrue(ChatScroll.shouldFollow(atBottom: false, dragging: false, mine: true), "自己发的一定滚")
        XCTAssertTrue(ChatScroll.nextAtBottom(current: false, near: true, userScrolling: false), "回到底部")
        XCTAssertTrue(ChatScroll.nextAtBottom(current: true, near: false, userScrolling: false), "新内容挤下去还算在底部")
        XCTAssertFalse(ChatScroll.nextAtBottom(current: true, near: false, userScrolling: true), "手指滑走了")
        XCTAssertFalse(ChatScroll.nextAtBottom(current: false, near: false, userScrolling: false))
        XCTAssertTrue(ChatScroll.showJump(atBottom: false, blockCount: 3))
        XCTAssertFalse(ChatScroll.showJump(atBottom: true, blockCount: 3))
        XCTAssertFalse(ChatScroll.showJump(atBottom: false, blockCount: 0))
    }

    // MARK: 状态胶囊

    func testStatus() {
        let ask = item(1, "user", "跑测试", at: 1)
        XCTAssertEqual(ChatStatus.of(running: false, items: [], pending: 0).phase, .idle)
        XCTAssertEqual(ChatStatus.of(running: true, items: [ask], pending: 0).text, "思考中")
        XCTAssertNotNil(ChatStatus.of(running: true, items: [ask], pending: 0).since)
        let run = item(2, "activity", "npm test", at: 2, kind: "shell", status: "running")
        XCTAssertEqual(ChatStatus.of(running: true, items: [ask, run], pending: 0).text, "正在跑 npm test")
        XCTAssertEqual(ChatStatus.of(running: true, items: [ask, run], pending: 1).phase, .waiting)
        var r = item(3, "assistant", "好", at: 3)
        r.streaming = true
        XCTAssertEqual(ChatStatus.of(running: true, items: [ask, r], pending: 0).phase, .replying)
        r.streaming = nil
        r.at = "2026-11-26T10:01:16Z"
        let done = ChatStatus.of(running: false, items: [ask, r], pending: 0)
        XCTAssertEqual(done.phase, .done)
        XCTAssertEqual(done.text, "完成 · 用时 1:15")
        XCTAssertNil(done.since)
        XCTAssertEqual(ChatStatus.of(running: false, items: [ask, item(4, "system", "已停止", at: 4)], pending: 0).phase, .stopped)
    }

    // MARK: 首页入口

    func testEntryVisibilityAndBadge() {
        let run = ManagedChat(key: "claude:1", tool: "claude", project: "p", title: "t", mode: "ask", running: true, updatedAt: "2026-11-26T10:00:00Z")
        XCTAssertNil(ChatEntry.info(caps: [], isDemo: false, pending: 0, chats: []), "旧版小助手不支持遥控：不显示")
        XCTAssertEqual(ChatEntry.info(caps: ["control"], isDemo: false, pending: 2, chats: [run]), ChatEntry.Info(pending: 2, running: true))
        XCTAssertEqual(ChatEntry.info(caps: [], isDemo: true, pending: 0, chats: []), ChatEntry.Info(pending: 0, running: false))
    }

    func testRecentAndProjects() {
        func c(_ k: String, running: Bool = false, at: String) -> ManagedChat {
            ManagedChat(key: k, tool: "claude", project: "p", title: k, mode: "ask", running: running, updatedAt: at)
        }
        let list = [c("a", at: "3"), c("b", running: true, at: "2"), c("c", at: "1")]
        XCTAssertEqual(ChatEntry.recent(list, waiting: ["c"]).map(\.key), ["b", "c", "a"], "在跑的、等批准的先放")
        XCTAssertEqual(ChatEntry.recent(list, waiting: [], limit: 2).map(\.key), ["b", "a"])

        let ps = [ControlProject(id: "x", name: "zeta", lastUsedAt: nil),
                  ControlProject(id: "y", name: "beta", lastUsedAt: "2026-11-20T00:00:00Z"),
                  ControlProject(id: "z", name: "alpha", lastUsedAt: nil),
                  ControlProject(id: "w", name: "gamma", lastUsedAt: "2026-11-25T00:00:00Z")]
        XCTAssertEqual(ChatEntry.sortedProjects(ps).map(\.id), ["w", "y", "z", "x"])
        XCTAssertEqual(ChatEntry.defaultProject(ps, last: "x"), "x", "上次选的还在")
        XCTAssertEqual(ChatEntry.defaultProject(ps, last: "gone"), "w", "不在了挑最近用过的")
        XCTAssertEqual(ChatEntry.defaultProject([], last: "x"), "")
    }

    // MARK: 演示

    func testDemoHistoryHasFullDetails() {
        let items = ControlDemo.data().items[ControlDemo.chatKey] ?? []
        let shell = items.first { $0.kind == "shell" }
        XCTAssertEqual(shell?.detailKind, "output")
        XCTAssertEqual(shell?.exitCode, 0)
        let edit = items.first { $0.kind == "edit" }
        XCTAssertEqual(edit?.detailKind, "diff")
        XCTAssertEqual(ChatDiff.parse(edit?.detail ?? "").file, "src/components/LoginForm.tsx")
        XCTAssertGreaterThan(ChatDiff.parse(ControlDemo.liveDiff).added, 5)
        XCTAssertTrue(ChatMarkdown.blocks(ControlDemo.liveSummary).contains { if case .code = $0 { return true } else { return false } })
    }
}
