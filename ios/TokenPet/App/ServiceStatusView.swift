import SwiftUI

enum ServiceStatusColors {
    static func color(_ level: String, theme: Theme) -> Color {
        switch level {
        case "ok": return Color(hex: 0x3DFF8A)
        case "minor", "maintenance": return theme.gold
        case "major", "critical": return theme.warn
        default: return theme.dim
        }
    }

    static func icon(_ level: String) -> String {
        switch level {
        case "ok": return "checkmark.circle.fill"
        case "minor": return "exclamationmark.circle.fill"
        case "maintenance": return "wrench.and.screwdriver.fill"
        case "major", "critical": return "xmark.octagon.fill"
        default: return "questionmark.circle"
        }
    }

    static func componentText(_ s: String) -> String {
        ["operational": String(localized: "正常", bundle: AppLang.bundle), "degraded_performance": String(localized: "变慢", bundle: AppLang.bundle), "partial_outage": String(localized: "部分故障", bundle: AppLang.bundle),
         "major_outage": String(localized: "故障", bundle: AppLang.bundle), "under_maintenance": String(localized: "维护中", bundle: AppLang.bundle)][s] ?? s
    }

    static func incidentStatusText(_ s: String) -> String {
        ["investigating": String(localized: "排查中", bundle: AppLang.bundle), "identified": String(localized: "已找到原因", bundle: AppLang.bundle), "monitoring": String(localized: "已修复观察中", bundle: AppLang.bundle),
         "update": String(localized: "有进展", bundle: AppLang.bundle), "scheduled": String(localized: "计划维护", bundle: AppLang.bundle), "in_progress": String(localized: "进行中", bundle: AppLang.bundle), "verifying": String(localized: "验证中", bundle: AppLang.bundle)][s] ?? s
    }
}

/// 右侧面板底部"服务状态"按钮打开：小助手查了哪几家官方状态页，一次性全部列出来
struct ServiceStatusSheet: View {
    @ObservedObject var client: HelperClient
    let theme: Theme
    @Environment(\.dismiss) private var dismiss
    @State private var report: ServiceStatusReport?
    @State private var loading = false
    @State private var failed = false

    private var services: [ServiceStatus] { report?.services ?? client.snapshot.serviceStatus ?? [] }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    summaryRow
                } footer: {
                    Text(footerText)
                }
                ForEach(services) { s in
                    Section {
                        row(s)
                    }
                }
                if failed && services.isEmpty {
                    Section {
                        Text("电脑上的小助手版本旧，还不会查服务状态，更新小助手后再试。").foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("服务状态")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button {
                        Task { await load(force: true) }
                    } label: {
                        if loading { ProgressView() } else { Text("重新检测") }
                    }
                    .disabled(loading)
                }
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .task { await load(force: false) }
        }
    }

    private var summaryRow: some View {
        let bad = services.filter { $0.level != "ok" && $0.level != "unknown" }
        let unknown = services.filter { $0.level == "unknown" }
        let worst = services.max { $0.rank < $1.rank }?.level ?? "unknown"
        return HStack(spacing: 12) {
            Image(systemName: ServiceStatusColors.icon(worst))
                .font(.title2)
                .foregroundStyle(ServiceStatusColors.color(worst, theme: theme))
            VStack(alignment: .leading, spacing: 3) {
                Text(bad.isEmpty ? (services.isEmpty ? "还没检测" : "查到的服务都正常") : "\(bad.count) 家有异常")
                    .font(.headline)
                Text(unknown.isEmpty ? "共检测 \(services.count) 家" : "共检测 \(services.count) 家，\(unknown.count) 家查不到")
                    .font(.subheadline).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
    }

    private var footerText: String {
        var t = String(localized: "数据来自各家公开的官方状态页，小助手每 5 分钟查一次，不带你的账号信息。", bundle: AppLang.bundle)
        if let a = client.snapshot.activeRefreshMinutes, let m = client.snapshot.refreshMinutes {
            t += " " + (a < m ? String(localized: "电脑上有 AI 在干活，额度现在每 \(a) 分钟刷新一次（闲下来恢复每 \(m) 分钟）。", bundle: AppLang.bundle) : String(localized: "额度每 \(m) 分钟刷新一次，电脑上有 AI 干活时自动加快到每 2 分钟。", bundle: AppLang.bundle))
        }
        if let at = report.flatMap({ parseISODate($0.checkedAt) }) ?? services.compactMap({ parseISODate($0.checkedAt) }).max() {
            t += " " + String(localized: "上次检测：\(Fmt.ago(at))。", bundle: AppLang.bundle)
        }
        return t
    }

    @ViewBuilder private func row(_ s: ServiceStatus) -> some View {
        let color = ServiceStatusColors.color(s.level, theme: theme)
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: ServiceStatusColors.icon(s.level)).foregroundStyle(color).font(.title3)
            VStack(alignment: .leading, spacing: 4) {
                Text(s.name).font(.headline)
                Text(s.summary).font(.subheadline).foregroundStyle(s.level == "ok" ? Color.secondary : color)
                if let e = s.error { Text(e).font(.caption).foregroundStyle(.secondary) }
            }
        }
        ForEach(s.components, id: \.name) { c in
            LabeledContent(c.name) {
                Text(ServiceStatusColors.componentText(c.status))
                    .foregroundStyle(c.status == "operational" ? Color.secondary : ServiceStatusColors.color(c.status == "degraded_performance" ? "minor" : "major", theme: theme))
            }
            .font(.subheadline)
        }
        ForEach(s.incidents, id: \.self) { i in
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    Image(systemName: "bolt.horizontal.circle").foregroundStyle(color)
                    Text(i.name).font(.subheadline.weight(.semibold))
                }
                Text("\(ServiceStatusColors.incidentStatusText(i.status)) · \(Fmt.ago(parseISODate(i.updatedAt)))")
                    .font(.caption).foregroundStyle(.secondary)
                if let u = i.update { Text(u).font(.caption).foregroundStyle(.secondary).lineLimit(4) }
            }
        }
        if let url = URL(string: s.url) {
            Link("打开官方状态页", destination: url).font(.subheadline)
        }
    }

    private func load(force: Bool) async {
        loading = true
        defer { loading = false }
        if let r = await client.fetchStatus(force: force) {
            report = r
            failed = false
            Haptics.shared.detent()
        } else {
            failed = true
        }
    }
}
