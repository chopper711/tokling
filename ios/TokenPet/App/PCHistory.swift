import Foundation

// 电脑会话详情页里的「最近的对话」：只读地看电脑上这个会话之前聊了什么（用户说的、AI 回的、做了哪些操作）。
// 数据来自小助手的 GET /v1/control/history/{key}/items（caps 里有 chatHistory），显示复用对话页那套零件。
// 这里只放规则和演示数据，界面在 SessionViews 的 SessionDetail 里。

/// 小助手回的一页：n 是这条在整个会话里的位置（从 1 起），往前翻把这一页第一条的 n 当 before 传回去
struct PCHistoryPage: Decodable, Equatable {
    var items: [ChatItem]
    var total: Int?
    /// 前面还有更早的
    var more: Bool
}

/// 页面上已经拿到的那一段（连续的）
struct PCHistoryState: Equatable {
    var items: [ChatItem] = []
    /// 前面还有更早的没拉
    var more = false
    var total = 0
    /// 拉到过至少一次
    var loaded = false
}

enum PCHistoryFlow {
    /// 一页要多少条
    static let pageSize = 40

    /// 「最近的对话」那块显示什么
    enum Mode: Equatable {
        /// 不是 Claude Code / Codex / Antigravity 的会话：整块不出现
        case hidden
        case show
        /// 还没开通遥控（或申请中、被收回）
        case needGrant
        /// 只能批准，还不能对话
        case needFull
        /// 电脑上的小助手太旧，没有这个接口
        case oldHelper
    }

    static func mode(tool: String, caps: Set<String>, isDemo: Bool, state: ControlClient.State) -> Mode {
        guard AgentTools.all.contains(tool), AgentTools.hasHistory(tool) else { return .hidden }
        if isDemo { return .show }
        guard caps.contains("control"), caps.contains(ChatCaps.history) else { return .oldHelper }
        switch state {
        case .granted(.full): return .show
        case .granted(.approve): return .needFull
        case .off, .notGranted, .enrolling, .unsupported: return .needGrant
        }
    }

    /// 没法显示时那块位置上的一句话；能点的（去遥控设置）由界面决定
    static func hint(_ mode: Mode) -> String? {
        switch mode {
        case .needGrant: String(localized: "开通遥控后能在这里看到对话内容", bundle: AppLang.bundle)
        case .needFull: String(localized: "遥控升级为「可以对话」后能在这里看到对话内容", bundle: AppLang.bundle)
        case .oldHelper: String(localized: "电脑上的 Tokling 更新到新版后能在这里看到对话内容", bundle: AppLang.bundle)
        case .hidden, .show: nil
        }
    }

    /// 点了提示去遥控设置：旧版小助手去设置也没用
    static func canSetup(_ mode: Mode) -> Bool {
        mode == .needGrant || mode == .needFull
    }

    /// 拉到最新一页（打开时、定时刷新时）。和手上的接得上就只换掉重叠的那段，前面已经翻出来的留着；
    /// 接不上（新内容一下多了一整页以上）、会话变短了（被压缩、重写）、第一次拉，就整个换成这一页
    static func applyLatest(_ s: PCHistoryState, _ page: PCHistoryPage) -> PCHistoryState {
        let total = page.total ?? ((page.items.last?.n) ?? 0)
        guard s.loaded, let first = page.items.first, let curLast = s.items.last,
              total >= s.total, first.n <= curLast.n + 1 else {
            return PCHistoryState(items: page.items, more: page.more, total: total, loaded: true)
        }
        let kept = s.items.filter { $0.n < first.n }
        return PCHistoryState(items: kept + page.items, more: kept.isEmpty ? page.more : s.more, total: total, loaded: true)
    }

    /// 往前翻了一页：接在前面，重复的按手上的为准
    static func applyOlder(_ s: PCHistoryState, _ page: PCHistoryPage) -> PCHistoryState {
        let firstN = s.items.first?.n ?? Int.max
        let older = page.items.filter { $0.n < firstN }
        var out = s
        out.items = older + s.items
        out.more = page.more && !older.isEmpty
        if let t = page.total { out.total = max(out.total, t) }
        return out
    }

    /// 往前翻时 before 传什么；没有更早的了是 nil
    static func before(_ s: PCHistoryState) -> Int? {
        guard s.more, let n = s.items.first?.n, n > 1 else { return nil }
        return n
    }

    /// 和小助手一样切一页：before 之前（不含）最近 limit 条。演示和测试用
    static func page(_ all: [ChatItem], limit: Int = pageSize, before: Int? = nil) -> PCHistoryPage {
        let lim = max(1, min(100, limit))
        let end = before.map { max(0, min(all.count, $0 - 1)) } ?? all.count
        let start = max(0, end - lim)
        return PCHistoryPage(items: Array(all[start..<end]), total: all.count, more: start > 0)
    }

    /// 刷新后要不要跟到底：原来就在底部、而且最后一条变了（新来的或者还在变长）
    static func shouldFollow(atBottom: Bool, old: PCHistoryState, new: PCHistoryState) -> Bool {
        guard atBottom, let last = new.items.last else { return false }
        guard let prev = old.items.last else { return true }
        return last.n != prev.n || last.text.count != prev.text.count || last.status != prev.status
    }

    /// 会话在跑时多久刷新一次（秒）
    static let refreshEvery: UInt64 = 4
}

// MARK: - 对话页上面「之前聊的」

/// 对话页打开时自动从电脑上的会话记录拉「之前聊的」，放在对话上面；顶上有按钮再往前翻。
/// 接过来的对话按小助手给的 earlier（原会话、接手时到第几条）拉；对话在小助手那边已经没记录（拉完是空的）就拉这个会话最新的
enum ChatEarlier {
    struct Source: Equatable {
        var key: String
        /// 只要编号小于它的；nil = 从最新的往前
        var before: Int?
    }

    static func source(_ chat: ManagedChat, listEmpty: Bool, loaded: Bool, mode: PCHistoryFlow.Mode) -> Source? {
        guard mode == .show else { return nil }
        if let e = chat.earlier { return Source(key: e.key, before: e.before) }
        guard loaded, listEmpty, chat.key.contains(":") else { return nil }
        return Source(key: chat.key, before: nil)
    }

    /// 编号挪到负数：和对话自己的编号（从 1 起）不撞，展开 / 收起、滚动定位各管各的
    static let offset = 1_000_000

    static func shift(_ items: [ChatItem]) -> [ChatItem] {
        items.map { var i = $0; i.n -= offset; return i }
    }

    /// 上面已经拉出了完整的「之前聊的」：对话开头那几条上文和接管分隔线就不再显示（上面那块末尾自己画分隔线）
    static func phoneBlocks(_ blocks: [ChatBlock], earlierShown: Bool) -> [ChatBlock] {
        guard earlierShown, let cut = AdoptFlow.dividerIndex(blocks) else { return blocks }
        return Array(blocks[(cut + 1)...])
    }
}

// MARK: - 演示

extension ControlDemo {
    /// 演示：电脑上这个会话之前聊过的（两轮，带命令输出和改动），一个请求都不发
    static func pcTranscript(tool: String, title: String, now: Date = Date()) -> [ChatItem] {
        let iso = ISO8601DateFormatter()
        func ago(_ s: Double) -> String { iso.string(from: now.addingTimeInterval(-s)) }
        var n = 0
        func it(_ a: Double, _ role: String, _ text: String, kind: String? = nil, status: String? = nil) -> ChatItem {
            n += 1
            return ChatItem(n: n, at: ago(a), role: role, text: text, kind: kind,
                            status: role == "activity" ? (status ?? "ok") : nil, clientMsgId: nil)
        }
        func step(_ a: Double, _ kind: String, _ text: String, _ detailKind: String, _ detail: String,
                  ms: Double, exit: Int? = nil, status: String = "ok") -> ChatItem {
            var x = it(a, "activity", text, kind: kind, status: status)
            x.detail = detail
            x.detailKind = detailKind
            x.durationMs = ms
            x.exitCode = exit
            return x
        }
        let codex = tool == "codex"
        let topic = title.isEmpty ? (codex ? String(localized: "霓虹字幕换行修一下", bundle: AppLang.bundle) : String(localized: "登录按钮点了没反应", bundle: AppLang.bundle)) : title
        return [
            it(3600, "user", String(localized: "\(topic)。先看看是哪里的问题。", bundle: AppLang.bundle)),
            step(3590, "read", "src/components/LoginForm.tsx", "text", readFile, ms: 40),
            step(3580, "search", "onSubmit", "text", searchResult, ms: 180),
            it(3560, "assistant", String(localized: "找到了：「登录」按钮放在 `<form>` 外面，点了不会触发表单的 `onSubmit`。\n\n要我直接改吗？改完顺手跑一下相关的测试。", bundle: AppLang.bundle)),
            it(3300, "user", String(localized: "改吧，改完跑测试", bundle: AppLang.bundle)),
            step(3290, "edit", "src/components/LoginForm.tsx", "diff", fixDiff, ms: 820),
            step(3270, "shell", "npm test -- LoginForm", "output", firstRun, ms: 4200, exit: 0),
            it(3250, "assistant", firstSummary),
            it(600, "user", String(localized: "再把注册页也检查一遍，有同样的问题就一起改", bundle: AppLang.bundle)),
            step(590, "search", "type=\"submit\"", "text", String(localized: "src/components/SignupForm.tsx:41:  <button type=\"submit\">注册</button>", bundle: AppLang.bundle), ms: 120),
            step(580, "read", "src/components/SignupForm.tsx", "text", String(localized: "export function SignupForm() {\n  // 按钮在 form 里面，没问题\n}", bundle: AppLang.bundle), ms: 30),
            it(560, "assistant", String(localized: "注册页没有这个问题：按钮本来就在表单里，`type=\"submit\"` 也写了。\n\n- 登录页：已修好，测试全过\n- 注册页：不用改\n\n还有别的页面要查吗？", bundle: AppLang.bundle)),
        ]
    }
}
