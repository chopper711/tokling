import SwiftUI

extension Color {
    init(hex: UInt32, alpha: Double = 1) {
        self.init(.sRGB,
                  red: Double((hex >> 16) & 0xFF) / 255,
                  green: Double((hex >> 8) & 0xFF) / 255,
                  blue: Double(hex & 0xFF) / 255,
                  opacity: alpha)
    }
}

enum EyeEffect { case none, holo, rain, ember, shine }

struct Theme: Identifiable, Equatable {
    var id: String
    var name: String
    var bgTop: Color
    var bgBottom: Color
    var plate: Color // 宠物面罩
    var eye: Color // 眼睛主色
    var accent: Color // 第二色：额度环、按钮
    var gold: Color // 钱
    var warn: Color
    var text: Color
    var dim: Color // 次要文字
    var card: Color
    var data: Color? = nil // 面板里额度环、柱状图的颜色，默认同眼睛色
    var dataColor: Color { data ?? eye }
    var isLight = false
    var scanlines = false // 琥珀主题加 CRT 扫描线

    var eye2: Color? = nil
    var effect: EyeEffect = .none

    /// 哪几套要靠成就解锁由成就奖励决定（见 Growth.swift 的 Growth.lockedThemes），这里不另写清单
    static let all: [Theme] = [neon, magenta, amber, aurora, mono, holo, matrix, lava, gold]

    static let neon = Theme(
        id: "neon", name: String(localized: "霓虹青", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x060A14), bgBottom: Color(hex: 0x0B1226),
        plate: Color(hex: 0x070B16), eye: Color(hex: 0x3CF2FF), accent: Color(hex: 0xFF3CAC),
        gold: Color(hex: 0xFFD84A), warn: Color(hex: 0xFF5A5A),
        text: .white, dim: Color(hex: 0x8A97B8), card: Color(hex: 0x111A33, alpha: 0.72))

    static let magenta = Theme(
        id: "magenta", name: String(localized: "赛博品红", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x0E0614), bgBottom: Color(hex: 0x1A0826),
        plate: Color(hex: 0x0B0510), eye: Color(hex: 0xFF4FD8), accent: Color(hex: 0x8C6BFF),
        gold: Color(hex: 0xFFD84A), warn: Color(hex: 0xFF5A5A),
        text: .white, dim: Color(hex: 0xA38BB8), card: Color(hex: 0x24103A, alpha: 0.7))

    static let amber = Theme(
        id: "amber", name: String(localized: "琥珀终端", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x0A0700), bgBottom: Color(hex: 0x140D02),
        plate: Color(hex: 0x080500), eye: Color(hex: 0xFFB000), accent: Color(hex: 0xFF6A00),
        gold: Color(hex: 0xFFE08A), warn: Color(hex: 0xFF4A2A),
        text: Color(hex: 0xFFE3A8), dim: Color(hex: 0xA2814A), card: Color(hex: 0x1F1505, alpha: 0.75),
        scanlines: true)

    static let aurora = Theme(
        id: "aurora", name: String(localized: "极光绿", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x02100F), bgBottom: Color(hex: 0x05201E),
        plate: Color(hex: 0x020B0A), eye: Color(hex: 0x3DFFA2), accent: Color(hex: 0x3CB7FF),
        gold: Color(hex: 0xE8FF5A), warn: Color(hex: 0xFF6464),
        text: .white, dim: Color(hex: 0x7FA8A0), card: Color(hex: 0x0B2B28, alpha: 0.7))

    static let mono = Theme(
        id: "mono", name: String(localized: "白色极简", bundle: AppLang.bundle),
        bgTop: Color(hex: 0xF3F5F8), bgBottom: Color(hex: 0xDDE3EA),
        plate: Color(hex: 0x14161C), eye: Color(hex: 0xF5F7FA), accent: Color(hex: 0x2563EB),
        gold: Color(hex: 0xD97706), warn: Color(hex: 0xDC2626),
        text: Color(hex: 0x111827), dim: Color(hex: 0x6B7280), card: Color.white.opacity(0.75),
        data: Color(hex: 0x2563EB), isLight: true)

    static let holo = Theme(
        id: "holo", name: String(localized: "全息紫", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x07041A), bgBottom: Color(hex: 0x120A33),
        plate: Color(hex: 0x060316), eye: Color(hex: 0xB79CFF), accent: Color(hex: 0x4FF2FF),
        gold: Color(hex: 0xFFD84A), warn: Color(hex: 0xFF5A7A),
        text: .white, dim: Color(hex: 0x9A8CC8), card: Color(hex: 0x1A1240, alpha: 0.72),
        eye2: Color(hex: 0x5EF2FF), effect: .holo)

    static let matrix = Theme(
        id: "matrix", name: String(localized: "代码雨", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x000400), bgBottom: Color(hex: 0x021006),
        plate: Color(hex: 0x000300), eye: Color(hex: 0x00FF41), accent: Color(hex: 0xB6FF00),
        gold: Color(hex: 0xE9FF70), warn: Color(hex: 0xFF4A4A),
        text: Color(hex: 0xC8FFD4), dim: Color(hex: 0x4FA066), card: Color(hex: 0x03160A, alpha: 0.78),
        scanlines: true,
        eye2: Color(hex: 0xB6FFC9), effect: .rain)

    static let lava = Theme(
        id: "lava", name: String(localized: "熔岩红", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x120303), bgBottom: Color(hex: 0x220806),
        plate: Color(hex: 0x0D0202), eye: Color(hex: 0xFF5A2A), accent: Color(hex: 0xFFB020),
        gold: Color(hex: 0xFFD84A), warn: Color(hex: 0xFFFFFF),
        text: Color(hex: 0xFFE6DC), dim: Color(hex: 0xB8857A), card: Color(hex: 0x2A0D08, alpha: 0.74),
        eye2: Color(hex: 0xFFC23D), effect: .ember)

    static let gold = Theme(
        id: "gold", name: String(localized: "土豪金", bundle: AppLang.bundle),
        bgTop: Color(hex: 0x0C0902), bgBottom: Color(hex: 0x1C1404),
        plate: Color(hex: 0x0A0702), eye: Color(hex: 0xFFD45A), accent: Color(hex: 0xFF8A3C),
        gold: Color(hex: 0xFFF1B0), warn: Color(hex: 0xFF5A5A),
        text: Color(hex: 0xFFF4D6), dim: Color(hex: 0xB39A62), card: Color(hex: 0x261C07, alpha: 0.75),
        eye2: Color(hex: 0xFF9D1A), effect: .shine)

    static func byId(_ id: String) -> Theme { all.first { $0.id == id } ?? neon }
}

/// 眼睛造型。后三种靠成就解锁（见 Growth.swift），手表和小组件只管画，不判断锁。
/// 单眼核心（core）1.2 起下线：存的 core 启动时改成 visor，各处读到不认识的值也按 visor 画
enum PetStyle: String, CaseIterable, Identifiable {
    case visor, pixel, ring, cat, crt, mecha
    var id: String { rawValue }
    var name: String {
        switch self {
        case .visor: return String(localized: "面罩双眼", bundle: AppLang.bundle)
        case .pixel: return String(localized: "像素 LED", bundle: AppLang.bundle)
        case .ring: return String(localized: "光环眼", bundle: AppLang.bundle)
        case .cat: return String(localized: "猫眼", bundle: AppLang.bundle)
        case .crt: return String(localized: "扫描线", bundle: AppLang.bundle)
        case .mecha: return String(localized: "机甲", bundle: AppLang.bundle)
        }
    }
}

extension PetStyle {
    /// 下线的造型改存成面罩双眼，设置页的选中状态才对得上
    static func migrateStored(_ d: UserDefaults) {
        if d.string(forKey: "petStyle") == "core" { d.set(PetStyle.visor.rawValue, forKey: "petStyle") }
    }
}
