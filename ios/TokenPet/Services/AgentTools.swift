import Foundation

/// 手机能遥控的电脑端 AI 工具：名字、提示语、回电脑接着聊的命令都从这里取，别在界面里写死
enum AgentTools {
    static let all = ["claude", "codex", "antigravity"]

    /// 要列出来的工具：Claude、Codex 没装也列（灰色"没装"）；Antigravity 工具状态里没有或没装就不列（旧小助手不报这个键）
    static func visible(_ tools: [String: ToolInfo]) -> [String] {
        all.filter { $0 != "antigravity" || tools[$0]?.installed == true }
    }

    static func name(_ tool: String) -> String {
        switch tool {
        case "claude": "Claude Code"
        case "codex": "Codex"
        case "antigravity": "Antigravity"
        default: tool
        }
    }

    static func resumeCommand(_ tool: String) -> String {
        switch tool {
        case "codex": "codex resume"
        case "antigravity": "agy --conversation"
        default: "claude --resume"
        }
    }

    /// 只有 Claude Code 能「另开一份」（分叉）；Codex、Antigravity 不能
    static func canFork(_ tool: String) -> Bool { tool == "claude" }
}
