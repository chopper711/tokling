# 遥控 第三份计划：iOS 端（批准 + 对话）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 手机上能申请遥控、看到并处理电脑上 AI 的待批准、在电脑的项目里发起 Claude Code / Codex 对话并持续聊。

**Architecture:** `ControlCrypto` 做密钥协商和信封；`ControlClient` 管授权状态和所有 `/v1/control/*` 请求；`ControlFeed` 连事件流，持有待批准列表和各对话的消息；界面分三块：设置里的「遥控」页、会话列表里的待批准卡片、对话页。地址和令牌一律从现有的 `HelperClient` 取，不另存。

**Tech Stack:** SwiftUI（iOS 17+）、CryptoKit（X25519、HKDF-SHA256、AES-256-GCM）、XCTest。不加第三方库。

**Spec:** `docs/superpowers/specs/2026-11-26-remote-control-design.md` 第 9 节（iOS 改动）、第 15 节（实现后的协议修订，15.3 是加密）、第 16 节（对话）。**协议的参考实现是 `helper/scripts/fake-phone.ts`：凡是文档没写清的细节，以它的行为为准。** 互通测试向量在 `helper/test/fixtures/control-vectors.json`。

## Global Constraints

- 所有文案、注释用简体中文，硬编码（工程没有本地化），不要翻译腔。
- **不提交 git**，改动留在工作区。不加 Swift Package。
- 改了 `ios/project.yml` 后跑 `cd ios && xcodegen`。新文件放 `ios/TokenPet/` 下会自动收进工程；`Models.swift`、`Sessions.swift`、`Theme.swift` 也被手表和小组件编译，往里加的东西不能依赖 UIKit。新模型放新文件 `Services/ControlModels.swift`，不动这三个文件的现有内容。
- 遥控入口只在小助手 `GET /v1/hello` 的 `caps` 里有 `"control"` 时显示。**不调高** `Snapshot.minHelperVersion`。
- 手机的私钥和协商出的密钥只放钥匙串（`kSecAttrAccessibleAfterFirstUnlock`，不同步 iCloud），按 `PairedHost.id` 存；取消配对时一并删掉。
- 付费：看到待批准、看对话内容免费；点同意 / 拒绝、发起对话、发消息要 Pro（`Pro.Feature.remote`）。只在手机端卡。
- 录屏模式（`Privacy.on`）下，项目名走 `Privacy.project(_:)`，命令和回复正文打码，写法照 `SessionViews.swift`。
- 新的弹窗内容视图加 `.portraitSheet()`（已在竖屏弹窗里再 push / 再弹的不用加）。
- 演示模式（`client.isDemo`）下所有遥控请求都不发，用假数据。
- 编译和测试命令见 `CLAUDE.md`（模拟器 iPhone 17 Pro）。`xcodebuild` 输出很长，重定向到文件只看错误。每个任务结束时 App 能编过、已有的 `StoreTests` 全绿。

## 协议上先定下来的事（所有任务通用）

1. 信封 `{v:1, ts, n, c}`：`ts` 是毫秒整数（`Int64`）；`n` 12 字节随机数、`c` 是密文加 16 字节认证标签，编码方式照 `fake-phone.ts`。附加认证数据是 `dir|METHOD|path|ts`，`path` 是**百分号编码后**的路径、不含查询串；会话 key 里有冒号，编码方式照 `SessionFeed.sessionRequest`。
2. GET 请求的信封明文是 `{}`，整个信封 JSON 做 base64url（不带 `=` 填充）放请求头 `x-tp-env`。POST / DELETE 的信封是请求体。
3. 每次请求、每次重连都重新封信封，不复用。`ts` 用手机时间加 `SessionFeed.clockSkew` 修正。
4. 回复只校验能不能解开（密钥和附加认证数据对），不校验时间窗。
5. 事件序号是约 1.8e12 的整数，一律 `Int64`。首次连接不带 `since`；收到 `resync` 就全量重拉。
6. 顺序：先连事件流，再拉 `approvals` 和 `sessions` 列表，按 id / key 合并，避免中间漏事件。
7. 退到后台主动断开事件流；回前台重连并全量重拉。
8. 错误按回复里的 `code` 处理，中文 `error` 只用来显示：

| code | 处理 |
|---|---|
| `unpaired` | 和现有令牌失效同样处理（提示重新配对） |
| `notGranted`、`badEnvelope` | 删本地密钥，状态回到"未获准" |
| `notEnabled` | 停掉事件流和重试，显示"电脑上没开遥控"；每 30 秒查一次 `GET /v1/control`，开了再连 |
| `expired` | 重新取时间差后重试一次 |
| `replay` | 重新封信封重试一次 |
| `scopeTooLow` | 状态记成"只能批准"，界面引导重新申请"可以对话" |
| `busy`、`cooldown`、`rateLimited`、`notFound`、`badRequest` | 把 `error` 显示给用户，不自动重试 |

9. `GET /v1/control` 只要令牌不要信封。回复里 `granted: false` 时先按"未获准"处理，再看别的字段；`claude.path` 不用。
10. 批准接口回 `{ok:false}` 是 HTTP 200，意思是这条已经被别处处理了：卡片直接消失，不报错。
11. `Approval.kind` 的取值和 `SessionAction.kind` 一样；`quiet` 为真的不震不响。

## File Structure

| 文件 | 责任 |
|---|---|
| `ios/TokenPet/Services/ControlCrypto.swift`（新） | 密钥对、协商、封 / 拆信封、二进制钥匙串读写 |
| `ios/TokenPet/Services/ControlModels.swift`（新） | `Approval`、`ChatItem`、`ManagedChat`、`ControlProject`、`ControlStatus`、`ControlEvent`、`ControlError` |
| `ios/TokenPet/Services/ControlClient.swift`（新） | 授权状态机、申请流程、所有请求 |
| `ios/TokenPet/Services/ControlFeed.swift`（新） | 事件流、待批准和对话的内存状态、提醒 |
| `ios/TokenPet/App/ControlViews.swift`（新） | 设置里的「遥控」页和申请流程 |
| `ios/TokenPet/App/ApprovalViews.swift`（新） | 待批准卡片 |
| `ios/TokenPet/App/ChatViews.swift`（新） | 新对话流程、对话页 |
| `HelperClient.swift`、`SettingsView.swift`、`SessionViews.swift`、`RootView.swift`、`TokenPetApp.swift`、`Entitlements.swift`、`SessionFeed.swift`（改） | 解析 `hello`、入口、接线、`Pro.Feature.remote`、演示数据 |
| `ios/TokenPetTests/ControlCryptoTests.swift`、`ControlModelsTests.swift`（新） | 互通向量、解码 |
| `ios/project.yml`（改） | 把测试向量文件作为测试目标的资源 |

---

### Task 1: 加密（`ControlCrypto`）

**Files:**
- Create: `ios/TokenPet/Services/ControlCrypto.swift`、`ios/TokenPetTests/ControlCryptoTests.swift`
- Modify: `ios/project.yml`（`TokenPetTests` 的 sources 加一条资源 `../helper/test/fixtures/control-vectors.json`，`buildPhase: resources`）、`ios/TokenPet/Services/HelperClient.swift`（只在 `enum Keychain` 里加二进制读写）

**Interfaces:**
- Consumes: 设计 15.3；`helper/src/control/secure.ts`（照它的算法逐步对应）；`control-vectors.json`（先读它的结构）。
- Produces:

```swift
enum ControlDir: String { case req, res, evt }
struct ControlEnvelope: Codable { var v: Int; var ts: Int64; var n: String; var c: String }
struct ControlSecret { let key: SymmetricKey; let code: String }   // code 是 4 位数字
enum ControlCryptoError: Error { case badKey, badEnvelope }
enum ControlCrypto {
    /// 新密钥对。pub 的编码要和小助手 enroll 接口收的一样（照 fake-phone.ts）
    static func newKeyPair() -> (priv: Data, pub: String)
    static func derive(myPriv: Data, helperPub: String, phonePub: String) throws -> ControlSecret
    static func seal(_ plain: Data, key: SymmetricKey, dir: ControlDir, method: String, path: String, now: Date) throws -> ControlEnvelope
    static func open(_ env: ControlEnvelope, key: SymmetricKey, dir: ControlDir, method: String, path: String) throws -> Data
    /// GET 用：信封 JSON 的 base64url，不带填充
    static func header(_ env: ControlEnvelope) -> String
}
extension Keychain {
    static func getData(_ account: String) -> Data?
    static func setData(_ value: Data, for account: String)
    // 账户名约定：私钥 "control.priv.<hostId>"，密钥 "control.key.<hostId>"
}
```

- [ ] **Step 1: 写失败的测试**
  - 用 `control-vectors.json` 的每一组：`derive` 出的密钥和 4 位数字与向量一致；`open` 能解开向量里小助手封的信封；`seal` 用向量给的时间和随机数（给 `seal` 留一个只在测试里用的随机数注入口）得到与向量逐字节相同的信封。
  - `open`：改一个字节的密文、换 `dir`、换 `path`、换 `method` → 都抛 `badEnvelope`。
  - `header` 的输出没有 `=`、`+`、`/`，解回来和原信封相等。
  - `Keychain.setData` / `getData` 往返；`Keychain.delete` 之后读不到。
- [ ] **Step 2～4: 确认失败 → 实现 → 测试通过**（跑测试：`CLAUDE.md` 里模拟器那条命令末尾换成 `test`）

---

### Task 2: 模型和客户端（`ControlModels`、`ControlClient`）

**Files:**
- Create: `ios/TokenPet/Services/ControlModels.swift`、`ios/TokenPet/Services/ControlClient.swift`、`ios/TokenPetTests/ControlModelsTests.swift`
- Modify: `ios/TokenPet/Services/HelperClient.swift`（解析 `GET /v1/hello` 的 `caps` 存成 `@Published private(set) var caps: Set<String>`，每次找到电脑时刷新；`unpair()` 时调 `ControlClient` 清密钥）、`ios/TokenPet/App/TokenPetApp.swift`（创建并注入）

**Interfaces:**
- Consumes: Task 1；`helper/src/types.ts` 里的 `Approval`、`ChatItem`、`ManagedSession`、`ControlEvent`、`ControlErrorCode`（字段名一一对应，日期是字符串）；`helper/src/control/index.ts` 和 `chat-routes.ts` 的各接口回复形状；`fake-phone.ts` 的申请流程。
- Produces:

```swift
struct Approval: Codable, Identifiable, Equatable { /* 同 types.ts */ }
struct ChatItem: Codable, Identifiable, Equatable { var id: Int { n } /* 同 types.ts */ }
struct ManagedChat: Codable, Identifiable, Equatable { var id: String { key } /* 同 ManagedSession */ }
struct ControlProject: Codable, Identifiable, Equatable { var id: String; var name: String; var lastUsedAt: String? }
struct ToolInfo: Codable, Equatable { var installed: Bool; var version: String? }
enum ControlScope: String, Codable { case approve, full }
enum ControlEvent { case approvalAdd(Approval), approvalRemove(id: String), chat(key: String, item: ChatItem), chatState(key: String, running: Bool, title: String?), resync, unknown }  // 带 seq: Int64；解码照 types.ts 的实际形状
struct ControlError: Error { var code: String?; var message: String; var status: Int }

@MainActor final class ControlClient: ObservableObject {
    enum State: Equatable { case unsupported, off, notGranted, enrolling(code: String), granted(ControlScope) }
    @Published private(set) var state: State
    @Published private(set) var tools: [String: ToolInfo]
    @Published private(set) var lastError: String?
    init(helper: HelperClient)
    func refreshStatus() async                         // GET /v1/control；caps 里没有 control 时是 unsupported
    func enroll(scope: ControlScope) async             // 申请 → 显示数字 → 轮询到有结果；可取消
    func cancelEnroll()
    func revoke() async                                // 手机这边放弃授权：删本地密钥
    func forgetKeys(hostId: String)
    // 以下都走信封；失败抛 ControlError，并按"协议上先定下来的事"第 8 条更新 state
    func approvals() async throws -> [Approval]
    func decide(_ id: String, _ decision: String) async throws -> Bool      // allow / deny / allowSession；false = 已被别处处理
    func projects() async throws -> [ControlProject]
    func chats() async throws -> [ManagedChat]
    func startChat(tool: String, projectId: String, mode: String, text: String) async throws -> ManagedChat
    func send(_ key: String, text: String, clientMsgId: String) async throws
    func interrupt(_ key: String) async throws
    func deleteChat(_ key: String) async throws
    func items(_ key: String, after: Int?) async throws -> (items: [ChatItem], last: Int)
    /// 给 ControlFeed 用：封好信封的事件流 / 长轮询请求
    func eventsRequest(since: Int64?, poll: Bool) -> URLRequest?
    func openEvent(_ data: Data, path: String) throws -> ControlEvent
}
```

- [ ] **Step 1: 写失败的测试**（`ControlModelsTests`）
  - 把 `types.ts` 里每种类型各造一段小助手会发的 JSON（照 `helper/test/control-*.test.ts` 里的断言抄真实形状）→ 解码成功，可选字段缺省不崩；未知的事件 `type` 解成 `.unknown`；`seq` 取 1.8e12 量级不溢出。
  - 错误回复 `{error, code}` → `ControlError.code` 对。
- [ ] **Step 2: 实现模型和客户端**。请求的公共部分（封信封、发、拆回复、按 `code` 处理）写成一个私有方法，各接口只是一行调用。`enroll` 的轮询状态和 404 的处理照 `fake-phone.ts`。演示模式下各方法返回空或抛"演示模式"错误，不发请求。
- [ ] **Step 3: 端到端冒烟**：`cd helper && TOKENPET_HOME=<临时目录> TOKENPET_PORT=47699 bun run src/cli.ts serve` 起一个临时小助手，手工不做，改由控制者在全部任务完成后统一验证；本任务只要求编译通过、单元测试通过。
- [ ] **Step 4: 编译 + 测试通过**

---

### Task 3: 事件流和状态（`ControlFeed`）

**Files:**
- Create: `ios/TokenPet/Services/ControlFeed.swift`
- Modify: `ios/TokenPet/App/TokenPetApp.swift`（创建、注入、`scenePhase` 变化时调 `pause()` / `resume()`）

**Interfaces:**
- Consumes: Task 2；`SessionFeed.swift` 的 `run / stream / poll / resync` 结构（照它写：SSE 失败累计 3 次改长轮询，正常结束等 2 秒重连）；`Haptics`、`SessionAlerts` 的开关。
- Produces:

```swift
@MainActor final class ControlFeed: ObservableObject {
    @Published private(set) var approvals: [Approval]             // 按 createdAt 排
    @Published private(set) var chats: [ManagedChat]              // 按 updatedAt 新的在前
    @Published private(set) var items: [String: [ChatItem]]       // 只保留打开过的对话
    @Published private(set) var connected: Bool
    init(client: ControlClient)
    func start(); func pause(); func resume()
    func open(_ key: String) async          // 进对话页：拉全量消息，之后靠事件增量
    func close(_ key: String)               // 离开对话页：丢掉内存里的消息
    func decide(_ a: Approval, _ decision: String) async -> String?   // nil 成功（包括已被处理）；否则是给用户看的错误。成功后立刻从列表里拿掉，不等事件
    func send(_ key: String, _ text: String) async -> String?         // 自己生成 clientMsgId；先乐观插入一条，事件回来时按 clientMsgId 去重
    func startChat(tool: String, projectId: String, mode: String, text: String) async -> Result<ManagedChat, ControlError>
    func interrupt(_ key: String) async; func delete(_ key: String) async
}
```

- 只在 `client.state` 是 `.granted` 时连；状态变了自动起停。`chat` 事件的同一个 `n` 再来一次是更新（`activity` 状态变化），按 `n` 替换。
- 新的待批准到达（不是 `quiet`、不是首次全量拉到的）：`Haptics` 震一下加系统声音 1007，受 `SessionAlerts` 里 `needsAction` 那组开关控制。
- 演示模式：不连，由 Task 7 喂假数据（留一个 `func demo(approvals:chats:items:)`）。

- [ ] **Step 1: 实现**
- [ ] **Step 2: 给合并逻辑写单元测试**（把"事件 → 状态"的合并抽成不依赖网络的纯函数再测）：add / remove；同一个 `n` 的替换；乐观插入后事件回来不重复；`resync` 后以全量为准；先到的事件和后到的全量列表合并不丢不重。
- [ ] **Step 3: 编译 + 测试通过**

---

### Task 4: 设置里的「遥控」页

**Files:**
- Create: `ios/TokenPet/App/ControlViews.swift`
- Modify: `ios/TokenPet/App/SettingsView.swift`（`Section("电脑")` 已配对分支里、`helperNotice` 之后加 `NavigationLink("遥控")`，右侧显示当前状态；`caps` 没有 `control` 时不显示）、`ios/Shared/Entitlements.swift`（`Pro.Feature` 加 `.remote = "遥控电脑上的 AI"`，`symbol` 补一个）

**Interfaces:**
- Consumes: Task 2、3；`PairingView` 的写法（原生 `Form` / `Section`）。
- Produces: `struct ControlSettingsView: View`（`init(client: ControlClient, feed: ControlFeed)`）

各状态下的内容（文案照写）：

- `off`：说明"电脑上还没打开遥控。在电脑的 TokenPet 面板里打开「遥控」，再回来这里。"，一个「重新检查」。
- `notGranted`：两段说明——"遥控可以让你在手机上批准电脑上 AI 要做的操作，也可以直接在手机上让电脑里的 Claude Code 或 Codex 干活。" 和 "申请后电脑上会弹出确认框，核对数字再点允许。"；两个按钮：「申请：可以对话（推荐）」（`full`）、「申请：只批准」（`approve`）。
- `enrolling(code)`：大号显示 4 位数字，"在电脑上核对这个数字，然后点「允许」"，转圈，「取消」。
- `granted(scope)`：`LabeledContent("状态", "已连接" / "连接中…")`；`LabeledContent("权限", "可以对话" / "只能批准")`；`approve` 时一个「升级为可以对话」；电脑上装了哪些（"Claude Code 2.1.332" / "Codex 没装"）；「不再遥控这台电脑」（带确认）。
- 页脚："电脑上随时可以在 TokenPet 面板里收回。手机和电脑之间的内容是加密的。"
- 申请和「升级」要 Pro：没解锁时走 `openPaywall()` 那套写法。

- [ ] **Step 1: 实现并编译通过**
- [ ] **Step 2: 模拟器里看一眼**：未配对时没有入口；用启动参数造不出已配对状态的话，在报告里写明哪些状态没看到，不要为了看界面去改逻辑。

---

### Task 5: 待批准卡片

**Files:**
- Create: `ios/TokenPet/App/ApprovalViews.swift`
- Modify: `ios/TokenPet/App/SessionViews.swift`（`SessionsSheet` 的 `List` 最前面加"等你批准"分区；`SessionBar` 有待批准时显示"N 个操作等你批准"并用 `theme.warn`；`SessionDetail` 里如果这个会话有待批准，顶部显示同一张卡片）、`ios/TokenPet/App/RootView.swift`（把 `ControlFeed` 传下去）

**Interfaces:**
- Consumes: Task 3 的 `approvals`、`decide`。
- Produces: `struct ApprovalCard: View`（`init(approval: Approval, feed: ControlFeed)`）

- 卡片：第一行工具色圆点 + 项目名 + `title`；下面等宽字体显示 `detail`（最多 6 行，点开看全部）；有 `expiresAt` 的显示倒计时；按钮「同意」「拒绝」，`canAllowForSession` 为真时多一个「这次会话都同意」（放在菜单里，不和「同意」并排）。
- 点了按钮：按钮变转圈；成功后卡片消失；失败在卡片下方显示错误。
- 没解锁 Pro：卡片照常显示，点按钮弹付费页。
- 录屏模式：`detail` 换成"（录屏模式下不显示）"。
- `choices` 有值的卡片（选项题）：不显示同意 / 拒绝，写一行"这个要在电脑上选"。

- [ ] **Step 1: 实现并编译通过**
- [ ] **Step 2: 用 SwiftUI 预览或演示数据确认三种卡片（普通、可整会话同意、选项题）都能渲染**，截图路径写进报告。

---

### Task 6: 对话

**Files:**
- Create: `ios/TokenPet/App/ChatViews.swift`
- Modify: `ios/TokenPet/App/SessionViews.swift`（`SessionsSheet` 工具栏左上角加"新对话"按钮；"会话"分区前加"手机发起的对话"分区，列 `feed.chats`）

**Interfaces:**
- Consumes: Task 3。
- Produces: `struct NewChatView: View`、`struct ChatView: View`（`init(chat: ManagedChat, feed: ControlFeed)`）

- 入口条件：`client.state == .granted(.full)` 才显示"新对话"和对话分区；是 `.granted(.approve)` 时"新对话"点了提示去设置里升级；别的状态不显示。
- `NewChatView`（从 `SessionsSheet` push）：选工具（Claude Code / Codex，没装的置灰并写"电脑上没装"）→ 选项目（`projects()`，带"最近用过"的时间；空的时候写"电脑上还没有可用的项目。在电脑的 TokenPet 面板里添加文件夹。"）→ 权限（"每一步都问我" = `ask`，"改文件不用问，运行命令问我" = `edits`，默认前者）→ 多行输入框写第一句话 →「开始」。成功后直接进 `ChatView`。上次选的工具、项目、权限记在 `@AppStorage`。
- `ChatView`：消息列表（`user` 靠右气泡；`assistant` 靠左，正文支持 Markdown 的基本渲染——用 `AttributedString(markdown:)`，失败退回纯文本；`activity` 一行小字带图标，`running` 转圈、`error` / `denied` 用 `theme.warn`；`system` 居中灰字）；这个对话的待批准用 `ApprovalCard` 插在列表末尾；底部输入框 + 发送，AI 在跑时发送键旁边多一个「停」；新消息到达自动滚到底（用户往上翻了就不滚）；标题是对话标题，副标题"项目名 · 工具名"；右上角菜单里「删除对话」（带确认）。
- 进页面 `feed.open(key)`，离开 `feed.close(key)`。
- 发消息、开始要 Pro。
- 录屏模式：正文打码。

- [ ] **Step 1: 实现并编译通过**
- [ ] **Step 2: 用演示数据或预览确认各类消息渲染**，截图路径写进报告。

---

### Task 7: 演示数据和收尾

**Files:**
- Modify: `ios/TokenPet/Services/SessionFeed.swift`（`runDemo()` 里那段 `needsAction / permission` 场景开始时往 `ControlFeed.demo` 喂一条待批准，结束时拿掉）、`ios/TokenPet/Services/ControlFeed.swift`、`ControlClient.swift`（演示模式下 `state` 是 `.granted(.full)`、有一个假对话和六七条假消息、假的项目清单；点同意 / 拒绝只在本地拿掉卡片；发消息后 1.5 秒回一句"这是演示。连上电脑后，这里是 Claude Code 或 Codex 的真实回复。"）、`CLAUDE.md`（结构里 iOS 那一条加一句遥控代码在哪）

- [ ] **Step 1: 实现**
- [ ] **Step 2: 模拟器启动参数 `-demoSessions 1 -pro.override 1` 跑起来**，截四张图（会话列表里的待批准卡片、对话页、新对话流程、设置里的遥控页；截图是竖屏，按 `CLAUDE.md` 的说明转），路径写进报告。
- [ ] **Step 3: 全量编译 + 测试通过；手表和小组件目标也要编过**（`-scheme TokenPetWatch` 用手表模拟器，没有就写明没验）。

真机对真实小助手的端到端（申请、批准、两家对话）由控制者来做。
