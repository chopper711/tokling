import ActivityKit
import SwiftUI
import WidgetKit

/// 灵动岛和锁屏实时卡片。有 AI 会话时以会话为主（项目、状态、计时），额度退到底部一行
struct PetLiveActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: PetActivityAttributes.self) { context in
            LockScreenCard(attributes: context.attributes, state: context.state, stale: context.isStale)
                .environment(\.locale, AppLang.locale) // 跟手机 App 里选的语言
                .activityBackgroundTint(Theme.byId(context.attributes.themeId).bgBottom.opacity(0.9))
                .activitySystemActionForegroundColor(Theme.byId(context.attributes.themeId).eye)
        } dynamicIsland: { context in
            let theme = Theme.byId(context.attributes.themeId)
            let s = context.state
            let stale = context.isStale
            let mood = stale ? MiniEyes.Mood.sleep : s.mood
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    MiniEyes(style: context.attributes.style, color: LiveStyle.eyeColor(s, theme), mood: mood, costume: s.costume)
                        .frame(width: 64, height: 34)
                        .padding(.leading, 6)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Group {
                        if s.hasSession {
                            SessionCounts(state: s, theme: theme, size: 13)
                        } else {
                            VStack(alignment: .trailing, spacing: 0) {
                                Text("\(DisplayPrefs.number(100 - s.remain))%")
                                    .font(.system(size: 26, weight: .heavy, design: .rounded))
                                    .foregroundStyle(LiveStyle.quotaColor(s, theme))
                                Text(DisplayPrefs.showUsed ? "已用" : "剩余").font(.system(size: 10)).foregroundStyle(theme.dim)
                            }
                        }
                    }
                    .padding(.trailing, 6)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    VStack(spacing: 3) {
                        if s.hasSession {
                            SessionLines(state: s, theme: theme, stale: stale, titleSize: 15)
                            QuotaLine(state: s, theme: theme)
                        } else {
                            HStack {
                                Text(s.label).font(.system(size: 13, weight: .semibold))
                                Spacer()
                                if stale {
                                    Text("打开 Tokling 继续盯着").foregroundStyle(theme.dim)
                                } else if let out = s.runOut {
                                    Text("约 \(Fmt.clock(out)) 用完").foregroundStyle(theme.warn)
                                } else if let r = s.resetsAt {
                                    Text("\(Text(r, style: .relative))后重置").foregroundStyle(theme.dim)
                                }
                            }
                            .font(.system(size: 12))
                            HStack {
                                Text("今天 \(Fmt.tokens(s.todayTokens)) token").foregroundStyle(theme.dim)
                                Spacer()
                                Text("省 \(Fmt.usd(s.savedUSD))").fontWeight(.heavy).foregroundStyle(theme.gold)
                            }
                            .font(.system(size: 12))
                        }
                    }
                    .padding(.horizontal, 10)
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
                }
            } compactLeading: {
                MiniEyes(style: context.attributes.style, color: LiveStyle.eyeColor(s, theme), mood: mood, costume: s.costume)
                    .frame(width: 26, height: 14)
            } compactTrailing: {
                CompactTrailing(state: s, theme: theme, stale: stale)
            } minimal: {
                MiniEyes(style: context.attributes.style, color: LiveStyle.minimalColor(s, theme), mood: mood, glow: false, costume: s.costume)
                    .frame(width: 18, height: 10)
            }
            .keylineTint(LiveStyle.eyeColor(s, theme))
        }
    }
}

enum LiveStyle {
    static func quotaColor(_ s: PetActivityAttributes.ContentState, _ theme: Theme) -> Color {
        s.remain <= 15 ? theme.warn : s.remain <= 40 ? theme.gold : theme.eye
    }

    /// 需要操作、出错时眼睛变警告色；AI 变装时用那家的颜色；其它时候用主题色
    static func eyeColor(_ s: PetActivityAttributes.ContentState, _ theme: Theme) -> Color {
        if ["needsAction", "failed"].contains(s.sessionState ?? "") { return theme.warn }
        return s.costume.flatMap(CosplayTool.color) ?? theme.eye
    }

    static func minimalColor(_ s: PetActivityAttributes.ContentState, _ theme: Theme) -> Color {
        s.hasSession ? eyeColor(s, theme) : quotaColor(s, theme)
    }

    /// 工具色：Claude 橙、Codex 青，跟手机上的卫星一致
    static func toolColor(_ tool: String?) -> Color {
        switch tool {
        case "claude": return Color(hex: 0xFF8A3D)
        case "codex": return Color(hex: 0x2EE6C9)
        default: return Color(hex: 0xB0B8C8)
        }
    }

    static func stateColor(_ s: PetActivityAttributes.ContentState, _ theme: Theme) -> Color {
        switch s.sessionState {
        case "needsAction", "failed": return theme.warn
        case "stalled": return theme.gold
        default: return theme.eye
        }
    }
}

/// 灵动岛收起时右边：进行中走计时，需要操作 / 出错显示 !，没会话显示剩余额度
struct CompactTrailing: View {
    let state: PetActivityAttributes.ContentState
    let theme: Theme
    let stale: Bool

    var body: some View {
        if ["needsAction", "failed"].contains(state.sessionState ?? "") {
            Text("!")
                .font(.system(size: 16, weight: .black, design: .rounded))
                .foregroundStyle(theme.warn)
                .frame(minWidth: 14)
        } else if state.timerRunning, let start = state.turnStart, !stale {
            Text(start, style: .timer)
                .font(.system(size: 13, weight: .bold, design: .rounded))
                .monospacedDigit()
                .multilineTextAlignment(.trailing)
                .foregroundStyle(state.sessionState == "stalled" ? theme.gold : theme.eye)
                .frame(maxWidth: 46)
        } else {
            Text("\(DisplayPrefs.number(100 - state.remain))%")
                .font(.system(size: 13, weight: .bold, design: .rounded))
                .foregroundStyle(LiveStyle.quotaColor(state, theme))
        }
    }
}

/// 项目名 + 状态 + 计时；第二行当前动作（过期了换成提示）
struct SessionLines: View {
    let state: PetActivityAttributes.ContentState
    let theme: Theme
    let stale: Bool
    var titleSize: CGFloat = 15

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Circle().fill(LiveStyle.toolColor(state.sessionTool)).frame(width: 7, height: 7)
                Text(state.sessionTitle)
                    .font(.system(size: titleSize, weight: .bold))
                    .foregroundStyle(theme.text)
                    .minimumScaleFactor(0.75)
                    .layoutPriority(2)
                Text(state.sessionStateName)
                    .font(.system(size: titleSize - 3, weight: .semibold))
                    .foregroundStyle(LiveStyle.stateColor(state, theme))
                    .fixedSize()
                    .layoutPriority(1)
                Spacer(minLength: 4)
                if let start = state.turnStart, !stale {
                    Text(start, style: .timer)
                        .font(.system(size: titleSize - 1, weight: .heavy, design: .rounded))
                        .monospacedDigit()
                        .multilineTextAlignment(.trailing)
                        .foregroundStyle(theme.text)
                        .frame(width: 50, alignment: .trailing)
                }
            }
            if stale {
                Text("打开 Tokling 继续盯着")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(theme.gold)
            } else if let t = state.sessionText {
                Text(t)
                    .font(.system(size: 12))
                    .foregroundStyle(theme.dim)
            }
        }
        .lineLimit(1)
    }
}

/// 右侧：正在跑 / 等你的数量
struct SessionCounts: View {
    let state: PetActivityAttributes.ContentState
    let theme: Theme
    var size: CGFloat = 13

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            HStack(spacing: 3) {
                Text("\(state.running ?? 0)").font(.system(size: size + 5, weight: .heavy, design: .rounded)).foregroundStyle(theme.eye)
                Text("在跑").font(.system(size: size - 3)).foregroundStyle(theme.dim)
            }
            HStack(spacing: 3) {
                Text("\(state.waiting ?? 0)").font(.system(size: size + 5, weight: .heavy, design: .rounded))
                    .foregroundStyle((state.waiting ?? 0) > 0 ? theme.warn : theme.dim)
                Text("等你").font(.system(size: size - 3)).foregroundStyle(theme.dim)
            }
        }
        .lineLimit(1)
    }
}

/// 底部一行：最紧张的额度
struct QuotaLine: View {
    let state: PetActivityAttributes.ContentState
    let theme: Theme

    var body: some View {
        HStack(spacing: 6) {
            Text(state.label).foregroundStyle(theme.dim)
            ProgressView(value: DisplayPrefs.showUsed ? 100 - state.remain : state.remain, total: 100)
                .tint(LiveStyle.quotaColor(state, theme))
                .frame(maxWidth: .infinity)
            Text(DisplayPrefs.showUsed ? "用 \(DisplayPrefs.number(100 - state.remain))%" : "剩 \(DisplayPrefs.number(100 - state.remain))%").fontWeight(.bold).foregroundStyle(LiveStyle.quotaColor(state, theme))
        }
        .font(.system(size: 11))
        .lineLimit(1)
    }
}

/// 锁屏上的那张卡；StandBy 里会被系统铺满全屏
struct LockScreenCard: View {
    let attributes: PetActivityAttributes
    let state: PetActivityAttributes.ContentState
    let stale: Bool

    var body: some View {
        let theme = Theme.byId(attributes.themeId)
        HStack(spacing: 14) {
            MiniEyes(style: attributes.style, color: LiveStyle.eyeColor(state, theme), mood: stale ? MiniEyes.Mood.sleep : state.mood, costume: stale ? nil : state.costume)
                .frame(width: 64, height: 34)
            if state.hasSession {
                VStack(alignment: .leading, spacing: 6) {
                    SessionLines(state: state, theme: theme, stale: stale, titleSize: 15)
                    QuotaLine(state: state, theme: theme)
                }
                SessionCounts(state: state, theme: theme, size: 13)
            } else {
                quotaOnly(theme)
            }
        }
        .padding(14)
    }

    private func quotaOnly(_ theme: Theme) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline) {
                Text(state.label).font(.system(size: 13, weight: .semibold)).foregroundStyle(theme.text)
                Spacer()
                Text("\(DisplayPrefs.number(100 - state.remain))\(DisplayPrefs.unit)")
                    .font(.system(size: 17, weight: .heavy, design: .rounded))
                    .foregroundStyle(LiveStyle.quotaColor(state, theme))
            }
            ProgressView(value: DisplayPrefs.showUsed ? 100 - state.remain : state.remain, total: 100)
                .tint(state.remain <= 15 ? theme.warn : theme.eye)
            HStack {
                if stale {
                    Text("打开 Tokling 继续盯着").foregroundStyle(theme.gold)
                } else if let out = state.runOut {
                    Text("照现在速度约 \(Fmt.clock(out)) 用完").foregroundStyle(theme.warn)
                } else if let r = state.resetsAt {
                    if DisplayPrefs.resetClock { Text("\(Fmt.clock(r)) 重置").foregroundStyle(theme.dim) }
                    else { Text("\(Text(r, style: .relative))后重置").foregroundStyle(theme.dim) }
                }
                Spacer()
                Text("省 \(Fmt.usd(state.savedUSD))").fontWeight(.heavy).foregroundStyle(theme.gold)
            }
            .font(.system(size: 11.5))
        }
    }
}

@main
struct TokenPetWidgetBundle: WidgetBundle {
    var body: some Widget {
        PetWidget()
        PetLiveActivityWidget()
    }
}
