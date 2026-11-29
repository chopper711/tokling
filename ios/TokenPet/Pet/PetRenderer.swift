import SwiftUI

/// 眼睛的底形。表情的眼皮、泪滴都在这个底形上切
enum EyeForm { case capsule, almond, block, hex }

extension PetStyle {
    var form: EyeForm {
        switch self {
        case .cat: return .almond
        case .crt: return .block
        case .mecha: return .hex
        default: return .capsule
        }
    }
}

/// 把 PetFrame 画出来。各种造型共用一套"眼睛形状"，只是底形和上色方式不同
enum PetRenderer {
    /// 宠物半宽：留出上方给金币、爱心飞
    static func petUnit(_ size: CGSize, minimal: Bool = false) -> CGFloat {
        minimal ? min(size.width * 0.5, size.height * 0.95) : min(size.width * 0.36, size.height * 0.34)
    }

    /// pure：纯净版，只画两只眼睛本身——不画点阵底板、粒子、掉线噪点
    static func draw(_ ctx: inout GraphicsContext, size: CGSize, f: PetFrame, theme: Theme, style: PetStyle, minimal: Bool = false, accessory: Accessory = .none, pure: Bool = false) {
        let unit = petUnit(size, minimal: minimal) // 宠物半宽
        // 表情过渡：旧表情先合上，再睁成新表情，中间不硬切
        var f = f
        if f.blend < 1, let pm = f.prevMood {
            let k = f.blend
            let s = k < 0.5 ? 1 - k * 2 : k * 2 - 1
            let e = s * s * (3 - 2 * s)
            if k < 0.5 { f.mood = pm }
            f.squeeze = max(0.05, e)
            f.open = min(f.open, max(0.06, e * 1.5))
        }
        let center = CGPoint(x: size.width / 2, y: size.height / 2 + f.bob * unit * (minimal ? 0.4 : 1))
        // 整块画布在宠物坐标系里的范围（简洁模式下像素点阵铺满全屏用）
        let canvasRect = CGRect(x: -center.x, y: -center.y, width: size.width, height: size.height)

        // 地面光晕
        let shadowW = unit * 1.5 * (1 - f.bob * 2)
        if !minimal { ctx.fill(Path(ellipseIn: CGRect(x: size.width / 2 - shadowW / 2, y: size.height / 2 + unit * 0.98, width: shadowW, height: unit * 0.16)),
                 with: .radialGradient(Gradient(colors: [theme.eye.opacity(theme.isLight ? 0.18 : 0.22), .clear]),
                                       center: CGPoint(x: size.width / 2, y: size.height / 2 + unit * 1.06), startRadius: 0, endRadius: shadowW / 2)) }

        var g = ctx
        g.translateBy(x: center.x, y: center.y)
        g.rotate(by: .radians(f.tiltAngle))
        g.scaleBy(x: f.squash.width, y: f.squash.height)

        // 纯净版没有边框，要你处理时让眼睛自己在主色和警示色之间呼吸
        let th = pure && f.alert > 0 ? theme.withEye(f.alert > 0.5 ? theme.warn : theme.eye) : theme
        switch style {
        case .visor, .pixel, .cat, .crt, .mecha: drawVisor(&g, unit: unit, f: f, theme: th, style: style, minimal: minimal, area: canvasRect, pure: pure)
        case .ring: drawRing(&g, unit: unit, f: f, theme: th, minimal: minimal, pure: pure)
        case .core: drawCore(&g, unit: unit, f: f, theme: th, pure: pure)
        }
        // 简洁模式只剩眼睛，不戴饰品
        if !minimal { drawAccessory(&g, accessory, unit: unit, style: style, f: f, theme: theme) }

        // 故障闪烁：红青两色错位重影
        if f.glitch > 0 && style != .core && !pure {
            let eyes = eyePaths(unit: unit, f: f, form: style.form)
            for (dx, c) in [(unit * 0.05 * f.glitch, Color(hex: 0xFF2D55)), (-unit * 0.05 * f.glitch, Color(hex: 0x00E5FF))] {
                var gg = g
                gg.blendMode = .screen
                gg.translateBy(x: dx, y: (Double(Int(f.time * 97) % 7) - 3) * unit * 0.004)
                for e in eyes { gg.fill(e, with: .color(c.opacity(0.55 * f.glitch))) }
            }
        }
        // 掉线：雪花噪点横线
        if f.offline && !pure {
            let r = minimal ? canvasRect : plateRect(unit)
            var lines = Path()
            var seed = Int(f.time * 20)
            for _ in 0..<6 {
                seed = (seed &* 1103515245 &+ 12345) & 0x7fffffff
                let y = r.minY + CGFloat(seed % 1000) / 1000 * r.height
                lines.addRect(CGRect(x: r.minX + unit * 0.1, y: y, width: r.width - unit * 0.2, height: unit * 0.008))
            }
            g.fill(lines, with: .color(theme.eye.opacity(0.18)))
        }

        if !pure { drawParticles(&ctx, center: center, unit: unit, f: f, theme: theme) }

        // 需要操作：边框跟着呼吸闪（纯净版也要，状态一定展示）
        if f.alert > 0 && !pure {
            let r = minimal ? canvasRect.insetBy(dx: unit * 0.04, dy: unit * 0.04) : plateRect(unit).insetBy(dx: -unit * 0.05, dy: -unit * 0.05)
            let border = Path(roundedRect: r, cornerRadius: minimal ? unit * 0.12 : unit * 0.5, style: .continuous)
            var gg = ctx
            gg.translateBy(x: center.x, y: center.y)
            gg.drawLayer { l in
                l.addFilter(.blur(radius: unit * 0.06))
                l.stroke(border, with: .color(theme.warn.opacity(0.55 * f.alert)), lineWidth: unit * 0.05)
            }
            gg.stroke(border, with: .color(theme.warn.opacity(0.8 * f.alert)), lineWidth: unit * 0.012)
        }
        if !pure && !f.satellites.isEmpty { drawSatellites(&ctx, center: center, unit: unit, f: f, theme: theme, minimal: minimal) }
    }

    /// 卫星：每个活跃会话一颗。颜色 = 工具，动作 = 状态。简洁模式缩成眼睛下方一排小点
    private static func drawSatellites(_ ctx: inout GraphicsContext, center: CGPoint, unit: CGFloat, f: PetFrame, theme: Theme, minimal: Bool) {
        let n = f.satellites.count
        for (i, s) in f.satellites.enumerated() {
            let pos: CGPoint
            if minimal {
                let gap = unit * 0.09
                pos = CGPoint(x: center.x + (CGFloat(i) - CGFloat(n - 1) / 2) * gap, y: center.y + unit * 0.62)
            } else {
                let speed = s.mode == .working ? 0.55 : 0
                let a = f.time * speed + Double(i) / Double(n) * 2 * .pi - .pi / 2
                pos = CGPoint(x: center.x + cos(a) * unit * 1.22, y: center.y + sin(a) * unit * 0.92)
            }
            var color = Color(hex: s.color)
            var r = unit * (minimal ? 0.022 : 0.035)
            var alpha = 1.0
            switch s.mode {
            case .working: alpha = 0.75 + 0.25 * sin(f.time * 3 + Double(i))
            case .needs: alpha = 0.35 + 0.65 * (sin(f.time * 12) > 0 ? 1 : 0); r *= 1.3
            case .failed: color = theme.warn
            case .stalled: alpha = 0.4
            }
            let dot = Path(ellipseIn: CGRect(x: pos.x - r, y: pos.y - r, width: r * 2, height: r * 2))
            var g = ctx
            g.opacity = alpha
            g.drawLayer { l in
                l.addFilter(.blur(radius: r * 1.2))
                l.fill(dot, with: .color(color.opacity(0.8)))
            }
            g.fill(dot, with: .color(color))
            if s.count > 1 {
                g.draw(Text("\(s.count)").font(.system(size: r * 1.6, weight: .heavy, design: .rounded)).foregroundColor(theme.plate),
                       at: pos)
            }
        }
    }

    // MARK: - 面罩 / 像素

    private static func plateRect(_ unit: CGFloat) -> CGRect {
        CGRect(x: -unit, y: -unit * 0.72, width: unit * 2, height: unit * 1.44)
    }

    /// 面板外形：机甲是切角的，扫描线更方，其余是大圆角
    private static func platePath(_ unit: CGFloat, style: PetStyle) -> Path {
        let r = plateRect(unit)
        switch style {
        case .mecha:
            let k = r.height * 0.24, j = r.height * 0.08
            var p = Path()
            p.move(to: CGPoint(x: r.minX + k, y: r.minY))
            p.addLine(to: CGPoint(x: r.maxX - j, y: r.minY))
            p.addLine(to: CGPoint(x: r.maxX, y: r.minY + j))
            p.addLine(to: CGPoint(x: r.maxX, y: r.maxY - k))
            p.addLine(to: CGPoint(x: r.maxX - k, y: r.maxY))
            p.addLine(to: CGPoint(x: r.minX + j, y: r.maxY))
            p.addLine(to: CGPoint(x: r.minX, y: r.maxY - j))
            p.addLine(to: CGPoint(x: r.minX, y: r.minY + k))
            p.closeSubpath()
            return p
        case .crt: return Path(roundedRect: r, cornerRadius: unit * 0.2, style: .continuous)
        default: return Path(roundedRect: r, cornerRadius: unit * 0.46, style: .continuous)
        }
    }

    private static func drawPlate(_ g: inout GraphicsContext, unit: CGFloat, f: PetFrame, theme: Theme, style: PetStyle = .visor) -> Path {
        let r = plateRect(unit)
        let plate = platePath(unit, style: style)
        if style == .cat { // 猫耳：垫在面板后面
            for s: CGFloat in [-1, 1] {
                var ear = Path()
                ear.move(to: CGPoint(x: s * unit * 0.84, y: -unit * 0.40))
                ear.addLine(to: CGPoint(x: s * unit * 0.72, y: -unit * 1.0))
                ear.addLine(to: CGPoint(x: s * unit * 0.28, y: -unit * 0.66))
                ear.closeSubpath()
                g.fill(ear, with: .color(theme.plate.opacity(0.96)))
                g.stroke(ear, with: .color(theme.eye.opacity(0.55)), style: StrokeStyle(lineWidth: unit * 0.018, lineJoin: .round))
            }
        }
        // 外发光
        g.drawLayer { l in
            l.addFilter(.blur(radius: unit * 0.12))
            l.stroke(plate, with: .color(theme.eye.opacity(0.35 * f.glow)), lineWidth: unit * 0.05)
        }
        g.fill(plate, with: .linearGradient(Gradient(colors: [theme.plate.opacity(0.98), theme.plate.opacity(0.9)]),
                                             startPoint: CGPoint(x: 0, y: r.minY), endPoint: CGPoint(x: 0, y: r.maxY)))
        // 玻璃高光
        let hi = Path(roundedRect: r.insetBy(dx: unit * 0.08, dy: unit * 0.06).offsetBy(dx: 0, dy: -unit * 0.03), cornerRadius: unit * (style == .crt ? 0.16 : 0.4), style: .continuous)
        if style != .mecha { g.stroke(hi, with: .linearGradient(Gradient(colors: [Color.white.opacity(0.14), .clear]),
                                          startPoint: CGPoint(x: 0, y: r.minY), endPoint: CGPoint(x: 0, y: r.midY)), lineWidth: unit * 0.015) }
        g.stroke(plate, with: .color(theme.eye.opacity(0.55)), style: StrokeStyle(lineWidth: unit * 0.018, lineJoin: .round))
        return plate
    }

    private static func fillEye(_ g: GraphicsContext, _ path: Path, unit: CGFloat, f: PetFrame, theme: Theme,
                                opacity: Double = 1, fallback: GraphicsContext.Shading) {
        guard let second = theme.eye2 else { g.fill(path, with: fallback); return }
        var ink = g
        ink.opacity *= opacity
        let reduced = g.environment.accessibilityReduceMotion
        if theme.effect == .holo {
            let m = 0.5 + 0.28 * sin(reduced ? 0 : f.time * 1.3)
            let gradient = Gradient(stops: [
                .init(color: theme.eye, location: 0), .init(color: second, location: max(0.05, m - 0.22)),
                .init(color: Color(hex: 0xFF7AD9), location: m), .init(color: second, location: min(0.95, m + 0.22)),
                .init(color: theme.eye, location: 1)])
            ink.fill(path, with: .linearGradient(gradient, startPoint: CGPoint(x: -unit * 0.8, y: -unit * 0.4),
                                                 endPoint: CGPoint(x: unit * 0.8, y: unit * 0.4)))
        } else {
            ink.fill(path, with: .linearGradient(Gradient(colors: [theme.eye, second]),
                      startPoint: CGPoint(x: 0, y: -unit * 0.32), endPoint: CGPoint(x: 0, y: unit * 0.32)))
            if theme.effect == .shine && !reduced {
                let x = ((f.time * 0.45).truncatingRemainder(dividingBy: 1) * 2.6 - 1.4) * unit
                ink.fill(path, with: .linearGradient(Gradient(colors: [.clear, .white.opacity(0.9), .clear]),
                          startPoint: CGPoint(x: x, y: 0), endPoint: CGPoint(x: x + unit * 0.28, y: unit * 0.16)))
            }
        }
    }

    private static let rainGlyphs = Array("01ｱｲｳｴｵｶｷｸ<>/{}")

    private static func drawAtmosphere(_ g: GraphicsContext, mask: @autoclosure () -> Path, unit: CGFloat, f: PetFrame, theme: Theme) {
        #if !os(watchOS)
        guard theme.effect == .rain || theme.effect == .ember, !g.environment.accessibilityReduceMotion else { return }
        var ink = g
        ink.clip(to: mask())
        if theme.effect == .rain {
            let fontSize = unit * 0.083
            for i in 0..<15 {
                let speed = 0.25 + Double(i * 37 % 10) / 22
                let head = (f.time * speed + (Double(i) * 0.37).truncatingRemainder(dividingBy: 1)).truncatingRemainder(dividingBy: 1.5)
                let x = unit * ((Double(i) + 0.5) * 2 / 15 - 1)
                for j in 0..<7 {
                    let y = unit * (head * 1.44 - 0.72) - Double(j) * fontSize * 1.15
                    guard abs(y) <= unit * 0.75 else { continue }
                    let glyph = rainGlyphs[(i * 8 + j * 3 + Int(f.time * 6)) % rainGlyphs.count]
                    ink.opacity = (j == 0 ? 0.75 : 0.32) * (1 - Double(j) / 7)
                    ink.draw(Text(verbatim: String(glyph)).font(.system(size: fontSize, design: .monospaced)).foregroundColor(theme.eye), at: CGPoint(x: x, y: y))
                }
            }
        } else if let second = theme.eye2 {
            for i in 0..<10 {
                let phase = (f.time * (0.33 + Double(i % 3) * 0.07) + Double(i) * 0.37).truncatingRemainder(dividingBy: 1)
                let x = unit * (Double(i * 7 % 10) * 0.17 - 0.76 + 0.08 * sin(phase * 5 + Double(i)))
                let y = unit * (0.65 - phase * 1.25)
                let side = unit * (0.014 + Double(i % 3) * 0.006)
                let box = CGRect(x: x, y: y, width: side, height: side)
                ink.opacity = sin(phase * .pi)
                ink.fill(Path(ellipseIn: box.insetBy(dx: -side, dy: -side)), with: .radialGradient(Gradient(colors: [second.opacity(0.75), .clear]), center: CGPoint(x: box.midX, y: box.midY), startRadius: 0, endRadius: side * 1.5))
                ink.fill(Path(box), with: .color(second))
            }
        }
        #endif
    }

    private static func drawVisor(_ g: inout GraphicsContext, unit: CGFloat, f: PetFrame, theme: Theme, style: PetStyle, minimal: Bool, area: CGRect, pure: Bool = false) {
        let pixel = style == .pixel
        // 简洁模式不画面罩，眼睛直接浮在背景上
        let plate = minimal ? Path(area) : drawPlate(&g, unit: unit, f: f, theme: theme, style: style)
        let eyes = eyePaths(unit: unit, f: f, form: style.form)
        let color = f.offline ? theme.eye.opacity(0.55) : theme.eye

        var inner = g
        inner.clip(to: plate)
        if !pure { drawAtmosphere(inner, mask: platePath(unit, style: style), unit: unit, f: f, theme: theme) }

        if pixel {
            drawLED(&inner, unit: unit, eyes: eyes, color: color, theme: theme, f: f, area: minimal ? area : plateRect(unit).insetBy(dx: unit * 0.1, dy: unit * 0.08), minimal: minimal, pure: pure)
        } else {
            for e in eyes {
                inner.drawLayer { l in
                    l.addFilter(.blur(radius: unit * 0.09))
                    l.fill(e, with: .color(color.opacity(0.85 * f.glow)))
                }
                let fill = GraphicsContext.Shading.linearGradient(Gradient(colors: [color, color.opacity(0.78)]),
                                                                  startPoint: CGPoint(x: 0, y: -unit * 0.4), endPoint: CGPoint(x: 0, y: unit * 0.4))
                if style == .crt {
                    // 扫描线眼：横条往下滚，两侧带一层重影
                    let per = unit * 0.075, off = CGFloat((f.time * 1.4).truncatingRemainder(dividingBy: 1)) * per
                    let b = e.boundingRect
                    var stripes = Path()
                    var y = b.minY - per + off
                    while y < b.maxY {
                        stripes.addRect(CGRect(x: b.minX - unit * 0.05, y: y, width: b.width + unit * 0.1, height: per * 0.36))
                        y += per
                    }
                    let jump = sin(f.time * 1.7) > 0.985 ? unit * 0.06 : 0 // 偶尔错位闪一下
                    for dx in [-unit * 0.025, unit * 0.025] {
                        inner.fill(e.offsetBy(dx: dx + jump, dy: 0), with: .color(color.opacity(0.26)))
                    }
                    inner.drawLayer { l in
                        l.translateBy(x: jump, y: 0)
                        fillEye(l, e, unit: unit, f: f, theme: theme, opacity: f.offline ? 0.55 : 1, fallback: fill)
                        l.blendMode = .destinationOut
                        l.fill(stripes, with: .color(.black))
                    }
                } else {
                    fillEye(inner, e, unit: unit, f: f, theme: theme, opacity: f.offline ? 0.55 : 1, fallback: fill)
                }
            }
            // 机甲：每只眼外面套一个瞄准框
            if style == .mecha && !pure {
                let bw = unit * 0.37, bh = unit * 0.33, q = unit * 0.09
                var frame = Path()
                for side in [-1.0, 1.0] {
                    let c = CGPoint(x: side * unit * 0.46 + f.gaze.x * unit * 0.06, y: -unit * 0.02 + f.gaze.y * unit * 0.05)
                    for (ax, ay) in [(-1.0, -1.0), (1.0, -1.0), (1.0, 1.0), (-1.0, 1.0)] {
                        let p = CGPoint(x: c.x + ax * bw, y: c.y + ay * bh)
                        frame.move(to: CGPoint(x: p.x - ax * q, y: p.y))
                        frame.addLine(to: p)
                        frame.addLine(to: CGPoint(x: p.x, y: p.y - ay * q))
                    }
                }
                inner.stroke(frame, with: .color(theme.eye.opacity(0.5)), lineWidth: unit * 0.012)
            }
            // 眼睛里的小高光，让它更"活"
            if style == .visor, Self.sparkleMoods.contains(f.mood), f.open > 0.5 {
                for side in [-1.0, 1.0] {
                    if (side < 0 ? -f.wink : f.wink) > 0.3 { continue } // 眨着的那只眼不画高光
                    if f.mood == .suspicious && side > 0 { continue }
                    let c = eyeCenter(unit: unit, f: f, side: side)
                    let s = unit * 0.07 * f.pupil
                    inner.fill(Path(ellipseIn: CGRect(x: c.x - unit * 0.06 - s / 2, y: c.y - unit * 0.12 - s / 2, width: s, height: s)), with: .color(.white.opacity(0.75)))
                    if [.excited, .cry, .sad].contains(f.mood) { // 水汪汪：再加一颗小高光
                        let s2 = s * 0.55
                        inner.fill(Path(ellipseIn: CGRect(x: c.x + unit * 0.05 - s2 / 2, y: c.y + unit * 0.08 - s2 / 2, width: s2, height: s2)), with: .color(.white.opacity(0.6)))
                    }
                }
            }
        }
        // 扫描线（思考中）
        if f.mood == .thinking && !pure {
            let r = minimal ? area : plateRect(unit)
            let x = r.minX + r.width * f.scan
            // 扫描线只扫面板，扫到眼睛那段挖掉，免得一条粉线盖住眼睛
            inner.drawLayer { l in
                l.fill(Path(CGRect(x: x - unit * 0.02, y: r.minY, width: unit * 0.04, height: r.height)), with: .color(theme.accent.opacity(0.7)))
                l.drawLayer { b in
                    b.addFilter(.blur(radius: unit * 0.08))
                    b.fill(Path(CGRect(x: x - unit * 0.06, y: r.minY, width: unit * 0.12, height: r.height)), with: .color(theme.accent.opacity(0.5)))
                }
                l.blendMode = .destinationOut
                for e in eyes { l.fill(e, with: .color(.black)) }
            }
        }
        // CRT 扫描线（琥珀主题自带；扫描线造型在面板上也铺一层）
        if theme.scanlines || (style == .crt && !minimal) {
            let r = minimal ? area : plateRect(unit)
            var lines = Path()
            var y = r.minY
            while y < r.maxY {
                lines.addRect(CGRect(x: r.minX, y: y, width: r.width, height: unit * 0.012))
                y += unit * 0.035
            }
            inner.fill(lines, with: .color(.black.opacity(0.35)))
        }
        // 脸红（被摸/开心）
        if [.love, .happy, .shy, .giggle, .excited].contains(f.mood) && !pure {
            let blush = f.mood == .shy ? 1.0 : 0.7
            for side in [-1.0, 1.0] {
                let c = CGPoint(x: side * unit * 0.62, y: unit * 0.32)
                inner.drawLayer { l in
                    l.addFilter(.blur(radius: unit * 0.06))
                    l.fill(Path(ellipseIn: CGRect(x: c.x - unit * 0.14, y: c.y - unit * 0.06, width: unit * 0.28, height: unit * 0.12)), with: .color(theme.accent.opacity(blush)))
                }
            }
        }
    }

    /// 眼里画高光的表情
    static let sparkleMoods: Set<Mood> = [.idle, .surprised, .thinking, .excited, .scared, .confused, .sad, .cry, .suspicious]

    static func star(center c: CGPoint, outer: CGFloat, inner: CGFloat, rotation: Double) -> Path {
        var p = Path()
        for i in 0..<10 {
            let a = rotation - .pi / 2 + Double(i) * .pi / 5
            let r = i % 2 == 0 ? outer : inner
            let pt = CGPoint(x: c.x + cos(a) * r, y: c.y + sin(a) * r)
            if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
        }
        p.closeSubpath()
        return p
    }

    // MARK: - 像素 LED

    /// 高密度 LED 点阵：眼睛中心最亮、边缘稍暗，背景的灭灯偶尔闪一下
    private static func drawLED(_ g: inout GraphicsContext, unit: CGFloat, eyes: [Path], color: Color, theme: Theme, f: PetFrame, area: CGRect, minimal: Bool, pure: Bool = false) {
        let step = minimal ? max(7, area.height / 44) : unit * 0.052
        let dot = step * 0.74
        let boxes = eyes.map { $0.boundingRect.insetBy(dx: -step, dy: -step) }
        var core = Path(), mid = Path(), edge = Path(), off = Path(), twinkle = Path()
        let tick = Int(f.time * 3)
        var row = 0
        var y = area.minY + step / 2
        while y < area.maxY {
            var col = 0
            var x = area.minX + step / 2
            while x < area.maxX {
                let r = CGRect(x: x - dot / 2, y: y - dot / 2, width: dot, height: dot)
                let p = CGPoint(x: x, y: y)
                var hit = -1
                for (i, b) in boxes.enumerated() where b.contains(p) {
                    if eyes[i].contains(p) { hit = i; break }
                }
                if hit >= 0 {
                    // 四个方向都在眼睛里 = 内部，越靠里越亮
                    let e = eyes[hit]
                    var n = 0
                    for (dx, dy) in [(step * 1.5, 0.0), (-step * 1.5, 0.0), (0.0, step * 1.5), (0.0, -step * 1.5)] where e.contains(CGPoint(x: x + dx, y: y + dy)) { n += 1 }
                    let cell = Path(roundedRect: r, cornerRadius: dot * 0.22)
                    if n == 4 { core.addPath(cell) } else if n >= 2 { mid.addPath(cell) } else { edge.addPath(cell) }
                } else {
                    let h = (row &* 73856093) ^ (col &* 19349663) ^ (tick &* 83492791)
                    if abs(h) % 211 == 0 { twinkle.addRect(r) } else { off.addRect(r) }
                }
                x += step
                col += 1
            }
            y += step
            row += 1
        }
        if !pure { // 纯净版只亮眼睛那几颗灯，其余全黑
            g.fill(off, with: .color(color.opacity(0.07)))
            g.fill(twinkle, with: .color(color.opacity(0.35)))
        }
        g.drawLayer { l in
            l.addFilter(.blur(radius: step * 1.1))
            l.fill(core, with: .color(color.opacity(0.9 * f.glow)))
            l.fill(mid, with: .color(color.opacity(0.6 * f.glow)))
        }
        let brightness = f.offline ? 0.55 : 1.0
        fillEye(g, edge, unit: unit, f: f, theme: theme, opacity: brightness * 0.55, fallback: .color(color.opacity(0.55)))
        fillEye(g, mid, unit: unit, f: f, theme: theme, opacity: brightness * 0.85, fallback: .color(color.opacity(0.85)))
        fillEye(g, core, unit: unit, f: f, theme: theme, opacity: brightness, fallback: .color(color))
        // 点阵上的高光：左上角的一小块更白
        if Self.sparkleMoods.contains(f.mood), f.open > 0.5 {
            for b in eyes.map(\.boundingRect) {
                let hp = CGRect(x: b.minX + b.width * 0.18, y: b.minY + b.height * 0.14, width: step * 1.7, height: step * 1.7)
                g.fill(Path(roundedRect: hp, cornerRadius: dot * 0.2), with: .color(.white.opacity(0.8)))
            }
        }
    }

    // MARK: - 光环眼

    private static func drawRing(_ g: inout GraphicsContext, unit: CGFloat, f: PetFrame, theme: Theme, minimal: Bool, pure: Bool) {
        if !minimal { _ = drawPlate(&g, unit: unit, f: f, theme: theme) }
        let eyes = eyePaths(unit: unit, f: f)
        if !pure { drawAtmosphere(g, mask: platePath(unit, style: .ring), unit: unit, f: f, theme: theme) }
        let ringish: Bool = [.idle, .surprised, .thinking, .worried, .smug, .sleepy, .angry, .annoyed, .bored, .sad, .cry, .excited, .focused, .suspicious, .scared, .confused].contains(f.mood)
        for (i, e) in eyes.enumerated() {
            let outline = ringish ? e.strokedPath(StrokeStyle(lineWidth: unit * 0.06, lineCap: .round, lineJoin: .round)) : e
            g.drawLayer { l in
                l.addFilter(.blur(radius: unit * 0.1))
                l.fill(outline, with: .color(theme.eye.opacity(0.9 * f.glow)))
            }
            fillEye(g, outline, unit: unit, f: f, theme: theme, fallback: .color(theme.eye))
            if ringish && f.open > 0.35 {
                // 中间的瞳孔点，比眼眶多跟一点视线
                let c = eyeCenter(unit: unit, f: f, side: i == 0 ? -1 : 1)
                let d = unit * 0.16 * f.pupil
                let p = CGPoint(x: c.x + f.gaze.x * unit * 0.07, y: c.y + f.gaze.y * unit * 0.07)
                var pupilCtx = g
                pupilCtx.clip(to: e)
                pupilCtx.fill(Path(ellipseIn: CGRect(x: p.x - d / 2, y: p.y - d / 2, width: d, height: d)), with: .color(theme.accent))
            }
        }
    }

    // MARK: - 单眼核心

    private static func drawCore(_ g: inout GraphicsContext, unit: CGFloat, f: PetFrame, theme: Theme, pure: Bool = false) {
        let R = unit * 0.86
        let body = Path(ellipseIn: CGRect(x: -R, y: -R, width: R * 2, height: R * 2))
        if pure {
            // 纯净版：不画外壳、刻度和转圈的弧，只剩眼睛本体
            let eyeR = R * 0.62
            let gx = f.gaze.x * R * 0.22, gy = f.gaze.y * R * 0.18
            let eye = eyeShape(rect: CGRect(x: gx - eyeR, y: gy - eyeR, width: eyeR * 2, height: eyeR * 2), mood: f.mood, open: f.open, side: 0, time: f.time, spin: f.spin, round: true).squeezed(about: CGPoint(x: gx, y: gy), f.squeeze)
            g.drawLayer { l in
                l.addFilter(.blur(radius: unit * 0.12))
                l.fill(eye, with: .color(theme.eye.opacity(0.8 * f.glow)))
            }
            fillEye(g, eye, unit: unit, f: f, theme: theme, fallback: .color(theme.eye))
            return
        }
        g.drawLayer { l in
            l.addFilter(.blur(radius: unit * 0.14))
            l.stroke(body, with: .color(theme.eye.opacity(0.4 * f.glow)), lineWidth: unit * 0.06)
        }
        g.fill(body, with: .radialGradient(Gradient(colors: [theme.plate.opacity(0.85), theme.plate]), center: .zero, startRadius: 0, endRadius: R))
        g.stroke(body, with: .color(theme.eye.opacity(0.6)), lineWidth: unit * 0.02)

        drawAtmosphere(g, mask: body, unit: unit, f: f, theme: theme)

        // 外圈 HUD 刻度，慢慢转
        var hud = g
        hud.rotate(by: .radians(f.time * 0.25 + f.spin))
        for i in 0..<48 {
            let a = CGFloat(i) / 48 * 2 * .pi
            let long = i % 4 == 0
            let r0: CGFloat = R * 1.06, r1: CGFloat = R * (long ? 1.15 : 1.1)
            var p = Path()
            p.move(to: CGPoint(x: cos(a) * r0, y: sin(a) * r0))
            p.addLine(to: CGPoint(x: cos(a) * r1, y: sin(a) * r1))
            hud.stroke(p, with: .color(theme.eye.opacity(long ? 0.7 : 0.3)), lineWidth: unit * 0.012)
        }
        var arc = Path()
        arc.addArc(center: .zero, radius: R * 1.22, startAngle: .radians(0), endAngle: .radians(1.4), clockwise: false)
        var hud2 = g
        hud2.rotate(by: .radians(-f.time * 0.6))
        hud2.stroke(arc, with: .color(theme.accent.opacity(0.8)), style: StrokeStyle(lineWidth: unit * 0.025, lineCap: .round))

        // 眼睛本体：一只大眼，形状复用 eyeShape
        let eyeR = R * 0.62
        let gx = f.gaze.x * R * 0.22, gy = f.gaze.y * R * 0.18
        let rect = CGRect(x: gx - eyeR, y: gy - eyeR, width: eyeR * 2, height: eyeR * 2)
        let eye = eyeShape(rect: rect, mood: f.mood, open: f.open, side: 0, time: f.time, spin: f.spin, round: true).squeezed(about: CGPoint(x: gx, y: gy), f.squeeze)
        var inner = g
        inner.clip(to: body)
        inner.drawLayer { l in
            l.addFilter(.blur(radius: unit * 0.12))
            l.fill(eye, with: .color(theme.eye.opacity(0.8 * f.glow)))
        }
        fillEye(inner, eye, unit: unit, f: f, theme: theme, fallback: .radialGradient(Gradient(colors: [theme.eye.opacity(0.75), theme.eye]), center: CGPoint(x: gx, y: gy), startRadius: 0, endRadius: eyeR))
        if [.idle, .surprised, .thinking, .worried, .smug, .angry, .sleepy, .annoyed, .bored, .sad, .cry, .excited, .focused, .suspicious, .confused].contains(f.mood) && f.open > 0.3 {
            // 虹膜环 + 瞳孔
            var irisCtx = inner
            irisCtx.clip(to: eye)
            let ir = eyeR * 0.62 * f.pupil
            let ic = CGPoint(x: gx + f.gaze.x * R * 0.08, y: gy + f.gaze.y * R * 0.08)
            var ring = Path()
            ring.addEllipse(in: CGRect(x: ic.x - ir, y: ic.y - ir, width: ir * 2, height: ir * 2))
            irisCtx.stroke(ring, with: .color(theme.plate.opacity(0.55)), lineWidth: unit * 0.03)
            var spokes = irisCtx
            spokes.translateBy(x: ic.x, y: ic.y)
            spokes.rotate(by: .radians(f.time * 0.8))
            for i in 0..<6 {
                let a = Double(i) / 6 * 2 * .pi
                var s = Path()
                s.move(to: CGPoint(x: cos(a) * ir * 0.55, y: sin(a) * ir * 0.55))
                s.addLine(to: CGPoint(x: cos(a) * ir * 0.9, y: sin(a) * ir * 0.9))
                spokes.stroke(s, with: .color(theme.plate.opacity(0.4)), lineWidth: unit * 0.02)
            }
            let pr = ir * 0.42
            irisCtx.fill(Path(ellipseIn: CGRect(x: ic.x - pr, y: ic.y - pr, width: pr * 2, height: pr * 2)), with: .color(theme.plate))
            irisCtx.fill(Path(ellipseIn: CGRect(x: ic.x - pr * 0.9, y: ic.y - pr * 1.1, width: pr * 0.6, height: pr * 0.6)), with: .color(.white.opacity(0.8)))
        }
        if f.mood == .thinking {
            let y = -R + 2 * R * f.scan
            inner.fill(Path(CGRect(x: -R, y: y - unit * 0.015, width: R * 2, height: unit * 0.03)), with: .color(theme.accent.opacity(0.75)))
        }
    }

    // MARK: - 眼睛形状

    private static func eyeCenter(unit: CGFloat, f: PetFrame, side: Double) -> CGPoint {
        CGPoint(x: side * unit * 0.46 + f.gaze.x * unit * 0.2, y: -unit * 0.02 + f.gaze.y * unit * 0.16)
    }

    /// 两只眼睛，返回可填充的 Path
    static func eyePaths(unit: CGFloat, f: PetFrame, form: EyeForm = .capsule) -> [Path] {
        [-1.0, 1.0].map { side in
            let c = eyeCenter(unit: unit, f: f, side: side)
            // 看向哪边，那边的眼睛稍微大一点，有立体感
            let persp = 1 + 0.12 * f.gaze.x * side
            let w = unit * 0.42 * persp
            let h = unit * 0.62 * persp
            let rect = CGRect(x: c.x - w / 2, y: c.y - h / 2, width: w, height: h)
            let winkClose = side < 0 ? max(0, -f.wink) : max(0, f.wink)
            var p = eyeShape(rect: rect, mood: f.mood, open: f.open * (1 - winkClose * 0.92), side: side, time: f.time, spin: f.spin, round: false, form: form, pupil: f.pupil)
            if form == .almond { // 猫眼：外眼角往上挑
                p = p.applying(CGAffineTransform(translationX: c.x, y: c.y).rotated(by: -side * 0.16).translatedBy(x: -c.x, y: -c.y))
            }
            return p.squeezed(about: c, f.squeeze)
        }
    }

    /// side：-1 左眼，1 右眼，0 单眼。round：单眼核心用圆形底
    static func eyeShape(rect: CGRect, mood: Mood, open: Double, side: Double, time: Double, spin: Double, round: Bool, form: EyeForm = .capsule, pupil: Double = 1) -> Path {
        let w = rect.width, h = rect.height
        let cx = rect.midX, cy = rect.midY
        let thick = min(w, h) * 0.24
        let line = StrokeStyle(lineWidth: thick, lineCap: .round, lineJoin: .round)

        switch mood {
        case .happy:
            // ^ ^
            var p = Path()
            p.move(to: CGPoint(x: rect.minX + thick / 2, y: cy + h * 0.12))
            p.addQuadCurve(to: CGPoint(x: rect.maxX - thick / 2, y: cy + h * 0.12), control: CGPoint(x: cx, y: cy - h * 0.42))
            return p.strokedPath(line)
        case .asleep:
            // 闭着的 ‿
            var p = Path()
            p.move(to: CGPoint(x: rect.minX + thick / 2, y: cy))
            p.addQuadCurve(to: CGPoint(x: rect.maxX - thick / 2, y: cy), control: CGPoint(x: cx, y: cy + h * 0.28))
            return p.strokedPath(StrokeStyle(lineWidth: thick * 0.7, lineCap: .round))
        case .dizzy:
            // 转圈的螺旋
            var p = Path()
            let turns = 2.6
            let n = 60
            for i in 0...n {
                let k = Double(i) / Double(n)
                let a = k * turns * 2 * .pi + spin * (side >= 0 ? 1 : -1)
                let r = k * min(w, h) * 0.46
                let pt = CGPoint(x: cx + cos(a) * r, y: cy + sin(a) * r)
                if i == 0 { p.move(to: pt) } else { p.addLine(to: pt) }
            }
            return p.strokedPath(StrokeStyle(lineWidth: thick * 0.55, lineCap: .round))
        case .love:
            let s = min(w, h) * (1.05 + 0.08 * sin(time * 6))
            return heart(center: CGPoint(x: cx, y: cy), size: s)
        case .starry:
            // 星星眼：慢慢转、一胀一缩
            let r = min(w, h) * 0.62 * (1 + 0.08 * sin(time * 7))
            return star(center: CGPoint(x: cx, y: cy), outer: r, inner: r * 0.45, rotation: time * 0.9 * (side >= 0 ? 1 : -1))
        case .dead:
            // × ×
            let d = min(w, h) * 0.36
            var p = Path()
            p.move(to: CGPoint(x: cx - d, y: cy - d)); p.addLine(to: CGPoint(x: cx + d, y: cy + d))
            p.move(to: CGPoint(x: cx + d, y: cy - d)); p.addLine(to: CGPoint(x: cx - d, y: cy + d))
            return p.strokedPath(StrokeStyle(lineWidth: thick * 0.75, lineCap: .round))
        case .squint:
            // > <：左眼尖朝右，右眼尖朝左
            let dir: CGFloat = side < 0 ? 1 : -1
            let d = min(w, h) * 0.34
            var p = Path()
            if side == 0 {
                // 单眼：画成 "><"
                for k: CGFloat in [-1, 1] {
                    let ox = cx + k * d * 0.75
                    p.move(to: CGPoint(x: ox + k * d * 0.45, y: cy - d * 0.8))
                    p.addLine(to: CGPoint(x: ox - k * d * 0.45, y: cy))
                    p.addLine(to: CGPoint(x: ox + k * d * 0.45, y: cy + d * 0.8))
                }
            } else {
                p.move(to: CGPoint(x: cx - d * dir, y: cy - d))
                p.addLine(to: CGPoint(x: cx + d * dir, y: cy))
                p.addLine(to: CGPoint(x: cx - d * dir, y: cy + d))
            }
            return p.strokedPath(StrokeStyle(lineWidth: thick * 0.8, lineCap: .round, lineJoin: .round))
        case .pout:
            // 一条横线，外侧往下撇：哼
            var p = Path()
            let tiltY = h * 0.06 * (side == 0 ? 0 : 1)
            p.move(to: CGPoint(x: rect.minX + thick / 2, y: cy + (side < 0 ? tiltY : -tiltY)))
            p.addLine(to: CGPoint(x: rect.maxX - thick / 2, y: cy + (side < 0 ? -tiltY : tiltY)))
            return p.strokedPath(StrokeStyle(lineWidth: thick * 0.8, lineCap: .round))
        case .giggle:
            // 笑眯的弯眼，比开心更扁、更粗
            var p = Path()
            p.move(to: CGPoint(x: rect.minX + thick / 2, y: cy + h * 0.06))
            p.addQuadCurve(to: CGPoint(x: rect.maxX - thick / 2, y: cy + h * 0.06), control: CGPoint(x: cx, y: cy - h * 0.26))
            return p.strokedPath(StrokeStyle(lineWidth: thick * 1.15, lineCap: .round))
        case .shy:
            // 害羞：小一圈的月牙眼
            let sw = w * 0.82, sh = h * 0.5
            let b = CGRect(x: cx - sw / 2, y: cy - sh / 2 + h * 0.08, width: sw, height: sh)
            var p = round ? Path(ellipseIn: b) : Path(roundedRect: b, cornerRadius: min(sw, sh) * 0.48, style: .continuous)
            p = p.subtracting(Path(ellipseIn: CGRect(x: b.minX - sw * 0.15, y: b.minY + sh * 0.55, width: sw * 1.3, height: sh)))
            return p
        case .blank:
            // ・_・ 两个小点
            let d = min(w, h) * 0.34
            return Path(ellipseIn: CGRect(x: cx - d / 2, y: cy - d / 2, width: d, height: d))
        case .scared:
            // 缩成一小团，抖
            let jx = sin(time * 53 + side) * w * 0.03
            let sw = w * 0.62, sh = h * 0.66
            return Path(roundedRect: CGRect(x: cx - sw / 2 + jx, y: cy - sh / 2, width: sw, height: sh), cornerRadius: min(sw, sh) * 0.5, style: .continuous)
        case .confused:
            // 一大一小
            let k: CGFloat = side < 0 ? 1.1 : side > 0 ? 0.68 : 1
            let sw = w * k, sh = h * k * open
            let b = CGRect(x: cx - sw / 2, y: cy - sh / 2, width: sw, height: max(sh, 1))
            return round ? Path(ellipseIn: b) : Path(roundedRect: b, cornerRadius: min(sw, sh) * 0.42, style: .continuous)
        default:
            break
        }

        // 其余情绪：圆角矩形（或圆）+ 眼皮切掉一部分
        let o = max(0.06, open * (mood == .suspicious && side >= 0 ? 0.38 : 1))
        let eh = h * o
        let base = CGRect(x: rect.minX, y: cy - eh / 2, width: w, height: eh)
        let radius = round ? min(w, eh) / 2 : min(w, eh) * (form == .block ? 0.2 : [.surprised, .excited].contains(mood) ? 0.5 : 0.36)
        var shape: Path
        // 猫眼和机甲眼先按标准尺寸画、切完眼皮，再整体拉宽压扁，这样眼皮的切口跟着一起变形
        var stretch: CGAffineTransform?
        if round {
            shape = Path(ellipseIn: base)
        } else {
            switch form {
            case .almond:
                shape = Path()
                shape.move(to: CGPoint(x: base.minX, y: cy))
                shape.addQuadCurve(to: CGPoint(x: base.maxX, y: cy), control: CGPoint(x: cx, y: cy - eh))
                shape.addQuadCurve(to: CGPoint(x: base.minX, y: cy), control: CGPoint(x: cx, y: cy + eh))
                shape.closeSubpath()
                stretch = CGAffineTransform(translationX: cx, y: cy).scaledBy(x: 1.5, y: 0.86).translatedBy(x: -cx, y: -cy)
            case .hex:
                let a = w / 2, b = eh / 2, k = min(w, eh) * 0.36, s: CGFloat = side < 0 ? -1 : 1
                shape = Path()
                shape.move(to: CGPoint(x: cx - a * s, y: cy - b))
                shape.addLine(to: CGPoint(x: cx + (a - k) * s, y: cy - b))
                shape.addLine(to: CGPoint(x: cx + a * s, y: cy - b + k))
                shape.addLine(to: CGPoint(x: cx + a * s, y: cy + b))
                shape.addLine(to: CGPoint(x: cx - (a - k) * s, y: cy + b))
                shape.addLine(to: CGPoint(x: cx - a * s, y: cy + b - k))
                shape.closeSubpath()
                stretch = CGAffineTransform(translationX: cx, y: cy).scaledBy(x: 1.3, y: 0.8).translatedBy(x: -cx, y: -cy)
            default:
                shape = Path(roundedRect: base, cornerRadius: radius, style: .continuous)
            }
        }
        if o <= 0.1 { return stretch.map { shape.applying($0) } ?? shape }

        // 单眼：眼皮左右对称
        if side == 0 {
            var lid = Path()
            switch mood {
            case .angry, .focused, .strain: // V 形眉
                lid.move(to: CGPoint(x: base.minX - w, y: base.minY - h))
                lid.addLine(to: CGPoint(x: base.maxX + w, y: base.minY - h))
                lid.addLine(to: CGPoint(x: base.maxX + w * 0.1, y: base.minY + eh * 0.08))
                lid.addLine(to: CGPoint(x: cx, y: base.minY + eh * 0.42))
                lid.addLine(to: CGPoint(x: base.minX - w * 0.1, y: base.minY + eh * 0.08))
            case .worried, .sad, .cry: // 倒 V
                lid.move(to: CGPoint(x: base.minX - w, y: base.minY - h))
                lid.addLine(to: CGPoint(x: base.maxX + w, y: base.minY - h))
                lid.addLine(to: CGPoint(x: base.maxX + w * 0.1, y: base.minY + eh * 0.4))
                lid.addLine(to: CGPoint(x: cx, y: base.minY + eh * 0.04))
                lid.addLine(to: CGPoint(x: base.minX - w * 0.1, y: base.minY + eh * 0.4))
            case .smug, .sleepy, .bored, .annoyed, .whistle:
                lid.addRect(CGRect(x: base.minX - w, y: base.minY - h, width: w * 3, height: h + eh * (mood == .smug ? 0.4 : mood == .bored ? 0.45 : mood == .whistle ? 0.3 : 0.2)))
            default:
                break
            }
            if !lid.isEmpty {
                lid.closeSubpath()
                shape = shape.subtracting(lid)
            }
            if mood == .smug {
                shape = shape.subtracting(Path(ellipseIn: CGRect(x: base.minX - w * 0.2, y: base.maxY - eh * 0.14, width: w * 1.4, height: eh * 0.6)))
            }
        }

        // 内侧：两眼之间那一边
        let inner: CGFloat = side < 0 ? 1 : -1
        if side != 0 { switch mood {
        case .angry, .focused, .strain:
            // 内上角往下压：怒视（专注时压得浅一点）
            var cut = Path()
            let ix = side == 0 ? rect.maxX : (inner > 0 ? base.maxX : base.minX)
            let ox = side == 0 ? rect.minX : (inner > 0 ? base.minX : base.maxX)
            cut.move(to: CGPoint(x: ox - w, y: base.minY - h))
            cut.addLine(to: CGPoint(x: ix + w * 0.1 * inner, y: base.minY - h))
            cut.addLine(to: CGPoint(x: ix + w * 0.1 * inner, y: base.minY + eh * (mood == .focused || mood == .strain ? 0.3 : 0.55)))
            cut.addLine(to: CGPoint(x: ox, y: base.minY + eh * 0.02))
            cut.addLine(to: CGPoint(x: ox - w * inner, y: base.minY + eh * 0.02))
            cut.closeSubpath()
            shape = shape.subtracting(cut)
        case .worried, .sad, .cry:
            // 外上角往下垂：委屈
            var cut = Path()
            let ix = side == 0 ? rect.minX : (inner > 0 ? base.maxX : base.minX)
            let ox = side == 0 ? rect.maxX : (inner > 0 ? base.minX : base.maxX)
            cut.move(to: CGPoint(x: ix, y: base.minY - h))
            cut.addLine(to: CGPoint(x: ix, y: base.minY + eh * 0.05))
            cut.addLine(to: CGPoint(x: ox - w * 0.1 * inner, y: base.minY + eh * 0.45))
            cut.addLine(to: CGPoint(x: ox - w * 0.1 * inner, y: base.minY - h))
            cut.closeSubpath()
            shape = shape.subtracting(cut)
        case .smug:
            // 得意：上眼皮斜着压下来一半（外高内低），像斜眼笑
            var lid = Path()
            let ix = side == 0 ? rect.maxX : (inner > 0 ? base.maxX : base.minX)
            let ox = side == 0 ? rect.minX : (inner > 0 ? base.minX : base.maxX)
            lid.move(to: CGPoint(x: ox - w * inner, y: base.minY - h))
            lid.addLine(to: CGPoint(x: ix + w * inner, y: base.minY - h))
            lid.addLine(to: CGPoint(x: ix + w * 0.1 * inner, y: base.minY + eh * 0.52))
            lid.addLine(to: CGPoint(x: ox - w * 0.1 * inner, y: base.minY + eh * 0.38))
            lid.closeSubpath()
            shape = shape.subtracting(lid)
            // 下沿微微上弯
            let cheek = Path(ellipseIn: CGRect(x: base.minX - w * 0.2, y: base.maxY - eh * 0.12, width: w * 1.4, height: eh * 0.6))
            shape = shape.subtracting(cheek)
        case .sleepy:
            let lid = Path(CGRect(x: base.minX - w, y: base.minY - h, width: w * 3, height: h + eh * 0.15))
            shape = shape.subtracting(lid)
        case .whistle:
            // 磨洋工：上眼皮懒懒地压下来三成，下沿微微上弯，像在哼小曲
            shape = shape.subtracting(Path(CGRect(x: base.minX - w, y: base.minY - h, width: w * 3, height: h + eh * 0.3)))
            shape = shape.subtracting(Path(ellipseIn: CGRect(x: base.minX - w * 0.2, y: base.maxY - eh * 0.1, width: w * 1.4, height: eh * 0.5)))
        case .bored:
            // 无聊：两只眼皮一高一低，提不起劲
            let lid = Path(CGRect(x: base.minX - w, y: base.minY - h, width: w * 3, height: h + eh * (side < 0 ? 0.1 : 0.42)))
            shape = shape.subtracting(lid)
        case .annoyed:
            // 嫌弃：上下都是平的，像一条缝
            shape = Path(CGRect(x: base.minX, y: base.minY + eh * 0.08, width: w, height: eh * 0.84))
        case .suspicious where side < 0:
            // 怀疑：没眯的那只眼上沿也压平一点
            shape = shape.subtracting(Path(CGRect(x: base.minX - w, y: base.minY - h, width: w * 3, height: h + eh * 0.18)))
        default:
            break
        } }
        if mood == .excited {
            // 兴奋：眼里一颗四角星闪光
            let r = w * 0.3 * (1 + 0.12 * sin(time * 9))
            shape = shape.subtracting(sparkle(center: CGPoint(x: base.minX + w * 0.4, y: base.minY + eh * 0.36), r: r))
        }
        if let st = stretch { shape = shape.applying(st) }
        if form == .almond && !round && o > 0.35 && mood != .excited {
            // 竖瞳：瞳孔越小越细
            let sw = w * 0.2 * min(1.4, max(0.35, pupil)), sh = eh * 0.7
            shape = shape.subtracting(Path(ellipseIn: CGRect(x: cx - sw / 2, y: cy - sh / 2, width: sw, height: sh)))
        }
        if form == .hex && !round {
            // 分段缝
            let s: CGFloat = side < 0 ? -1 : 1
            shape = shape.subtracting(Path(CGRect(x: cx + s * w * 0.2 - w * 0.04, y: cy - h, width: w * 0.08, height: h * 2)))
        }
        if mood == .strain && (side == 0 || inner < 0) {
            // 吃力：右眼外上角挂一颗汗（纯净版不画粒子，汗得画在眼睛上）
            let bob = CGFloat((time * 0.8).truncatingRemainder(dividingBy: 1)) * h * 0.08
            shape = shape.union(teardrop(center: CGPoint(x: base.maxX + w * 0.32, y: base.minY + eh * 0.05 + bob), size: w * 0.38))
        }
        if mood == .sad {
            // 失落：眼角挂着一滴不动的泪
            let tx = side == 0 ? cx + w * 0.25 : cx + w * 0.2 * inner
            shape = shape.union(teardrop(center: CGPoint(x: tx, y: base.maxY + h * 0.22), size: w * 0.42))
        }
        if mood == .cry {
            // 哭：眼角挂一滴泪
            let tx = side == 0 ? cx + w * 0.25 : cx + w * 0.2 * inner
            let ty = base.maxY + h * 0.2 + CGFloat((time * 0.6).truncatingRemainder(dividingBy: 1)) * h * 0.12
            shape = shape.union(teardrop(center: CGPoint(x: tx, y: ty), size: w * 0.5))
        }
        return shape
    }

    static func sparkle(center c: CGPoint, r: CGFloat) -> Path {
        var p = Path()
        let k = r * 0.22 // 控制点离中心远一点，星更胖
        p.move(to: CGPoint(x: c.x, y: c.y - r))
        p.addQuadCurve(to: CGPoint(x: c.x + r, y: c.y), control: CGPoint(x: c.x + k, y: c.y - k))
        p.addQuadCurve(to: CGPoint(x: c.x, y: c.y + r), control: CGPoint(x: c.x + k, y: c.y + k))
        p.addQuadCurve(to: CGPoint(x: c.x - r, y: c.y), control: CGPoint(x: c.x - k, y: c.y + k))
        p.addQuadCurve(to: CGPoint(x: c.x, y: c.y - r), control: CGPoint(x: c.x - k, y: c.y - k))
        p.closeSubpath()
        return p
    }

    static func teardrop(center c: CGPoint, size s: CGFloat) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: c.x, y: c.y - s * 0.6))
        p.addQuadCurve(to: CGPoint(x: c.x + s * 0.36, y: c.y + s * 0.12), control: CGPoint(x: c.x + s * 0.3, y: c.y - s * 0.2))
        p.addArc(center: CGPoint(x: c.x, y: c.y + s * 0.12), radius: s * 0.36, startAngle: .degrees(0), endAngle: .degrees(180), clockwise: false)
        p.addQuadCurve(to: CGPoint(x: c.x, y: c.y - s * 0.6), control: CGPoint(x: c.x - s * 0.3, y: c.y - s * 0.2))
        p.closeSubpath()
        return p
    }

    static func heart(center c: CGPoint, size s: CGFloat) -> Path {
        var p = Path()
        let w = s, h = s * 0.92
        p.move(to: CGPoint(x: c.x, y: c.y + h * 0.42))
        p.addCurve(to: CGPoint(x: c.x - w * 0.5, y: c.y - h * 0.1),
                   control1: CGPoint(x: c.x - w * 0.12, y: c.y + h * 0.28),
                   control2: CGPoint(x: c.x - w * 0.5, y: c.y + h * 0.12))
        p.addArc(center: CGPoint(x: c.x - w * 0.25, y: c.y - h * 0.16), radius: w * 0.26, startAngle: .degrees(166), endAngle: .degrees(-20), clockwise: false)
        p.addArc(center: CGPoint(x: c.x + w * 0.25, y: c.y - h * 0.16), radius: w * 0.26, startAngle: .degrees(200), endAngle: .degrees(14), clockwise: false)
        p.addCurve(to: CGPoint(x: c.x, y: c.y + h * 0.42),
                   control1: CGPoint(x: c.x + w * 0.5, y: c.y + h * 0.12),
                   control2: CGPoint(x: c.x + w * 0.12, y: c.y + h * 0.28))
        p.closeSubpath()
        return p
    }

    // MARK: - 粒子

    private static func drawParticles(_ ctx: inout GraphicsContext, center: CGPoint, unit: CGFloat, f: PetFrame, theme: Theme) {
        for p in f.particles {
            let a = min(1, p.life / p.maxLife * 2)
            let pos = CGPoint(x: center.x + p.pos.x * unit, y: center.y + p.pos.y * unit)
            let s = p.size * unit
            var g = ctx
            g.opacity = a
            switch p.kind {
            case .heart:
                let h = heart(center: pos, size: s)
                g.drawLayer { l in
                    l.addFilter(.blur(radius: s * 0.3))
                    l.fill(h, with: .color(theme.accent))
                }
                g.fill(h, with: .color(theme.accent))
            case .z:
                let text = Text("Z").font(.system(size: s, weight: .heavy, design: .rounded)).foregroundColor(theme.eye)
                g.draw(text, at: pos)
            case .spark:
                var star = Path()
                for i in 0..<8 {
                    let ang = Double(i) / 8 * 2 * .pi + p.spin
                    let r = i % 2 == 0 ? s : s * 0.3
                    let pt = CGPoint(x: pos.x + cos(ang) * r, y: pos.y + sin(ang) * r)
                    if i == 0 { star.move(to: pt) } else { star.addLine(to: pt) }
                }
                star.closeSubpath()
                g.fill(star, with: .color(theme.eye))
            case .star:
                let text = Text("✦").font(.system(size: s * 1.4)).foregroundColor(theme.gold)
                g.draw(text, at: pos)
            case .coin:
                // 翻转的金币：宽度随旋转变化
                let wscale = abs(cos(p.spin))
                let r = CGRect(x: pos.x - s * wscale, y: pos.y - s, width: max(1, s * 2 * wscale), height: s * 2)
                g.drawLayer { l in
                    l.addFilter(.blur(radius: s * 0.5))
                    l.fill(Path(ellipseIn: r), with: .color(theme.gold.opacity(0.7)))
                }
                g.fill(Path(ellipseIn: r), with: .color(theme.gold))
                if wscale > 0.5 {
                    g.draw(Text("$").font(.system(size: s * 1.2, weight: .black, design: .rounded)).foregroundColor(theme.plate.opacity(0.75)), at: pos)
                }
            case .mote:
                let r = CGRect(x: pos.x - s / 2, y: pos.y - s / 2, width: s, height: s)
                g.opacity = a * 0.5
                g.fill(Path(r), with: .color(theme.eye))
            case .bit:
                let r = CGRect(x: pos.x - s / 2, y: pos.y - s / 2, width: s, height: s)
                g.drawLayer { l in
                    l.addFilter(.blur(radius: s * 0.8))
                    l.fill(Path(r), with: .color(theme.dataColor))
                }
                g.fill(Path(r), with: .color(theme.dataColor))
            case .note:
                let text = Text(p.maxLife > 2.1 ? "♪" : "♫").font(.system(size: s, weight: .bold)).foregroundColor(theme.eye)
                g.draw(text, at: pos)
            case .question:
                let text = Text("?").font(.system(size: s, weight: .black, design: .rounded)).foregroundColor(theme.accent)
                g.drawLayer { l in
                    l.addFilter(.blur(radius: s * 0.2))
                    l.draw(text, at: pos)
                }
                g.draw(text, at: pos)
            case .confetti:
                // 彩屑：小长条，翻转时宽度变化，颜色按粒子寿命挑
                let palette: [Color] = [theme.eye, theme.accent, theme.gold, Color(hex: 0x3DFF8A), Color(hex: 0xFF8A3D)]
                let c = palette[Int(p.maxLife * 97) % palette.count]
                let w = s * 0.6 * max(0.2, abs(cos(p.spin * 2)))
                var gg = g
                gg.translateBy(x: pos.x, y: pos.y)
                gg.rotate(by: .radians(p.spin))
                gg.fill(Path(CGRect(x: -w / 2, y: -s / 2, width: w, height: s)), with: .color(c))
            case .sweat:
                var d = Path()
                d.move(to: CGPoint(x: pos.x, y: pos.y - s))
                d.addQuadCurve(to: CGPoint(x: pos.x, y: pos.y + s * 0.6), control: CGPoint(x: pos.x + s * 1.1, y: pos.y + s * 0.4))
                d.addQuadCurve(to: CGPoint(x: pos.x, y: pos.y - s), control: CGPoint(x: pos.x - s * 1.1, y: pos.y + s * 0.4))
                g.fill(d, with: .color(theme.accent.opacity(0.9)))
            }
        }
    }
}

extension Path {
    /// 表情过渡时把眼睛压扁（同时略微变宽），s = 1 不变
    func squeezed(about c: CGPoint, _ s: Double) -> Path {
        guard s < 0.999 else { return self }
        return applying(CGAffineTransform(translationX: c.x, y: c.y).scaledBy(x: 1 + 0.18 * (1 - s), y: max(0.05, s)).translatedBy(x: -c.x, y: -c.y))
    }
}

extension Theme {
    /// 换一个眼睛颜色（纯净版用眼睛闪警示色代替边框）
    func withEye(_ c: Color) -> Theme {
        var t = self
        t.eye2 = nil
        t.effect = .none
        t.eye = c
        return t
    }
}
