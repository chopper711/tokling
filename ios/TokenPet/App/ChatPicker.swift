import Foundation

// 对话第三版的纯逻辑：小助手能力判断、项目按工具分、模型和推理强度、接着聊电脑上的会话。
// 不碰界面和网络，单元测试只测这里。

// MARK: - 能力

enum ChatCaps {
    /// 项目按工具分 + 选模型和强度（约定第 1、2 节）
    static let picker = "chatPicker"
    /// 接着聊电脑上的会话（约定第 3 节）
    static let adopt = "chatAdopt"
    /// 只读地看电脑会话最近的对话（GET /v1/control/history/{key}/items）
    static let history = "chatHistory"
    /// 接管前先问 adopt/info，Claude 让用户选接原对话还是另开一份，Codex 撞锁回 409（对话第四版）
    static let adoptChoice = "adoptChoice"
    /// 支持"全部放行"模式和对话中途切换模式（1.1.2）
    static let bypassMode = "bypassMode"

    /// 演示里什么都有；否则看 hello 的 caps
    static func has(_ cap: String, caps: Set<String>, isDemo: Bool) -> Bool {
        isDemo || caps.contains(cap)
    }
}

// MARK: - 项目按工具分

enum ChatProjects {
    /// 缓存的格子：小助手按工具给时每个工具一份，旧版只有一份全部的
    static func cacheKey(tool: String, picker: Bool) -> String {
        picker ? tool : "*"
    }

    /// 某个工具能选的项目：用过这个工具的 + 手动加的。旧版小助手不给 tools，就全部都能选
    static func forTool(_ list: [ControlProject], tool: String) -> [ControlProject] {
        list.filter { p in
            guard let tools = p.tools else { return true }
            return tools.contains(tool) || p.manual == true
        }
    }

    /// 一个项目都没有时说什么。picker：小助手按工具分了，就说清楚是这个工具没用过
    static func emptyText(tool: String, picker: Bool) -> String {
        guard picker else {
            return String(localized: "电脑上还没有能用的项目。在电脑的 Tokling 面板里点「遥控 → 添加文件夹」，或者先在电脑上用一次 Claude Code / Codex。", bundle: AppLang.bundle)
        }
        return String(localized: "电脑上还没用 \(ChatText.toolName(tool)) 干过活。先在电脑上用一次，或者在电脑的 Tokling 面板里「遥控 → 添加文件夹」。", bundle: AppLang.bundle)
    }
}

// MARK: - 模型和推理强度

/// 选了哪个模型、什么强度；model 为 nil = 跟电脑上一样（什么都不传）
struct ModelChoice: Equatable, Hashable {
    var model: String?
    var effort: String?

    static let pc = ModelChoice(model: nil, effort: nil)
    var followsPC: Bool { model == nil }
}

enum ChatModels {
    /// 强度从低到高；认不出的排在后面
    static let effortOrder = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]

    static func effortName(_ e: String) -> String {
        switch e {
        case "none": String(localized: "不思考", bundle: AppLang.bundle)
        case "minimal": String(localized: "极低", bundle: AppLang.bundle)
        case "low": String(localized: "低", bundle: AppLang.bundle)
        case "medium": String(localized: "中", bundle: AppLang.bundle)
        case "high": String(localized: "高", bundle: AppLang.bundle)
        case "xhigh": String(localized: "很高", bundle: AppLang.bundle)
        case "max": String(localized: "最高", bundle: AppLang.bundle)
        case "ultra": String(localized: "极限", bundle: AppLang.bundle)
        default: e
        }
    }

    /// 一个模型能选的强度，从低到高
    static func efforts(_ m: ControlModel) -> [String] {
        let list = m.efforts ?? []
        var seen = Set<String>()
        let uniq = list.filter { seen.insert($0).inserted }
        return uniq.enumerated().sorted { a, b in
            let x = effortOrder.firstIndex(of: a.element) ?? effortOrder.count
            let y = effortOrder.firstIndex(of: b.element) ?? effortOrder.count
            return x != y ? x < y : a.offset < b.offset
        }.map(\.element)
    }

    /// 选中一个模型：强度先用它的默认，默认不在可选里就不带
    static func pick(_ m: ControlModel) -> ModelChoice {
        let es = efforts(m)
        let e = m.defaultEffort.flatMap { es.contains($0) ? $0 : nil }
        return ModelChoice(model: m.id, effort: e)
    }

    /// 存下的选择放到这次拿到的列表里看：模型没了回到跟电脑上一样，强度不支持换成模型的默认
    static func resolve(_ c: ModelChoice, in list: ControlModelList) -> ModelChoice {
        guard let id = c.model else { return .pc }
        guard let m = list.models.first(where: { $0.id == id }) else { return .pc }
        let es = efforts(m)
        if let e = c.effort, es.contains(e) { return ModelChoice(model: id, effort: e) }
        return pick(m)
    }

    /// 胶囊上写什么。list 还没拉到时用 id 顶着；跟电脑上一样时若知道实际模型名就带上括号
    static func label(_ c: ModelChoice, in list: ControlModelList?, activeModel: String? = nil) -> String {
        guard let id = c.model else {
            if let active = activeModel?.trimmingCharacters(in: .whitespacesAndNewlines), !active.isEmpty {
                return String(localized: "跟电脑上一样（\(active)）", bundle: AppLang.bundle)
            }
            return String(localized: "跟电脑上一样", bundle: AppLang.bundle)
        }
        let name = list?.models.first { $0.id == id }?.name ?? id
        guard let e = c.effort else { return name }
        return "\(name) · \(effortName(e))"
    }

    /// 会话正在实际使用的模型显示名（优先 activeModelName，没有就用 activeModel）
    static func activeModelLabel(for chat: ManagedChat) -> String? {
        if let name = chat.activeModelName?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty { return name }
        if let id = chat.activeModel?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty { return id }
        return nil
    }

    /// "跟电脑上一样"下面的小字：电脑上现在用的是哪个
    static func pcNote(_ list: ControlModelList?) -> String? {
        guard let list else { return nil }
        let d = list.default
        guard let id = d?.model ?? list.models.first(where: { $0.isDefault == true })?.id else { return nil }
        let name = list.models.first { $0.id == id }?.name ?? id
        let e = d?.effort.map { " · " + effortName($0) } ?? ""
        return String(localized: "电脑上现在用 \(name)\(e)", bundle: AppLang.bundle)
    }

    /// 对话页胶囊：这次改过的优先，其次是小助手报的当前值，都没有就是跟电脑上一样
    static func current(next: ModelChoice?, chat: ManagedChat) -> ModelChoice {
        if let next { return next }
        return ModelChoice(model: chat.model, effort: chat.model == nil ? nil : chat.effort)
    }

    // MARK: 按工具记住

    static func modelKey(_ tool: String) -> String { "chat.model.\(tool)" }
    static func effortKey(_ tool: String) -> String { "chat.effort.\(tool)" }

    static func saved(tool: String, defaults: UserDefaults = .standard) -> ModelChoice {
        let m = defaults.string(forKey: modelKey(tool)).flatMap { $0.isEmpty ? nil : $0 }
        let e = defaults.string(forKey: effortKey(tool)).flatMap { $0.isEmpty ? nil : $0 }
        return m == nil ? .pc : ModelChoice(model: m, effort: e)
    }

    static func save(_ c: ModelChoice, tool: String, defaults: UserDefaults = .standard) {
        defaults.set(c.model ?? "", forKey: modelKey(tool))
        defaults.set(c.effort ?? "", forKey: effortKey(tool))
    }
}

// MARK: - 接着聊电脑上的会话

/// 要接过来的电脑会话：会话列表里的（追踪器那一路），或者对话中心"电脑上最近的对话"里的
struct AdoptTarget: Hashable {
    var key: String
    var tool: String
    var project: String
    var title: String
    /// 电脑上的窗口还开着（演示里用它模拟 409；真的以小助手回的为准）
    var open: Bool
}

enum AdoptFlow {
    static var divider: String { String(localized: "前面是电脑上的对话", bundle: AppLang.bundle) }
    static var confirmTitle: String { String(localized: "另开一份接着聊？", bundle: AppLang.bundle) }
    static var confirmText: String { String(localized: "电脑上这个窗口还开着。手机上聊的内容不会出现在那个窗口里，会另开一份接着聊，原来的不受影响。", bundle: AppLang.bundle) }

    /// 发消息前对账时小助手插的那条：后面跟着电脑上后来聊的内容
    static var laterDivider: String { String(localized: "下面是电脑上后来聊的", bundle: AppLang.bundle) }

    /// 点「接着聊」以后怎么走
    enum Plan: Equatable {
        /// 旧小助手：直接 adopt，窗口开着时回 409 再问要不要另开一份
        case legacy
        /// Claude：先问"怎么接着聊？"，选了才发
        case choose
        /// Codex：直接接，撞上写锁回 409 再问重试还是另开一份
        case direct
    }

    static func plan(tool: String, caps: Set<String>, isDemo: Bool) -> Plan {
        guard ChatCaps.has(ChatCaps.adoptChoice, caps: caps, isDemo: isDemo) else { return .legacy }
        return AgentTools.canFork(tool) ? .choose : .direct
    }

    // "怎么接着聊？"的文案
    static var chooseTitle: String { String(localized: "怎么接着聊？", bundle: AppLang.bundle) }
    static var sameTitle: String { String(localized: "接在原对话上", bundle: AppLang.bundle) }
    static var forkTitle: String { String(localized: "另开一份", bundle: AppLang.bundle) }
    static var forkNote: String { String(localized: "复制一份接着聊，电脑上原来的不受影响，两边各聊各的。", bundle: AppLang.bundle) }

    static func sameNote(clientName: String) -> String {
        // 中文要在字母和汉字之间补空格，单独拼；其他语言走翻译
        guard AppLang.isChinese else {
            return String(localized: "电脑上要把\(clientName)里的这个对话关掉再重新打开，才看得到手机上聊的。在没关的旧窗口里接着打字，会和手机这边岔开。", bundle: AppLang.bundle)
        }
        return "电脑上要把" + joinMixed(clientName, "里的这个对话关掉再重新打开，才看得到手机上聊的。在没关的旧窗口里接着打字，会和手机这边岔开。")
    }

    /// 拼两段话：英文字母或数字挨着汉字时中间空一格（"Claude Code 里的"）
    static func joinMixed(_ a: String, _ b: String) -> String {
        guard let x = a.last, let y = b.first else { return a + b }
        let latin = { (c: Character) in c.isASCII && (c.isLetter || c.isNumber) }
        let cjk = { (c: Character) in c.unicodeScalars.first.map { $0.value >= 0x4E00 && $0.value <= 0x9FFF } ?? false }
        return (latin(x) && cjk(y)) || (cjk(x) && latin(y)) ? a + " " + b : a + b
    }

    /// 小助手没给名字（或者 adopt/info 没拉到）时的叫法
    static func clientName(_ info: AdoptInfo?, tool: String) -> String {
        if let n = info?.clientName.trimmingCharacters(in: .whitespaces), !n.isEmpty { return n }
        return String(localized: "电脑上的 \(AgentTools.name(tool))", bundle: AppLang.bundle)
    }

    /// Codex 撞上写锁时弹窗的标题（正文是小助手给的那句话）
    static var lockedTitle: String { String(localized: "电脑上正开着这个对话", bundle: AppLang.bundle) }

    /// adopt 失败后下一步
    enum Next: Equatable {
        /// 旧小助手说窗口还开着：弹确认，确认后带 fork: true 重发
        case confirmFork
        /// 新小助手说电脑上开着（Codex 写锁）：弹窗显示这句话，可以重试、另开一份或取消
        case locked(String)
        case fail(String)
    }

    static func after(_ e: ControlError, forked: Bool, plan: Plan = .legacy) -> Next {
        let conflict = e.code == "sessionOpen" || (e.status == 409 && e.code == nil)
        guard !forked, conflict else { return .fail(e.message) }
        return plan == .legacy ? .confirmFork : .locked(e.message)
    }

    /// 详情页底部的按钮
    enum Entry: Equatable {
        /// 小助手不支持、或者不是 Claude Code / Codex / Antigravity 的会话
        case hidden
        /// 手机上已经接着聊着：直接打开那个对话
        case open(ManagedChat)
        case adopt
        /// 还没获准对话：点了去遥控设置
        case setup

        var isOpen: Bool {
            if case .open = self { return true }
            return false
        }
    }

    static func entry(tool: String, key: String, caps: Set<String>, isDemo: Bool, full: Bool, chats: [ManagedChat]) -> Entry {
        guard AgentTools.all.contains(tool), ChatCaps.has(ChatCaps.adopt, caps: caps, isDemo: isDemo) else { return .hidden }
        guard full else { return .setup }
        if let c = chats.first(where: { $0.key == key }) { return .open(c) }
        return .adopt
    }

    static func isDivider(_ item: ChatItem) -> Bool {
        item.role == "system" && item.text.trimmingCharacters(in: .whitespacesAndNewlines) == divider
    }

    /// "下面是电脑上后来聊的"：也画成分隔线，但不算接管的那条（前面的不压暗）
    static func isLaterDivider(_ item: ChatItem) -> Bool {
        item.role == "system" && item.text.trimmingCharacters(in: .whitespacesAndNewlines) == laterDivider
    }

    /// 分隔线在第几块；它前面的都是电脑上的上文
    static func dividerIndex(_ blocks: [ChatBlock]) -> Int? {
        blocks.firstIndex { b in
            if case let .system(it) = b { return isDivider(it) }
            return false
        }
    }

    /// 没 fork 的接管对话顶上的小字；fork 的、手机发起的没有。按电脑上是用什么开的写，旧小助手不给 client 时照旧
    static func resumeHint(_ chat: ManagedChat) -> String? {
        guard chat.fromPC, chat.forked != true else { return nil }
        switch (chat.tool, chat.client) {
        case ("claude", "terminal"): return String(localized: "回到电脑上，退出旧窗口后用 `claude --resume` 重新打开，才看得到手机上聊的", bundle: AppLang.bundle)
        case ("claude", "desktop"): return String(localized: "回到电脑上，在 Claude 桌面端把这个对话关掉再打开，才看得到手机上聊的", bundle: AppLang.bundle)
        case ("claude", "ide"): return String(localized: "回到电脑上，在编辑器里把这个对话关掉再打开，才看得到手机上聊的", bundle: AppLang.bundle)
        case ("codex", "desktop"): return String(localized: "回到电脑上，在 Codex 桌面端重新打开这个对话，才看得到手机上聊的", bundle: AppLang.bundle)
        case (let tool, let client) where tool != "claude" && tool != "codex":
            // 电脑下发了这种开法的提示就用它
            if let hint = AgentTools.info(tool)?.resumeHints.flatMap({ $0[client ?? "default"] ?? $0["default"] }) { return hint }
            // key 是 "<工具>:<会话 id>"，冒号后面就是回电脑接着聊要的 id（比如 agy --conversation <id>）
            let id = chat.key.split(separator: ":", maxSplits: 1).dropFirst().first.map(String.init) ?? ""
            let cmd = AgentTools.resumeCommand(tool, sessionId: id)
            if cmd.isEmpty { return String(localized: "回到电脑上打开 \(AgentTools.name(tool))，能看到手机上聊的内容", bundle: AppLang.bundle) }
            return String(localized: "回到电脑上，用 `\(cmd)` 接着聊，能看到手机上聊的内容", bundle: AppLang.bundle)
        default:
            let cmd = AgentTools.resumeCommand(chat.tool)
            return String(localized: "回到电脑上用 `\(cmd)` 能看到手机上聊的内容", bundle: AppLang.bundle)
        }
    }

    /// 列表里一行的小注：fork 的说清楚是复制的
    static func originNote(_ chat: ManagedChat) -> String? {
        guard chat.fromPC else { return nil }
        return chat.forked == true ? String(localized: "复制自电脑上的对话", bundle: AppLang.bundle) : String(localized: "电脑上的对话", bundle: AppLang.bundle)
    }
}

// MARK: - 权限模式

/// 对话的权限模式：每步都问我 / 改文件不用问 / 全部放行
enum ChatMode: String, CaseIterable, Identifiable, Equatable, Hashable {
    case ask
    case edits
    case bypass

    var id: String { rawValue }

    /// 给人看的名称
    var label: String {
        switch self {
        case .ask: String(localized: "每步都问我", bundle: AppLang.bundle)
        case .edits: String(localized: "改文件不用问", bundle: AppLang.bundle)
        case .bypass: String(localized: "全部放行", bundle: AppLang.bundle)
        }
    }

    /// 胶囊左侧图标
    var icon: String {
        switch self {
        case .ask: "hand.raised"
        case .edits: "pencil"
        case .bypass: "exclamationmark.shield.fill"
        }
    }

    var isBypass: Bool { self == .bypass }
}

enum ChatModes {
    static func modeKey(_ tool: String) -> String { "chat.mode.\(tool)" }

    /// 可选模式：小助手没有 bypassMode 能力时不列"全部放行"
    static func available(canBypass: Bool) -> [ChatMode] {
        canBypass ? [.ask, .edits, .bypass] : [.ask, .edits]
    }

    /// 规范化模式值：不认识退回 ask；存的是 bypass 但小助手不支持 bypassMode 也退回 ask
    static func resolve(_ raw: String?, canBypass: Bool) -> ChatMode {
        guard let raw, let m = ChatMode(rawValue: raw) else { return .ask }
        return m == .bypass && !canBypass ? .ask : m
    }

    /// 按工具读存下的模式，默认 ask；小助手不支持 bypassMode 时退回 ask
    static func saved(tool: String, canBypass: Bool, defaults: UserDefaults = .standard) -> ChatMode {
        resolve(defaults.string(forKey: modeKey(tool)), canBypass: canBypass)
    }

    static func save(_ mode: ChatMode, tool: String, defaults: UserDefaults = .standard) {
        defaults.set(mode.rawValue, forKey: modeKey(tool))
    }

    /// 对话页当前要显示的模式：这次改过的优先，否则用会话当前模式
    static func current(next: ChatMode?, chat: ManagedChat) -> ChatMode {
        next ?? (ChatMode(rawValue: chat.mode) ?? .ask)
    }

    /// 切到"全部放行"前的确认弹窗文案
    static var bypassTitle: String { String(localized: "开启「全部放行」？", bundle: AppLang.bundle) }
    static var bypassMessage: String { String(localized: "电脑上的 AI 会直接运行命令、改文件、不再问你；只在信得过的项目里用。", bundle: AppLang.bundle) }
    static var bypassConfirm: String { String(localized: "全部放行", bundle: AppLang.bundle) }
}

// MARK: - 新对话页底栏：工具 / 项目 / 权限 / 模型 / 强度

/// 新对话页底栏几个胶囊的逻辑
enum ChatComposer {
    /// 新对话页标题下的说明：改文件不会先问的工具（Cursor）要照实说
    static func heroNote(tool: String) -> String {
        if AgentTools.asksBeforeEdits(tool) {
            return String(localized: "在下面写一句话，发出去就开聊。要批准的操作会弹到手机上。", bundle: AppLang.bundle)
        }
        let name = AgentTools.name(tool)
        return String(localized: "在下面写一句话，发出去就开聊。\(name) 改文件不会先问你，跑命令才会弹到手机上批准。", bundle: AppLang.bundle)
    }

    static let toolKey = "chat.lastTool"
    /// 没按工具记过时用的老键（也是上一版存的）
    static let projectKey = "chat.lastProject"
    static func projectKey(_ tool: String) -> String { "chat.lastProject.\(tool)" }

    /// 胶囊里能选的工具：电脑上装了的。旧小助手不报工具清单时 Claude Code、Codex 都列，交给小助手判断
    static func tools(_ info: [String: ToolInfo]) -> [String] {
        let list = AgentTools.visible(info)
        guard !info.isEmpty else { return list }
        return list.filter { info[$0]?.installed == true }
    }

    /// 上次用的工具还能用就接着用，否则第一个能用的；一个都没有时原样留着
    static func tool(last: String, available: [String]) -> String {
        available.contains(last) ? last : (available.first ?? last)
    }

    /// 这个工具上次选的项目；没按工具记过就用老键
    static func lastProject(tool: String, defaults: UserDefaults = .standard) -> String {
        defaults.string(forKey: projectKey(tool)) ?? defaults.string(forKey: projectKey) ?? ""
    }

    static func saveProject(_ id: String, tool: String, defaults: UserDefaults = .standard) {
        guard !id.isEmpty else { return }
        defaults.set(id, forKey: projectKey(tool))
        defaults.set(id, forKey: projectKey)
    }

    /// 换了工具（或者清单刷新了）以后的项目和模型：都按这个工具的清单重新校验。
    /// projects / models 还没拉到时项目先留着上次的、模型先用存下的，拉到后再校验一次
    static func reconcile(projects: [ControlProject]?, lastProject: String,
                          saved: ModelChoice, models: ControlModelList?) -> (project: String, choice: ModelChoice) {
        let p = projects.map { ChatEntry.defaultProject($0, last: lastProject) } ?? lastProject
        let c = models.map { ChatModels.resolve(saved, in: $0) } ?? saved
        return (p, c)
    }

    static func projectName(_ id: String, in list: [ControlProject]?) -> String? {
        list?.first { $0.id == id }?.name
    }

    // MARK: 模型胶囊

    /// 模型胶囊上写什么：跟电脑上一样时写"默认模型"
    static func modelLabel(_ c: ModelChoice, in list: ControlModelList?) -> String {
        guard let id = c.model else { return String(localized: "默认模型", bundle: AppLang.bundle) }
        return list?.models.first { $0.id == id }?.name ?? id
    }

    /// 电脑上默认的那个模型（跟电脑上一样时，强度按它来列）
    static func pcModel(_ list: ControlModelList?) -> ControlModel? {
        guard let list else { return nil }
        let id = list.default?.model ?? list.models.first { $0.isDefault == true }?.id
        return list.models.first { $0.id == id }
    }

    /// 强度按哪个模型列：选了模型就是它，跟电脑上一样时是电脑默认的
    static func effortModel(_ c: ModelChoice, in list: ControlModelList?) -> ControlModel? {
        guard let id = c.model else { return pcModel(list) }
        return list?.models.first { $0.id == id }
    }

    /// 强度胶囊能选什么；空就不显示强度胶囊
    static func efforts(_ c: ModelChoice, in list: ControlModelList?) -> [String] {
        effortModel(c, in: list).map(ChatModels.efforts) ?? []
    }

    /// 现在是什么强度：选了模型看选的；跟电脑上一样时看电脑上的
    static func effort(_ c: ModelChoice, in list: ControlModelList?) -> String? {
        if c.model != nil { return c.effort }
        return list?.default?.effort ?? pcModel(list)?.defaultEffort
    }

    /// 强度胶囊上写什么（前面有个仪表图标，不用再写"强度"）
    static func effortLabel(_ c: ModelChoice, in list: ControlModelList?) -> String {
        effort(c, in: list).map(ChatModels.effortName) ?? String(localized: "默认强度", bundle: AppLang.bundle)
    }

    /// 选了强度：跟电脑上一样时把电脑默认的模型定下来（强度只能跟着模型一起传）
    static func setEffort(_ e: String, on c: ModelChoice, in list: ControlModelList?) -> ModelChoice {
        guard let m = effortModel(c, in: list) else { return c }
        return ModelChoice(model: c.model ?? m.id, effort: e)
    }

    /// 选了模型：nil = 跟电脑上一样
    static func setModel(_ m: ControlModel?) -> ModelChoice {
        m.map(ChatModels.pick) ?? .pc
    }

    // MARK: 能不能发

    static func canSend(text: String, starting: Bool, remoteOff: Bool, toolOK: Bool,
                        projects: [ControlProject]?, projectId: String) -> Bool {
        !starting && !remoteOff && toolOK
            && projects?.contains { $0.id == projectId } == true
            && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

// MARK: - 待批准卡片的来源

/// 待批准是哪家工具的：小助手给的 tool 认得就用它，不认得（旧版、钩子没填）就看 sessionKey 的前缀（codex:xxx）
enum ApprovalSource {
    static func tool(_ a: Approval) -> String {
        if AgentTools.all.contains(a.tool) { return a.tool }
        let prefix = a.sessionKey.split(separator: ":", maxSplits: 1).first.map(String.init) ?? ""
        return AgentTools.all.contains(prefix) ? prefix : a.tool
    }

    /// 卡片上的"项目 · 工具"；project 已经按录屏模式处理过
    static func label(project: String?, tool: String) -> String {
        [project ?? "", tool.isEmpty ? "" : AgentTools.name(tool)].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// 终端里直接开的会话（钩子发来的）还是手机发起的
    static func fromTerminal(_ a: Approval) -> Bool { a.source == "hook" }
}

// MARK: - 没发出去的消息

enum ChatFailed {
    /// 用户消息没发出去（小助手标的 status: failed）
    static func isFailed(_ item: ChatItem) -> Bool {
        item.role == "user" && item.status == "failed"
    }

    /// 点"没发出"把原话放回输入框：输入框里已经有字就接在后面另起一行
    static func restore(_ text: String, into draft: String) -> String {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return draft }
        if draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return t }
        return draft.hasSuffix("\n") ? draft + t : draft + "\n" + t
    }
}

// MARK: - 模型不一致提醒

enum ModelMismatchFlow {
    /// 按会话 key + pcModel 记住“点 × 关掉”；电脑端模型变了会再提醒
    static func dismissKey(sessionKey: String, pcModel: String) -> String {
        "chat.modelMismatch.dismissed.\(sessionKey).\(pcModel)"
    }

    static func isDismissed(sessionKey: String, pcModel: String, defaults: UserDefaults = .standard) -> Bool {
        defaults.bool(forKey: dismissKey(sessionKey: sessionKey, pcModel: pcModel))
    }

    static func dismiss(sessionKey: String, pcModel: String, defaults: UserDefaults = .standard) {
        defaults.set(true, forKey: dismissKey(sessionKey: sessionKey, pcModel: pcModel))
    }

    /// 对话页要不要显示黄色模型不一致提示条：本地已选模型、会话已指定模型、或点过 × 关掉就不显示
    static func visible(for chat: ManagedChat, nextChoice: ModelChoice?, defaults: UserDefaults = .standard) -> ModelMismatch? {
        guard let mismatch = chat.modelMismatch else { return nil }
        if let m = chat.model, !m.isEmpty { return nil }
        if let nextChoice, !nextChoice.followsPC { return nil }
        if isDismissed(sessionKey: chat.key, pcModel: mismatch.pcModel, defaults: defaults) { return nil }
        return mismatch
    }

    /// 点「改用 {pcModelName}」后生成下一条消息的模型选择（清单里有就带它的默认强度）
    static func choice(for pickId: String, in list: ControlModelList?) -> ModelChoice {
        if let entry = list?.models.first(where: { $0.id == pickId }) {
            return ChatModels.pick(entry)
        }
        return ModelChoice(model: pickId, effort: nil)
    }
}
