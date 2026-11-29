import SwiftUI

/// 成长解锁的饰品，画在宠物头顶 / 两侧，跟着宠物一起歪头、弹跳
enum Accessory: String, CaseIterable, Identifiable {
    case none, antenna, headphones, halo, crown
    var id: String { rawValue }
    var name: String {
        switch self {
        case .none: return String(localized: "不戴", bundle: AppLang.bundle)
        case .antenna: return String(localized: "天线", bundle: AppLang.bundle)
        case .headphones: return String(localized: "耳机", bundle: AppLang.bundle)
        case .halo: return String(localized: "光环", bundle: AppLang.bundle)
        case .crown: return String(localized: "皇冠", bundle: AppLang.bundle)
        }
    }
    var symbol: String {
        switch self {
        case .none: return "circle.slash"
        case .antenna: return "antenna.radiowaves.left.and.right"
        case .headphones: return "headphones"
        case .halo: return "circle.dashed"
        case .crown: return "crown"
        }
    }
}

extension PetRenderer {
    /// g 已经平移到宠物中心并带上歪头、形变；top 是头顶的 y，half 是半宽
    static func drawAccessory(_ g: inout GraphicsContext, _ a: Accessory, unit: CGFloat, style: PetStyle, f: PetFrame, theme: Theme) {
        guard a != .none else { return }
        let top: CGFloat = style == .core ? -unit * 0.86 : -unit * 0.72
        let half: CGFloat = style == .core ? unit * 0.86 : unit
        let gold = theme.gold
        switch a {
        case .none:
            break
        case .antenna:
            // 一根弯弯的天线，顶上的灯一闪一闪
            var stem = Path()
            let base = CGPoint(x: unit * 0.28, y: top)
            let sway = sin(f.time * 2.2) * unit * 0.04 + f.gaze.x * unit * 0.05
            let tip = CGPoint(x: base.x + unit * 0.1 + sway, y: top - unit * 0.34)
            stem.move(to: base)
            stem.addQuadCurve(to: tip, control: CGPoint(x: base.x - unit * 0.06, y: top - unit * 0.2))
            g.stroke(stem, with: .color(theme.dim.opacity(0.9)), style: StrokeStyle(lineWidth: unit * 0.025, lineCap: .round))
            let blink = 0.55 + 0.45 * (sin(f.time * 3.4) > 0.2 ? 1 : 0.3)
            let r = unit * 0.06
            let ball = Path(ellipseIn: CGRect(x: tip.x - r, y: tip.y - r, width: r * 2, height: r * 2))
            g.drawLayer { l in
                l.addFilter(.blur(radius: unit * 0.06))
                l.fill(ball, with: .color(theme.accent.opacity(blink)))
            }
            g.fill(ball, with: .color(theme.accent.opacity(0.4 + 0.6 * blink)))
        case .headphones:
            // 头梁 + 两边耳罩，耳罩上一圈小灯跟着"音乐"跳
            // 头梁压扁成椭圆弧，别顶到上面的 HUD 文字
            var arc = Path()
            arc.addArc(center: .zero, radius: half * 1.02, startAngle: .degrees(200), endAngle: .degrees(340), clockwise: false)
            let band = arc.applying(CGAffineTransform(scaleX: 1, y: 0.62).concatenating(CGAffineTransform(translationX: 0, y: top + unit * 0.42)))
            g.stroke(band, with: .color(theme.dim.opacity(0.85)), style: StrokeStyle(lineWidth: unit * 0.07, lineCap: .round))
            for side in [-1.0, 1.0] {
                let cup = CGRect(x: side * half * 1.02 - unit * 0.1, y: -unit * 0.26, width: unit * 0.2, height: unit * 0.5)
                g.fill(Path(roundedRect: cup, cornerRadius: unit * 0.08), with: .color(theme.plate))
                g.stroke(Path(roundedRect: cup, cornerRadius: unit * 0.08), with: .color(theme.eye.opacity(0.6)), lineWidth: unit * 0.02)
                let beat = 0.3 + 0.7 * abs(sin(f.time * 4 + side))
                let led = CGRect(x: cup.midX - unit * 0.025, y: cup.midY - unit * 0.12 * beat, width: unit * 0.05, height: unit * 0.24 * beat)
                g.fill(Path(roundedRect: led, cornerRadius: unit * 0.02), with: .color(theme.eye.opacity(0.9)))
            }
        case .halo:
            let bob = sin(f.time * 1.6) * unit * 0.025
            let rect = CGRect(x: -unit * 0.5, y: top - unit * 0.3 + bob, width: unit, height: unit * 0.2)
            let ring = Path(ellipseIn: rect)
            g.drawLayer { l in
                l.addFilter(.blur(radius: unit * 0.07))
                l.stroke(ring, with: .color(gold.opacity(0.9)), lineWidth: unit * 0.06)
            }
            g.stroke(ring, with: .color(gold), lineWidth: unit * 0.035)
        case .crown:
            let w = unit * 0.62, h = unit * 0.3
            let y0 = top + unit * 0.02
            var c = Path()
            c.move(to: CGPoint(x: -w / 2, y: y0))
            c.addLine(to: CGPoint(x: -w / 2, y: y0 - h * 0.75))
            c.addLine(to: CGPoint(x: -w / 4, y: y0 - h * 0.35))
            c.addLine(to: CGPoint(x: 0, y: y0 - h))
            c.addLine(to: CGPoint(x: w / 4, y: y0 - h * 0.35))
            c.addLine(to: CGPoint(x: w / 2, y: y0 - h * 0.75))
            c.addLine(to: CGPoint(x: w / 2, y: y0))
            c.closeSubpath()
            g.drawLayer { l in
                l.addFilter(.blur(radius: unit * 0.08))
                l.fill(c, with: .color(gold.opacity(0.6 + 0.2 * sin(f.time * 2))))
            }
            g.fill(c, with: .linearGradient(Gradient(colors: [gold, gold.opacity(0.7)]), startPoint: CGPoint(x: 0, y: y0 - h), endPoint: CGPoint(x: 0, y: y0)))
            let gem = unit * 0.05
            g.fill(Path(ellipseIn: CGRect(x: -gem, y: y0 - h * 0.42 - gem, width: gem * 2, height: gem * 2)), with: .color(theme.accent))
        }
    }
}
