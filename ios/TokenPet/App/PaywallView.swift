import SwiftUI

// MARK: - 付费页

/// 只卖一样东西：外观全解锁（眼睛、主题、饰品）。功能全部免费。
/// 从设置页顶部、没解锁的主题和饰品都能打开
struct PaywallView: View {
    @ObservedObject private var store = Store.shared
    @Environment(\.dismiss) private var dismiss
    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage("petStyle") private var styleRaw = PetStyle.visor.rawValue
    @State private var happy = false

    private static let gradient = LinearGradient(colors: [Color(hex: 0xFFD84A), Color(hex: 0xFF8A3D)], startPoint: .leading, endPoint: .trailing)
    private var theme: Theme { Theme.byId(themeId) }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    VStack(spacing: 10) {
                        MiniEyes(style: styleRaw, color: theme.eye, mood: happy ? MiniEyes.Mood.happy : MiniEyes.Mood.normal)
                            .frame(width: 120, height: 60)
                            .padding(.top, 6)
                        Text("一次买断，没有订阅")
                            .font(.headline)
                        Text("所有功能都免费，这里只卖外观。")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity)
                    .listRowBackground(Color.clear)
                }

                Section {
                    card(id: Store.skinsID, title: "外观全解锁", action: "解锁外观") {
                        Label("\(Growth.lockedStyles.count) 种眼睛、\(Growth.lockedThemes.count) 套主题、\(Growth.lockedAccessories.count) 个饰品直接全开", systemImage: "paintpalette")
                        Label("以后新出的也包含", systemImage: "sparkles")
                        Label("成就照常统计，图鉴进度不受影响", systemImage: "rosette")
                    }
                } footer: {
                    // 买、恢复的结果就近显示在商品下面，不容易看漏
                    if let note = store.note {
                        Text(note).foregroundStyle(.orange)
                    } else {
                        Text("不买也能靠成就慢慢解锁全部外观。")
                    }
                }

                Section {
                    Button {
                        Haptics.shared.button()
                        Task { await store.restore() }
                    } label: {
                        HStack {
                            Text("恢复购买")
                            if store.busy == "restore" { Spacer(); ProgressView() }
                        }
                    }
                    .disabled(store.busy != nil)
                } footer: {
                    Text("换手机或重装后点“恢复购买”，用同一个 Apple 账户不会重复扣款。")
                }
            }
            .navigationTitle("外观全解锁")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task { await store.loadProducts() }
            .onAppear { store.note = nil }
            .onChange(of: store.justBought) { _, id in
                guard id != nil else { return }
                store.justBought = nil
                happy = true
                Haptics.shared.kaChing()
                NotificationCenter.default.post(name: .tokenPetPurchased, object: nil)
            }
        }
    }

    @ViewBuilder
    private func card(id: String, title: LocalizedStringKey, action: LocalizedStringKey, @ViewBuilder points: () -> some View) -> some View {
        let owned = store.skins
        let product = store.products[id]
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text(title).font(.title3.weight(.bold))
                Spacer()
                if owned {
                    Label("已解锁", systemImage: "checkmark.seal.fill").font(.subheadline.weight(.semibold)).foregroundStyle(.green)
                } else if let product {
                    Text(product.displayPrice).font(.title3.weight(.semibold)).monospacedDigit()
                }
            }
            VStack(alignment: .leading, spacing: 8) { points() }
                .font(.subheadline)
                .labelStyle(PointLabel())
            if !owned {
                Button {
                    Haptics.shared.button()
                    Task { await store.buy(id) }
                } label: {
                    HStack(spacing: 8) {
                        if store.busy == id { ProgressView().tint(.black) }
                        Text(product == nil ? (store.loadFailed ? "暂时买不了，稍后再试" : "正在读取价格…") : action)
                            .font(.headline)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 11)
                    .background(RoundedRectangle(cornerRadius: 12).fill(Self.gradient))
                    .foregroundStyle(.black)
                    .opacity(product == nil ? 0.45 : 1)
                }
                .buttonStyle(.plain)
                .disabled(product == nil || store.busy != nil)
            }
        }
        .padding(.vertical, 6)
    }
}

/// 付费页里的要点：图标固定宽度，文字对齐
private struct PointLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            configuration.icon.foregroundStyle(.secondary).frame(width: 22)
            configuration.title
        }
    }
}

extension Notification.Name {
    /// 买成功了：挂机屏上的宠物庆祝一下
    static let tokenPetPurchased = Notification.Name("tokenpet.purchased")
}

extension View {
    /// 打开付费页
    func paywall(isPresented: Binding<Bool>) -> some View {
        sheet(isPresented: isPresented) { PaywallView().adaptiveSheet() }
    }
}
