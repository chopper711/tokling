import Foundation

/// 电脑上的小助手下发的一个工具（GET /v1/control 的 toolList，字段和 helper/src/types.ts 的 ToolListItem 对应）
struct AgentToolInfo: Codable, Equatable {
    let id: String
    let name: String
    var shortName: String?
    let color: String
    var installed: Bool
    var version: String?
    let listWhenMissing: Bool
    let canFork: Bool
    let hasHistory: Bool
    let hasModels: Bool
    let hasEffort: Bool
    /// 改文件前会不会先问；小助手只在不会时发 false（Cursor），没有就按会问
    var asksBeforeEdits: Bool?
    /// {id} 换成会话编号
    var resumeCommand: String?
    /// 按会话在哪儿开的（terminal / desktop / ide / default）给的回电脑接着聊的提示
    var resumeHints: [String: String]?
    let install: Install

    struct Install: Codable, Equatable {
        let before: String
        var command: String?
        let after: String
    }

    var colorHex: UInt32 { AgentToolCache.parseHex(color) ?? AgentToolCache.fallbackColor }
}

/// 手机能遥控的电脑端 AI 工具：名字、颜色、能做什么、回电脑接着聊的命令都从这里取，别在界面里写死。
/// 新版小助手下发名单（update 传进来），老小助手不发时用内置的三家，行为和以前一样
enum AgentTools {
    /// 老小助手不发名单时用的三家，内容和以前写死的一样
    static let builtins: [AgentToolInfo] = [
        AgentToolInfo(id: "claude", name: "Claude Code", shortName: "Claude", color: "#FF8A3D", installed: false, listWhenMissing: true,
                      canFork: true, hasHistory: true, hasModels: true, hasEffort: true, resumeCommand: "claude --resume {id}",
                      install: .init(before: String(localized: "在终端里运行", bundle: AppLang.bundle), command: "npm install -g @anthropic-ai/claude-code",
                                     after: String(localized: "装完运行 claude 按提示登录。", bundle: AppLang.bundle))),
        AgentToolInfo(id: "codex", name: "Codex", color: "#2EE6C9", installed: false, listWhenMissing: true,
                      canFork: false, hasHistory: true, hasModels: true, hasEffort: true, resumeCommand: "codex resume {id}",
                      install: .init(before: String(localized: "在终端里运行", bundle: AppLang.bundle), command: "npm install -g @openai/codex",
                                     after: String(localized: "装完运行 codex login。", bundle: AppLang.bundle))),
        AgentToolInfo(id: "antigravity", name: "Antigravity", shortName: "AG", color: "#8B7CFF", installed: false, listWhenMissing: false,
                      canFork: false, hasHistory: true, hasModels: true, hasEffort: true, resumeCommand: "agy --conversation {id}",
                      install: .init(before: String(localized: "在电脑上装 Antigravity（antigravity.google），打开后「设置」→「安装命令行工具」，", bundle: AppLang.bundle),
                                     command: nil, after: String(localized: "再在终端运行一次 agy 登录。", bundle: AppLang.bundle))),
    ]

    private static let lock = NSLock()
    nonisolated(unsafe) private static var list: [AgentToolInfo]? = nil

    /// 收到遥控状态时调用：nil 表示老小助手（不发名单），退回内置三家。同时写进共享缓存给灵动岛、小组件、手表
    static func update(_ newList: [AgentToolInfo]?) {
        lock.lock()
        list = newList
        lock.unlock()
        AgentToolCache.save(newList?.map { .init(id: $0.id, name: $0.name, shortName: $0.shortName, color: $0.color) })
        PhoneSync.shared.pushTools()
    }

    private static var current: [AgentToolInfo] {
        lock.lock()
        defer { lock.unlock() }
        return list ?? builtins
    }

    /// 是不是在用电脑下发的名单
    static var fromHelper: Bool {
        lock.lock()
        defer { lock.unlock() }
        return list != nil
    }

    static var all: [String] { current.map(\.id) }

    static func info(_ id: String) -> AgentToolInfo? { current.first { $0.id == id } }

    /// 要列出来的工具。新版名单里本来就只有装了的和没装也要列的；老小助手：Claude、Codex 没装也列，Antigravity 没装或没报就不列
    static func visible(_ tools: [String: ToolInfo]) -> [String] {
        current.filter { $0.listWhenMissing || (fromHelper ? $0.installed : tools[$0.id]?.installed == true) }.map(\.id)
    }

    static func name(_ id: String) -> String {
        info(id)?.name ?? AgentToolCache.name(id) ?? AgentToolCache.fallbackName(id)
    }

    static func colorHex(_ id: String) -> UInt32 {
        info(id)?.colorHex ?? AgentToolCache.colorHex(id) ?? AgentToolCache.fallbackColor
    }

    /// 改文件前会不会先弹到手机上问（Cursor 不会，跑命令才问）
    static func asksBeforeEdits(_ id: String) -> Bool { info(id)?.asksBeforeEdits ?? true }

    /// 能不能「另开一份」（分叉）接着聊：只有 Claude Code 能
    static func canFork(_ id: String) -> Bool { info(id)?.canFork ?? false }

    /// 电脑上的会话被锁住时，能不能另开一份：Claude、Codex 能（Codex 有写锁、另开一份就能接着聊）；其余看名单
    static func forkWhenLocked(_ id: String) -> Bool { id == "codex" || canFork(id) }

    /// 有没有“最近的对话”
    static func hasHistory(_ id: String) -> Bool { info(id)?.hasHistory ?? false }

    /// 回电脑接着聊的命令；带会话编号时换进去，不带就去掉占位。没有就是空字符串
    static func resumeCommand(_ id: String, sessionId: String? = nil) -> String {
        guard let cmd = info(id)?.resumeCommand else { return "" }
        if let sessionId, !sessionId.isEmpty { return cmd.replacingOccurrences(of: "{id}", with: sessionId) }
        return cmd.replacingOccurrences(of: " {id}", with: "").replacingOccurrences(of: "{id}", with: "")
    }
}
