# AI 变装 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal：** iOS 1.2 上线付费“AI 变装”（电脑上哪个 AI 在干活，宠物就换成那家的装扮），眼睛选择器改成滑动卡片，iOS 和安卓同时下线单眼核心。

**Architecture：** 变装是叠在任意双眼造型上的一层：`CosplayPair`（左右眼各一家工具）由手机按会话和遥控对话算出来，传给 `PetRenderer.draw`；渲染器按工具换颜色、加配件、改神态。付费权益从 `skins` 换成 `cosplay`，成就奖励不再能买。手表收手机算好的 `CosplayPair`，灵动岛只按主角会话那一家画简化版。

**Tech Stack：** SwiftUI（iOS 17+，watchOS），StoreKit 2，XcodeGen；安卓 Kotlin + Compose。

**Spec：** `docs/superpowers/specs/2026-12-03-ai-cosplay-design.md`

## Global Constraints

- 不出现任何真人形象或各家 AI 的商标图形，装扮只借颜色和气质。
- 工具颜色：claude `#FF8A3D`、codex `#2EE6C9`、antigravity `#8B7CFF`、grok `#E8E8E8`、cursor `#4C8DFF`；未知工具用 `AgentToolCache.colorHex(id)`，再没有就用主题 `eye` 色，只换颜色不加配件。
- 商品 ID `com.tokling.ios.cosplay`，非消耗型，价格 $2.99（只在 App Store Connect 和 `Products.storekit` 里，代码不写死）。
- 付费只解锁变装，不解锁任何成就奖励。
- 主屏一直在动的东西不用 `repeatForever` 或 `.animation` 时间表；新增动画都走现有 `PetBrain` / `PetFrame` 的时间驱动。
- 安卓只做单眼核心下线和选择器改版，不做变装，旧的 skins 付费代码原样关着。
- 所有注释、文案用简体中文；新文案进 `Shared/Localizable.xcstrings`（安卓进 strings.xml），英文翻译一起补。
- 提交信息中英双语，按主题拆提交。

## Review Focus

1. 两家工具同时干活，其中一家停下：左右眼要稳定，不能每次刷新左右互换（Task 3 测试 `testPairIsStableWhenOneStops`）。
2. 所有会话回到 idle：变装要多留一会儿让“完成”庆祝表情演完，而不是立刻消失；退款后立刻失效（Task 3 `testLingersAfterIdle`、Task 2 `testRefundRemovesCosplay`）。
3. 同一个 Claude 会话既在 `SessionFeed` 又在 `ControlFeed.chats`（电脑会话接到手机上）：只算一家，不能左右眼都是 Claude（Task 3 `testDedupesSameTool`）。
4. 老用户存的 `petStyle == "core"`，以及手表 / 小组件收到 `"core"`：都画成面罩双眼，设置页选中状态对得上（Task 1 `testCoreMigratesToVisor`）。
5. 灵动岛旧版本存下来的 `ContentState` 没有 `cosplay` 字段：解码不能失败，按没买处理（Task 6 `testOldContentStateDecodes`）。

---

### Task 1：iOS 下线单眼核心

**Files:**
- Modify: `ios/TokenPet/App/Theme.swift:113-127`（删 `.core`，加迁移）
- Modify: `ios/TokenPet/Pet/PetRenderer.swift`（删 `case .core`、`drawCore`、`style != .core` 特判）
- Modify: `ios/TokenPet/Pet/Accessory.swift:31-32`（删 `.core` 定位特判）
- Modify: `ios/Shared/MiniEyes.swift`（删 `"core"` 分支和 `core(d:color:)`）
- Modify: `ios/TokenPet/App/TokenPetApp.swift` 或 App 启动入口（调用迁移）
- Test: `ios/TokenPetTests/GrowthRewardTests.swift`

**Interfaces:**
- Produces: `extension PetStyle { static func migrateStored(_ d: UserDefaults) }`：读到 `petStyle == "core"` 就写成 `"visor"`，其他值不动。

- [ ] **Step 1：写失败的测试**

```swift
func testCoreMigratesToVisor() {
    let d = UserDefaults(suiteName: "migrate-test")!
    d.removePersistentDomain(forName: "migrate-test")
    d.set("core", forKey: "petStyle")
    PetStyle.migrateStored(d)
    XCTAssertEqual(d.string(forKey: "petStyle"), "visor")
    d.set("cat", forKey: "petStyle")
    PetStyle.migrateStored(d)
    XCTAssertEqual(d.string(forKey: "petStyle"), "cat")
    XCTAssertNil(PetStyle(rawValue: "core"))
    XCTAssertEqual(PetStyle.allCases.count, 6)
}
```

- [ ] **Step 2：跑测试确认失败**

Run：`cd ios && xcodebuild -project TokenPet.xcodeproj -scheme TokenPet -destination 'id=C897EC8F-64BF-4165-A0DD-309074DA9926' -derivedDataPath build test -only-testing:TokenPetTests/GrowthRewardTests`
Expected：编译失败，`migrateStored` 不存在。

- [ ] **Step 3：删 `.core` 及所有引用，实现 `migrateStored`，在 App 启动最早处（读 `@AppStorage("petStyle")` 之前）调用 `PetStyle.migrateStored(.standard)`**

`SessionFeed.swift` 里演示文案 `core.js` 是文件名，不要动。

- [ ] **Step 4：跑全部 iOS 测试和手表编译**

Run：上面的命令去掉 `-only-testing`；再跑 `xcodebuild ... -scheme TokenPetWatch -destination 'generic/platform=watchOS Simulator' build`
Expected：测试全过，手表编译通过。

- [ ] **Step 5：提交**

```bash
git commit -am "iOS 去掉单眼核心，存的 core 自动换成面罩双眼 / iOS: retire the single-eye Core style, migrate stored core to visor"
```

---

### Task 2：iOS 付费权益从 skins 换成 cosplay

**Files:**
- Modify: `ios/Shared/Entitlements.swift`
- Modify: `ios/TokenPet/Services/Store.swift`
- Modify: `ios/TokenPet/Services/Growth.swift:137-145,216`
- Modify: `ios/Products.storekit`（商品换成 `com.tokling.ios.cosplay`，$2.99，显示名“AI 变装”）
- Modify: `ios/TokenPet/App/SettingsView.swift:84-95,251-260`、`ios/TokenPet/App/GrowthViews.swift:115-125`（锁住的成就奖励不再提示“解锁外观”）
- Test: `ios/TokenPetTests/StoreTests.swift`、`ios/TokenPetTests/GrowthRewardTests.swift`

**Interfaces:**
- Produces:
  - `Entitlements.cosplayKey = "cosplay"`，`Entitlements.cosplay: Bool`（读 App Group）
  - `Store.cosplayID = "com.tokling.ios.cosplay"`，`@Published Store.cosplay: Bool`
  - `Growth.isOpen(_ r: Reward, unlocked: [String]) -> Bool`（去掉 `skins` 参数）
  - 调试启动参数 `-cosplay.override 1`

- [ ] **Step 1：改写 StoreTests 的用例（先失败）**

```swift
func testCosplayLockedByDefault() async {
    XCTAssertFalse(Store.shared.cosplay); XCTAssertFalse(Entitlements.cosplay)
}
func testProductsLoadWithPrice() async {
    await Store.shared.loadProducts()
    XCTAssertEqual(Store.shared.products.count, 1)
    XCTAssertFalse(Store.shared.products[Store.cosplayID]?.displayPrice.isEmpty ?? true)
}
func testBuyCosplayDoesNotUnlockAchievementRewards() async {
    await Store.shared.loadProducts(); await Store.shared.buy(Store.cosplayID)
    XCTAssertTrue(Store.shared.cosplay); XCTAssertTrue(Entitlements.cosplay)
    XCTAssertEqual(Store.shared.justBought, Store.cosplayID)
    for st in Growth.lockedStyles { XCTAssertFalse(GrowthStore.shared.isUnlocked(.style(st))) }
    for id in Growth.lockedThemes { XCTAssertFalse(GrowthStore.shared.isUnlocked(.theme(id))) }
}
func testRefundRemovesCosplay() async throws {
    await Store.shared.loadProducts(); await Store.shared.buy(Store.cosplayID)
    try session.refundTransaction(identifier: /* 最近一笔 */)
    await Store.shared.refresh()
    XCTAssertFalse(Store.shared.cosplay)
}
```
`overrideKeys` 改成 `["cosplay.override"]`。旧的“买了 skins 全开”用例删掉；GrowthRewardTests 里 `isOpen(..., skins:)` 的调用跟着改。

- [ ] **Step 2：跑 StoreTests 确认失败**

Run：Task 1 的测试命令，`-only-testing:TokenPetTests/StoreTests`
Expected：编译失败，`cosplay` 不存在。

- [ ] **Step 3：实现**

`Store` 里所有 skins 换成 cosplay；删掉 `dropLockedLooks()`（退款后不再需要退回外观）；`apply` 改变时不再通知 `GrowthStore`，改成发 `Notification.Name.tokenPetCosplayChanged`。`Entitlements.skins` 和 `skinsKey` 删掉，`storeEnabled` 这一步仍是 `false`（Task 8 再打开）。设置页、成就页里“没解锁 → 解锁外观”的入口删掉，只留成就提示。

- [ ] **Step 4：跑全部 iOS 测试**

Expected：全过。

- [ ] **Step 5：提交**

```bash
git commit -am "内购改成只卖 AI 变装，成就奖励不能再买 / IAP: sell only AI Cosplay; achievement rewards can no longer be bought"
```

---

### Task 3：变装选择逻辑（谁上左眼、谁上右眼）

**Files:**
- Create: `ios/Shared/Cosplay.swift`（手机、手表、小组件共用：数据和颜色）
- Create: `ios/TokenPet/Services/CosplayPicker.swift`（只在手机：从会话和遥控对话算）
- Test: `ios/TokenPetTests/CosplayTests.swift`

**Interfaces:**
- Produces（`Shared/Cosplay.swift`）：
  ```swift
  struct CosplayPair: Codable, Equatable { var left: String?; var right: String?
      static let none = CosplayPair(left: nil, right: nil)
      var isEmpty: Bool }
  enum CosplayTool { static func color(_ tool: String) -> Color?   // 5 家固定色，否则 AgentToolCache，否则 nil
                     static let known: [String]                    // ["claude","codex","antigravity","grok","cursor"]，预览条顺序
                     static func hasProps(_ tool: String) -> Bool } // 只有 known 里的有配件和神态
  ```
- Produces（`CosplayPicker.swift`）：
  ```swift
  struct CosplayActor: Equatable { var tool: String; var since: Date }
  enum CosplayPicker {
      static func actors(sessions: [AISession], chats: [ManagedChat]) -> [CosplayActor]
      static func pick(_ actors: [CosplayActor], previous: CosplayPair) -> CosplayPair
  }
  @MainActor final class CosplayHold: ObservableObject {
      @Published private(set) var pair: CosplayPair
      init(linger: TimeInterval = 4)
      func update(_ actors: [CosplayActor], now: Date)
  }
  ```

规则（写进实现和测试）：
- `actors`：`AISession` 取 `state ∈ {working, needsAction, stalled}`，`since = turnStart ?? updated`；`ManagedChat` 取 `running == true`，`since = parseISODate(updatedAt)`。按工具去重，同一工具取最早的 `since`。`failed` 不算。
- `pick`：只有一家 → 左右都是它；两家以上 → 取 `since` 最近的两家，然后按 `since` 先后放左、右；如果这两家正好是 `previous` 的两家，保持 `previous` 的左右不换。
- `CosplayHold`：`actors` 变空后，`pair` 保持 `linger` 秒再清空；期间来了新的 actors 立刻更新。

- [ ] **Step 1：写失败的测试**

```swift
func testSingleToolBothEyes()        // [claude] → (claude, claude)
func testTwoToolsOrderedBySince()    // codex 先、claude 后 → (codex, claude)
func testThreeToolsKeepsLatestTwo()  // claude t0, codex t1, grok t2 → (codex, grok)
func testPairIsStableWhenOneStops()  // previous (codex, claude)，新 actors 换成 (claude t5, codex t9) → 仍是 (codex, claude)
func testDedupesSameTool()           // 会话里 claude working + chats 里 claude running → 只有一个 actor
func testFailedAndIdleIgnored()      // failed / idle 的会话不产生 actor
func testLingersAfterIdle()          // update([claude], t0); update([], t1) → pair 仍是 claude; update([], t1+4.1) → .none
func testUnknownToolColorFallsBack() // CosplayTool.color("foo") == nil（AgentToolCache 为空时）；hasProps("foo") == false
```

- [ ] **Step 2：跑测试确认失败**（`-only-testing:TokenPetTests/CosplayTests`，编译失败）

- [ ] **Step 3：实现以上接口**

- [ ] **Step 4：跑测试确认通过**

- [ ] **Step 5：提交**

```bash
git commit -m "变装选择逻辑：按会话和遥控对话算左右眼各变哪家 / Cosplay picker: choose which AI each eye dresses as"
```

---

### Task 4：渲染器画变装

**Files:**
- Create: `ios/TokenPet/Pet/CosplayRenderer.swift`（配件和神态）
- Modify: `ios/TokenPet/Pet/PetRenderer.swift`（`draw` 加参数，左右眼分开上色）
- Modify: `ios/TokenPet/Pet/PetBrain.swift`（加 `flashGlitch`）
- Modify: `ios/project.yml`（TokenPetWatch 的 sources 加 `TokenPet/Pet/CosplayRenderer.swift`），改完跑 `xcodegen`
- Test: `ios/TokenPetTests/CosplayTests.swift`（渲染冒烟）

**Interfaces:**
- Consumes：`CosplayPair`、`CosplayTool`（Task 3）
- Produces：
  - `PetRenderer.draw(_:size:f:theme:style:minimal:accessory:pure:cosplay: CosplayPair = .none)`
  - `PetBrain.flashGlitch(_ seconds: Double = 0.4)`：设置 `glitchUntil = now + seconds`
  - `enum CosplayRenderer { static func drawProps(_ g: inout GraphicsContext, tool: String, side: Int, eye: CGRect, unit: CGFloat, f: PetFrame, color: Color) }`；神态通过 `static func adjust(_ f: PetFrame, tool: String, side: Int) -> PetFrame` 改 `open` / `gaze`

装扮（规格见 spec 第 4 节表格）：Claude 细框圆眼镜、略眯；Codex 瞳孔位置方块光标闪烁（周期 1 秒，按 `f.time` 算）、下沿扫描线；Antigravity 2～3 颗粒子绕眼转、眼睛上浮 `unit*0.03` 正弦；Grok 无配件，`side == 0` 的眼 `open` 乘 0.55，每 5～7 秒单眼眨一次；Cursor 眼上方小箭头在两眼间往返（周期约 3 秒），`gaze` 跟着箭头。实现者可以调细节。

规则：
- 每只眼的颜色：`CosplayTool.color(tool) ?? theme.eye`；用 `theme.withEye(_:)` 生成左右两份主题分别画。`eye2` 保持原主题的，不当右眼用。
- `needsAction` 时只让外框按 `theme.warn` 呼吸（保持现状）；`pure` 模式下警示色照旧盖过变装色。
- 浅色主题（`theme.isLight`）下颜色亮度过高时，用 `theme.text` 描一圈细边。
- `minimal`（手表、极简模式）只换颜色和画配件，不画粒子类效果。

- [ ] **Step 1：写冒烟测试**：对 6 种造型 × 5 家 × `minimal` true/false 调一次 `PetRenderer.draw`（用 `ImageRenderer` 包一个 `Canvas`），断言不崩、生成的图片非空。
- [ ] **Step 2：跑测试确认失败**（`cosplay:` 参数不存在）
- [ ] **Step 3：实现**
- [ ] **Step 4：跑测试通过；跑手表编译**
- [ ] **Step 5：模拟器肉眼检查**：临时在 `PetView` 预览里传固定 `CosplayPair` 截图 5 家各一张（`sips -r -90` 转横屏），确认能一眼认出、浅色主题看得清；检查完删掉临时代码。
- [ ] **Step 6：提交**

```bash
git commit -am "渲染器支持变装：5 家各自的颜色、配件和神态，左右眼可分开 / Renderer: draw per-eye AI cosplay looks"
```

---

### Task 5：主屏接上变装（含演示模式）

**Files:**
- Modify: `ios/TokenPet/App/RootView.swift`（算 pair、传给 `PetView`）
- Modify: `ios/TokenPet/Pet/PetView.swift`（加 `cosplay` 参数传给 `draw`）

**Interfaces:**
- Consumes：`CosplayPicker.actors`、`CosplayHold`（Task 3），`draw(..., cosplay:)`、`flashGlitch`（Task 4），`Entitlements.cosplay`（Task 2）
- Produces：`RootView` 里 `@StateObject private var cosplay = CosplayHold()`；`var activeCosplay: CosplayPair { (Entitlements.cosplay || feed.isDemo) ? cosplay.pair : .none }`

- [ ] **Step 1**：在 `feed.sessions`、`controlFeed.chats` 变化时（以及每秒一次的现有刷新里，让 linger 能到期）调 `cosplay.update(CosplayPicker.actors(...), now: .now)`；`activeCosplay` 变化时调 `brain.flashGlitch()`。两处 `PetView(...)`（第 151、276 行）都传 `cosplay: activeCosplay`。`PetView` 在 `IsolatedHost` 里，只把 `CosplayPair` 这个值传进去，不要让 `RootView` 每帧重算。
- [ ] **Step 2：验证演示模式**：模拟器没配对启动，等演示剧本开始跑（约 5 秒），截图看到 Claude 装扮；剧本结束约 4 秒后变回。
- [ ] **Step 3：验证没买时真实数据不变装**：已配对设备 + `-cosplay.override 0` 不带 `-demoSessions`，确认主屏不变；`-cosplay.override 1` 时变。
- [ ] **Step 4：真机量耗电**：`-cpuMeter 1`，对比变装开着 / 关着的 `CPUMETER`，差值应在 2 个百分点以内。
- [ ] **Step 5：提交**

```bash
git commit -am "主屏接上 AI 变装：电脑上谁在干活就变成谁，演示模式免费看 / Main screen: dress as whichever AI is working"
```

---

### Task 6：手表和灵动岛

**Files:**
- Modify: `ios/TokenPet/Services/PhoneSync.swift`（`push` 多发 `cosplay`）
- Modify: `ios/TokenPetWatch/WatchStore.swift`、`ios/TokenPetWatch/WatchApp.swift`
- Modify: `ios/Shared/PetActivity.swift`（`ContentState` 加 `cosplay: Bool?`）
- Modify: `ios/TokenPet/Services/PetLiveActivity.swift`（填 `cosplay`）
- Modify: `ios/Shared/MiniEyes.swift`（加 `costume: String? = nil`）
- Modify: `ios/TokenPetWidgets/LiveActivityWidget.swift`（第 20、70、75、236 行传 `costume`）
- Test: `ios/TokenPetTests/CosplayTests.swift`

**Interfaces:**
- Consumes：`CosplayPair`、`CosplayTool`（Task 3），`RootView.activeCosplay`（Task 5）
- Produces：
  - `PhoneSync.pushCosplay(_ pair: CosplayPair)`：applicationContext 键 `"cosplay"`，值 `["l": left ?? "", "r": right ?? ""]`
  - `WatchStore.cosplay: CosplayPair`（`@Published`）
  - `ContentState.cosplay: Bool?`；`MiniEyes(style:color:mood:glow:costume:)`

规则：灵动岛只看 `sessionTool`，`cosplay == true` 时 `MiniEyes` 用该工具颜色并画简化配件（claude 眼镜、codex 光标块、cursor 小三角，用 `Path`/`Shape`，不用 Canvas）；其他工具只换颜色。

- [ ] **Step 1：写失败的测试**

```swift
func testOldContentStateDecodes() throws  // 不带 cosplay 字段的旧 JSON 能解码，cosplay == nil
func testCosplayPayloadRoundTrip()        // CosplayPair → ["l","r"] 字典 → 还原相等；空字符串还原为 nil
```

- [ ] **Step 2：跑测试确认失败**
- [ ] **Step 3：实现**；`RootView` 在 `activeCosplay` 变化时调 `PhoneSync.shared.pushCosplay`，`PetLiveActivity.updateSessions` 填 `cosplay: Entitlements.cosplay || feed.isDemo`。
- [ ] **Step 4：测试通过；手表、小组件编译通过**
- [ ] **Step 5：模拟器检查**：`-demoLiveActivity` 截灵动岛和锁屏卡片，看到 Claude 颜色和眼镜。
- [ ] **Step 6：提交**

```bash
git commit -am "手表和灵动岛也跟着变装 / Watch and Live Activity follow the cosplay"
```

---

### Task 7：设置页眼睛选择器改成滑动卡片

**Files:**
- Create: `ios/TokenPet/App/StyleCarousel.swift`
- Modify: `ios/TokenPet/App/SettingsView.swift:185-205`（`LazyVGrid` 换成 `StyleCarousel`；`StylePreview` 加 `cosplay` 参数并移到新文件）

**Interfaces:**
- Consumes：`draw(..., cosplay:)`（Task 4），`CosplayTool.known`，`Store.cosplay`（Task 2）
- Produces：`struct StyleCarousel: View { @Binding var styleRaw: String; let theme: Theme; var onLocked: (PetStyle) -> Void; var onUnlockCosplay: () -> Void }`

行为（spec 第 6 节）：
- 横向 `ScrollView` + `scrollTargetLayout()` + `.scrollTargetBehavior(.viewAligned)`，`scrollPosition(id:)` 记中间卡片；出现时滚到正在用的那张。
- `scrollTransition`：两边卡片缩到 0.8、透明度 0.55、绕 Y 轴转 ±12°。只有中间卡片的 `TimelineView` 不暂停。
- 滑到新卡片：`Haptics.shared.detent()` 轻震。点中间卡片：已解锁就设 `styleRaw`，画勾选圆圈（`trim` 从 0 到 1，0.25 秒）+ 对勾 spring 弹出 + 宠物双击开心；锁住就调 `onLocked`，震警告。
- 下方页点：当前位置实心，正在用的那个加外圈。
- 预览条：`CosplayTool.known` 5 个胶囊按钮，点一下中间卡片演示该家 3 秒（不看购买状态）；没买时末尾加“解锁 AI 变装”按钮调 `onUnlockCosplay`（只在 `Entitlements.storeEnabled` 时显示），买了显示“已开启”。

- [ ] **Step 1：实现 `StyleCarousel`，替换设置页平铺**
- [ ] **Step 2：模拟器验证**：`-open settings` 打开，滑动、点选、锁住的卡片提示、预览条 5 家都点一遍；截图。
- [ ] **Step 3：滚动性能**：设置页上下滚动时用 Instruments 或帧数日志确认不比改前差（改前 7 只只动 1 只，改后同样只动 1 只）。
- [ ] **Step 4：提交**

```bash
git commit -am "眼睛选择改成滑动卡片，带勾选动效和变装预览 / Eye style picker becomes a swipeable carousel with cosplay preview"
```

---

### Task 8：付费页、上线开关和文档

**Files:**
- Modify: `ios/TokenPet/App/PaywallView.swift`
- Modify: `ios/Shared/Entitlements.swift`（`storeEnabled = true`）
- Modify: `ios/TokenPet/App/SettingsView.swift:84-95`（顶部入口文案改成“AI 变装”）
- Modify: `CLAUDE.md`（内购一节：商品、`-cosplay.override`、单眼核心已下线）
- Modify: `docs/superpowers/specs/2026-11-26-iap-design.md` 顶部加一行“已被 2026-12-03-ai-cosplay-design 取代”

**Interfaces:**
- Consumes：`Store.cosplayID`、`Store.cosplay`（Task 2），`CosplayTool.known`、`MiniEyes(costume:)`（Task 3、6）

文案（中文，英文同步翻译）：
- 标题“AI 变装”，副标题“一次买断，没有订阅”。
- 三条卖点：“电脑上哪个 AI 在干活，宠物就变成它的样子”“6 种眼睛都能变装”“以后新接入的 AI 也包含”。
- footer：“Claude、Codex 在电脑上用就会变装；Grok、Cursor、Antigravity 从手机发起对话时变装。”
- 主视觉：`MiniEyes` 每 1.5 秒轮换 5 家 `costume`。
- 删掉“不买也能靠成就解锁全部外观”。

- [ ] **Step 1：改付费页和入口，打开 `storeEnabled`**
- [ ] **Step 2：跑 StoreTests 全部通过；模拟器从 Xcode 运行，用 `Products.storekit` 走一遍购买和恢复，截图付费页。**
- [ ] **Step 3：改 CLAUDE.md 和旧 spec 标注；在 `docs/appstore-1.2-submit.md`（新建）写好 1.2 更新说明草稿，包含“单眼核心退役，已自动换成面罩双眼”和 AI 变装介绍**
- [ ] **Step 4：提交**

```bash
git commit -am "付费页改成 AI 变装并打开购买入口 / Paywall for AI Cosplay, store enabled"
```

---

### Task 9：安卓下线单眼核心、选择器改版

**Files:**
- Modify: `android/core/src/main/kotlin/com/tokenpet/core/Theme.kt:70-82`（删 `Core`，加迁移）
- Modify: `android/pet/src/main/kotlin/com/tokenpet/pet/PetRenderer.kt:254,261,701`、`Accessory.kt:33`、`MiniEyes.kt:89-130`
- Modify: `android/feature-settings/src/main/kotlin/com/tokenpet/featuresettings/SettingsScreen.kt:244-260`（平铺换成滑动卡片）
- Modify: `android/core/src/main/res/values*/strings.xml`（删 `theme_core_eye`）
- Test: `android/notify/src/test/kotlin/com/tokenpet/notify/GrowthTest.kt`

**Interfaces:**
- Produces：`PetStyle.migrateStored(prefs: SharedPreferences)`：`"core"` 写成 `"visor"`。

- [ ] **Step 1：改 GrowthTest（第 206 行去掉 `PetStyle.Core`），加 `migrateStoredCoreToVisor` 测试，断言 `PetStyle.entries.size == 6`、`byRaw("core") == Visor`**
- [ ] **Step 2：跑测试确认失败**：`cd android && export JAVA_HOME=$(/usr/libexec/java_home -v 21) && ./gradlew testDebugUnitTest > /tmp/tp.log 2>&1 </dev/null; tail -30 /tmp/tp.log`
- [ ] **Step 3：删 Core，实现迁移并在 `MainActivity` 启动时调用；选择器改成 `HorizontalPager`（`pageSpacing`、`graphicsLayer` 按偏移缩放 0.8 / 透明 0.55 / rotationY ±12°），点中间卡片选中带勾选动画，只有当前页动；没有变装预览条**
- [ ] **Step 4：测试通过，`./gradlew :app:assembleDebug` 成功；模拟器 `--es open settings` 截图**
- [ ] **Step 5：提交**

```bash
git commit -am "安卓去掉单眼核心，眼睛选择改成滑动卡片 / Android: retire Core style, swipeable eye picker"
```
