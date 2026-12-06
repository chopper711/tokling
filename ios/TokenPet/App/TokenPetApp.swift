import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

#if os(iOS)
/// 允许的方向：横左、横右、竖着都行，倒过来不要。
/// 界面不跟方向走，只按窗口实际宽高排版（见 HomeLayout），所以这里不再临时转屏
enum OrientationLock {
    static let mask: UIInterfaceOrientationMask = .allButUpsideDown
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        OrientationLock.mask
    }
}
#endif

@main
struct TokenPetApp: App {
    #if os(iOS)
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    #endif
    @StateObject private var client: HelperClient
    /// 遥控：授权状态和 /v1/control/* 请求，跟着 client 找到的电脑走
    @StateObject private var control: ControlClient
    /// 遥控事件流：待批准和对话的内存状态，批准卡片和对话页只读它
    @StateObject private var controlFeed: ControlFeed
    @Environment(\.scenePhase) private var phase
    /// 界面语言：设置里换了语言，整棵界面按新语言重建
    @ObservedObject private var lang = AppLang.State.shared

    init() {
        AppLang.install() // 最先做：之后查到的文字都按设置里选的语言
        PetStyle.migrateStored(.standard) // 单眼核心下线：在任何 @AppStorage("petStyle") 读之前改掉
        let c = HelperClient()
        _client = StateObject(wrappedValue: c)
        let ctl = ControlClient(helper: c)
        _control = StateObject(wrappedValue: ctl)
        _controlFeed = StateObject(wrappedValue: ControlFeed(client: ctl))
    }

    var body: some Scene {
        WindowGroup {
            // 调试/拍素材：启动参数 -moodSheet YES 直接显示全部表情
            if UserDefaults.standard.bool(forKey: "moodSheet") {
                MoodSheetView()
            } else {
                // 外面套一层 ZStack：换语言只重建里面，下面的 onAppear 不会再跑一遍
                ZStack {
                    RootView(client: client)
                        .environment(\.locale, AppLang.locale)
                        .id(lang.lang)
                }
                    .environmentObject(control)
                    .environmentObject(controlFeed)
                    .onAppear {
                        setAwake(true)
                        controlFeed.start()
                        #if DEBUG
                        CPUMeter.startIfAsked()
                        #endif
                    }
                    .onChange(of: phase) { _, p in
                        setAwake(p == .active)
                        // 退到后台断开事件流，回前台重连并全量重拉
                        if p == .background { controlFeed.pause() }
                        if p == .active { controlFeed.resume() }
                    }
                    .onChange(of: lang.lang) { _, _ in
                        // 换了语言：事件流断开重连（新连接带新的 Accept-Language），全量重拉
                        controlFeed.pause()
                        if phase == .active { controlFeed.resume() }
                    }
            }
        }
    }

    /// 前台时不锁屏，这就是"常亮"
    private func setAwake(_ on: Bool) {
        #if canImport(UIKit)
        UIApplication.shared.isIdleTimerDisabled = on
        #endif
    }
}

#if DEBUG
/// 调试用：启动参数 -cpuMeter 1 时每 10 秒在控制台打印一次本进程的 CPU 占用（用户态 + 内核态），量耗电时对比用
enum CPUMeter {
    private static var started = false

    static func startIfAsked() {
        guard UserDefaults.standard.bool(forKey: "cpuMeter"), !started else { return }
        started = true
        Thread.detachNewThread {
            var last = (cpu: used(), wall: Date())
            while true {
                Thread.sleep(forTimeInterval: 10)
                let now = (cpu: used(), wall: Date())
                let pct = (now.cpu - last.cpu) / now.wall.timeIntervalSince(last.wall) * 100
                print(String(format: "CPUMETER %.1f%%", pct))
                last = now
            }
        }
    }

    private static func used() -> Double {
        var r = rusage()
        getrusage(RUSAGE_SELF, &r)
        func s(_ t: timeval) -> Double { Double(t.tv_sec) + Double(t.tv_usec) / 1e6 }
        return s(r.ru_utime) + s(r.ru_stime)
    }
}
#endif
