import SwiftUI

/// 宠物画面 + 触摸识别。单击、双击、连点、长按、拖动、来回摸都在这里分辨
struct PetView: View {
    let brain: PetBrain
    let theme: Theme
    let style: PetStyle
    var fps: Double = 60
    var minimal = false
    var accessory: Accessory = .none
    var pure = false
    /// 每次手指按下时通知外面（纯净版用来临时露出返回按钮）
    var onTouch: (() -> Void)? = nil
    /// 两指轻点（静音 30 分钟 / 取消静音）
    var onTwoFingerTap: (() -> Void)? = nil

    @State private var downAt: Date?
    @State private var downPoint: CGPoint = .zero
    @State private var isDrag = false
    @State private var isLongPress = false
    @State private var longPressTask: Task<Void, Never>?
    /// 这次触摸里落下了第二根手指：单指的点、长按都不算
    @State private var twoFinger = false

    var body: some View {
        GeometryReader { geo in
            let size = geo.size
            TimelineView(.animation(minimumInterval: 1 / fps)) { tl in
                Canvas { ctx, sz in
                    let frame = brain.step(to: tl.date.timeIntervalSinceReferenceDate)
                    PetRenderer.draw(&ctx, size: sz, f: frame, theme: theme, style: style, minimal: minimal, accessory: accessory, pure: pure)
                }
            }
            .contentShape(Rectangle())
            #if os(iOS)
            .background(TwoFingerTapCatcher(
                onSecondFinger: {
                    twoFinger = true
                    longPressTask?.cancel()
                    if isLongPress { brain.touchUp(isDrag: true, wasLongPress: false); isLongPress = false }
                },
                onTap: { onTwoFingerTap?() }
            ))
            #endif
            .gesture(
                DragGesture(minimumDistance: 0, coordinateSpace: .local)
                    .onChanged { v in onChanged(v, size: size) }
                    .onEnded { _ in onEnded() }
            )
        }
    }

    /// 把屏幕坐标换成以宠物中心为原点、按宠物半宽归一化的坐标
    private func norm(_ p: CGPoint, _ size: CGSize) -> CGPoint {
        let unit = PetRenderer.petUnit(size, minimal: minimal)
        return CGPoint(x: (p.x - size.width / 2) / unit, y: (p.y - size.height / 2) / unit)
    }

    private func onChanged(_ v: DragGesture.Value, size: CGSize) {
        let p = norm(v.location, size)
        if downAt == nil {
            onTouch?()
            downAt = Date()
            downPoint = v.location
            isDrag = false
            isLongPress = false
            brain.touchDown(at: p)
            longPressTask?.cancel()
            longPressTask = Task { @MainActor in
                try? await Task.sleep(nanoseconds: 450_000_000)
                guard !Task.isCancelled, downAt != nil, !isDrag else { return }
                isLongPress = true
                brain.longPressBegan()
            }
            return
        }
        if twoFinger { return }
        let moved = hypot(v.location.x - downPoint.x, v.location.y - downPoint.y)
        if !isDrag && !isLongPress && moved > 12 {
            isDrag = true
            longPressTask?.cancel()
        }
        brain.touchMoved(to: p, isDrag: isDrag || isLongPress)
    }

    private func onEnded() {
        longPressTask?.cancel()
        // 两指点的时候第一根手指也会走到这里：当成拖动收尾，不触发单击的反应
        brain.touchUp(isDrag: isDrag || twoFinger, wasLongPress: isLongPress && !twoFinger)
        twoFinger = false
        downAt = nil
        isDrag = false
        isLongPress = false
    }
}

#if os(iOS)
/// 两指轻点识别。SwiftUI 在 iOS 17 上拿不到手指数，所以挂一个 UIKit 识别器到窗口上，
/// 只认落在这块区域里、且上面没有弹出页面的两指轻点；不拦触摸，单指的点按拖动照常交给 SwiftUI
private struct TwoFingerTapCatcher: UIViewRepresentable {
    var onSecondFinger: () -> Void
    var onTap: () -> Void

    func makeUIView(context: Context) -> CatcherView {
        let v = CatcherView()
        v.isUserInteractionEnabled = false
        v.backgroundColor = .clear
        return v
    }

    func updateUIView(_ v: CatcherView, context: Context) {
        v.recognizer.onSecondFinger = onSecondFinger
        v.recognizer.onTap = onTap
    }

    final class CatcherView: UIView, UIGestureRecognizerDelegate {
        let recognizer = TwoFingerTapRecognizer()

        override func willMove(toWindow newWindow: UIWindow?) {
            super.willMove(toWindow: newWindow)
            window?.removeGestureRecognizer(recognizer)
            guard let newWindow else { return }
            recognizer.delegate = self
            newWindow.addGestureRecognizer(recognizer)
        }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

        func gestureRecognizer(_ g: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
            guard window?.rootViewController?.presentedViewController == nil, !isHidden, alpha > 0.01 else { return false }
            return bounds.contains(touch.location(in: self))
        }
    }
}

/// 两根手指 0.25 秒内先后落下、都没怎么移动、0.6 秒内全部抬起，算一次两指轻点
final class TwoFingerTapRecognizer: UIGestureRecognizer {
    var onSecondFinger: (() -> Void)?
    var onTap: (() -> Void)?

    private var starts: [ObjectIdentifier: CGPoint] = [:]
    private var down = 0
    private var maxDown = 0
    private var firstAt: TimeInterval = 0

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        addTarget(self, action: #selector(fired))
    }

    convenience init() { self.init(target: nil, action: nil) }

    @objc private func fired() { if state == .ended { onTap?() } }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if down == 0 { firstAt = event.timestamp }
        for t in touches { starts[ObjectIdentifier(t)] = t.location(in: view) }
        down += touches.count
        maxDown = max(maxDown, down)
        if maxDown > 2 || event.timestamp - firstAt > 0.25 { state = .failed; return }
        if maxDown == 2 { onSecondFinger?() }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        for t in touches {
            if let s = starts[ObjectIdentifier(t)], hypot(t.location(in: view).x - s.x, t.location(in: view).y - s.y) > 24 {
                state = .failed
                return
            }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        down -= touches.count
        guard down <= 0 else { return }
        state = maxDown == 2 && event.timestamp - firstAt < 0.6 ? .ended : .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        down -= touches.count
        if down <= 0 { state = .failed }
    }

    override func reset() {
        super.reset()
        starts = [:]
        down = 0
        maxDown = 0
    }
}
#endif
