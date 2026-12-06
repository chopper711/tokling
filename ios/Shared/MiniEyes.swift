import SwiftUI

/// 小组件、灵动岛、锁屏卡片用的静态小眼睛。只用基本图形，不用 Canvas（小组件里画不出来）
/// mood 取值见 MiniEyes.Mood：0 平常，1 开心（眯成弧），2 着急（往下压），
/// 3 专注（半眯、眼珠看右上），4 瞪眼（睁圆、瞳孔缩小），5 故障（一只眼错位闪红），6 闭眼（一条线）
struct MiniEyes: View {
    var style: String = "visor"
    var color: Color = .cyan
    var mood: Int = 0
    var glow = true
    /// AI 变装：画哪家的简化配件（Claude 眼镜、Codex 光标块、Cursor 小箭头、Antigravity 小粒子）。颜色由调用方传 color
    var costume: String? = nil

    enum Mood {
        static let normal = 0, happy = 1, worried = 2, focus = 3, stare = 4, glitch = 5, sleep = 6
    }

    var body: some View {
        GeometryReader { geo in
            let w = geo.size.width, h = geo.size.height
            ZStack {
                // 单眼核心已下线：旧数据里的 "core" 和其他不认识的值都按双眼画
                HStack(spacing: w * 0.18) {
                    eye(w: w * 0.3, h: h * 0.82, color: color)
                    if mood == Mood.glitch {
                        glitched(eye(w: w * 0.3, h: h * 0.82, color: color),
                                 ghost: eye(w: w * 0.3, h: h * 0.82, color: .red.opacity(0.7)),
                                 w: w * 0.3, h: h * 0.82)
                    } else {
                        eye(w: w * 0.3, h: h * 0.82, color: color)
                    }
                }
                if let costume, mood != Mood.sleep { props(costume, w: w, h: h) }
            }
            .frame(width: w, height: h)
            .shadow(color: glow ? color.opacity(mood == Mood.sleep ? 0.3 : 0.7) : .clear, radius: glow ? min(w, h) * 0.12 : 0)
        }
    }

    // MARK: AI 变装的简化配件（只用基本图形，小组件里画不了 Canvas，也不能动）

    @ViewBuilder
    private func props(_ tool: String, w: CGFloat, h: CGFloat) -> some View {
        let xs = [w * 0.26, w * 0.74] // 两只眼的中心（HStack 两只 0.3w 宽、间距 0.18w，居中）
        switch tool {
        case "claude":
            let d = min(w * 0.44, h * 1.02)
            ZStack {
                ForEach(0..<2, id: \.self) { i in
                    Circle().stroke(color, lineWidth: max(1, d * 0.07)).frame(width: d, height: d).position(x: xs[i], y: h / 2)
                }
                Capsule().fill(color).frame(width: xs[1] - xs[0] - d, height: max(1, d * 0.06)).position(x: w / 2, y: h / 2 - d * 0.18)
            }
        case "codex":
            ZStack {
                ForEach(0..<2, id: \.self) { i in
                    Rectangle().fill(.black.opacity(0.7)).frame(width: w * 0.07, height: h * 0.3).position(x: xs[i], y: h / 2)
                }
            }
        case "antigravity":
            ZStack {
                ForEach(0..<3, id: \.self) { k in
                    Circle().fill(color).frame(width: h * 0.1, height: h * 0.1)
                        .position(x: [w * 0.08, w * 0.5, w * 0.92][k], y: [h * 0.15, h * 0.05, h * 0.85][k])
                }
            }
        case "cursor":
            MiniArrow().fill(color).frame(width: h * 0.24, height: h * 0.32).position(x: w * 0.5, y: h * 0.16)
        default:
            EmptyView() // grok 和不认识的工具：只换颜色
        }
    }

    // MARK: 双眼（visor / ring / pixel）

    @ViewBuilder
    private func eye(w: CGFloat, h: CGFloat, color: Color) -> some View {
        let eh: CGFloat = switch mood {
        case Mood.happy: h * 0.3
        case Mood.worried: h * 0.55
        case Mood.focus: h * 0.6
        case Mood.sleep: h * 0.12
        default: h
        }
        // 闭眼、专注时贴着下沿，像眼皮压下来
        let drop: CGFloat = mood == Mood.sleep ? (h - eh) * 0.45 : mood == Mood.focus ? (h - eh) * 0.3 : 0
        Group {
            switch style {
            case "ring":
                ringEye(w: w, eh: eh, color: color)
            case "pixel":
                pixelEye(w: w, eh: eh, color: color)
            case "cat":
                catEye(w: w, eh: eh, color: color)
            case "crt":
                crtEye(w: w, eh: eh, color: color)
            case "mecha":
                mechaEye(w: w, eh: eh, color: color)
            default:
                visorEye(w: w, eh: eh, color: color)
            }
        }
        .offset(y: drop)
    }

    @ViewBuilder
    private func visorEye(w: CGFloat, eh: CGFloat, color: Color) -> some View {
        switch mood {
        case Mood.stare:
            // 睁圆：描边的大眼 + 一个缩小的实心瞳孔
            ZStack {
                RoundedRectangle(cornerRadius: w * 0.4, style: .continuous).stroke(color, lineWidth: w * 0.14)
                Circle().fill(color).frame(width: w * 0.36, height: w * 0.36)
            }
            .frame(width: w * 1.08, height: eh)
        case Mood.focus:
            ZStack(alignment: .topTrailing) {
                RoundedRectangle(cornerRadius: w * 0.32, style: .continuous).fill(color)
                Circle().fill(.black.opacity(0.75)).frame(width: w * 0.3, height: w * 0.3)
                    .offset(x: -w * 0.1, y: w * 0.08)
            }
            .frame(width: w, height: eh)
        default:
            ZStack(alignment: .topTrailing) {
                RoundedRectangle(cornerRadius: w * 0.32, style: .continuous).fill(color)
                    .frame(width: w, height: eh)
                if ![Mood.happy, Mood.sleep].contains(mood) {
                    Circle().fill(.white.opacity(0.85)).frame(width: w * 0.2, height: w * 0.2)
                        .offset(x: -w * 0.2, y: w * 0.16)
                }
            }
            .frame(width: w, height: eh)
        }
    }

    /// 猫眼：杏仁形 + 竖瞳。瞪眼时瞳孔缩成一条细缝
    @ViewBuilder
    private func catEye(w: CGFloat, eh: CGFloat, color: Color) -> some View {
        let closed = [Mood.happy, Mood.sleep].contains(mood)
        ZStack {
            if closed { Capsule().fill(color) } else { AlmondShape().fill(color) }
            Capsule().fill(.black.opacity(0.8))
                .frame(width: w * (mood == Mood.stare ? 0.07 : 0.16), height: eh * 0.62)
                .offset(x: mood == Mood.focus ? w * 0.16 : 0)
                .opacity(closed ? 0 : 1)
        }
        .frame(width: w * 1.25, height: closed ? eh : eh * 0.8)
    }

    /// 扫描线：方一点的眼睛，被横条切开
    @ViewBuilder
    private func crtEye(w: CGFloat, eh: CGFloat, color: Color) -> some View {
        let bars = max(1, Int((eh / (w * 0.26)).rounded()))
        VStack(spacing: eh / CGFloat(bars) * 0.34) {
            ForEach(0..<bars, id: \.self) { i in
                Rectangle().fill(color)
                    .opacity(mood == Mood.focus && i == 0 ? 0.35 : 1)
            }
        }
        .frame(width: mood == Mood.stare ? w * 1.1 : w, height: eh)
        .clipShape(RoundedRectangle(cornerRadius: w * 0.16, style: .continuous))
    }

    /// 机甲：切角的多边形眼
    @ViewBuilder
    private func mechaEye(w: CGFloat, eh: CGFloat, color: Color) -> some View {
        ZStack {
            ChamferShape().fill(color)
            Rectangle().fill(.black.opacity(0.8)).frame(width: w * 0.1)
                .offset(x: mood == Mood.focus ? w * 0.3 : w * 0.18)
                .opacity([Mood.happy, Mood.sleep].contains(mood) ? 0 : 1)
        }
        .frame(width: w * 1.2, height: mood == Mood.stare ? eh * 0.9 : eh * 0.72)
    }

    @ViewBuilder
    private func ringEye(w: CGFloat, eh: CGFloat, color: Color) -> some View {
        let lw = w * (mood == Mood.stare ? 0.2 : 0.16)
        let dot = mood == Mood.stare ? w * 0.14 : w * 0.28
        ZStack {
            if mood == Mood.sleep {
                Capsule().fill(color)
            } else {
                RoundedRectangle(cornerRadius: w * 0.3).stroke(color, lineWidth: lw)
                Circle().fill(color).frame(width: dot)
                    .offset(x: mood == Mood.focus ? w * 0.18 : 0, y: mood == Mood.focus ? -eh * 0.1 : 0)
            }
        }
        .frame(width: w, height: eh)
    }

    @ViewBuilder
    private func pixelEye(w: CGFloat, eh: CGFloat, color: Color) -> some View {
        // 4 列的小点阵，每档用不同的行数和空格
        let cols = 4
        let rows: Int = switch mood {
        case Mood.happy: 2
        case Mood.worried: 3
        case Mood.focus: 3
        case Mood.sleep: 1
        default: 5
        }
        let cell = min(w / CGFloat(cols), eh / CGFloat(rows))
        VStack(spacing: cell * 0.18) {
            ForEach(0..<rows, id: \.self) { r in
                HStack(spacing: cell * 0.18) {
                    ForEach(0..<cols, id: \.self) { c in
                        RoundedRectangle(cornerRadius: cell * 0.15).fill(color)
                            .frame(width: cell * 0.82, height: cell * 0.82)
                            .opacity(pixelOn(r: r, c: c) ? 1 : 0.12)
                    }
                }
            }
        }
    }

    private func pixelOn(r: Int, c: Int) -> Bool {
        switch mood {
        case Mood.focus: return !(r == 0 && c == 2) // 右上缺一格，像眼珠看过去
        case Mood.stare: return !((1...3).contains(r) && (1...2).contains(c)) || (r == 2 && c == 1) // 空心大眼 + 一点瞳孔
        default: return true
        }
    }

    /// 故障：横切三段错开，后面垫一层偏红的残影
    @ViewBuilder
    private func glitched<V: View, G: View>(_ v: V, ghost: G, w: CGFloat, h: CGFloat) -> some View {
        ZStack {
            ghost.offset(x: w * 0.12, y: -h * 0.04)
            v.mask(band(0, h: h)).offset(x: -w * 0.14)
            v.mask(band(1, h: h)).offset(x: w * 0.08)
            v.mask(band(2, h: h)).offset(x: -w * 0.04)
        }
        .frame(width: w, height: h)
    }

    private func band(_ i: Int, h: CGFloat) -> some View {
        VStack(spacing: 0) {
            ForEach(0..<3, id: \.self) { j in
                Rectangle().fill(j == i ? Color.black : Color.clear).frame(height: h / 3)
            }
        }
    }
}

extension MiniEyes {
    /// 按额度紧张程度挑表情
    static func mood(worstUsed: Double) -> Int { worstUsed >= 85 ? Mood.worried : Mood.normal }

    /// 按 AI 会话状态挑表情（working / needsAction / failed / stalled / idle）
    static func mood(sessionState: String?) -> Int? {
        switch sessionState {
        case "working": return Mood.focus
        case "needsAction": return Mood.stare
        case "failed": return Mood.glitch
        case "stalled": return Mood.worried
        default: return nil
        }
    }
}

/// 杏仁形（猫眼）
private struct AlmondShape: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.midY))
        p.addQuadCurve(to: CGPoint(x: r.maxX, y: r.midY), control: CGPoint(x: r.midX, y: r.minY - r.height / 2))
        p.addQuadCurve(to: CGPoint(x: r.minX, y: r.midY), control: CGPoint(x: r.midX, y: r.maxY + r.height / 2))
        p.closeSubpath()
        return p
    }
}

/// 右上、左下切角的多边形（机甲眼）
private struct ChamferShape: Shape {
    func path(in r: CGRect) -> Path {
        let k = min(r.width, r.height) * 0.36
        var p = Path()
        p.move(to: CGPoint(x: r.minX, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX - k, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX, y: r.minY + k))
        p.addLine(to: CGPoint(x: r.maxX, y: r.maxY))
        p.addLine(to: CGPoint(x: r.minX + k, y: r.maxY))
        p.addLine(to: CGPoint(x: r.minX, y: r.maxY - k))
        p.closeSubpath()
        return p
    }
}

/// 普通的鼠标箭头（通用图形），尖朝左上
private struct MiniArrow: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        let pts: [(CGFloat, CGFloat)] = [(0, 0), (0, 1), (0.37, 0.7), (0.62, 1), (0.8, 0.93), (0.55, 0.65), (1, 0.65)]
        for (i, q) in pts.enumerated() {
            let pt = CGPoint(x: r.minX + q.0 * r.width, y: r.minY + q.1 * r.height)
            if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
        }
        p.closeSubpath()
        return p
    }
}
