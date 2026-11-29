import SwiftUI

/// 宠物周围的科技感装饰：四角取景框、状态文字、示波器波形、整屏扫描线。只画，不接收触摸
struct PetHUD: View {
    let brain: PetBrain
    let theme: Theme
    let snapshot: Snapshot
    let linkText: String
    let online: Bool
    var level = 1
    var showToday = true // 有会话状态条时，底部那行今日 token 让给状态条
    /// 被弹窗盖住时停下，不再重画
    var paused = false

    var body: some View {
        // 取景框呼吸、示波器波形都是慢动作，15 帧足够；每帧要排文字、做模糊，帧数越低越省电
        TimelineView(FrameSchedule(fps: 15, paused: paused)) { tl in
            let t = tl.date.timeIntervalSinceReferenceDate
            Canvas { ctx, size in
                draw(&ctx, size: size, t: t)
            }
        }
        .allowsHitTesting(false)
    }

    private func mono(_ s: String, _ size: CGFloat, _ c: Color) -> Text {
        Text(s).font(.system(size: size, weight: .medium, design: .monospaced)).foregroundColor(c)
    }

    private func draw(_ ctx: inout GraphicsContext, size: CGSize, t: Double) {
        let c = theme.eye
        let inset: CGFloat = 14
        let r = CGRect(origin: .zero, size: size).insetBy(dx: inset, dy: inset)

        // 四角取景框，长度随呼吸变化
        let L = 18 + 4 * sin(t * 1.3)
        var br = Path()
        for (p, dx, dy) in [(CGPoint(x: r.minX, y: r.minY), 1.0, 1.0), (CGPoint(x: r.maxX, y: r.minY), -1.0, 1.0),
                            (CGPoint(x: r.minX, y: r.maxY), 1.0, -1.0), (CGPoint(x: r.maxX, y: r.maxY), -1.0, -1.0)] {
            br.move(to: CGPoint(x: p.x + dx * L, y: p.y))
            br.addLine(to: p)
            br.addLine(to: CGPoint(x: p.x, y: p.y + dy * L))
        }
        ctx.stroke(br, with: .color(c.opacity(0.4)), style: StrokeStyle(lineWidth: 1.5, lineCap: .round))

        // 左上：系统名 + 闪烁光标
        let cursor = Int(t * 2) % 2 == 0 ? "▍" : " "
        ctx.draw(mono("TOKLING·OS v0.3  LV.\(level)" + cursor, 9.5, c.opacity(0.5)), at: CGPoint(x: r.minX + 8, y: r.minY + 10), anchor: .leading)
        ctx.draw(mono((online ? "● LINK " : "○ ") + linkText, 8.5, (online ? Color(hex: 0x3DFF8A) : theme.dim).opacity(0.6)),
                 at: CGPoint(x: r.minX + 8, y: r.minY + 24), anchor: .leading)

        // 右上：情绪
        ctx.draw(mono("MOOD:" + brain.mood.rawValue.uppercased(), 8.5, c.opacity(0.45)), at: CGPoint(x: r.maxX - 8, y: r.minY + 10), anchor: .trailing)
        // 右上第二行：当前卡片的额度（现场页是最紧张的那个）
        let worst = brain.moodLoad(snapshot)
        ctx.draw(mono(String(format: "LOAD %3.0f%%", worst), 8.5, (worst >= 85 ? theme.warn.opacity(0.8) : c.opacity(0.45))),
                 at: CGPoint(x: r.maxX - 8, y: r.minY + 24), anchor: .trailing)

        // 底部：示波器波形，活跃度越高起伏越大
        let activity = min(1, log10(max(10, snapshot.totals.todayTokens)) / 9)
        let baseY = r.maxY - 26
        let w = r.width - 16
        var wave = Path()
        let n = 90
        for i in 0...n {
            let x = r.minX + 8 + w * CGFloat(i) / CGFloat(n)
            let k = Double(i) / Double(n)
            let env = sin(k * .pi) // 两端收住
            let y = baseY - env * (3 + 9 * activity) * (sin(k * 22 - t * 5) * 0.6 + sin(k * 51 + t * 3.1) * 0.3 + sin(k * 7 - t * 1.7) * 0.4)
            if i == 0 { wave.move(to: CGPoint(x: x, y: y)) } else { wave.addLine(to: CGPoint(x: x, y: y)) }
        }
        ctx.drawLayer { l in
            l.addFilter(.blur(radius: 3))
            l.stroke(wave, with: .color(c.opacity(0.35)), lineWidth: 2)
        }
        ctx.stroke(wave, with: .color(c.opacity(0.6)), lineWidth: 1)

        // 波形下：今日 token 计数
        guard showToday else { return }
        ctx.draw(mono("TODAY " + Fmt.tokens(snapshot.totals.todayTokens) + " TOKENS", 8.5, theme.dim),
                 at: CGPoint(x: r.minX + 8, y: r.maxY - 8), anchor: .leading)
        ctx.draw(mono(String(format: "≈ $%.2f", snapshot.totals.todayCostUSD), 8.5, theme.dim),
                 at: CGPoint(x: r.maxX - 8, y: r.maxY - 8), anchor: .trailing)
    }
}

/// 整屏扫描线：每隔一阵从左扫到右，像屏幕在自检
struct ScanSweep: View {
    let theme: Theme
    var period = 24.0

    var paused = false
    private let dur = 2.2

    var body: some View {
        // 只在扫的那 2.2 秒里按 30 帧刷新，其余 20 多秒一帧都不画（以前全程 30 帧整屏重绘，白白耗电）
        TimelineView(SweepSchedule(period: period, active: dur, fps: 30, paused: paused)) { tl in
            let t = tl.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: period)
            Canvas { ctx, size in
                guard t < dur else { return }
                let k = t / dur
                let x = size.width * (k * 1.2 - 0.1)
                let band = CGRect(x: x - 40, y: 0, width: 80, height: size.height)
                ctx.fill(Path(band), with: .linearGradient(Gradient(colors: [.clear, theme.eye.opacity(0.07), .clear]),
                                                         startPoint: CGPoint(x: band.minX, y: 0), endPoint: CGPoint(x: band.maxX, y: 0)))
                ctx.fill(Path(CGRect(x: x, y: 0, width: 1, height: size.height)), with: .color(theme.eye.opacity(0.25)))
            }
        }
        .allowsHitTesting(false)
    }
}

/// 周期动画的刷新时刻：每个周期开头的 active 秒里按 fps 出帧，结尾多给一帧把画面清掉，然后一直等到下个周期
struct SweepSchedule: TimelineSchedule {
    let period: Double
    let active: Double
    let fps: Double
    var paused = false

    func entries(from startDate: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
        if paused {
            var once = false
            return AnyIterator { defer { once = true }; return once ? nil : startDate }
        }
        let step = 1 / fps
        let start = startDate.timeIntervalSinceReferenceDate
        var cycle = (start / period).rounded(.down) * period
        var k = max(0, ((start - cycle) / step).rounded(.down))
        return AnyIterator {
            if k * step > active + step { // 这个周期扫完了，跳到下个周期开头
                cycle += period
                k = 0
            }
            let d = Date(timeIntervalSinceReferenceDate: cycle + k * step)
            k += 1
            return d
        }
    }
}

/// 按固定帧数出帧的时间表。不用 `.animation`：那个会让 SwiftUI 跟着屏幕刷新率（60/120Hz）每帧都过一遍视图图，
/// minimumInterval 只是跳过重画，CPU 照样在转。这里用定时器，只在要出帧的时刻唤醒
struct FrameSchedule: TimelineSchedule {
    let fps: Double
    var paused = false

    func entries(from startDate: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
        if paused {
            var once = false
            return AnyIterator { defer { once = true }; return once ? nil : startDate }
        }
        let step = 1 / fps
        var next = startDate
        return AnyIterator {
            defer { next = next.addingTimeInterval(step) }
            return next
        }
    }
}
