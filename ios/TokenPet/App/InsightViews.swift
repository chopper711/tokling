import Charts
import SwiftUI

// MARK: - 额度详情：消耗曲线

/// 点额度环打开：这个窗口从开始到现在用了多少、照现在的速度会不会提前用完
struct QuotaDetailSheet: View {
    @ObservedObject var client: HelperClient
    let provider: ProviderSnapshot
    let window: QuotaWindow
    let theme: Theme
    @Environment(\.dismiss) private var dismiss
    @State private var history: QuotaHistory?
    @State private var loaded = false

    // 按当前语言现做：App 内切了语言要跟着变
    private static var dayTime: DateFormatter {
        let f = DateFormatter()
        f.locale = AppLang.locale
        f.dateFormat = AppLang.isChinese ? "M 月 d 日 HH:mm" : "MMM d, HH:mm"
        return f
    }

    private var length: TimeInterval { Double(window.windowMinutes ?? 300) * 60 }
    private var reset: Date? { window.resetDate }
    private var start: Date? { reset.map { $0.addingTimeInterval(-length) } }

    /// 本周期的采样，最后补一个"现在"的点
    private var points: [(Date, Double)] {
        guard let start else { return [] }
        var list = (history?.samples ?? []).compactMap { s -> (Date, Double)? in
            guard let d = s.date, d >= start else { return nil }
            return (d, s.usedPercent)
        }
        if list.first.map({ $0.0.timeIntervalSince(start) > 600 }) ?? true { list.insert((start, 0), at: 0) }
        list.append((Date(), window.usedPercent))
        return list
    }

    /// 上一个周期结束时用到了多少
    private var lastPeriodEnd: Double? {
        guard let start else { return nil }
        return history?.samples.last { ($0.date ?? .distantFuture) < start }?.usedPercent
    }

    var body: some View {
        NavigationStack {
            List {
                Section { header }
                Section {
                    if !loaded {
                        ProgressView().frame(maxWidth: .infinity, minHeight: 200)
                    } else {
                        chart.frame(height: 220).padding(.vertical, 6)
                        legend
                    }
                } header: {
                    Text("消耗曲线")
                } footer: {
                    Text(history == nil && loaded && !client.isDemo
                         ? "电脑上的小助手还没有这个额度的历史记录（要更新小助手，并攒一阵数据）。下面只画了现在这一个点。"
                         : "虚线是“匀速用完”：照这个节奏，重置那一刻正好用完。实线在虚线上方说明用得比匀速快。")
                }
                if let l = lastPeriodEnd {
                    Section("上一个周期") {
                        LabeledContent("结束时用到", value: "\(Int(l))%")
                        Text(l < 60 ? "上个周期剩了不少，订阅还有富余。" : l >= 99 ? "上个周期用满了，额度确实不够用。" : "上个周期用得比较充分。")
                            .font(.subheadline).foregroundStyle(.secondary)
                    }
                }
            }
            .navigationTitle("\(shortProviderName(provider)) · \(window.label)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .task {
                history = await client.fetchQuotaHistory(provider: provider.id, window: window)
                loaded = true
            }
        }
    }

    private var header: some View {
        let used = window.usedPercent
        let elapsed = start.map { min(1, max(0, Date().timeIntervalSince($0) / length)) * 100 }
        let pace = window.pace()
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text("\(Int(used))%").font(.system(size: 34, weight: .bold, design: .rounded)).monospacedDigit()
                Text("已用").foregroundStyle(.secondary)
                Spacer()
                if let e = elapsed {
                    VStack(alignment: .trailing) {
                        Text("\(Int(e))%").font(.title3.weight(.semibold)).monospacedDigit()
                        Text("时间过去").font(.caption).foregroundStyle(.secondary)
                    }
                }
            }
            Text(verdict(pace: pace, elapsed: elapsed)).font(.subheadline)
            if let r = reset {
                Text("\(Self.dayTime.string(from: r)) 重置 · \(Fmt.resetIn(r))")
                    .font(.caption).foregroundStyle(.secondary)
            }
        }
        .padding(.vertical, 4)
    }

    private func verdict(pace: Pace?, elapsed: Double?) -> String {
        if let out = pace?.runOut { return String(localized: "照现在的速度，\(Self.dayTime.string(from: out)) 左右用完，会比重置早。", bundle: AppLang.bundle) }
        if let e = elapsed, e > 1 {
            let end = min(100, window.usedPercent / e * 100) // 照现在速度到重置时会用到多少
            if pace?.leftover == true || end < 70 { return String(localized: "照现在的速度用不完，重置时大约还剩 \(Int(100 - end))%，可以放开用。", bundle: AppLang.bundle) }
            return window.usedPercent > e ? String(localized: "比匀速用得快一点，但到重置前应该够。", bundle: AppLang.bundle) : String(localized: "用得比匀速慢，很宽裕。", bundle: AppLang.bundle)
        }
        return String(localized: "暂时算不出速度。", bundle: AppLang.bundle)
    }

    private var chart: some View {
        let pts = points
        return Chart {
            if let s = start, let r = reset {
                LineMark(x: .value("时间", s), y: .value("匀速", 0), series: .value("线", "匀速"))
                    .foregroundStyle(Color.secondary)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                LineMark(x: .value("时间", r), y: .value("匀速", 100), series: .value("线", "匀速"))
                    .foregroundStyle(Color.secondary)
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
                RuleMark(x: .value("现在", Date()))
                    .foregroundStyle(theme.dim.opacity(0.4))
                    .annotation(position: .top, alignment: .leading) { Text("现在").font(.caption2).foregroundStyle(.secondary) }
            }
            ForEach(Array(pts.enumerated()), id: \.offset) { _, p in
                AreaMark(x: .value("时间", p.0), y: .value("已用", p.1), series: .value("线", "已用"))
                    .foregroundStyle(LinearGradient(colors: [theme.dataColor.opacity(0.35), theme.dataColor.opacity(0.02)], startPoint: .top, endPoint: .bottom))
                LineMark(x: .value("时间", p.0), y: .value("已用", p.1), series: .value("线", "已用"))
                    .foregroundStyle(theme.dataColor)
                    .lineStyle(StrokeStyle(lineWidth: 2.2))
            }
            // 照现在速度往后推的预测线
            if let last = pts.last, let s = start, let r = reset, last.0 > s, window.usedPercent > 0 {
                let rate = window.usedPercent / last.0.timeIntervalSince(s)
                let hit = min(r, last.0.addingTimeInterval((100 - window.usedPercent) / max(rate, 1e-9)))
                LineMark(x: .value("时间", last.0), y: .value("预测", window.usedPercent), series: .value("线", "预测"))
                    .foregroundStyle(theme.warn.opacity(0.8)).lineStyle(StrokeStyle(lineWidth: 1.5, dash: [2, 3]))
                LineMark(x: .value("时间", hit), y: .value("预测", min(100, window.usedPercent + rate * hit.timeIntervalSince(last.0))), series: .value("线", "预测"))
                    .foregroundStyle(theme.warn.opacity(0.8)).lineStyle(StrokeStyle(lineWidth: 1.5, dash: [2, 3]))
            }
        }
        .chartYScale(domain: 0...100)
        .chartYAxis { AxisMarks(values: [0, 25, 50, 75, 100]) { v in AxisGridLine(); AxisValueLabel { Text("\(v.as(Int.self) ?? 0)%") } } }
        .chartXScale(domain: (start ?? Date().addingTimeInterval(-length))...(reset ?? Date()))
    }

    private var legend: some View {
        HStack(spacing: 14) {
            key(theme.dataColor, "实际用量", dash: false)
            key(.secondary, "匀速用完", dash: true)
            key(theme.warn, "照现在速度", dash: true)
        }
        .font(.caption)
    }

    private func key(_ c: Color, _ t: LocalizedStringKey, dash: Bool) -> some View {
        HStack(spacing: 5) {
            Capsule().stroke(c, style: StrokeStyle(lineWidth: 2, dash: dash ? [3, 3] : [])).frame(width: 18, height: 2)
            Text(t).foregroundStyle(.secondary)
        }
    }
}

// MARK: - 花费分析

/// 钱花在哪：按项目、按时间、按模型。今天 / 7 天 / 30 天
struct InsightsSheet: View {
    @ObservedObject var client: HelperClient
    let theme: Theme
    @Environment(\.dismiss) private var dismiss
    @State private var days = 1
    @State private var data: [Int: Insights] = [:]
    @State private var failed = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Picker("范围", selection: $days) {
                        Text("今天").tag(1)
                        Text("7 天").tag(7)
                        Text("30 天").tag(30)
                    }
                    .pickerStyle(.segmented)
                    .listRowBackground(Color.clear)
                }
                if let d = data[days] {
                    content(d)
                } else if failed {
                    Section { Text("电脑上的小助手版本旧，还不支持花费分析，更新小助手后再试。").foregroundStyle(.secondary) }
                } else {
                    Section { ProgressView().frame(maxWidth: .infinity, minHeight: 120) }
                }
            }
            .navigationTitle("花费分析")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } }
            }
            .task(id: days) { await load() }
        }
    }

    private func load() async {
        guard data[days] == nil else { return }
        if let d = await client.fetchInsights(days: days) { data[days] = d; failed = false } else { failed = true }
    }

    @ViewBuilder private func content(_ d: Insights) -> some View {
        Section {
            HStack(alignment: .firstTextBaseline) {
                Text(Fmt.usd(d.totals.costUSD, decimals: true)).font(.system(size: 30, weight: .bold, design: .rounded)).monospacedDigit()
                Text("按 API 标价估算 · 仅供参考").font(.caption).foregroundStyle(.secondary)
                Spacer()
                Text(Fmt.tokenCount(d.totals.tokens)).font(.subheadline).foregroundStyle(.secondary).monospacedDigit()
            }
            Chart(d.buckets, id: \.at) { b in
                BarMark(x: .value("时间", b.date ?? Date(), unit: d.days == 1 ? .hour : .day), y: .value("费用", b.costUSD))
                    .foregroundStyle(theme.dataColor.gradient)
                    .cornerRadius(2)
            }
            .chartYAxis { AxisMarks { v in AxisGridLine(); AxisValueLabel { Text(Fmt.usd(v.as(Double.self) ?? 0)) } } }
            .frame(height: 150)
            .padding(.vertical, 4)
        } header: {
            Text(d.days == 1 ? "今天每小时" : "每天")
        }

        Section {
            let top = d.projects.first?.costUSD ?? 1
            ForEach(d.projects) { p in ProjectRow(project: p, maxCost: top, total: d.totals.costUSD, theme: theme) }
            if d.projects.isEmpty { Text("这段时间电脑上没有 AI 用量").foregroundStyle(.secondary) }
        } header: {
            Text("按项目")
        } footer: {
            Text("项目按会话所在的文件夹名统计。橙色是 Claude Code，青色是 Codex，蓝紫色是 Antigravity。\n金额是把电脑上记录到的 token 按各家公开的 API 标价折算出来的，只用来看订阅值不值，不是实际扣费，仅供参考。")
        }

        if !d.models.isEmpty {
            Section("按模型") {
                ForEach(d.models, id: \.model) { m in
                    HStack {
                        Text(Fmt.modelName(m.model)).font(.subheadline).lineLimit(1)
                        Spacer()
                        Text(Fmt.tokens(m.tokens)).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                        Text(Fmt.usd(m.costUSD, decimals: true)).font(.subheadline.weight(.semibold)).monospacedDigit().frame(minWidth: 64, alignment: .trailing)
                    }
                }
            }
        }
    }
}

private struct ProjectRow: View {
    @AppStorage(Privacy.key, store: SharedStore.defaults) private var recordingMode = false // 录屏开关一变就重画，不用等下一条数据
    let project: InsightsProject
    let maxCost: Double
    let total: Double
    let theme: Theme

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(Privacy.project(project.name) ?? project.name).font(.body.weight(.semibold)).lineLimit(1)
                Spacer()
                Text(total > 0 ? "\(Int((project.costUSD / total * 100).rounded()))%" : "").font(.caption).foregroundStyle(.secondary).monospacedDigit()
                Text(Fmt.usd(project.costUSD, decimals: true)).font(.body.weight(.semibold)).monospacedDigit()
            }
            // 横条：长度按费用，里面按工具分色
            GeometryReader { geo in
                HStack(spacing: 0) {
                    ForEach(project.tools, id: \.tool) { t in
                        Rectangle().fill(Color(hex: ToolColor.hex(t.tool)))
                            .frame(width: geo.size.width * CGFloat(maxCost > 0 ? t.costUSD / maxCost : 0))
                    }
                }
                .clipShape(Capsule())
            }
            .frame(height: 6)
            Text("\(Fmt.tokens(project.tokens)) token · 最后用到 \(Fmt.ago(parseISODate(project.lastAt)))")
                .font(.caption).foregroundStyle(.secondary)
        }
        .padding(.vertical, 3)
    }
}
