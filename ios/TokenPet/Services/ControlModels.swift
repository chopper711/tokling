import Foundation

// 遥控用到的数据形状，字段名和 helper/src/types.ts 一一对应，日期都是字符串（要用时 parseISODate）。
// 字段能缺省的都写成可选，小助手加了新字段也不影响解码。

/// 一条待批准的工具调用
struct Approval: Codable, Identifiable, Equatable {
    struct Choice: Codable, Equatable {
        var question: String
        var options: [String]
    }

    var id: String
    var sessionKey: String
    var source: String              // managed / hook
    var tool: String
    var kind: String                // 和 SessionAction.kind 一样：read / edit / shell / search / web / agent / other
    var title: String
    var detail: String
    var choices: [Choice]?
    var canAllowForSession: Bool
    var project: String?
    var createdAt: String
    var expiresAt: String?
    var quiet: Bool?                // 人在电脑前：只显示，不震不响
}

/// 托管会话的一条聊天记录。同一个 n 会再来好几次（回复逐字长、命令输出在涨、状态变了），按 n 原地覆盖
struct ChatItem: Codable, Identifiable, Equatable {
    var id: Int { n }
    var n: Int
    var at: String
    var role: String                // user / assistant / activity / system
    var text: String
    var kind: String?               // 仅 activity
    var status: String?             // activity：running / ok / error / denied；user：failed（没发出去）
    var clientMsgId: String?        // 仅 user
    // 下面是对话第二版加的（旧版小助手不发，全是可选）
    var streaming: Bool? = nil      // 仅 assistant：还在往外吐，text 是目前为止的全文
    var detail: String? = nil       // 仅 activity：命令输出 / diff / 读到的内容
    var detailKind: String? = nil   // output / diff / text
    var detailTruncated: Bool? = nil
    var exitCode: Int? = nil        // 仅命令类，结束后有
    var durationMs: Double? = nil   // 仅 activity，结束后有
    // 对话第四版：没发出去的原因。locked = 电脑上有人开着这个对话，Codex 不让两边同时写
    var failReason: String? = nil
}

/// 实际用的模型和电脑上不一致时的提醒信息（1.1.2，老手机忽略）
struct ModelMismatch: Codable, Equatable {
    struct OldBin: Codable, Equatable {
        var version: String
        var newer: String
    }

    var pcModel: String
    var pcModelName: String? = nil
    var pickId: String? = nil
    var oldBin: OldBin? = nil

    /// 给人看的电脑端模型名，优先 pcModelName
    var displayName: String {
        if let n = pcModelName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty { return n }
        return pcModel
    }
}

/// 手机发起的对话（小助手那边叫 ManagedSession）
struct ManagedChat: Codable, Identifiable, Equatable {
    var id: String { key }
    var key: String                 // "claude:<id>" / "codex:<id>"，里面有冒号
    var tool: String                // claude / codex
    var project: String
    var title: String
    var mode: String                // ask / edits / bypass
    var running: Bool
    var updatedAt: String
    // 对话第三版加的（旧版小助手不发）
    /// 现在生效的模型和推理强度；不知道就没有
    var model: String? = nil
    var effort: String? = nil
    /// phone：手机上发起的；pc：从电脑上的会话接过来的
    var origin: String? = nil
    /// 接过来时电脑上的窗口还开着，另开了一份
    var forked: Bool? = nil
    // 对话第四版：电脑上是用什么开的这个会话（只有 origin 为 pc 的才带）
    /// terminal / desktop / ide / unknown
    var client: String? = nil
    var clientName: String? = nil
    // 1.1：接过来之前电脑上聊的在哪（原会话 key、编号小于 before 的那些），对话页上面自动拉出来
    var earlier: Earlier? = nil
    // 1.1.2：AI 实际在用的模型（目前只有 Claude 报），没指定模型时在胶囊里显示
    var activeModel: String? = nil
    var activeModelName: String? = nil
    // 1.1.2：实际模型和电脑上不一致时的提醒
    var modelMismatch: ModelMismatch? = nil

    struct Earlier: Codable, Equatable {
        var key: String
        var before: Int
    }

    var fromPC: Bool { origin == "pc" }
}

/// 接管前先问一句（GET /v1/control/adopt/info）：这个会话在电脑上是用什么开的
struct AdoptInfo: Codable, Equatable {
    var tool: String
    /// terminal / desktop / ide / unknown
    var client: String
    /// 给人看的名字，比如"终端里的 Claude Code""Codex 桌面端"
    var clientName: String
}

/// 电脑上能发起对话的项目；只有 id 和名字，路径不出电脑
struct ControlProject: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var lastUsedAt: String?
    /// 这个项目用过哪些工具（claude / codex）；旧版小助手不给
    var tools: [String]? = nil
    /// 电脑面板里手动加的文件夹
    var manual: Bool? = nil
}

/// 电脑上能用的一个模型（GET /v1/control/models）
struct ControlModel: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var description: String?
    /// low / medium / high / xhigh / max（Codex 还可能有 minimal）；空 = 不能调强度
    var efforts: [String]?
    var defaultEffort: String?
    var isDefault: Bool?
}

/// 模型列表；拉失败时 models 是空的、error 有话
struct ControlModelList: Codable, Equatable {
    struct Default: Codable, Equatable {
        var model: String?
        var effort: String?
    }
    var models: [ControlModel]
    var `default`: Default?
    var error: String?

    static let empty = ControlModelList(models: [], default: nil, error: nil)
}

/// 某个项目里电脑上最近的一个会话（GET /v1/control/history）
struct PCHistoryItem: Codable, Identifiable, Equatable {
    var id: String { key }
    var key: String
    var title: String
    var updatedAt: String
    /// 电脑上的窗口还开着：接过来要另开一份
    var open: Bool
}

/// 电脑上 claude / codex 装没装
struct ToolInfo: Codable, Equatable {
    var installed: Bool
    var version: String?
}

/// approve 只能批准操作；full 还能发起对话、看到 AI 的回复
enum ControlScope: String, Codable { case approve, full }

/// GET /v1/control 的回复（只要令牌，不封信封）
struct ControlStatus: Decodable, Equatable {
    var enabled: Bool
    var granted: Bool
    var scope: ControlScope?
    var hook: Bool?
    var tools: [String: ToolInfo]?
    var claude: ToolInfo?           // 旧版只有这一个
    /// 新版小助手下发的有序工具名单；老版没有
    var toolList: [AgentToolInfo]?

    private enum CodingKeys: String, CodingKey { case enabled, granted, scope, hook, tools, claude, toolList }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        enabled = try c.decode(Bool.self, forKey: .enabled)
        granted = try c.decode(Bool.self, forKey: .granted)
        // 不认识的范围当作没有，不让整条解码失败
        scope = (try? c.decodeIfPresent(String.self, forKey: .scope)).flatMap { $0.flatMap(ControlScope.init(rawValue:)) }
        hook = try? c.decodeIfPresent(Bool.self, forKey: .hook)
        tools = try? c.decodeIfPresent([String: ToolInfo].self, forKey: .tools)
        claude = try? c.decodeIfPresent(ToolInfo.self, forKey: .claude)
        // 名单里有一项解不出来（以后加了字段类型变了）就整份不用，退回内置三家
        toolList = try? c.decodeIfPresent([AgentToolInfo].self, forKey: .toolList)
    }

    /// 两个工具的情况；旧版只给 claude 时退回它
    var allTools: [String: ToolInfo] {
        if let tools { return tools }
        if let claude { return ["claude": claude] }
        return [:]
    }
}

/// 事件流推来的一条事件。seq 是约 1.8e12 的整数，续传时当 since 用
struct ControlEvent: Decodable, Equatable {
    enum Kind: Equatable {
        case approvalAdd(Approval)
        case approvalRemove(id: String)
        /// 电脑上开关了总开关、收回了授权（只发给相关的那台手机）
        case control(enabled: Bool, granted: Bool)
        case chat(key: String, item: ChatItem)
        case chatState(key: String, running: Bool, title: String?, mode: String? = nil, activeModel: String? = nil, activeModelName: String? = nil, modelMismatch: ModelMismatch? = nil, clearModelMismatch: Bool = false)
        /// 续不上了，全量重拉
        case resync
        /// 不认识的事件，忽略
        case unknown
    }

    var seq: Int64
    var kind: Kind

    init(seq: Int64, kind: Kind) {
        self.seq = seq
        self.kind = kind
    }

    private enum CodingKeys: String, CodingKey { case seq, type, op, approval, id, enabled, granted, key, item, running, title, mode, activeModel, activeModelName, modelMismatch }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        seq = (try? c.decodeIfPresent(Int64.self, forKey: .seq)) ?? 0
        let type = (try? c.decodeIfPresent(String.self, forKey: .type)) ?? nil
        switch type {
        case "approval":
            let op = try c.decode(String.self, forKey: .op)
            if op == "add" {
                kind = .approvalAdd(try c.decode(Approval.self, forKey: .approval))
            } else if op == "remove" {
                kind = .approvalRemove(id: try c.decode(String.self, forKey: .id))
            } else {
                kind = .unknown
            }
        case "control":
            kind = .control(enabled: try c.decode(Bool.self, forKey: .enabled), granted: try c.decode(Bool.self, forKey: .granted))
        case "chat":
            kind = .chat(key: try c.decode(String.self, forKey: .key), item: try c.decode(ChatItem.self, forKey: .item))
        case "chatState":
            let clearMismatch = (try? c.decodeNil(forKey: .modelMismatch)) ?? false
            let mismatch = clearMismatch ? nil : (try? c.decodeIfPresent(ModelMismatch.self, forKey: .modelMismatch))
            kind = .chatState(key: try c.decode(String.self, forKey: .key),
                              running: try c.decode(Bool.self, forKey: .running),
                              title: try c.decodeIfPresent(String.self, forKey: .title),
                              mode: try c.decodeIfPresent(String.self, forKey: .mode),
                              activeModel: try c.decodeIfPresent(String.self, forKey: .activeModel),
                              activeModelName: try c.decodeIfPresent(String.self, forKey: .activeModelName),
                              modelMismatch: mismatch,
                              clearModelMismatch: clearMismatch)
        case "resync":
            kind = .resync
        default:
            kind = .unknown
        }
    }
}

/// events/poll 的回复：一批事件，或者续不上要全量重拉
enum ControlPoll: Equatable {
    case events(seq: Int64, [ControlEvent])
    case resync(seq: Int64)
}

extension ControlPoll: Decodable {
    private enum CodingKeys: String, CodingKey { case type, seq, events }

    init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        let seq = (try? c.decodeIfPresent(Int64.self, forKey: .seq)) ?? 0
        if (try? c.decodeIfPresent(String.self, forKey: .type)) == "resync" {
            self = .resync(seq: seq)
            return
        }
        // 一条解不开的事件不连累整批
        let raw = try c.decodeIfPresent([Lenient<ControlEvent>].self, forKey: .events) ?? []
        self = .events(seq: seq, raw.map { $0.value ?? ControlEvent(seq: 0, kind: .unknown) })
    }
}

/// 解不开就是 nil，不抛错
private struct Lenient<T: Decodable>: Decodable {
    var value: T?
    init(from d: Decoder) throws { value = try? T(from: d) }
}

/// 遥控请求失败。code 是小助手回复里机器可读的那个（ControlErrorCode），没有就是连不上 / 本地出错；
/// message 是给人看的中文
struct ControlError: Error, Equatable, LocalizedError {
    var code: String?
    var message: String
    var status: Int

    var errorDescription: String? { message }

    static let demo = ControlError(code: "demo", message: String(localized: "演示模式，连上电脑后才能用", bundle: AppLang.bundle), status: 0)
    static let offline = ControlError(code: nil, message: String(localized: "连不上电脑。确认电脑开着、和手机连着同一个 Wi-Fi，再试一次。", bundle: AppLang.bundle), status: 0)

    /// 出错回复：明文 { error, code } 加状态码
    static func parse(status: Int, data: Data) -> ControlError {
        struct Body: Decodable { var error: String?; var code: String? }
        let b = try? JSONDecoder().decode(Body.self, from: data)
        return ControlError(code: b?.code, message: b?.error ?? fallback(status), status: status)
    }

    private static func fallback(_ status: Int) -> String {
        status == 404 ? String(localized: "电脑上的 Tokling 版本太旧，先在电脑上更新到最新版", bundle: AppLang.bundle) : String(localized: "电脑那边出了点问题（\(status)），过一会儿再试", bundle: AppLang.bundle)
    }
}
