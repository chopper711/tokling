import AppIntents
import Foundation

/// 快捷指令里的「打开挂机屏」：配合"连上充电器"自动化，手机一放上充电座就进 TokenPet
struct OpenStandbyIntent: AppIntent {
    static let title: LocalizedStringResource = "打开挂机屏"
    static let description = IntentDescription("打开 TokenPet；可以直接进简洁模式（全屏只有两只眼睛）。")
    static let openAppWhenRun = true

    @Parameter(title: "简洁模式", default: false)
    var minimal: Bool

    @MainActor
    func perform() async throws -> some IntentResult {
        UserDefaults.standard.set(minimal, forKey: "minimal")
        return .result()
    }
}

struct TokenPetShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: OpenStandbyIntent(),
                    phrases: ["打开\(.applicationName)挂机屏", "\(.applicationName) 挂机"],
                    shortTitle: "打开挂机屏",
                    systemImageName: "eyes")
    }
}
