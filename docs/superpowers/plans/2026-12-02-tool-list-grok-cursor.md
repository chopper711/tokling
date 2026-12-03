# 工具名单由电脑决定 + 接入 Grok、Cursor · 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 手机上的对话工具名单改由小助手下发，并照 CodexBar / T3 Code 接入 Grok 和 Cursor 的额度、用量和对话。

**Architecture:** 小助手新建工具登记表（`control/registry.ts`），所有按工具写死的地方改查登记表；`/v1/control` 下发有序 `toolList`；iOS 的 `AgentTools` 改成读这份名单（缓存进 App Group，转给手表），老小助手退回内置三家。Grok、Cursor 各加一个额度 provider，对话都走现有的通用 ACP 驱动。

**Tech Stack:** Bun + TypeScript（`bun:test`、`bun:sqlite`、`node:crypto`、`@agentclientprotocol/sdk` 2.12.0）；SwiftUI iOS 17+、XCTest、XcodeGen。

**Spec:** `docs/superpowers/specs/2026-12-02-tool-list-grok-cursor-design.md`（下称“设计”）。参考源码在本机临时目录，开工前重新拉：`git clone --depth 1 git@github.com:steipete/CodexBar.git` 和 `git@github.com:pingdotgg/t3code.git` 到 scratchpad 的 `ref/`；设计里引用的 `文件:行号` 都指这两个仓库。

## Global Constraints

- 所有注释、文档、提交信息用简体中文；提交信息中英双语，按主题拆提交。
- 给人看的文案一律 `tr("中文", "English")`；产品名（Claude Code、Codex、Antigravity、Grok、Cursor）不翻译。
- 分支 `tool-list-grok-cursor`，不在 main 上开发；不推送、不发布，除非用户说。
- 凭据（令牌、钥匙串密码、Cookie）不进日志、不发给手机、不经过中转；只调 Grok / Cursor 自己查额度用的接口。
- 电脑上没装、没登录、登录过期时手机上不出现报错卡片或空卡片（`showOnPhone` 规则）。
- 不刷新任何登录令牌；不读浏览器 Cookie；不兑换 Grok 重置券。
- 老手机（只认 `tools` 字典）和老小助手（不发 `toolList`）行为必须和现在完全一样。
- 手机上工具顺序固定：`claude`、`codex`、`antigravity`、`grok`、`cursor`。
- 不调高 iOS `Snapshot.minHelperVersion`（`0.2.0`）。
- 现有测试全过：小助手 `cd helper && bun test`（728 个），iOS `xcodebuild … test`（184 个）。
- 网络请求超时：Grok 代理接口 15 秒、settings 2 秒；Cursor 主接口 15 秒、sand 5 秒；`grok agent stdio` 的 initialize 4 秒、`_x.ai/billing` 3 秒。

## Review Focus

1. **老小助手 + 新手机**：`/v1/control` 没有 `toolList` 时，手机的工具列表、名字、颜色、“另开一份”、回电脑接着聊的提示要和 1.1 一模一样。→ Task 4 的 `testFallbackMatchesBuiltins`。
2. **两个 `agent` 命令**：Grok 命令行也装一个叫 `agent` 的命令；Cursor 的对话不能误起 Grok 的。→ Task 9 的 `pickCursorAgent` 测试。
3. **Grok 令牌过期**：`auth.json` 的 `expires_at` 已过时不发请求、不报错，卡片沿用上次数据。→ Task 6 的 “过期令牌不发请求” 测试。
4. **未来小助手下发了手机不认识的工具**：手表、批准卡片、灵动岛用兜底名字（id 首字母大写）和灰色，不崩。→ Task 4 的 `testUnknownToolFallback`。
5. **Windows 上的 Cursor**：路径用 `%APPDATA%`；令牌是加密格式时（Windows 不走钥匙串）按“读不到”处理，不报错。→ Task 8 的 Windows 路径和加密兜底测试。

---

## 第一段：工具名单（不依赖真账号）

### Task 1: 小助手工具登记表

**Files:**
- Create: `helper/src/control/registry.ts`
- Modify: `helper/src/types.ts:137-142`（`Tool`、`TOOLS`、`TOOL_NAME`、`UsageTool`）
- Modify: `helper/src/control/bins.ts:15`（`COMMAND` → 登记表的 `commands`）
- Test: `helper/test/tool-registry.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ToolKind = "claude" | "codex" | "acp";
  export interface AcpSpec { args: string[]; env?: Record<string, string>; modes: { ask: string; edits: string }; modelConfigId?: string; effortConfigId?: string; }
  export interface ToolDef {
    id: string; name: string; shortName?: string; color: string; // "#RRGGBB"
    listWhenMissing: boolean; kind: ToolKind; commands: string[];
    /** 找到的可执行文件是不是这个工具的（跑 --version 的输出）；不给就都算 */
    accepts?: (versionOutput: string) => boolean;
    acp?: AcpSpec; canFork: boolean; resumeCommand?: string; // 带 {id} 占位
    install: () => { before: string; command?: string; after: string };
    loginHint: () => string;
    resumeHints?: () => Partial<Record<PcClient | "default", string>>;
  }
  export const REGISTRY: readonly ToolDef[];          // 顺序即手机上的顺序
  export function toolDef(id: string): ToolDef | undefined;
  export function isTool(id: string): boolean;
  ```
  `types.ts`：`export type Tool = string;`，`TOOLS` = `REGISTRY.map(d => d.id)`，`TOOL_NAME` 改成函数 `toolName(id: string): string`（不认识的返回 id）；保留 `TOOL_NAME` 为由登记表生成的只读对象，免得一次改动面太大。
  `bins.ts`：`binInfo(tool)` 依次试 `toolDef(tool).commands`，用 `accepts` 过滤，第一个合格的算装了。

- [ ] **Step 1: 写失败的测试** `tool-registry.test.ts`：
  - `REGISTRY.map(d=>d.id)` 等于 `["claude","codex","antigravity"]`（这一段只登记老三家，Grok、Cursor 在 Task 7、9 加）。
  - 三家的 `name`、`color`（`#FF8A3D`、`#2EE6C9`、`#8B7CFF`）、`canFork`（只有 claude 为真）、`listWhenMissing`（claude、codex 真，antigravity 假）、`resumeCommand`（codex `"codex resume {id}"`、antigravity `"agy --conversation {id}"`、claude `"claude --resume {id}"`）和 iOS `AgentTools.swift`、`SessionAlerts.swift:220-228` 现有值一致。
  - `toolName("nope") === "nope"`，`isTool("nope") === false`。
  - `binInfo` 注入 `find`：第一个命令找不到、第二个找到时用第二个；`accepts` 返回假的跳过。
- [ ] **Step 2: 跑测试确认失败**：`cd helper && bun test test/tool-registry.test.ts`，预期报找不到模块。
- [ ] **Step 3: 实现 `registry.ts`**，安装文案从 `panel.ts:484` 的 `TOOL_INSTALL` 和 iOS `InstallGuide.swift:36-48` 搬过来；antigravity 的 `acp` 值从 `acp.ts:30-38` 的 `antigravityConfig` 搬（`args:["acp"]`、两个环境变量、`modes:{ask:"default",edits:"accept-edits"}`）。改 `types.ts`、`bins.ts`。
- [ ] **Step 4: 跑新测试和全量**：`bun test test/tool-registry.test.ts && bun test`，预期全过（728 + 新增）。`bunx tsc --noEmit` 如果项目有配置就跑，没有跳过。
- [ ] **Step 5: 提交** “小助手加工具登记表，工具名、命令、颜色、能力集中一处 / Helper tool registry: names, commands, colors and capabilities in one place”。

### Task 2: 小助手按登记表接线

**Files:**
- Modify: `helper/src/server.ts:52-105`（`makeDrivers`、`makeCatalog` 遍历登记表）
- Modify: `helper/src/control/acp.ts:30-38`（`antigravityConfig` → `acpConfig(def: ToolDef, bin, env): AcpToolConfig`）
- Modify: `helper/src/control/acp-driver.ts:338-339, 400`、`chat-routes.ts:75, 162-318, 403`、`models.ts:181-197, 229-240`、`history.ts:534`、`pc-log.ts:19-41, 382`、`hook-manager.ts:45, 91-92`、`sessions/procs.ts:61`、`projects.ts:18, 193`、`panel.ts:483-515`、`insights.ts:13, 113`、`control/index.ts:666-677`
- Test: `helper/test/tool-wiring.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `REGISTRY`、`toolDef`、`isTool`、`ToolDef`。
- Produces: `acpConfig(def: ToolDef, bin: () => string | null, env: Record<string,string|undefined>): AcpToolConfig`（`AcpToolConfig` 加 `modelConfigId: string`、`effortConfigId: string`，默认 `"model"`、`"thought_level"`）；`toolsInfo()` 返回 `Record<string, Omit<BinInfo,"path">>`，键为登记表里全部工具。

- [ ] **Step 1: 写失败的测试** `tool-wiring.test.ts`，用登记表里临时插入的假 ACP 工具 `fakeacp`（测试里 `REGISTRY` 可注入，见 Step 3）：
  - `makeDrivers` 返回的键包含 `fakeacp`，且是 ACP 驱动。
  - `POST /v1/control/sessions/adopt` 对 `canFork:false` 的工具带 `fork:true` 回 400，文案含工具名而不是写死的 “Antigravity”。
  - `models.ts` 的没登录提示用 `loginHint()`。
  - `projectsOfTool("fakeacp")`（无历史可读）返回所有已知项目（别的工具用过的 + 手动添加的），不是空。
  - `pc-log` 对 `kind:"acp"` 的工具不读会话文件。
- [ ] **Step 2: 跑测试确认失败**。
- [ ] **Step 3: 实现**：`registry.ts` 导出 `_setRegistryForTest(defs)` 只给测试用；各文件按上面的行号逐个改成查登记表；`acp-driver.ts` 的 fork 拦截和 configId 改读 `cfg`；面板里三处写死名字的文案改成用登记表拼名字。
- [ ] **Step 4: 跑全量**：`bun test`，预期全过。
- [ ] **Step 5: 提交** “小助手各处改查工具登记表，不再写死三家 / Helper reads the tool registry everywhere instead of hard-coding three tools”。

### Task 3: `/v1/control` 下发 `toolList`

**Files:**
- Modify: `helper/src/types.ts`（加 `ToolListItem`，`ControlStatus.toolList`）
- Modify: `helper/src/control/index.ts:217-227`、`helper/src/server.ts`（`hello` 的 `caps` 加 `"toolList"`）
- Create: `helper/src/control/acp-caps.ts`（ACP 能力探测和缓存）
- Test: `helper/test/tool-list.test.ts`

**Interfaces:**
- Consumes: Task 1、2。
- Produces:
  ```ts
  export interface ToolListItem {
    id: string; name: string; shortName?: string; color: string;
    installed: boolean; version?: string; listWhenMissing: boolean;
    canFork: boolean; hasHistory: boolean; hasModels: boolean; hasEffort: boolean;
    resumeCommand?: string; resumeHints?: Partial<Record<"terminal"|"desktop"|"ide"|"default", string>>;
    install: { before: string; command?: string; after: string };
  }
  // acp-caps.ts
  export interface AcpCaps { list: boolean; load: boolean; resume: boolean; }
  export function acpCaps(tool: string): AcpCaps | null; // 缓存 10 分钟；没探测过返回 null 并在后台探测
  ```
- [ ] **Step 1: 写失败的测试** `tool-list.test.ts`：
  - 请求带 `Accept-Language: en` 时 `install.before` 是英文，`zh-CN` 时是中文。
  - 只下发 `installed || listWhenMissing` 的项；antigravity 没装时不在列表里；顺序 claude、codex、antigravity。
  - 原来的 `tools`、`claude` 字段原样还在。
  - `hello.caps` 含 `"toolList"`。
  - ACP 工具 `hasHistory` = `acpCaps` 的 `list && (load || resume)`；`acpCaps` 为 null 时按 `true`（老行为：Antigravity 一直显示历史）。
- [ ] **Step 2: 跑测试确认失败**。
- [ ] **Step 3: 实现**。`acp-caps.ts` 用现有 `connectAcp` 起进程、`initialize`、读 `agentCapabilities.loadSession` 和 `sessionCapabilities.{list,resume}`、关掉。语言按请求头：在 `index.ts` 里用 `i18n.ts` 现有的按请求选语言的办法（没有就加 `withLang(req, fn)`，在 fn 里 `tr()` 按请求语言出文案）。
- [ ] **Step 4: 跑全量**。
- [ ] **Step 5: 提交** “遥控状态多发一份有序工具名单，手机照着显示 / Control status sends an ordered tool list for the phone to render”。

### Task 4: iOS 改读下发的工具名单

**Files:**
- Modify: `ios/TokenPet/Services/ControlModels.swift:130-166`（加 `AgentToolInfo`，`ControlStatus.toolList`）
- Modify: `ios/TokenPet/Services/AgentTools.swift`（改成按名单查，内置三家兜底）
- Modify: `ios/TokenPet/Services/ControlClient.swift:209`（收到状态时 `AgentTools.update(s.toolList)`）
- Modify: `ios/TokenPet/App/ChatPicker.swift:272-284`、`ChatPickerViews.swift:577`、`InstallGuide.swift:36-59`、`ControlViews.swift:66-68, 421-423`、`ChatComposeView.swift:248-253`、`PCHistory.swift:43`、`ios/TokenPet/Services/SessionAlerts.swift:220-228`、`Sessions.swift:51`、`ios/Shared/PetActivity.swift:44-50`、`ios/Shared/Pace.swift:64-71`
- Modify: `ios/Shared/Localizable.xcstrings`（三家名字连写的句子改成不点名的说法，按原顺序改、不重排）
- Test: `ios/TokenPetTests/AgentToolsTests.swift`

**Interfaces:**
- Consumes: Task 3 的 `toolList` JSON。
- Produces（Swift）：
  ```swift
  struct AgentToolInfo: Codable, Equatable { let id: String; let name: String; var shortName: String?; let color: String
      var installed: Bool; var version: String?; let listWhenMissing: Bool
      let canFork: Bool; let hasHistory: Bool; let hasModels: Bool; let hasEffort: Bool
      var resumeCommand: String?; var resumeHints: [String: String]?; let install: Install
      struct Install: Codable, Equatable { let before: String; var command: String?; let after: String } }
  enum AgentTools {
      static func update(_ list: [AgentToolInfo]?)        // nil = 老小助手，用内置
      static var all: [String] { get }
      static func info(_ id: String) -> AgentToolInfo?
      static func visible(_ tools: [String: ToolInfo]) -> [String]
      static func name(_ id: String) -> String            // 不认识：首字母大写
      static func colorHex(_ id: String) -> UInt32        // 不认识：0xB0B8C8
      static func canFork(_ id: String) -> Bool
      static func resumeCommand(_ id: String, sessionId: String?) -> String
      static let builtins: [AgentToolInfo]                // 现在写死的三家，逐字搬过来
  }
  ```
  名单存 `SharedStore.defaults` 的键 `agentToolList`（JSON），供灵动岛、小组件读。
- [ ] **Step 1: 写失败的测试** `AgentToolsTests.swift`：
  - `testFallbackMatchesBuiltins`：`update(nil)` 后 `all == ["claude","codex","antigravity"]`，`name`、`colorHex`（`0xFF8A3D`、`0x2EE6C9`、`0x8B7CFF`）、`canFork`、`visible`（antigravity 没装不列）、`resumeCommand` 和改动前的返回值一致。
  - `testDecodesToolList`：解码一段含 grok 的 `toolList` JSON（字段缺 `shortName`、`resumeHints` 也能解）。
  - `testUnknownToolFallback`：`name("newtool") == "Newtool"`，`colorHex("newtool") == 0xB0B8C8`。
  - `testShortProviderName`：额度卡片缩写 `grok` 是 "GK"、`cursor` 是 "CU"，老三家不变。
  - `testListOrderAndVisibility`：`update([...grok 没装且 listWhenMissing=false...])` 后 `visible` 不含 grok。
- [ ] **Step 2: 跑测试确认失败**：`cd ios && xcodegen && xcodebuild -project TokenPet.xcodeproj -scheme TokenPet -destination 'id=C897EC8F-64BF-4165-A0DD-309074DA9926' -derivedDataPath build test -only-testing:TokenPetTests/AgentToolsTests`。
- [ ] **Step 3: 实现**，把列出的各处 `switch tool` / `== "antigravity"` 改成调 `AgentTools`；`ChatPicker.resumeHint` 先用 `info(id)?.resumeHints[client]`，没有再走原来的分支（原分支保留给老小助手）。
- [ ] **Step 4: 跑 iOS 全量测试**，预期 184 + 新增全过。
- [ ] **Step 5: 模拟器自查**：带 `-demoSessions 1 -open newchat` 启动，截图确认工具选择器和改动前一样（演示模式仍是老三家）。
- [ ] **Step 6: 提交** “iOS 工具名单改由电脑下发，老小助手退回内置三家 / iOS takes the tool list from the computer, falling back to the built-in three for older helpers”。

### Task 5: 手表拿到工具名单

**Files:**
- Modify: 手机→手表同步的发送处（`PhoneSync`，搜 `WCSession` 找发送字典的函数）和 `ios/TokenPetWatch/WatchSessions.swift:62-75`
- Test: `ios/TokenPetTests/AgentToolsTests.swift` 加一个

**Interfaces:**
- Consumes: Task 4 的 `AgentTools`、`SharedStore` 键 `agentToolList`。
- Produces: 同步字典里加 `"agentTools": [[String: String]]`（只带 `id`、`name`、`color`）；手表 `WatchSessions.color(for:)` 先查它，再查原来的写死表，最后灰色。

- [ ] **Step 1: 写失败的测试** `testWatchPayloadCarriesTools`：同步载荷里有 `agentTools`，含名单里每个工具的 id、name、color。
- [ ] **Step 2: 跑测试确认失败**。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 跑 iOS 全量 + 编手表目标**：`xcodebuild … -scheme TokenPetWatch … build`（目标用模拟器手表或 `generic/platform=watchOS Simulator`），预期编译通过。
- [ ] **Step 5: 提交** “手表跟着手机拿工具名单和颜色 / Watch gets tool names and colors from the phone”。

---

## 第二段：Grok 和 Cursor

### Task 6: Grok 额度和本地用量

**Files:**
- Create: `helper/src/providers/grok.ts`、`helper/src/providers/grok-logs.ts`
- Modify: `helper/src/snapshot.ts`（`SOURCES`、`DEFAULT_NAMES` 加 `grok`；`showOnPhone` 对 `grok` 用 Antigravity 那条规则）、`helper/src/insights.ts:13`（`grok: "auto"`）、`helper/src/pricing.ts` 或新建 `helper/src/plans.ts`（套餐价格表）
- Test: `helper/test/grok-provider.test.ts`、`helper/test/grok-logs.test.ts`，样例放 `helper/test/fixtures/grok/`

**Interfaces:**
- Produces:
  ```ts
  export function grokHome(): string;                               // $GROK_HOME 或 ~/.grok
  export function readGrokAuth(path?: string, now?: number): { key: string; authMode?: string; principalType?: string; expired: boolean } | null;
  export function parseGrokCredits(j: any, now: number): { windows: QuotaWindow[]; plan?: string; prepaidUSD?: number } | null;
  export function normalizeGrokPlan(raw?: string, authMode?: string): string | undefined;
  export async function grokSnapshot(cfg: Config, deps?: { fetch?: typeof fetch; rpc?: (bin: string) => Promise<any>; now?: () => number }): Promise<ProviderSnapshot>;
  // grok-logs.ts
  export function scanGrokRecs(home?: string, now?: number): Rec[];
  export const grokRecsCached: () => Rec[];
  ```
  照设计 4.3 的三步顺序：`grok agent stdio` → 代理接口 `GET https://cli-chat-proxy.grok.com/v1/billing?format=credits` → `GET …/v1/settings` 取套餐名。窗口：总的一条 id `grok-weekly`、`windowMinutes` 按周期起止算（周是 10080）；产品明细每项一条 id `grok-product-<product>`，标签 “Grok Build” / “Grok Chat” / “Grok Imagine” / “Grok App Builder”，只在总百分比是接口直接给的、且各项相加与总数差 ≤ 1 时出现。

- [ ] **Step 1: 写失败的测试** `grok-provider.test.ts`，样例 JSON 从 CodexBar `Tests/CodexBarTests/GrokCreditsProxyFetcherTests.swift:28-40` 抄成 `fixtures/grok/credits.json`：
  - 12.5%、`USAGE_PERIOD_TYPE_WEEKLY`、周期 2026-08-06→08-13 解析成一条 `usedPercent 12.5`、`windowMinutes 10080`、`resetsAt` = 周期结束。
  - 百分比超过 100 钳成 100；缺 `creditUsagePercent` 时用 `onDemandUsed/onDemandCap`，此时不出产品明细。
  - 产品明细相加差 > 1 时整组丢弃；有一条坏数据整组丢弃。
  - `normalizeGrokPlan("supergrok_heavy") === "SuperGrok Heavy"`，`("SuperGrok") === "SuperGrok"`，`(undefined, "oidc") === "SuperGrok"`。
  - 过期令牌不发请求：`readGrokAuth` 的 `expired` 为真时 `fetch` 一次都没被调用，快照没有报错文字（`error` 为 undefined），`showOnPhone` 结果为 null 或沿用上次数据。
  - auth.json 选键：同时有 `https://auth.x.ai::abc` 和 `https://accounts.x.ai/sign-in` 时取前者；`key` 为空的跳过。
  - 没装 grok、没有 auth.json：`status:"notConfigured"`。
  - 请求头含 `Authorization: Bearer …`、`x-xai-token-auth: xai-grok-cli`，令牌不出现在任何 `log` 输出里。
- [ ] **Step 2: 写失败的测试** `grok-logs.test.ts`：造 `sessions/<目录>/<会话>/usage.json`（`turns[]` 带 `endedAt`、`totalTokens`、`primaryModelId`）、只有 `signals.json` 的会话、以及 `updates.jsonl`（`sessionUpdate:"turn_completed"` 带 `usage.inputTokens`、`cachedReadTokens`、`reasoningTokens`），断言 30 天外的不算、三种来源都读出 `Rec`；`updates.jsonl` 的 `inputTokens` 已含缓存，`i = inputTokens - cachedReadTokens`、`cr = cachedReadTokens`、`o = reasoningTokens + outputTokens（有就加）`；`usage.json` 只有总数时记成 `i = totalTokens`。
- [ ] **Step 3: 跑两个测试确认失败**。
- [ ] **Step 4: 实现**。RPC 那一步复用 `connectAcp` 起 `grok agent stdio`、`initialize` 后 `request("_x.ai/billing", {})`，3 秒超时关进程；返回先按 credits 结构，再按旧结构（`billingCycle.billingPeriodStart/End`、`monthlyLimit.val`、`usage.totalUsed.val`）。价格表 `PLAN_PRICE_USD`：`SuperGrok`、`SuperGrok Heavy` 的月费实现时上官网核对后填，填不到的不写（不算月费）。
- [ ] **Step 5: 跑全量**。
- [ ] **Step 6: 提交** “Grok 额度卡片：照 CodexBar 读每周额度、各产品占比、套餐和本地用量 / Grok quota card following CodexBar: weekly usage, per-product share, plan and local usage”。

### Task 7: Grok 对话（ACP 通用层补强 + 登记）

**Files:**
- Modify: `helper/src/control/acp.ts`、`helper/src/control/acp-driver.ts`、`helper/src/control/history.ts:507-583`、`helper/src/control/models.ts:181-226`
- Modify: `helper/src/control/registry.ts`（加 `grok`）
- Test: `helper/test/acp-grok.test.ts`（用现有假 agent 测法：SDK 的 `agent()` 应用在进程内跑）

**Interfaces:**
- Consumes: Task 2 的 `acpConfig`、`AcpToolConfig`。
- Produces: 登记表项 `grok`：`name:"Grok"`、`kind:"acp"`、`commands:["grok"]`（候选路径 `~/.grok/bin/grok`、`~/.local/bin/grok`、`/usr/local/bin/grok`、`/opt/homebrew/bin/grok`，环境变量 `GROK_CLI_PATH` 优先）、`acp.args:["agent","stdio"]`、`canFork:false`、`listWhenMissing:false`、`loginHint` “在电脑终端里运行 grok login”。`modes` 先填 `{ask:"default", edits:"default"}` 占位，由 configOptions 自动对上（见 Step 3）。

- [ ] **Step 1: 写失败的测试** `acp-grok.test.ts`，假 agent 模拟 Grok：
  - `initialize` 返回 `authMethods:[{id:"api-key",type:"env_var"},{id:"grok-login",name:"Log in with Grok",type:"agent"}]`，第一次 `session/new` 回错误码 `-32000`：驱动先 `authenticate({methodId:"grok-login"})` 再重试成功。
  - `configOptions` 里 `category:"mode"` 的项存在时，用 `session/set_config_option` 设模式，不调 `session/set_mode`；`category:"model"`、`category:"thought_level"` 的 id 不是 `"model"`/`"thought_level"` 时也能对上。
  - 只声明 `sessionCapabilities.resume`、没有 `loadSession` 时恢复走 `session/resume`。
  - `_x.ai/session/prompt_complete` 等扩展通知不报错、不转给手机；未知扩展请求回 `methodNotFound`。
  - `_meta.isReplay:true` 的更新不当成新回复；空文本 `agent_message_chunk` 不算回放活动。
  - 批准：选项里有 `allow_always` 且手机选“本会话都同意”时用它，否则 `allow_once`。
  - 停止：先结束本地等待再发 `session/cancel`；这一轮收尾时 `stopReason` 为 `cancelled`。
  - 工具结果之后 2 秒才到的总结仍算进这一轮（收尾等 3 秒，`finalizeDelayMs` 可配，Grok 填 3000，其他工具 0）。
- [ ] **Step 2: 跑测试确认失败**。
- [ ] **Step 3: 实现**。模式对应：读 `category:"mode"` 的选项列表，“每一步都问我”选 id/名字匹配 `/default|ask|approv/i` 的，“改文件不用问”选匹配 `/accept|edit|auto/i` 的；都对不上时用 `cfg.modes`。Antigravity 的现有行为（`set_mode` + 固定 id）不能变——加测试锁住。
- [ ] **Step 4: 跑全量**（Antigravity 的现有 ACP 测试必须全过）。
- [ ] **Step 5: 提交** “通用 ACP 驱动照 T3 Code 补上认证、按类别对配置项、恢复回退和 Grok 的几个坑；登记 Grok / ACP driver gains auth, category-based config, resume fallback and Grok workarounds from T3 Code; register Grok”。

### Task 8: Cursor 额度和用量

**Files:**
- Create: `helper/src/providers/cursor.ts`、`helper/src/providers/cursor-auth.ts`
- Modify: `helper/src/snapshot.ts`（加 `cursor`）、`helper/src/insights.ts`、`helper/src/config.ts`（`cursorKeychain: boolean`，默认 false）、`helper/src/panel.ts`（“读取 Cursor 登录”开关 + 说明会弹系统授权框）
- Test: `helper/test/cursor-provider.test.ts`、`helper/test/cursor-auth.test.ts`，样例放 `helper/test/fixtures/cursor/`

**Interfaces:**
- Produces:
  ```ts
  // cursor-auth.ts
  export function cursorDbPath(platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): string;
  export function readCursorToken(opts: { dbPath?: string; cliAuthPath?: string; keychain: boolean; keychainPassword?: () => string | null; now?: number }): { jwt: string; userId: string } | null;
  export function decryptSafeStorage(value: string, password: string): string | null; // "cursor-safe-storage:v1:" 前缀
  export function cookieFor(t: { jwt: string; userId: string }): string;              // WorkosCursorSessionToken=<userId>%3A%3A<jwt>
  // cursor.ts
  export function parseUsageSummary(j: any): { windows: QuotaWindow[]; plan?: string; unified: boolean; cycle?: { start: string; end: string } };
  export function applySand(windows: QuotaWindow[], sand: any, unified: boolean, now: number): QuotaWindow[];
  export function cursorPlanName(membershipType?: string): string | undefined;
  export function eventsToRecs(events: any[]): Rec[];
  export async function cursorSnapshot(cfg: Config, deps?: { fetch?: typeof fetch; now?: () => number; token?: () => { jwt: string; userId: string } | null }): Promise<ProviderSnapshot>;
  ```
- [ ] **Step 1: 写失败的测试** `cursor-auth.test.ts`：
  - 用 `bun:sqlite` 造一个 `state.vscdb`（`ItemTable(key,value)`），明文 JWT 时取出 `sub` 最后一段当 userId；`exp` 离现在不到 60 秒返回 null。
  - `decryptSafeStorage`：用同样参数（PBKDF2-SHA1、salt `saltysalt`、1003 轮、16 字节，AES-128-CBC、IV 16 个空格）在测试里加密一段再解出来。
  - `keychain:false` 且值是加密格式时返回 null，不调用 `keychainPassword`。
  - `cursorDbPath("win32", {APPDATA:"C:\\Users\\a\\AppData\\Roaming"})` 是 `…\\Cursor\\User\\globalStorage\\state.vscdb`；Windows 上遇到加密值返回 null。
  - `cookieFor` 输出 `WorkosCursorSessionToken=user_1%3A%3A<jwt>`。
- [ ] **Step 2: 写失败的测试** `cursor-provider.test.ts`，样例从 CodexBar `CursorSandUsageTests.swift:388-400`、`CursorUnifiedUsageStatusTests.swift` 和 `CursorStatusProbe.swift:201-307` 的字段造：
  - 普通 Pro：主条 `totalPercentUsed`，另有 Auto、API 两条，周期取 `billingCycleStart/End`，套餐 `Pro`。
  - 没有 `totalPercentUsed` 时依次退到 auto/api 平均、`used/limit`。
  - 统一账号（`membershipType:"unified_ultra"`、`limitType:"user"`、sand `isUnified:true`、7 天窗口、重置在未来）：只剩一条“本周”，月度三条隐藏；按需花费取 v2 `monthlyUsage.usedCents/limitCents`。
  - 可选接口（sand、v2、`/api/usage`）抛错时主数据照常。
  - 401 / 403：`status:"error"` 且不带报错文字给手机（经 `showOnPhone` 后为 null 或沿用上次）。
  - `eventsToRecs`：`tokenUsage.{inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens}` 映射到 `i,o,cr,cw`，`t` 取 `timestamp`，`m` 取 `model`。
  - 请求：POST 带 `Origin: https://cursor.com`、`Content-Type: application/json`、请求体 `{}`；Cookie 不出现在日志里。
- [ ] **Step 3: 跑两个测试确认失败**。
- [ ] **Step 4: 实现**。钥匙串密码：`security find-generic-password -s "Cursor Safe Storage" -a "Cursor Key" -w`，失败再试 `-a Cursor`，只有 `cfg.cursorKeychain` 为真才跑；面板开关的说明文案写清“第一次会弹系统授权框，点‘允许’”。用量明细增量拉：缓存最后一条事件时间到 `CACHE_DIR/cursor-events.json`，只拉之后的，30 天外的丢掉。价格表加 Cursor 各档（实现时上官网核对）。
- [ ] **Step 5: 跑全量**。
- [ ] **Step 6: 提交** “Cursor 额度卡片：照 CodexBar 读本周期用量、统一账号每周额度、按需花费和用量明细 / Cursor quota card following CodexBar: billing-cycle usage, unified weekly pool, on-demand spend and usage events”。

### Task 9: Cursor 对话登记

**Files:**
- Modify: `helper/src/control/registry.ts`（加 `cursor`）
- Test: `helper/test/acp-cursor.test.ts`

**Interfaces:**
- Consumes: Task 1 的 `accepts`、Task 7 的通用 ACP 补强。
- Produces: 登记表项 `cursor`：`name:"Cursor"`、`kind:"acp"`、`commands:["cursor-agent","agent"]`、`accepts: out => !/grok/i.test(out)`（实测后按 Cursor 命令行 `--version` 的真实输出收紧）、`acp.args:["acp"]`、`canFork:false`、`listWhenMissing:false`、`loginHint` “在电脑终端里运行 agent login”。

- [ ] **Step 1: 写失败的测试** `pickCursorAgent`：注入 `find` 让 `cursor-agent` 不存在、`agent` 存在；`run("--version")` 返回含 “grok” 的输出时 `binInfo("cursor").installed === false`，返回 Cursor 的输出时为真。再用假 agent 测 `authMethods` 里的 `cursor_login` 被选中。
- [ ] **Step 2: 跑测试确认失败**。
- [ ] **Step 3: 实现**。
- [ ] **Step 4: 跑全量**。
- [ ] **Step 5: 提交** “登记 Cursor 对话（agent acp），避开 Grok 同名的 agent 命令 / Register Cursor chat via agent acp, skipping Grok's same-named agent command”。

### Task 10: 真账号核对、版本号、收尾

**前提：** 用户已在这台电脑上登录 Cursor、装好并 `grok login`、装好 Cursor 命令行（设计 4.6）。没到位就停在这里，告诉用户还差哪一步。

- [ ] **Step 1: 跑真小助手**：`cd helper && bun run src/cli.ts serve`，`curl -s localhost:47615/v1/snapshot -H "authorization: Bearer <本机测试令牌>"`，确认有 `grok`、`cursor` 两张卡，数字和 grok `/usage`、Cursor 网页后台一致。差异写进设计 4.6。
- [ ] **Step 2: 模拟手机对话**：`bun run scripts/fake-phone.ts chat --tool grok`、`--tool cursor`（`fake-phone.ts` 的 `--tool` 校验改成查登记表），各发一条要改文件的消息，批准后确认执行；`/stop` 能停。
- [ ] **Step 3: iOS 模拟器**：连真小助手，选 Grok、Cursor 各发起一次对话、批准、停止、看最近的对话；截图存档。
- [ ] **Step 4: 版本号**：`helper/package.json` → `0.5.0`；`ios/project.yml` 的 `MARKETING_VERSION` → `1.2`、`CURRENT_PROJECT_VERSION` 在 1.1 最终上传的构建号上加 1（1.1 上传前不改这里）。
- [ ] **Step 5: 文档**：CLAUDE.md 结构一节加 `control/registry.ts` 一句、`fake-phone.ts` 的 `--tool` 说明加 grok、cursor；设计状态改“已实现”。
- [ ] **Step 6: 全量测试**：小助手、中转、iOS 全过。
- [ ] **Step 7: 提交** “Grok、Cursor 真账号核对，小助手 0.5.0、iOS 1.2 / Verified Grok and Cursor with real accounts; helper 0.5.0, iOS 1.2”。
