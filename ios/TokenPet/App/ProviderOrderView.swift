import SwiftUI

/// 服务显示和顺序：开关决定显不显示，拖右边的把手排先后。
/// 面板翻页、宠物表情、小组件、灵动岛、手表、提醒都按这里来；省钱金额只算显示的那几家。
struct ProviderOrderView: View {
    @ObservedObject var client: HelperClient
    @State private var items: [Item] = []
    @State private var hidden: Set<String> = ProviderPrefs.hidden
    @State private var note: String?

    struct Item: Identifiable, Equatable {
        var id: String
        var name: String
        var detail: String
    }

    var body: some View {
        List {
            Section {
                ForEach(items) { it in
                    Toggle(isOn: Binding(
                        get: { !hidden.contains(it.id) },
                        set: { on in setShown(it.id, on) }
                    )) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(it.name).font(.body.weight(.semibold))
                            Text(it.detail).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .disabled(!hidden.contains(it.id) && items.count - hidden.count <= 1) // 至少留一家
                }
                .onMove { from, to in
                    items.move(fromOffsets: from, toOffset: to)
                    ProviderPrefs.order = items.map(\.id)
                    client.reapplyProviderPrefs()
                    Haptics.shared.detent()
                }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text("拖右边的把手调整先后，排第一的在面板第一页。关掉的服务哪里都不显示，省钱金额也不算它，电脑上也停止取数；重新打开会马上刷新一次。")
                    if let note { Text(note).foregroundStyle(.orange) }
                }
            }
            if client.raw.providers.contains(where: { $0.id == "antigravity" }) {
                Section {
                    Picker("Antigravity 套餐", selection: Binding(
                        get: { Self.agPlanKey(client.raw.providers.first { $0.id == "antigravity" }?.plan) },
                        set: { v in setPlan("antigravity", v) }
                    )) {
                        Text("没选").tag("")
                        Text("免费").tag("free")
                        Text("Google AI Pro · $19.99/月").tag("pro")
                        Text("Google AI Ultra · $249.99/月").tag("ultra")
                    }
                } header: {
                    Text("订阅档位")
                } footer: {
                    Text("Antigravity 的接口不告诉档位，这里选一下，月费才会算进“订阅帮你省下”。Claude 和 Codex 的档位是自动识别的。")
                }
            }
            if !hidden.isEmpty {
                Section {
                    Button("全部显示") {
                        let was = hidden
                        hidden = []
                        ProviderPrefs.hidden = []
                        client.reapplyProviderPrefs()
                        guard !client.isDemo else { return }
                        Task { for id in was { note = await client.setProviderEnabled(id, true) } }
                    }
                }
            }
        }
        .environment(\.editMode, .constant(.active)) // 一直显示拖动把手
        .navigationTitle("服务显示和顺序")
        .onAppear(perform: load)
        .onChange(of: client.raw.providers.map(\.id)) { _, _ in load() }
    }

    private func load() {
        let ps = ProviderPrefs.sorted(client.raw.providers)
        items = ps.map { p in
            Item(id: p.id, name: p.name, detail: Self.detail(p))
        }
        // 电脑上已经停用的，开关显示为关
        for p in ps where p.status == "disabled" { hidden.insert(p.id) }
        ProviderPrefs.hidden = hidden
    }

    private func setShown(_ id: String, _ on: Bool) {
        if on { hidden.remove(id) } else { hidden.insert(id) }
        ProviderPrefs.hidden = hidden
        client.reapplyProviderPrefs()
        Haptics.shared.tick()
        guard !client.isDemo else { return }
        Task {
            note = await client.setProviderEnabled(id, on)
            if on { load() }
        }
    }

    private static func agPlanKey(_ plan: String?) -> String {
        switch plan {
        case "免费", "Free": return "free" // 小助手按手机语言出套餐名
        case "Google AI Pro": return "pro"
        case "Google AI Ultra": return "ultra"
        default: return ""
        }
    }

    private func setPlan(_ id: String, _ key: String) {
        Haptics.shared.tick()
        guard !client.isDemo else { return }
        Task { note = await client.setPlan(id, key.isEmpty ? nil : key) }
    }

    private static func detail(_ p: ProviderSnapshot) -> String {
        if p.status == "disabled" { return String(localized: "已停用，电脑上不取数", bundle: AppLang.bundle) }
        if p.isBalance { return p.balance.map { String(localized: "余额 \(Fmt.money($0.amount, currency: $0.currency))", bundle: AppLang.bundle) } ?? String(localized: "按量付费", bundle: AppLang.bundle) }
        var parts: [String] = []
        if let plan = p.plan { parts.append(plan) }
        if let w = p.windows.max(by: { $0.usedPercent < $1.usedPercent }) { parts.append(String(localized: "最紧的额度剩 \(Int(100 - w.usedPercent))%", bundle: AppLang.bundle)) }
        if p.status == "error" { parts.append(String(localized: "读取出错", bundle: AppLang.bundle)) }
        return parts.isEmpty ? String(localized: "订阅", bundle: AppLang.bundle) : parts.joined(separator: " · ")
    }

    /// 设置页那一行右边的小字
    static func summary(_ s: Snapshot) -> String {
        let shown = ProviderPrefs.sorted(s.providers).filter { !ProviderPrefs.hidden.contains($0.id) }
        let hiddenCount = s.providers.count - shown.count
        let first = shown.first.map { shortProviderName($0) } ?? ""
        return hiddenCount > 0 ? String(localized: "\(first) 排第一 · 藏了 \(hiddenCount) 家", bundle: AppLang.bundle) : String(localized: "\(first) 排第一", bundle: AppLang.bundle)
    }
}
