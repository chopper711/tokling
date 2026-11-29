import SwiftUI

/// 解锁成就时从顶部掉下来的横幅
struct UnlockToast: View {
    let badge: Badge
    let theme: Theme
    /// 解锁的是眼睛或主题、而且现在没在用：给一个「换上」按钮，点一下就换（饰品解锁时已经自动戴上）
    var onApply: (() -> Void)?

    /// 比如 "连续 7 天都在用 AI，解锁了眼睛「猫眼」"
    static func line(_ b: Badge) -> String {
        guard let r = b.reward else { return b.detail }
        if case .accessory = r { return String(localized: "\(b.detail)，解锁了\(r.name)，已经戴上了", bundle: AppLang.bundle) }
        return String(localized: "\(b.detail)，解锁了\(r.name)", bundle: AppLang.bundle)
    }

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: badge.symbol)
                .font(.system(size: 20, weight: .bold))
                .foregroundStyle(theme.gold)
                .frame(width: 38, height: 38)
                .background(Circle().fill(theme.gold.opacity(0.16)))
            VStack(alignment: .leading, spacing: 2) {
                Text("解锁成就 · \(badge.title)")
                    .font(.system(size: 15, weight: .heavy, design: .rounded))
                    .foregroundStyle(theme.text)
                Text(Self.line(badge))
                    .font(.system(size: 12))
                    .foregroundStyle(theme.dim)
                    .lineLimit(2)
            }
            if let onApply {
                Button("换上", action: onApply)
                    .font(.system(size: 14, weight: .bold, design: .rounded))
                    .foregroundStyle(theme.isLight ? Color.white : theme.bgTop)
                    .padding(.horizontal, 14).padding(.vertical, 7)
                    .background(Capsule().fill(theme.gold))
                    .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        .background(
            Capsule().fill(theme.card)
                .overlay(Capsule().stroke(theme.gold.opacity(0.5), lineWidth: 1))
                .shadow(color: theme.gold.opacity(theme.isLight ? 0.1 : 0.35), radius: 14)
        )
        .frame(maxWidth: 520)
    }
}

/// 设置里的"成长和图鉴"：等级、进度、所有成就和奖励
struct GrowthView: View {
    @ObservedObject var growth = GrowthStore.shared
    @AppStorage("accessory") private var accessoryRaw = Accessory.none.rawValue
    @AppStorage("theme") private var themeId = Theme.neon.id
    @AppStorage("petStyle") private var styleRaw = PetStyle.visor.rawValue
    @State private var hint: String?
    @State private var showPaywall = false

    var body: some View {
        let s = growth.stats
        let lv = Growth.level(s)
        List {
            Section {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(alignment: .firstTextBaseline) {
                        Text("LV.\(lv.lv)").font(.system(size: 30, weight: .heavy, design: .rounded))
                        Text(lv.title).font(.title3.weight(.semibold))
                        Spacer()
                        Text("累计吃掉 \(Fmt.tokens(s.totalTokens)) token").font(.subheadline).foregroundStyle(.secondary)
                    }
                    ProgressView(value: lv.progress)
                    if let next = lv.next {
                        Text("再吃 \(Fmt.tokens(max(0, next - s.totalTokens))) token 升到 LV.\(lv.lv + 1)")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    HStack(spacing: 18) {
                        Label("连续 \(s.streak) 天", systemImage: "flame")
                        Label("累计价值 \(Fmt.usd(s.totalValue))", systemImage: "dollarsign.circle")
                        Label("最高回本 \(String(format: "%.1f", s.peakMultiple)) 倍", systemImage: "multiply.circle")
                    }
                    .font(.footnote).foregroundStyle(.secondary)
                }
                .padding(.vertical, 4)
            } footer: {
                Text("等级按宠物累计吃掉的 token 算，数据来自连上的电脑；第一次连上会把最近 30 天补进来。")
            }

            MoodDexSection()

            Section("饰品") {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 12) {
                        ForEach(Accessory.allCases) { a in
                            let open = growth.isUnlocked(a)
                            VStack(spacing: 6) {
                                Image(systemName: open ? a.symbol : "lock.fill")
                                    .font(.system(size: 22))
                                    .frame(width: 54, height: 54)
                                    .background(RoundedRectangle(cornerRadius: 14).fill(Color.secondary.opacity(0.12)))
                                    .overlay(RoundedRectangle(cornerRadius: 14)
                                        .stroke(accessoryRaw == a.rawValue ? Color.accentColor : .clear, lineWidth: 2.5))
                                Text(a.name).font(.caption)
                            }
                            .opacity(open ? 1 : 0.45)
                            .onTapGesture {
                                if open { accessoryRaw = a.rawValue; hint = nil; Haptics.shared.detent() } else { hint = growth.lockedHint(a); Haptics.shared.warning() }
                            }
                        }
                    }
                    .padding(.vertical, 4)
                }
                .defaultScrollMargins() // 弹窗在宽屏里收窄时，这条横向滚动不跟着收
                if let hint, !Entitlements.skins {
                    HStack {
                        Label(hint, systemImage: "lock").font(.footnote).foregroundStyle(.secondary)
                        Spacer()
                        if Entitlements.storeEnabled {
                            Button("直接全解锁") { showPaywall = true }.font(.footnote.weight(.semibold)).buttonStyle(.borderless)
                        }
                    }
                }
            }

            Section("成就") {
                ForEach(Growth.badges) { b in
                    let p = b.progress(s)
                    let done = s.unlocked.contains(b.id)
                    HStack(spacing: 12) {
                        Image(systemName: b.symbol)
                            .font(.system(size: 18, weight: .semibold))
                            .foregroundStyle(done ? Color.orange : .secondary)
                            .frame(width: 34)
                        VStack(alignment: .leading, spacing: 3) {
                            HStack {
                                Text(b.title).font(.body.weight(.semibold))
                                if let r = b.reward {
                                    Text(r.name).font(.caption).foregroundStyle(done ? Color.accentColor : .secondary)
                                }
                            }
                            Text(b.detail).font(.footnote).foregroundStyle(.secondary)
                            if !done && p > 0 { ProgressView(value: p).tint(.orange) }
                        }
                        Spacer()
                        if done, let r = b.reward {
                            if inUse(r) {
                                Text("在用").font(.caption.weight(.semibold)).foregroundStyle(Color.accentColor)
                            } else {
                                Button("换上") { apply(r) }.font(.caption.weight(.semibold)).buttonStyle(.bordered).controlSize(.small)
                            }
                        }
                        if done { Image(systemName: "checkmark.seal.fill").foregroundStyle(.orange) }
                    }
                    .opacity(done ? 1 : 0.7)
                }
            }
        }
        .navigationTitle("成长和图鉴")
        .paywall(isPresented: $showPaywall)
    }

    private func inUse(_ r: Reward) -> Bool {
        switch r {
        case let .theme(id): return themeId == id
        case let .style(s): return styleRaw == s.rawValue
        case let .accessory(a): return accessoryRaw == a.rawValue
        }
    }

    private func apply(_ r: Reward) {
        switch r {
        case let .theme(id): themeId = id
        case let .style(s): styleRaw = s.rawValue
        case let .accessory(a): accessoryRaw = a.rawValue
        }
        hint = nil
        Haptics.shared.detent()
    }
}
