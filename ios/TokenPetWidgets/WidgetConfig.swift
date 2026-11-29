import AppIntents
import WidgetKit

/// 小组件可以钉住某一家服务（参考 CodexBar 的 provider-pinned widget）。
/// 长按小组件 → 编辑小组件 → 看哪一家；不选就是“最紧张的那家”
struct ProviderEntity: AppEntity {
    let id: String
    let name: String

    static var typeDisplayRepresentation: TypeDisplayRepresentation = "服务"
    static var defaultQuery = ProviderQuery()
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

struct ProviderQuery: EntityQuery {
    /// 手机 App 最近一次写进 App Group 的服务（已经按“服务显示和顺序”过滤排好）
    private func all() -> [ProviderEntity] {
        let snap = SharedStore.load() ?? DemoData.snapshot()
        return snap.providers.filter { !$0.isBalance && !$0.windows.isEmpty }.map { ProviderEntity(id: $0.id, name: $0.name) }
    }

    func entities(for identifiers: [String]) async throws -> [ProviderEntity] {
        let list = all()
        // 已经藏起来的服务也要能认出来，免得配置被清空
        return identifiers.map { id in list.first { $0.id == id } ?? ProviderEntity(id: id, name: id) }
    }

    func suggestedEntities() async throws -> [ProviderEntity] { all() }
}

struct PetWidgetIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "TokenPet 小组件"
    static var description = IntentDescription("选这个小组件盯着哪一家服务。不选就自动显示最紧张的那家。")

    @Parameter(title: "看哪一家")
    var provider: ProviderEntity?
}
