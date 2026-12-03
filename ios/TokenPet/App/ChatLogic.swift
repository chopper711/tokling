import CoreGraphics
import Foundation

// 对话页和对话中心用到的纯逻辑：消息怎么分块、工具步骤怎么合并、Markdown 和 diff 怎么拆、
// 状态胶囊写什么、首页入口显示什么。不碰界面和网络，单元测试只测这里。

// MARK: - 已处理的待批准

/// 手机上点过同意 / 拒绝的待批准：对话流里收成一行"已同意 / 已拒绝"
struct DecidedApproval: Equatable {
    var approval: Approval
    /// allow / deny / allowSession
    var decision: String

    var label: String {
        switch decision {
        case "deny": String(localized: "已拒绝", bundle: AppLang.bundle)
        case "allowSession": String(localized: "这次对话都同意了", bundle: AppLang.bundle)
        default: String(localized: "已同意", bundle: AppLang.bundle)
        }
    }
}

// MARK: - 对话流

/// 对话页里的一块：一条用户消息、一段回复、一组连续的工具步骤、一句系统提示、一张待批准卡片或收起来的批准结果
enum ChatBlock: Identifiable, Equatable {
    case user(ChatItem)
    case reply(ChatItem)
    case steps([ChatItem])
    case system(ChatItem)
    case approval(Approval)
    case decided(DecidedApproval)

    var id: String {
        switch self {
        case let .user(it): "u\(it.n)"
        case let .reply(it): "r\(it.n)"
        case let .steps(list): "s\(list.first?.n ?? 0)"
        case let .system(it): "y\(it.n)"
        case let .approval(a): "a\(a.id)"
        case let .decided(d): "d\(d.approval.id)"
        }
    }
}

enum ChatFlow {
    /// 消息按 n 排好的列表 → 一块一块。待批准按创建时间插到它出现的位置（在那之前最后一条消息的后面），
    /// 会把一组工具步骤从中间断开；乐观插入的占位（n 为负）一直在最后
    static func blocks(_ items: [ChatItem], approvals: [Approval] = [], decided: [DecidedApproval] = []) -> [ChatBlock] {
        enum Entry { case item(ChatItem), approval(Approval), decided(DecidedApproval) }
        let real = items.filter { $0.n >= 0 }
        let placeholders = items.filter { $0.n < 0 }
        let dates = real.map { parseISODate($0.at) }

        /// 插在第几条消息后面：时间不晚于它的最后一条；解析不了时间的放最后
        func slot(_ createdAt: String) -> Int {
            guard let d = parseISODate(createdAt) else { return real.count }
            var idx = 0
            for (i, x) in dates.enumerated() where (x ?? .distantPast) <= d { idx = i + 1 }
            return idx
        }

        var inserts: [(slot: Int, order: String, entry: Entry)] = []
        for d in decided { inserts.append((slot(d.approval.createdAt), d.approval.createdAt, .decided(d))) }
        // 已经处理过的不再当待批准显示（迟到的重放）
        let done = Set(decided.map(\.approval.id))
        for a in approvals where !done.contains(a.id) { inserts.append((slot(a.createdAt), a.createdAt, .approval(a))) }
        inserts.sort { $0.slot != $1.slot ? $0.slot < $1.slot : $0.order < $1.order }

        var entries: [Entry] = []
        var k = 0
        for i in 0...real.count {
            while k < inserts.count, inserts[k].slot == i {
                entries.append(inserts[k].entry)
                k += 1
            }
            if i < real.count { entries.append(.item(real[i])) }
        }
        entries += placeholders.map { .item($0) }

        var out: [ChatBlock] = []
        var group: [ChatItem] = []
        func flush() {
            if !group.isEmpty { out.append(.steps(group)) }
            group = []
        }
        for e in entries {
            switch e {
            case let .item(it):
                if it.role == "activity" {
                    group.append(it)
                    continue
                }
                flush()
                switch it.role {
                case "user": out.append(.user(it))
                case "assistant": out.append(.reply(it))
                default: out.append(.system(it))
                }
            case let .approval(a):
                flush()
                out.append(.approval(a))
            case let .decided(d):
                flush()
                out.append(.decided(d))
            }
        }
        flush()
        return out
    }
}

// MARK: - 工具步骤

enum ChatSteps {
    /// 一步的动词：在跑的用"在…"，跑完的用"…了"
    static func verb(_ kind: String?, status: String?) -> String {
        // 被拒绝的没执行过，不能写“跑了 / 改了”
        if status == "denied" { return String(localized: "拒绝了", bundle: AppLang.bundle) }
        let running = status == "running"
        switch kind ?? "other" {
        case "read": return running ? String(localized: "在读", bundle: AppLang.bundle) : String(localized: "读了", bundle: AppLang.bundle)
        case "edit": return running ? String(localized: "在改", bundle: AppLang.bundle) : String(localized: "改了", bundle: AppLang.bundle)
        case "shell": return running ? String(localized: "在跑", bundle: AppLang.bundle) : String(localized: "跑了", bundle: AppLang.bundle)
        case "search": return running ? String(localized: "在搜", bundle: AppLang.bundle) : String(localized: "搜了", bundle: AppLang.bundle)
        case "web": return running ? String(localized: "在查", bundle: AppLang.bundle) : String(localized: "查了", bundle: AppLang.bundle)
        case "agent": return running ? String(localized: "子任务进行中", bundle: AppLang.bundle) : String(localized: "子任务", bundle: AppLang.bundle)
        default: return running ? String(localized: "在用工具", bundle: AppLang.bundle) : String(localized: "用了工具", bundle: AppLang.bundle)
        }
    }

    /// 小助手发来的一行带着动词（“跑了 ls”“Ran `ls`”“Denied: rm x”）；行首已经有 verb()，这里只留对象。
    /// 认不出动词的（演示数据、旧小助手）原样返回
    static func target(_ text: String) -> String {
        let pattern = #"^(?:正在(?:读|改|跑|搜|查|用) |(?:读|改|跑|搜|查|用)了 |拒绝了：|(?:Reading|Read|Editing|Edited|Running|Ran|Searching|Searched|Looking up|Looked up|Using|Used) |Denied: )"#
        guard let r = text.range(of: pattern, options: .regularExpression) else { return text }
        let rest = String(text[r.upperBound...])
        return rest.isEmpty ? text : rest
    }

    /// 一组步骤的标题：在干活时说第几步，干完了按种类数一下
    static func summary(_ items: [ChatItem]) -> String {
        if items.contains(where: { $0.status == "running" }) {
            return String(localized: "正在干活 · 第 \(items.count) 步", bundle: AppLang.bundle)
        }
        let order = ["read", "search", "edit", "shell", "web", "agent", "other"]
        let short = ["read": String(localized: "读", bundle: AppLang.bundle), "search": String(localized: "搜", bundle: AppLang.bundle), "edit": String(localized: "改", bundle: AppLang.bundle), "shell": String(localized: "跑", bundle: AppLang.bundle), "web": String(localized: "查", bundle: AppLang.bundle), "agent": String(localized: "子任务", bundle: AppLang.bundle), "other": String(localized: "其它", bundle: AppLang.bundle)]
        var counts: [String: Int] = [:]
        for it in items { counts[order.contains(it.kind ?? "") ? it.kind! : "other", default: 0] += 1 }
        let parts = order.compactMap { k in counts[k].map { "\(short[k]!) \($0)" } }
        return String(localized: "\(items.count) 步 · \(parts.joined(separator: " · "))", bundle: AppLang.bundle)
    }

    /// 有完整内容可看：小助手有 chatStream 能力、这一步带了 detail
    static func expandable(_ item: ChatItem, stream: Bool) -> Bool {
        stream && !(item.detail ?? "").isEmpty
    }

    /// 没手动点过时默认展开：只有正在跑、已经有输出的命令
    static func autoExpanded(_ item: ChatItem) -> Bool {
        item.status == "running" && (item.detailKind == "output" || item.kind == "shell") && !(item.detail ?? "").isEmpty
    }

    /// 手动点过的听手动的，否则按默认
    static func isExpanded(_ item: ChatItem, override: Bool?) -> Bool {
        override ?? autoExpanded(item)
    }

    /// 一组步骤默认展不展开：里面有在跑的就展开，否则收成一行
    static func groupAutoOpen(_ items: [ChatItem]) -> Bool {
        items.count == 1 || items.contains { $0.status == "running" }
    }

    /// 耗时：<1 秒、2.3 秒、1 分 5 秒
    static func duration(_ ms: Double?) -> String? {
        guard let ms, ms >= 0 else { return nil }
        if ms < 1000 { return String(localized: "<1 秒", bundle: AppLang.bundle) }
        let s = ms / 1000
        if s < 10 { return String(localized: "\(String(format: "%.1f", s)) 秒", bundle: AppLang.bundle) }
        if s < 60 { return String(localized: "\(Int(s)) 秒", bundle: AppLang.bundle) }
        let m = Int(s) / 60
        let r = Int(s) % 60
        return r == 0 ? String(localized: "\(m) 分", bundle: AppLang.bundle) : String(localized: "\(m) 分 \(r) 秒", bundle: AppLang.bundle)
    }

    /// 长输出只显示末尾几行；返回显示的部分和藏起来的行数
    static func tail(_ text: String, lines n: Int) -> (text: String, hidden: Int) {
        var lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        // 末尾的空行不算
        while lines.count > 1, lines.last?.isEmpty == true { lines.removeLast() }
        guard lines.count > n else { return (lines.joined(separator: "\n"), 0) }
        return (lines.suffix(n).joined(separator: "\n"), lines.count - n)
    }

    /// 长文本只显示开头几行
    static func head(_ text: String, lines n: Int) -> (text: String, hidden: Int) {
        var lines = text.split(separator: "\n", omittingEmptySubsequences: false)
        while lines.count > 1, lines.last?.isEmpty == true { lines.removeLast() }
        guard lines.count > n else { return (lines.joined(separator: "\n"), 0) }
        return (lines.prefix(n).joined(separator: "\n"), lines.count - n)
    }
}

// MARK: - Markdown

/// 回复正文的一块
enum MDBlock: Equatable {
    case heading(level: Int, text: String)
    case paragraph(String)
    /// 列表的每一项：缩进级别（0 起）、记号（"•" 或 "1."）、文字
    case list([MDListItem])
    /// closed 为 false 表示围栏还没闭合（回复还在往外吐）
    case code(lang: String, text: String, closed: Bool)
    case quote(String)
    case rule
}

struct MDListItem: Equatable {
    var indent: Int
    var marker: String
    var text: String
}

enum ChatMarkdown {
    /// 按行拆成块：围栏代码、标题、分隔线、引用、列表、段落。行内语法（粗体、行内代码、链接）留给 AttributedString
    static func blocks(_ s: String) -> [MDBlock] {
        var out: [MDBlock] = []
        var para: [String] = []
        var quote: [String] = []
        var list: [MDListItem] = []
        var code: [String]? = nil
        var lang = ""

        func flushPara() {
            if !para.isEmpty { out.append(.paragraph(para.joined(separator: "\n"))) }
            para = []
        }
        func flushQuote() {
            if !quote.isEmpty { out.append(.quote(quote.joined(separator: "\n"))) }
            quote = []
        }
        func flushList() {
            if !list.isEmpty { out.append(.list(list)) }
            list = []
        }
        func flushAll() { flushPara(); flushQuote(); flushList() }

        for raw in s.split(separator: "\n", omittingEmptySubsequences: false) {
            let line = String(raw)
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if code != nil {
                if trimmed.hasPrefix("```") {
                    out.append(.code(lang: lang, text: code!.joined(separator: "\n"), closed: true))
                    code = nil
                } else {
                    code!.append(line)
                }
                continue
            }
            if trimmed.hasPrefix("```") {
                flushAll()
                lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                code = []
                continue
            }
            if trimmed.isEmpty {
                flushAll()
                continue
            }
            if let h = heading(trimmed) {
                flushAll()
                out.append(.heading(level: h.0, text: h.1))
                continue
            }
            if isRule(trimmed) {
                flushAll()
                out.append(.rule)
                continue
            }
            if trimmed.hasPrefix(">") {
                flushPara(); flushList()
                quote.append(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces))
                continue
            }
            if let item = listItem(line) {
                flushPara(); flushQuote()
                list.append(item)
                continue
            }
            // 列表项下面缩进的续行接到上一项
            if !list.isEmpty, line.hasPrefix("  ") {
                list[list.count - 1].text += "\n" + trimmed
                continue
            }
            flushQuote(); flushList()
            para.append(line)
        }
        if let code { out.append(.code(lang: lang, text: code.joined(separator: "\n"), closed: false)) }
        flushAll()
        return out
    }

    private static func heading(_ t: String) -> (Int, String)? {
        let hashes = t.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return nil }
        let rest = t.dropFirst(hashes)
        guard rest.first == " " else { return nil }
        return (hashes, rest.trimmingCharacters(in: .whitespaces))
    }

    private static func isRule(_ t: String) -> Bool {
        let c = t.replacingOccurrences(of: " ", with: "")
        guard c.count >= 3, let f = c.first, "-*_".contains(f) else { return false }
        return c.allSatisfy { $0 == f }
    }

    private static func listItem(_ line: String) -> MDListItem? {
        let spaces = line.prefix { $0 == " " }.count
        let t = line.dropFirst(spaces)
        let indent = spaces / 2
        for m in ["- ", "* ", "+ "] where t.hasPrefix(m) {
            return MDListItem(indent: indent, marker: "•", text: String(t.dropFirst(2)).trimmingCharacters(in: .whitespaces))
        }
        let digits = t.prefix { $0.isASCII && $0.isNumber }
        guard !digits.isEmpty, digits.count <= 3 else { return nil }
        let after = t.dropFirst(digits.count)
        guard let p = after.first, p == "." || p == ")", after.dropFirst().first == " " else { return nil }
        return MDListItem(indent: indent, marker: "\(digits).", text: String(after.dropFirst(2)).trimmingCharacters(in: .whitespaces))
    }
}

// MARK: - diff

struct DiffLine: Equatable {
    enum Kind: Equatable { case add, del, ctx, hunk }
    var kind: Kind
    var text: String
}

struct DiffInfo: Equatable {
    var file: String?
    var lines: [DiffLine]
    var added: Int
    var removed: Int
}

enum ChatDiff {
    /// 统一 diff → 文件名、逐行（去掉 diff --git / index / --- / +++ 这些头）、加了几行减了几行
    static func parse(_ s: String) -> DiffInfo {
        var file: String?
        var oldFile: String?
        var lines: [DiffLine] = []
        var added = 0, removed = 0
        for raw in s.split(separator: "\n", omittingEmptySubsequences: false) {
            let l = String(raw)
            if l.hasPrefix("+++ ") {
                let f = stripPrefix(String(l.dropFirst(4)))
                if f != "/dev/null" { file = f }
                continue
            }
            if l.hasPrefix("--- ") {
                let f = stripPrefix(String(l.dropFirst(4)))
                if f != "/dev/null" { oldFile = f }
                continue
            }
            if l.hasPrefix("diff --git") || l.hasPrefix("index ") || l.hasPrefix("new file mode") || l.hasPrefix("deleted file mode") {
                continue
            }
            if l.hasPrefix("@@") {
                lines.append(DiffLine(kind: .hunk, text: l))
            } else if l.hasPrefix("+") {
                added += 1
                lines.append(DiffLine(kind: .add, text: String(l.dropFirst())))
            } else if l.hasPrefix("-") {
                removed += 1
                lines.append(DiffLine(kind: .del, text: String(l.dropFirst())))
            } else if l.hasPrefix("\\") {
                continue    // \ No newline at end of file
            } else {
                lines.append(DiffLine(kind: .ctx, text: l.hasPrefix(" ") ? String(l.dropFirst()) : l))
            }
        }
        while lines.last == DiffLine(kind: .ctx, text: "") { lines.removeLast() }
        return DiffInfo(file: file ?? oldFile, lines: lines, added: added, removed: removed)
    }

    private static func stripPrefix(_ f: String) -> String {
        let t = f.split(separator: "\t").first.map(String.init) ?? f
        if t.hasPrefix("a/") || t.hasPrefix("b/") { return String(t.dropFirst(2)) }
        return t
    }
}

// MARK: - 滚动

enum ChatScroll {
    /// 列表底部（哨兵的顶边）离可见区域底边不到 slack 就算"在底部"
    static func nearBottom(sentinelMinY: CGFloat, viewportHeight: CGFloat, slack: CGFloat = 80) -> Bool {
        sentinelMinY <= viewportHeight + slack
    }

    /// 新内容来了要不要滚到底：自己刚发的一定滚；否则只有本来就在底部、手指没按着时才跟
    static func shouldFollow(atBottom: Bool, dragging: Bool, mine: Bool) -> Bool {
        mine || (atBottom && !dragging)
    }

    /// 底部状态怎么变：滑回底部就是在底部；离开底部只认用户自己滑走的，新内容把底部挤下去不算
    static func nextAtBottom(current: Bool, near: Bool, userScrolling: Bool) -> Bool {
        near ? true : (userScrolling ? false : current)
    }

    /// 右下角"↓ 最新"按钮：不在底部、又有内容时出现
    static func showJump(atBottom: Bool, blockCount: Int) -> Bool {
        !atBottom && blockCount > 0
    }
}

// MARK: - 状态胶囊

struct ChatStatus: Equatable {
    enum Phase: Equatable { case idle, thinking, replying, running, waiting, done, stopped }
    var phase: Phase
    var text: String
    /// 计时起点（本轮开始）；完成时是 nil
    var since: Date?

    /// running：对话在跑；pending：这个对话有几条待批准
    static func of(running: Bool, items: [ChatItem], pending: Int) -> ChatStatus {
        let real = items.filter { $0.n >= 0 }
        let turnStart = real.last { $0.role == "user" }.flatMap { parseISODate($0.at) }
        if pending > 0 { return ChatStatus(phase: .waiting, text: String(localized: "等你批准", bundle: AppLang.bundle), since: turnStart) }
        if running {
            if let act = real.last(where: { $0.role == "activity" && $0.status == "running" }),
               act.n == real.last(where: { $0.role != "system" })?.n {
                let target = ChatSteps.target(act.text).trimmingCharacters(in: .whitespacesAndNewlines)
                let verb = act.kind == "shell" ? String(localized: "正在跑", bundle: AppLang.bundle) : ChatSteps.verb(act.kind, status: "running")
                return ChatStatus(phase: .running, text: target.isEmpty ? verb : "\(verb) \(target)", since: turnStart)
            }
            if real.last?.role == "assistant", real.last?.streaming == true {
                return ChatStatus(phase: .replying, text: String(localized: "正在回复", bundle: AppLang.bundle), since: turnStart)
            }
            return ChatStatus(phase: .thinking, text: String(localized: "思考中", bundle: AppLang.bundle), since: turnStart)
        }
        if real.isEmpty { return ChatStatus(phase: .idle, text: String(localized: "还没开始", bundle: AppLang.bundle), since: nil) }
        if real.last?.role == "system", ChatText.isStopped(real.last?.text ?? "") {
            return ChatStatus(phase: .stopped, text: String(localized: "已停止", bundle: AppLang.bundle), since: nil)
        }
        // 完成：用时 = 本轮第一条到最后一条
        if let s = turnStart, let e = real.last.flatMap({ parseISODate($0.at) }), e > s {
            return ChatStatus(phase: .done, text: String(localized: "完成 · 用时 \(SessionText.clock(e.timeIntervalSince(s)))", bundle: AppLang.bundle), since: nil)
        }
        return ChatStatus(phase: .done, text: String(localized: "完成", bundle: AppLang.bundle), since: nil)
    }
}

// MARK: - 首页入口

enum ChatEntry {
    struct Info: Equatable {
        /// 角标数字：待批准几条
        var pending: Int
        /// 有对话在跑：小点在动
        var running: Bool
    }

    /// 首页「对话」入口：电脑支持遥控（或在演示）才露出来；nil 表示不显示
    static func info(caps: Set<String>, isDemo: Bool, pending: Int, chats: [ManagedChat]) -> Info? {
        guard isDemo || caps.contains("control") else { return nil }
        return Info(pending: pending, running: chats.contains { $0.running })
    }

    /// 对话中心最近的对话：在跑的、等批准的先放，其余按更新时间
    static func recent(_ chats: [ManagedChat], waiting: Set<String>, limit: Int = 12) -> [ManagedChat] {
        let hot = chats.filter { $0.running || waiting.contains($0.key) }
        let rest = chats.filter { !($0.running || waiting.contains($0.key)) }
        return Array((hot + rest).prefix(limit))
    }

    /// 项目胶囊：最近用过的在前，没用过的按名字
    static func sortedProjects(_ list: [ControlProject]) -> [ControlProject] {
        list.enumerated().sorted { a, b in
            let x = a.element.lastUsedAt ?? "", y = b.element.lastUsedAt ?? ""
            if x != y { return x > y }
            return a.element.name.localizedStandardCompare(b.element.name) == .orderedAscending
        }.map(\.element)
    }

    /// 默认选哪个项目：上次选的还在就用它，否则最近用过的
    static func defaultProject(_ list: [ControlProject], last: String) -> String {
        if list.contains(where: { $0.id == last }) { return last }
        return sortedProjects(list).first?.id ?? ""
    }
}
