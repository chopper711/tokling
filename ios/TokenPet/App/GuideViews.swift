import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// 对外链接集中放这里。官网在 GitHub Pages（仓库 chopper711/tokling）
enum Links {
    /// 电脑端小助手的下载地址；有了地址后填上，各处会出现「把下载链接发到电脑」按钮
    static let helperDownload: URL? = URL(string: "https://chopper711.github.io/tokling/")
}

/// 打开系统设置里 Tokling 那一页
@MainActor
func openAppSettings(notifications: Bool = false) {
    #if canImport(UIKit)
    let s = notifications ? UIApplication.openNotificationSettingsURLString : UIApplication.openSettingsURLString
    if let u = URL(string: s) { UIApplication.shared.open(u) }
    #endif
}

/// 去哪下载电脑端：有下载地址时给一个分享按钮（发到电脑上打开），没有时只写怎么做
struct HelperDownloadBlock: View {
    /// 没有下载地址时显示的文字
    var fallback = String(localized: "在电脑上安装 Tokling 小助手（Mac 和 Windows 都有），装好后它会待在菜单栏或右下角托盘里。", bundle: AppLang.bundle)

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let url = Links.helperDownload {
                ShareLink(item: url, subject: Text("Tokling 电脑小助手"), message: Text("在电脑上打开这个链接，下载 Tokling 小助手")) {
                    Label("把下载链接发到电脑", systemImage: "square.and.arrow.up")
                }
            } else {
                Text(fallback).font(.footnote).foregroundStyle(.secondary)
            }
            // 第一次打开被系统拦住时怎么放行；折叠起来不占地方
            HelperBlockedTips()
        }
    }
}

/// 找不到 / 连不上电脑时的排查清单
struct TroubleChecklist: View {
    /// 已经配对过的电脑：多一条开机自动运行
    var paired = false

    private var items: [(String, String, String)] {
        var list: [(String, String, String)] = [
            ("power", String(localized: "电脑上的 Tokling 小助手开着吗", bundle: AppLang.bundle), String(localized: "Mac 看屏幕顶部菜单栏有没有 Tokling 图标，Windows 看右下角托盘。", bundle: AppLang.bundle)),
            ("wifi", String(localized: "手机和电脑是同一个 Wi-Fi 吗", bundle: AppLang.bundle), String(localized: "手机不能用流量，先关掉 VPN；访客网络不行。", bundle: AppLang.bundle)),
            ("moon.zzz", String(localized: "电脑是不是睡着了", bundle: AppLang.bundle), String(localized: "合上盖子或者锁屏太久，电脑会断网，叫醒它再试。", bundle: AppLang.bundle)),
            ("shield.lefthalf.filled", String(localized: "Windows 防火墙放行了吗", bundle: AppLang.bundle), String(localized: "第一次运行时防火墙会弹窗，要勾「专用网络」并点「允许」。", bundle: AppLang.bundle)),
        ]
        if paired {
            list.append(("arrow.clockwise.circle", String(localized: "电脑重启后小助手没自动开？", bundle: AppLang.bundle), String(localized: "在电脑的小助手面板里打开「开机自动运行」。", bundle: AppLang.bundle)))
        }
        return list
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(items, id: \.1) { icon, title, detail in
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: icon).frame(width: 22).foregroundStyle(Color.accentColor)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(title).font(.subheadline.weight(.semibold))
                        Text(detail).font(.footnote).foregroundStyle(.secondary)
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }
}

/// 第一次打开、还没配对电脑时的欢迎页。主屏弹出来，也能从设置里再打开
struct WelcomeView: View {
    @ObservedObject var client: HelperClient
    @Environment(\.dismiss) private var dismiss
    @State private var goPair = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                VStack(alignment: .leading, spacing: 10) {
                    Image(systemName: "eyes").font(.system(size: 44, weight: .semibold)).foregroundStyle(Color.accentColor)
                    Text("欢迎使用 Tokling").font(.largeTitle.bold())
                    Text("Tokling 要配合电脑上的免费小助手一起用，它负责读取你电脑上 AI 的用量，手机这边负责显示和提醒。")
                        .font(.body).foregroundStyle(.secondary)
                }
                VStack(alignment: .leading, spacing: 14) {
                    step(1, "在电脑上装小助手") { HelperDownloadBlock() }
                    step(2, "打开小助手，让它开着") {
                        Text("Mac 在屏幕顶部菜单栏，Windows 在右下角托盘，能看到 Tokling 图标就对了。")
                            .font(.footnote).foregroundStyle(.secondary)
                    }
                    step(3, "手机和电脑连同一个 Wi-Fi，回来点下面的按钮") { EmptyView() }
                }
                VStack(spacing: 12) {
                    Button {
                        Haptics.shared.button()
                        goPair = true
                    } label: {
                        Text("电脑上装好了，去连接").fontWeight(.semibold).frame(maxWidth: .infinity).padding(.vertical, 6)
                    }
                    .buttonStyle(.borderedProminent)
                    Button("先看看演示") { dismiss() }
                        .frame(maxWidth: .infinity)
                }
                Text("演示里的数字都是假的，连上电脑后换成你自己的。之后想再看这页：设置 → 电脑 → 新手引导。")
                    .font(.footnote).foregroundStyle(.secondary)
            }
            .padding(24)
        }
        .navigationTitle("")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .navigationDestination(isPresented: $goPair) { PairingView(client: client) }
        // 配对成功（不管在哪一页成功的）：引导页自己收起来
        .onChange(of: client.paired) { _, p in if p != nil { dismiss() } }
    }

    private func step<V: View>(_ n: Int, _ title: LocalizedStringKey, @ViewBuilder _ extra: () -> V) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text("\(n)").font(.headline.monospacedDigit()).foregroundStyle(.white)
                .frame(width: 28, height: 28).background(Circle().fill(Color.accentColor))
            VStack(alignment: .leading, spacing: 4) {
                Text(title).font(.headline)
                extra()
            }
        }
    }
}

/// 已配对但用不了：说清楚为什么、下一步做什么。连上了自己收起
struct ConnectionHelpView: View {
    @ObservedObject var client: HelperClient
    @Environment(\.dismiss) private var dismiss
    @State private var retrying = false

    private var issue: ConnectionIssue? { client.effectiveIssue }

    var body: some View {
        Form {
            Section {
                VStack(alignment: .leading, spacing: 6) {
                    Text(headline).font(.headline)
                    if let p = client.paired { Text("电脑：\(Privacy.host(p.name))").font(.footnote).foregroundStyle(.secondary) }
                }
                .padding(.vertical, 2)
            }
            switch issue {
            case .pairingLost:
                Section {
                    NavigationLink { PairingView(client: client) } label: { Text("重新连接").fontWeight(.semibold) }
                } footer: {
                    Text("点「重新连接」，再点这台电脑，在电脑上点允许就好。")
                }
            case .helperTooOld:
                Section {
                    HelperDownloadBlock(fallback: String(localized: "在电脑上重新安装最新版的 Tokling 小助手，装好后这里会自己连上。", bundle: AppLang.bundle))
                }
            case .phoneTooOld:
                Section {
                    Text("打开 App Store，搜索 Tokling 点「更新」。更新后重新打开就能看到数据。")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            default:
                Section("一条条看看") { TroubleChecklist(paired: true) }
                Section {
                    Button {
                        retrying = true
                        Task { await client.retryNow(); retrying = false }
                    } label: {
                        HStack { Text("都看过了，再试一次"); Spacer(); if retrying { ProgressView() } }
                    }
                    .disabled(retrying)
                    NavigationLink("电脑的地址变了？换个方式连接") { PairingView(client: client) }
                }
            }
        }
        .navigationTitle("连不上电脑")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .onChange(of: client.state) { _, st in if st == .connected && client.effectiveIssue == nil { dismiss() } }
    }

    private var headline: String {
        if let issue { return issue.message }
        if client.state == .searching { return String(localized: "正在局域网里找电脑，还没找到", bundle: AppLang.bundle) }
        if case let .offline(m) = client.state { return m }
        return String(localized: "电脑已经连上了", bundle: AppLang.bundle)
    }
}
