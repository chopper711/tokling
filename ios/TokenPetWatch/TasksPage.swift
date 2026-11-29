import SwiftUI

/// 第二页：电脑上的 AI 任务。需要操作的排最前并高亮，点进去看当前动作和本轮 token
struct TasksPage: View {
    @ObservedObject var store: WatchStore
    let theme: Theme
    /// 启动参数 -taskDetail <会话 key> 直接打开详情（模拟器截图用）
    @State private var path: [String] = UserDefaults.standard.string(forKey: "taskDetail").map { [$0] } ?? []

    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationTitle("任务")
                .navigationDestination(for: String.self) { key in
                    if let s = store.sessions?.sessions.first(where: { $0.key == key }) {
                        TaskDetail(session: s, theme: theme)
                    } else {
                        Text("这个任务已经结束").foregroundStyle(.secondary)
                    }
                }
        }
    }

    @ViewBuilder
    private var content: some View {
        let list = WatchSessions.sorted(store.sessions)
        let sum = store.summary
        if store.sessions == nil {
            VStack(spacing: 6) {
                Image(systemName: "desktopcomputer").font(.title3).foregroundStyle(.secondary)
                Text("还没收到任务数据").font(.system(size: 14, weight: .semibold))
                Text(store.phonePaired == false ? "先在 iPhone 的 Tokling 里连接电脑"
                     : store.helperOld ? "电脑上的小助手要更新，看 iPhone 上的提示"
                     : "打开手机上的 Tokling，等它连上电脑").font(.system(size: 11)).foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            .padding(.horizontal, 6)
        } else {
            ScrollView {
                VStack(alignment: .leading, spacing: 6) {
                    header(sum)
                    if list.isEmpty {
                        Text("电脑上没有任务").font(.system(size: 12)).foregroundStyle(.secondary).padding(.top, 6)
                    }
                    ForEach(list) { s in
                        NavigationLink(value: s.key) { TaskRow(session: s, theme: theme) }
                            .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func header(_ m: WatchSessions.Summary) -> some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 8) {
                Label("\(m.running)", systemImage: "bolt.fill").foregroundStyle(theme.dataColor)
                if m.waiting > 0 { Label("\(m.waiting)", systemImage: "hand.raised.fill").foregroundStyle(theme.warn) }
                Spacer()
            }
            .font(.system(size: 12, weight: .bold, design: .rounded))
            Text("今天完成 \(m.turnsDone) 轮 · AI 干了 \(SessionText.duration(m.workSec))")
                .font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1).minimumScaleFactor(0.7)
        }
        .padding(.horizontal, 4)
    }
}

struct TaskRow: View {
    let session: AISession
    let theme: Theme

    private var urgent: Bool { session.state == "needsAction" || (session.state == "failed" && session.acked != true) }
    private var color: Color { urgent ? theme.warn : session.state == "idle" ? .secondary : WatchSessions.color(session.tool) }

    var body: some View {
        HStack(spacing: 6) {
            Circle().fill(WatchSessions.color(session.tool)).frame(width: 7, height: 7)
                .opacity(session.state == "idle" ? 0.4 : 1)
            VStack(alignment: .leading, spacing: 1) {
                Text(WatchSessions.title(session))
                    .font(.system(size: 14, weight: .bold, design: .rounded)).lineLimit(1)
                Text(SessionText.phase(session))
                    .font(.system(size: 11, weight: urgent ? .bold : .regular)).foregroundStyle(color).lineLimit(1)
            }
            Spacer(minLength: 2)
            timer.font(.system(size: 12, weight: .semibold, design: .rounded)).monospacedDigit().foregroundStyle(.secondary)
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 8)
        .background(
            RoundedRectangle(cornerRadius: 12)
                .fill(urgent ? theme.warn.opacity(0.22) : theme.card)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(urgent ? theme.warn : .clear, lineWidth: 1.5))
        )
    }

    @ViewBuilder
    private var timer: some View {
        if session.isActive, session.state != "failed", let since = WatchSessions.since(session) {
            Text(since, style: .timer).fixedSize()
        } else if let l = session.last {
            Text(SessionText.duration(l.durationSec)).lineLimit(1).fixedSize()
        }
    }
}

/// 会话详情：当前动作、本轮 token、计时
struct TaskDetail: View {
    let session: AISession
    let theme: Theme

    var body: some View {
        let s = session
        ScrollView {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 5) {
                    Circle().fill(WatchSessions.color(s.tool)).frame(width: 8, height: 8)
                    Text(s.toolName).font(.system(size: 12, weight: .semibold)).foregroundStyle(.secondary)
                    if let m = s.model { Text(m).font(.system(size: 10)).foregroundStyle(.secondary).lineLimit(1) }
                }
                Text(WatchSessions.title(s)).font(.system(size: 18, weight: .heavy, design: .rounded)).lineLimit(2)
                Text(SessionText.phase(s))
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(s.state == "needsAction" || s.state == "failed" ? theme.warn : WatchSessions.color(s.tool))
                if s.state == "needsAction" {
                    Text("回电脑上处理").font(.system(size: 11)).foregroundStyle(.secondary)
                }
                if let since = WatchSessions.since(s), s.isActive {
                    row("本轮", Text(since, style: .timer))
                }
                if s.state == "working" || s.state == "needsAction" {
                    row("当前", Text(s.action.map { SessionText.action($0) } ?? SessionText.phase(s)))
                }
                if let t = s.turn {
                    row("token", Text(Fmt.tokens(t.tokens)))
                    if t.toolCalls > 0 { row("工具调用", Text("\(t.toolCalls) 次")) }
                    if t.subagents > 0 { row("子任务", Text("\(t.subagents) 个")) }
                }
                if let l = s.last, !s.isActive {
                    row("上一轮", Text("\(l.outcome == "done" ? String(localized: "完成", bundle: AppLang.bundle) : l.outcome == "aborted" ? String(localized: "被中断", bundle: AppLang.bundle) : String(localized: "出错", bundle: AppLang.bundle)) · \(SessionText.duration(l.durationSec))"))
                    row("token", Text(Fmt.tokens(l.tokens)))
                }
                if s.isGuess {
                    Text("这是推测的状态，可能不准").font(.system(size: 10)).foregroundStyle(.secondary)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private func row(_ k: LocalizedStringKey, _ v: Text) -> some View {
        HStack {
            Text(k).foregroundStyle(.secondary)
            Spacer()
            v.monospacedDigit().fontWeight(.semibold)
        }
        .font(.system(size: 13, design: .rounded))
    }
}
