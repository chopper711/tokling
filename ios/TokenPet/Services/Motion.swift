import CoreMotion
import Foundation

/// 手机倾斜（让宠物往低处看）和摇晃（头晕）
final class MotionSensor {
    #if os(iOS)
    private let manager = CMMotionManager()
    #endif
    private let queue = OperationQueue()
    private var lastShake = Date.distantPast
    private var shakeEnergy = 0.0
    private var baseX = 0.0
    private var baseZ = 0.0
    private var hasBase = false

    /// 倾斜量，-1...1，屏幕坐标：x 往右为正，y 往下为正
    private(set) var tilt = CGPoint.zero
    var onShake: (() -> Void)?

    func start() {
        #if os(iOS)
        guard manager.isDeviceMotionAvailable, !manager.isDeviceMotionActive else { return }
        manager.deviceMotionUpdateInterval = 1.0 / 30
        queue.maxConcurrentOperationCount = 1
        manager.startDeviceMotionUpdates(to: queue) { [weak self] m, _ in
            guard let self, let m else { return }
            self.handle(m)
        }
        #endif
    }

    func stop() {
        #if os(iOS)
        manager.stopDeviceMotionUpdates()
        #endif
    }

    /// 手机怎么拿着：决定重力的哪个分量算屏幕的"左右"
    private enum Pose { case portEast, portWest, upright }
    private var pose: Pose?

    private func handle(_ m: CMDeviceMotion) {
        // 横着拿时手机的 y 轴是屏幕的水平方向，竖着拿时是 x 轴；z 轴垂直屏幕。
        // 支架上的手机本身就是斜的，所以跟一条慢慢跟随的"基准姿态"比，只对变化做反应，放久了眼睛会回正
        let g = m.gravity
        // 哪个分量明显更大才换姿势，免得在 45° 附近来回跳；换了姿势基准重来，眼睛不会猛地一甩
        let next: Pose? = abs(g.y) > abs(g.x) + 0.25 ? .upright
            : abs(g.x) > abs(g.y) + 0.25 ? (g.x < 0 ? .portEast : .portWest) : nil
        if let next, next != pose { pose = next; hasBase = false }
        let sx: Double
        switch pose ?? .portWest {
        case .portEast: sx = -g.y // 充电口在右边
        case .portWest: sx = g.y
        case .upright: sx = g.x
        }
        let sz = g.z
        if !hasBase {
            baseX = sx
            baseZ = sz
            hasBase = true
        }
        baseX += (sx - baseX) * 0.008
        baseZ += (sz - baseZ) * 0.008
        let nt = CGPoint(x: max(-1, min(1, (sx - baseX) * 3)), y: max(-1, min(1, (baseZ - sz) * 3)))
        DispatchQueue.main.async { self.tilt = nt }

        // 摇晃：用户加速度的能量累积超过阈值
        let a = m.userAcceleration
        let mag = sqrt(a.x * a.x + a.y * a.y + a.z * a.z)
        shakeEnergy = shakeEnergy * 0.85 + (mag > 1.1 ? mag : 0)
        if shakeEnergy > 5, Date().timeIntervalSince(lastShake) > 2 {
            lastShake = Date()
            shakeEnergy = 0
            DispatchQueue.main.async { self.onShake?() }
        }
    }
}
