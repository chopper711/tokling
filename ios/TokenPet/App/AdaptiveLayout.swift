import SwiftUI

/// 首页排版：只看窗口实际的宽高，不看设备方向。
/// 横放、Duo 半开立着时窗口明显偏宽，宠物在左、面板在右；
/// 竖着拿、Duo 内屏接近方形时上下排，宠物在上、面板在下。
enum HomeLayout: Equatable {
    case wide, tall

    /// 宽至少是高的这么多倍才算宽屏。接近方形的窗口左右排会把两边都挤窄，所以留点余量
    static let wideRatio: CGFloat = 1.15

    static func of(_ size: CGSize) -> HomeLayout {
        // 还没量到尺寸时按宽屏，和原来的样子一致
        guard size.width > 0, size.height > 0 else { return .wide }
        return size.width >= size.height * wideRatio ? .wide : .tall
    }

    /// 左右排时宠物区占的宽度比例
    static let petWidthShare: CGFloat = 0.48

    /// 上下排时宠物区占的高度比例：窗口越接近方形，面板越需要高度，宠物让一点
    static func petHeightShare(_ size: CGSize) -> CGFloat {
        guard size.width > 0, size.height > 0 else { return 0.42 }
        let ratio = size.height / size.width // 竖屏手机约 1.9，Duo 内屏约 1.1
        return min(0.44, max(0.38, 0.38 + (ratio - 1.1) * 0.075))
    }
}

/// 弹窗排版：横屏或大窗口时，内容收成居中的一栏，两边留白，不把表单拉得老长
enum SheetLayout {
    /// 内容栏最宽这么多
    static let maxContentWidth: CGFloat = 560

    /// 左右各要多留的边距（加在系统安全区上面）；窗口不够宽时为 0
    static func sideInset(width: CGFloat) -> CGFloat {
        guard width > maxContentWidth else { return 0 }
        return ((width - maxContentWidth) / 2).rounded(.down)
    }

    /// 滚动内容的左右边距。width 是连安全区在内的整个弹窗宽度，safe 是一侧安全区（取左右较大的）。
    /// 窗口不宽时返回 nil，用系统默认，竖屏一点不变；宽时内容收成居中一栏，但离安全区至少 20
    static func scrollMargin(width: CGFloat, safe: CGFloat) -> CGFloat? {
        let side = sideInset(width: width)
        return side > 0 ? max(side, safe + 20) : nil
    }
}

/// 弹窗通用修饰：宽窗口里滚动内容居中、限宽。
/// 列表和表单的底色照样铺满整个弹窗，只有内容往中间收。
/// 里面嵌的横向滚动条要加 `.defaultScrollMargins()`，不然也会被一起往里推
struct AdaptiveSheet: ViewModifier {
    @State private var margin: CGFloat?

    func body(content: Content) -> some View {
        content
            .contentMargins(.horizontal, margin, for: .scrollContent)
            .onGeometryChange(for: CGFloat?.self) { g in
                // 内容边距从弹窗边缘算起（含安全区），所以宽度也连安全区一起量
                let safe = max(g.safeAreaInsets.leading, g.safeAreaInsets.trailing)
                return SheetLayout.scrollMargin(width: g.size.width + g.safeAreaInsets.leading + g.safeAreaInsets.trailing, safe: safe)
            } action: { margin = $0 }
    }
}

extension View {
    /// 弹窗的通用排版（横竖屏都能用，不转屏）
    func adaptiveSheet() -> some View { modifier(AdaptiveSheet()) }

    /// 弹窗里嵌的横向滚动条用回系统默认边距，不跟着弹窗往中间收
    func defaultScrollMargins() -> some View { contentMargins(.horizontal, 0, for: .scrollContent) }
}
