import Foundation

/// 没连电脑时用的演示数据：拍视频、给审核看都用它
enum DemoData {
    static func snapshot(now: Date = Date()) -> Snapshot {
        let iso = ISO8601DateFormatter()
        func at(_ hours: Double) -> String { iso.string(from: now.addingTimeInterval(hours * 3600)) }
        let cal = Calendar.current
        let df = DateFormatter()
        df.dateFormat = "yyyy-MM-dd"

        func daily(seed: Double, scale: Double) -> [DailyUsage] {
            (0..<30).map { i in
                let d = cal.date(byAdding: .day, value: i - 29, to: now)!
                let wave = 0.55 + 0.45 * sin(Double(i) * 0.7 + seed)
                let weekend = cal.isDateInWeekend(d) ? 0.35 : 1
                let tokens = max(0, scale * wave * weekend * (0.6 + Double((i * 37) % 10) / 15))
                return DailyUsage(date: df.string(from: d), tokens: tokens, costUSD: tokens / 1e6 * 0.38)
            }
        }

        let codexDaily = daily(seed: 1, scale: 4.2e6)
        let claudeDaily = daily(seed: 2.3, scale: 4.4e8)
        func totals(_ ds: [DailyUsage]) -> TokenTotals {
            let t = ds.reduce(0) { $0 + $1.tokens }
            let c = ds.reduce(0) { $0 + $1.costUSD }
            return TokenTotals(tokens: t, inputTokens: t * 0.02, outputTokens: t * 0.01, cacheReadTokens: t * 0.95, cacheWriteTokens: t * 0.02, costUSD: c)
        }
        let codex = ProviderSnapshot(
            id: "codex", name: "Codex", kind: "subscription", status: "ok", error: nil, plan: "Plus", monthlyPriceUSD: 20,
            windows: [
                QuotaWindow(id: "primary", label: String(localized: "5 小时", bundle: AppLang.bundle), usedPercent: 24, resetsAt: at(2.6), windowMinutes: 300),
                QuotaWindow(id: "secondary", label: String(localized: "本周", bundle: AppLang.bundle), usedPercent: 33, resetsAt: at(21.5), windowMinutes: 10080),
            ],
            balance: nil,
            usage: UsageSummary(today: TokenTotals(tokens: 3.6e6, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUSD: 3.16),
                                last30d: totals(codexDaily), daily: codexDaily,
                                topModels: [ModelUsage(model: "gpt-6.1-terra", tokens: 7.4e7, costUSD: 14.08)], unpricedModels: []),
            updatedAt: at(0))
        let claude = ProviderSnapshot(
            id: "claude", name: "Claude Code", kind: "subscription", status: "ok", error: nil, plan: "Max 5x", monthlyPriceUSD: 100,
            windows: [
                QuotaWindow(id: "five_hour", label: String(localized: "5 小时", bundle: AppLang.bundle), usedPercent: 62, resetsAt: at(1.2), windowMinutes: 300),
                QuotaWindow(id: "seven_day", label: String(localized: "本周", bundle: AppLang.bundle), usedPercent: 41, resetsAt: at(80), windowMinutes: 10080),
            ],
            balance: nil,
            usage: UsageSummary(today: TokenTotals(tokens: 7.4e7, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUSD: 55.6),
                                last30d: totals(claudeDaily), daily: claudeDaily,
                                topModels: [ModelUsage(model: "claude-opus-5-5", tokens: 1.3e10, costUSD: 4846)], unpricedModels: []),
            updatedAt: at(0))
        let ag = ProviderSnapshot(
            id: "antigravity", name: "Antigravity", kind: "subscription", status: "ok", error: nil, plan: nil, monthlyPriceUSD: nil,
            windows: [
                QuotaWindow(id: "g5", label: String(localized: "Gemini 5 小时", bundle: AppLang.bundle), usedPercent: 8, resetsAt: at(3), windowMinutes: 300),
                QuotaWindow(id: "gw", label: String(localized: "Gemini 本周", bundle: AppLang.bundle), usedPercent: 12, resetsAt: at(150), windowMinutes: 10080),
                QuotaWindow(id: "c5", label: String(localized: "Claude/GPT 5 小时", bundle: AppLang.bundle), usedPercent: 0, resetsAt: at(3), windowMinutes: 300),
                QuotaWindow(id: "cw", label: String(localized: "Claude/GPT 本周", bundle: AppLang.bundle), usedPercent: 52, resetsAt: at(150), windowMinutes: 10080),
            ],
            balance: nil, usage: nil, updatedAt: at(0))
        let grok = ProviderSnapshot(
            id: "grok", name: "Grok", kind: "subscription", status: "ok", error: nil, plan: "SuperGrok", monthlyPriceUSD: 30,
            windows: [
                QuotaWindow(id: "grok-weekly", label: String(localized: "本周", bundle: AppLang.bundle), usedPercent: 38, resetsAt: at(108), windowMinutes: 10080),
            ],
            balance: nil, usage: nil, updatedAt: at(0))
        let ds = ProviderSnapshot(
            id: "deepseek", name: "DeepSeek", kind: "balance", status: "ok", error: nil, plan: nil, monthlyPriceUSD: nil, windows: [],
            balance: Balance(amount: 86.42, currency: "CNY", detail: String(localized: "充值 80.00 · 赠送 6.42", bundle: AppLang.bundle)), usage: nil, updatedAt: at(0))
        let kimi = ProviderSnapshot(
            id: "kimi", name: String(localized: "Kimi 开放平台", bundle: AppLang.bundle), kind: "balance", status: "ok", error: nil, plan: nil, monthlyPriceUSD: nil, windows: [],
            balance: Balance(amount: 23.10, currency: "CNY", detail: String(localized: "现金 15.00 · 代金券 8.10", bundle: AppLang.bundle)), usage: nil, updatedAt: at(0))

        let cost = codex.usage!.last30d.costUSD + claude.usage!.last30d.costUSD
        return Snapshot(
            version: 1, generatedAt: at(0), host: HostInfo(id: "demo", name: String(localized: "演示数据", bundle: AppLang.bundle)),
            providers: [codex, claude, ag, grok, ds, kimi],
            serviceStatus: serviceStatus(now: now),
            topProjectsToday: insights(days: 1, now: now).projects.prefix(3).map { TopProject(name: $0.name, tokens: $0.tokens, costUSD: $0.costUSD) },
            totals: Totals(last30dCostUSD: cost, subscriptionUSD: 150, savedUSD: cost - 150, todayTokens: 7.76e7, todayCostUSD: 58.77))
    }

    static func insights(days: Int, now: Date = Date()) -> Insights {
        let iso = ISO8601DateFormatter()
        let scale = Double(days == 1 ? 1 : days) * (days == 1 ? 1 : 0.8)
        let raw: [(String, Double, Double)] = [("tokling", 0.46, 0.8), ("video-studio", 0.31, 0.95), ("lili-wiki", 0.12, 0.2), ("blog", 0.07, 1), ("dotfiles", 0.04, 0.5)]
        let total = 58.77 * scale
        let projects = raw.map { name, share, claudeShare -> InsightsProject in
            let cost = total * share
            let tok = cost / 58.77 * 7.76e7
            return InsightsProject(name: name, tokens: tok, costUSD: cost,
                                   tools: [InsightsTool(tool: "claude", tokens: tok * claudeShare, costUSD: cost * claudeShare),
                                           InsightsTool(tool: "codex", tokens: tok * (1 - claudeShare), costUSD: cost * (1 - claudeShare))].filter { $0.costUSD > 0.001 },
                                   lastAt: iso.string(from: now.addingTimeInterval(-Double(name.count) * 600)))
        }
        let cal = Calendar.current
        var buckets: [InsightsBucket] = []
        if days == 1 {
            let start = cal.startOfDay(for: now)
            let hours = cal.component(.hour, from: now)
            for h in 0...hours {
                let w = h < 9 ? 0.05 : 0.6 + 0.4 * sin(Double(h) * 0.9)
                buckets.append(InsightsBucket(at: iso.string(from: start.addingTimeInterval(Double(h) * 3600)), tokens: 6e6 * w, costUSD: 4.5 * w))
            }
        } else {
            for i in 0..<days {
                let d = cal.startOfDay(for: cal.date(byAdding: .day, value: i - days + 1, to: now)!)
                let w = (cal.isDateInWeekend(d) ? 0.3 : 1) * (0.6 + 0.4 * sin(Double(i) * 0.7))
                buckets.append(InsightsBucket(at: iso.string(from: d), tokens: 7.7e7 * w, costUSD: 58 * w))
            }
        }
        let models = [ModelUsage(model: "claude-opus-5-5", tokens: 6.1e7 * scale, costUSD: 44 * scale),
                      ModelUsage(model: "gpt-6.1-terra", tokens: 1.2e7 * scale, costUSD: 9.6 * scale),
                      ModelUsage(model: "claude-haiku-5-5", tokens: 4e6 * scale, costUSD: 1.2 * scale)]
        return Insights(days: days, generatedAt: iso.string(from: now), totals: .init(tokens: 7.76e7 * scale, costUSD: total),
                        projects: projects, buckets: buckets, models: models)
    }

    /// 演示用的额度历史：从窗口开始到现在，用量按工作时间一段段往上涨，最后落在当前值
    static func quotaHistory(provider: String, window w: QuotaWindow, now: Date = Date()) -> QuotaHistory {
        let iso = ISO8601DateFormatter()
        let len = Double(w.windowMinutes ?? 300) * 60
        let reset = w.resetDate ?? now.addingTimeInterval(len / 2)
        let start = reset.addingTimeInterval(-len)
        var samples: [QuotaSample] = []
        let n = 40
        let elapsed = max(60, now.timeIntervalSince(start))
        for i in 0...n {
            let t = start.addingTimeInterval(elapsed * Double(i) / Double(n))
            let k = Double(i) / Double(n)
            let wobble = k + 0.08 * sin(k * 9)
            samples.append(QuotaSample(at: iso.string(from: t), usedPercent: max(0, min(w.usedPercent, w.usedPercent * wobble)), resetsAt: w.resetsAt))
        }
        return QuotaHistory(provider: provider, window: .init(id: w.id, label: w.label, windowMinutes: w.windowMinutes, resetsAt: w.resetsAt, usedPercent: w.usedPercent), samples: samples)
    }

    static func serviceStatus(now: Date = Date()) -> [ServiceStatus] {
        let at = ISO8601DateFormatter().string(from: now)
        func ok(_ id: String, _ name: String, _ comps: [String], _ url: String) -> ServiceStatus {
            ServiceStatus(id: id, name: name, level: "ok", summary: String(localized: "正常", bundle: AppLang.bundle), components: comps.map { ServiceComponent(name: $0, status: "operational") },
                          incidents: [], url: url, checkedAt: at, error: nil)
        }
        var codex = ok("codex", "Codex / OpenAI", ["Codex in ChatGPT Desktop", "Responses", "Login"], "https://status.openai.com")
        codex.level = "minor"
        codex.summary = String(localized: "部分功能变慢或报错：Responses变慢", bundle: AppLang.bundle)
        codex.components[1].status = "degraded_performance"
        codex.incidents = [StatusIncident(name: "Elevated errors on Codex cloud tasks", impact: "minor", status: "monitoring", updatedAt: at,
                                          update: "We have applied a mitigation and are monitoring the results.")]
        return [
            ok("claude", "Claude", ["claude.ai", "Claude API (api.anthropic.com)", "Claude Code"], "https://status.claude.com"),
            codex,
            ok("antigravity", "Gemini / Antigravity", [], "https://www.google.com/appsstatus/dashboard/"),
            ok("kimi", String(localized: "Kimi（月之暗面）", bundle: AppLang.bundle), ["Kimi"], "https://status.moonshot.cn"),
            ServiceStatus(id: "deepseek", name: "DeepSeek", level: "unknown", summary: String(localized: "查不到", bundle: AppLang.bundle), components: [], incidents: [],
                          url: "https://status.deepseek.com", checkedAt: at, error: String(localized: "连不上状态页（可能被网络拦了）", bundle: AppLang.bundle)),
        ]
    }
}
