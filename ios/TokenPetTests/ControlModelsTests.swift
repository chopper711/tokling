import CryptoKit
import XCTest
@testable import TokenPet

/// 遥控的数据形状：照小助手真实会发的 JSON（helper/src/types.ts、helper/test/control-*.test.ts）解码
final class ControlModelsTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    // MARK: 待批准

    func testApprovalFull() throws {
        let a = try decode(Approval.self, """
        {"id":"a1","sessionKey":"claude:s9","source":"managed","tool":"AskUserQuestion","kind":"other",
         "title":"Claude 想问你","detail":"选哪个？","choices":[{"question":"用哪个库","options":["A","B"]}],
         "canAllowForSession":true,"project":"demo","createdAt":"2026-11-26T08:00:00.000Z",
         "expiresAt":"2026-11-26T08:10:00.000Z","quiet":true,"extra":1}
        """)
        XCTAssertEqual(a.id, "a1")
        XCTAssertEqual(a.choices?.first?.options, ["A", "B"])
        XCTAssertEqual(a.quiet, true)
        XCTAssertTrue(a.canAllowForSession)
    }

    func testApprovalMinimal() throws {
        let a = try decode(Approval.self, """
        {"id":"a2","sessionKey":"claude:abc","source":"hook","tool":"Bash","kind":"shell",
         "title":"运行命令","detail":"ls","canAllowForSession":false,"createdAt":"2026-11-26T08:00:00.000Z"}
        """)
        XCTAssertNil(a.project)
        XCTAssertNil(a.choices)
        XCTAssertNil(a.expiresAt)
        XCTAssertNil(a.quiet)
        XCTAssertEqual(a.kind, "shell")
    }

    // MARK: 对话

    func testChatItems() throws {
        let user = try decode(ChatItem.self, #"{"n":1,"at":"2026-11-26T08:00:00.000Z","role":"user","text":"你好","clientMsgId":"m1"}"#)
        XCTAssertEqual(user.id, 1)
        XCTAssertEqual(user.clientMsgId, "m1")
        let act = try decode(ChatItem.self, #"{"n":3,"at":"2026-11-26T08:00:01.000Z","role":"activity","text":"读了 a.ts","kind":"read","status":"ok"}"#)
        XCTAssertEqual(act.kind, "read")
        XCTAssertEqual(act.status, "ok")
        let sys = try decode(ChatItem.self, #"{"n":4,"at":"2026-11-26T08:00:02.000Z","role":"system","text":"已停止"}"#)
        XCTAssertNil(sys.kind)
        XCTAssertNil(sys.clientMsgId)
    }

    func testManagedChatAndProjects() throws {
        let c = try decode(ManagedChat.self, """
        {"key":"claude:c1","tool":"claude","project":"demo","title":"修个 bug","mode":"ask","running":true,"updatedAt":"2026-11-26T08:00:00.000Z"}
        """)
        XCTAssertEqual(c.id, "claude:c1")
        XCTAssertTrue(c.running)

        struct Projects: Decodable { var projects: [ControlProject] }
        let p = try decode(Projects.self, #"{"projects":[{"id":"p1","name":"demo","lastUsedAt":"2026-11-25T00:00:00.000Z"},{"id":"p2","name":"other"}]}"#)
        XCTAssertEqual(p.projects.count, 2)
        XCTAssertNil(p.projects[1].lastUsedAt)
    }

    func testStatus() throws {
        let s = try decode(ControlStatus.self, """
        {"enabled":true,"granted":true,"scope":"full","hook":false,
         "claude":{"installed":true,"version":"2.1.0"},
         "tools":{"claude":{"installed":true,"version":"2.1.0"},"codex":{"installed":false}}}
        """)
        XCTAssertEqual(s.scope, .full)
        XCTAssertEqual(s.allTools["codex"], ToolInfo(installed: false, version: nil))

        let none = try decode(ControlStatus.self, #"{"enabled":false,"granted":false,"scope":null,"hook":false,"claude":{"installed":true}}"#)
        XCTAssertNil(none.scope)
        XCTAssertEqual(none.allTools["claude"]?.installed, true)

        let odd = try decode(ControlStatus.self, #"{"enabled":true,"granted":true,"scope":"admin"}"#)
        XCTAssertNil(odd.scope)
        XCTAssertTrue(odd.allTools.isEmpty)
    }

    // MARK: 事件

    func testEvents() throws {
        let add = try decode(ControlEvent.self, """
        {"seq":1800000000123,"type":"approval","op":"add","approval":{"id":"a1","sessionKey":"claude:s","source":"hook","tool":"Bash",
         "kind":"shell","title":"运行命令","detail":"ls","canAllowForSession":false,"createdAt":"2026-11-26T08:00:00.000Z"}}
        """)
        XCTAssertEqual(add.seq, 1_800_000_000_123)
        guard case let .approvalAdd(a) = add.kind else { return XCTFail("应是 approvalAdd") }
        XCTAssertEqual(a.id, "a1")

        let rm = try decode(ControlEvent.self, #"{"seq":1800000000124,"type":"approval","op":"remove","id":"a1","reason":"elsewhere"}"#)
        XCTAssertEqual(rm.kind, .approvalRemove(id: "a1"))

        let ctl = try decode(ControlEvent.self, #"{"seq":1800000000125,"type":"control","enabled":true,"granted":false}"#)
        XCTAssertEqual(ctl.kind, .control(enabled: true, granted: false))

        let chat = try decode(ControlEvent.self, #"{"seq":1800000000126,"type":"chat","key":"codex:t1","item":{"n":2,"at":"2026-11-26T08:00:00.000Z","role":"assistant","text":"好的"}}"#)
        guard case let .chat(key, item) = chat.kind else { return XCTFail("应是 chat") }
        XCTAssertEqual(key, "codex:t1")
        XCTAssertEqual(item.n, 2)

        let st = try decode(ControlEvent.self, #"{"seq":1800000000127,"type":"chatState","key":"claude:c1","running":false,"title":"新标题"}"#)
        XCTAssertEqual(st.kind, .chatState(key: "claude:c1", running: false, title: "新标题"))
        let st2 = try decode(ControlEvent.self, #"{"seq":1800000000128,"type":"chatState","key":"claude:c1","running":true}"#)
        XCTAssertEqual(st2.kind, .chatState(key: "claude:c1", running: true, title: nil))
        let st3 = try decode(ControlEvent.self, #"{"seq":1800000000129,"type":"chatState","key":"claude:c1","running":true,"mode":"bypass","activeModel":"claude-opus-5-5","activeModelName":"Opus 5.5"}"#)
        XCTAssertEqual(st3.kind, .chatState(key: "claude:c1", running: true, title: nil, mode: "bypass", activeModel: "claude-opus-5-5", activeModelName: "Opus 5.5"))
        let st4 = try decode(ControlEvent.self, #"{"seq":1800000000130,"type":"chatState","key":"claude:c1","running":true,"activeModel":"claude-opus-5","activeModelName":"Opus 5","modelMismatch":{"pcModel":"claude-opus-5-5","pcModelName":"Opus 5.5","pickId":"opus","oldBin":{"version":"2.1.236","newer":"2.1.332"}}}"#)
        XCTAssertEqual(st4.kind, .chatState(key: "claude:c1", running: true, title: nil, activeModel: "claude-opus-5", activeModelName: "Opus 5",
                                            modelMismatch: ModelMismatch(pcModel: "claude-opus-5-5", pcModelName: "Opus 5.5", pickId: "opus", oldBin: .init(version: "2.1.236", newer: "2.1.332"))))
        let st5 = try decode(ControlEvent.self, #"{"seq":1800000000131,"type":"chatState","key":"claude:c1","running":false,"modelMismatch":null}"#)
        XCTAssertEqual(st5.kind, .chatState(key: "claude:c1", running: false, title: nil, clearModelMismatch: true))

        let re = try decode(ControlEvent.self, #"{"type":"resync","seq":1800000000999}"#)
        XCTAssertEqual(re.kind, .resync)
        XCTAssertEqual(re.seq, 1_800_000_000_999)

        let unk = try decode(ControlEvent.self, #"{"seq":1800000000130,"type":"somethingNew","x":1}"#)
        XCTAssertEqual(unk.kind, .unknown)
        let unkOp = try decode(ControlEvent.self, #"{"seq":1800000000131,"type":"approval","op":"update","id":"a1"}"#)
        XCTAssertEqual(unkOp.kind, .unknown)
    }

    func testPoll() throws {
        let p = try decode(ControlPoll.self, """
        {"seq":1800000000200,"events":[{"seq":1800000000199,"type":"approval","op":"remove","id":"a1","reason":"timeout"},{"seq":1800000000200,"type":"weird"}]}
        """)
        guard case let .events(seq, evs) = p else { return XCTFail("应是 events") }
        XCTAssertEqual(seq, 1_800_000_000_200)
        XCTAssertEqual(evs.map(\.kind), [.approvalRemove(id: "a1"), .unknown])

        XCTAssertEqual(try decode(ControlPoll.self, #"{"type":"resync","seq":1800000000300}"#), .resync(seq: 1_800_000_000_300))
        XCTAssertEqual(try decode(ControlPoll.self, #"{"seq":1800000000300,"events":[]}"#), .events(seq: 1_800_000_000_300, []))
    }

    /// 事件流里的一条：evt 方向的信封，拆开再解码
    func testOpenSealedEvent() throws {
        let key = SymmetricKey(size: .bits256)
        let path = "/v1/control/events"
        let plain = Data(#"{"seq":1800000000500,"type":"control","enabled":false,"granted":true}"#.utf8)
        let env = try ControlCrypto.seal(plain, key: key, dir: .evt, method: "GET", path: path, now: Date())
        let data = try JSONEncoder().encode(env)
        let ev = try ControlClient.openEvent(data, key: key, path: path)
        XCTAssertEqual(ev.seq, 1_800_000_000_500)
        XCTAssertEqual(ev.kind, .control(enabled: false, granted: true))
        // 方向不对（res）拆不开
        let wrong = try JSONEncoder().encode(ControlCrypto.seal(plain, key: key, dir: .res, method: "GET", path: path, now: Date()))
        XCTAssertThrowsError(try ControlClient.openEvent(wrong, key: key, path: path))
    }

    // MARK: 错误

    func testErrorPlain() {
        let e = ControlError.parse(status: 403, data: Data(#"{"error":"这台手机还没获准遥控","code":"notGranted"}"#.utf8))
        XCTAssertEqual(e.code, "notGranted")
        XCTAssertEqual(e.message, "这台手机还没获准遥控")
        XCTAssertEqual(e.status, 403)

        let agent = ControlError.parse(status: 502, data: Data(#"{"error":"claude 没登录","code":"agentFailed"}"#.utf8))
        XCTAssertEqual(agent.code, "agentFailed")

        let junk = ControlError.parse(status: 500, data: Data("oops".utf8))
        XCTAssertNil(junk.code)
        XCTAssertEqual(junk.status, 500)
    }

    /// 失败请求的密钥和钥匙串里现在的密钥：只有还是同一把时，授权类错误才算数
    func testKeyStillCurrent() {
        let old = Data(repeating: 1, count: 32)
        let new = Data(repeating: 2, count: 32)
        XCTAssertTrue(ControlClient.keyStillCurrent(used: old, current: old))
        XCTAssertFalse(ControlClient.keyStillCurrent(used: old, current: new))   // 升级后存了新密钥，旧请求的 403 晚到
        XCTAssertFalse(ControlClient.keyStillCurrent(used: old, current: nil))   // 已经删过了
    }

    // MARK: 路径

    func testPathEncoding() {
        XCTAssertEqual(ControlClient.segment("claude:abc-1"), "claude%3Aabc-1")
        XCTAssertEqual(ControlClient.segment("a/b?c#d"), "a%2Fb%3Fc%23d")
        XCTAssertEqual(ControlClient.sessionPath("codex:t1", "/messages"), "/v1/control/sessions/codex%3At1/messages")
    }
}
