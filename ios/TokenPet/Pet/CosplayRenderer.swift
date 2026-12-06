import SwiftUI

/// AI 变装的配件和神态，叠在任意双眼造型上。手机主屏、设置页、手表共用（手表在 project.yml 里单独列了这个文件）。
/// 装扮都是原创造型，只借各家的颜色和气质：不画 Logo、不画真人。规格见 docs/superpowers/specs/2026-12-03-ai-cosplay-design.md 第 4 节
enum CosplayRenderer {
    /// 神态：画之前改一下这一帧。只动变装的那一边，别的表情（开心、睡着等）照常
    static func adjust(_ f: PetFrame, pair: CosplayPair) -> PetFrame {
        guard !pair.isEmpty else { return f }
        var f = f
        let calm = [Mood.idle, .focused, .thinking, .bored, .smug].contains(f.mood)
        let tools = [pair.left, pair.right]

        // Claude：专注，略眯，像在读东西
        if tools.contains("claude") && calm { f.open *= 0.86 }
        // Antigravity：轻轻上浮，失重感
        if tools.contains("antigravity") { f.bob += 0.03 * sin(f.time * 1.6) }
        // Grok：一只眼半眯挑眉（坏笑），每 6 秒左右单眼眨一下
        if calm && f.wink == 0, let side = side(of: "grok", in: pair) {
            let cycle = f.time.truncatingRemainder(dividingBy: 6.3)
            let close = cycle < 0.35 ? sin(cycle / 0.35 * .pi) : 0
            f.wink = side * max(0.42, close)
        }
        // Cursor：眼珠跟着头顶的小箭头走
        if calm, tools.contains("cursor") { f.gaze.x = f.gaze.x * 0.4 + cursorX(f, pair: pair) * 0.6 }
        return f
    }

    /// 配件：g 已经平移到宠物中心；eyes 是这一帧两只眼睛的形状（左、右）
    static func drawProps(_ g: inout GraphicsContext, pair: CosplayPair, eyes: [Path], unit: CGFloat, f: PetFrame, theme: Theme, minimal: Bool) {
        guard !pair.isEmpty, eyes.count == 2 else { return }
        let rects = eyes.map(\.boundingRect)
        let tools = [pair.left, pair.right]

        // 浅色主题上亮色眼睛（比如 Grok 银白）看不清：描一圈主题文字色的细边
        if theme.isLight {
            for (i, tool) in tools.enumerated() where tool != nil {
                g.stroke(eyes[i], with: .color(theme.text.opacity(0.45)), lineWidth: unit * 0.014)
            }
        }

        for (i, tool) in tools.enumerated() {
            guard let tool, CosplayTool.hasProps(tool) else { continue }
            let color = CosplayTool.color(tool) ?? theme.eye
            let r = rects[i]
            let c = CGPoint(x: r.midX, y: r.midY)
            switch tool {
            case "claude":
                // 细框圆眼镜；两只眼都是 Claude 时中间连一根鼻梁，只有一只就是单片
                let push = pushUp(f.time) * unit * 0.04
                let rad = max(r.width, unit * 0.34) * 0.72
                let lens = CGRect(x: c.x - rad, y: c.y - rad - push, width: rad * 2, height: rad * 2)
                g.stroke(Path(ellipseIn: lens), with: .color(color.opacity(0.9)), lineWidth: unit * 0.026)
                if i == 0, pair.right == "claude" {
                    let other = rects[1]
                    let rad2 = max(other.width, unit * 0.34) * 0.72
                    var bridge = Path()
                    bridge.move(to: CGPoint(x: lens.maxX, y: c.y - push - rad * 0.2))
                    bridge.addQuadCurve(to: CGPoint(x: other.midX - rad2, y: other.midY - push - rad2 * 0.2),
                                        control: CGPoint(x: (lens.maxX + other.midX - rad2) / 2, y: c.y - push - rad * 0.45))
                    g.stroke(bridge, with: .color(color.opacity(0.9)), lineWidth: unit * 0.022)
                }
            case "codex":
                // 瞳孔位置一个一秒一闪的方块光标，下沿一条扫描线滑过
                guard f.open > 0.4 else { continue }
                var inner = g
                inner.clip(to: eyes[i])
                if f.time.truncatingRemainder(dividingBy: 1) < 0.55 {
                    let w = unit * 0.085, h = min(r.height * 0.42, unit * 0.16)
                    inner.fill(Path(CGRect(x: c.x - w / 2, y: c.y - h / 2, width: w, height: h)), with: .color(theme.plate.opacity(0.85)))
                }
                let y = r.minY + r.height * CGFloat((f.time * 0.7).truncatingRemainder(dividingBy: 1))
                inner.fill(Path(CGRect(x: r.minX, y: y, width: r.width, height: unit * 0.016)), with: .color(.white.opacity(0.4)))
            case "antigravity":
                // 两三颗小粒子绕着眼睛转（简洁模式不画粒子）
                guard !minimal else { continue }
                for k in 0..<3 {
                    let a = f.time * 1.4 + Double(k) * 2.1 + Double(i) * 0.8
                    let p = CGPoint(x: c.x + cos(a) * r.width * 0.85, y: c.y + sin(a) * r.height * 0.6)
                    let s = unit * (0.028 + 0.008 * Double(k))
                    g.fill(Path(ellipseIn: CGRect(x: p.x - s, y: p.y - s, width: s * 2, height: s * 2)), with: .color(color.opacity(0.85)))
                }
            case "cursor":
                // 头顶一个小箭头指针，两只眼都是 Cursor 时在两眼之间来回跳；只画一次
                guard i == tools.firstIndex(of: "cursor") else { continue }
                let both = pair.left == "cursor" && pair.right == "cursor"
                let x = both ? cursorX(f, pair: pair) * (rects[1].midX - rects[0].midX) / 2 + (rects[0].midX + rects[1].midX) / 2 : c.x
                let hop = abs(sin(f.time * .pi / 1.5)) * unit * 0.05
                let size = unit * 0.24
                let tip = CGPoint(x: x, y: min(rects[0].minY, rects[1].minY) - unit * 0.05 - size * 1.05 - hop) // 整个箭头在眼睛上方
                g.fill(arrow(tip: tip, size: size), with: .color(color))
                g.stroke(arrow(tip: tip, size: size), with: .color(theme.plate.opacity(0.6)), lineWidth: unit * 0.01)
            default:
                break // grok 没有配件，只靠神态
            }
        }
    }

    /// 这个工具在哪只眼：-1 左，1 右；两只都是取左
    private static func side(of tool: String, in pair: CosplayPair) -> Double? {
        if pair.left == tool { return -1 }
        if pair.right == tool { return 1 }
        return nil
    }

    /// 小箭头的横向位置 -1...1：两只眼都是 Cursor 时 3 秒一个来回，否则停在那只眼上
    private static func cursorX(_ f: PetFrame, pair: CosplayPair) -> Double {
        if pair.left == "cursor" && pair.right == "cursor" {
            let s = sin(f.time * 2 * .pi / 3)
            return s * min(1, abs(s) * 1.6) // 两头多停一下
        }
        return side(of: "cursor", in: pair) ?? 0
    }

    /// 偶尔推一下眼镜：每 7 秒一次，0.5 秒
    private static func pushUp(_ t: Double) -> Double {
        let c = t.truncatingRemainder(dividingBy: 7)
        return c < 0.5 ? sin(c / 0.5 * .pi) : 0
    }

    /// 普通的鼠标箭头形状（通用图形，不是哪家的商标），tip 是箭头尖
    private static func arrow(tip: CGPoint, size s: CGFloat) -> Path {
        var p = Path()
        p.move(to: tip)
        p.addLine(to: CGPoint(x: tip.x, y: tip.y + s))
        p.addLine(to: CGPoint(x: tip.x + s * 0.27, y: tip.y + s * 0.74))
        p.addLine(to: CGPoint(x: tip.x + s * 0.45, y: tip.y + s * 1.05))
        p.addLine(to: CGPoint(x: tip.x + s * 0.58, y: tip.y + s * 0.98))
        p.addLine(to: CGPoint(x: tip.x + s * 0.4, y: tip.y + s * 0.68))
        p.addLine(to: CGPoint(x: tip.x + s * 0.72, y: tip.y + s * 0.68))
        p.closeSubpath()
        return p
    }
}
