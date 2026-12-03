# 工具名单由电脑决定 + 接入 Grok 和 Cursor · 设计

日期：2026-12-02　状态：已实现（第二版：照 CodexBar、T3 Code 的实现重写了 Grok 和 Cursor 部分；2026-12-02 用真账号核对过，差异见 4.6）　范围：小助手（helper）、iOS 应用（含手表）

## 1. 为什么做

用户要求把 Grok、Cursor 这些主流 AI 编程工具“直接接入”，额度和对话都要，并且**照着已有的开源实现做，不从头摸索**。原则沿用 2026-12-02 定下的：**电脑上有什么就显示什么**，不是用户在手机上选的项。

参考实现（都是 MIT，源码 2026-12-02 拉到本机读过）：

- **CodexBar**（`steipete/CodexBar`，macOS 菜单栏额度工具）：Grok 和 Cursor 的额度读取都做全了，下文的接口、字段、文件路径都来自它，标了源码位置。
- **T3 Code**（`pingdotgg/t3code`）：我们接 Antigravity 对话时照的就是它。它的通用 ACP 层里留着一批专门对付 Grok 命令行的绕过办法。

现状：

- SpaceX 2026-08 收购 Cursor，约 11-30 把 Cursor 编辑器改名 Grok Build。但 CodexBar 仍把两者当**两家**：`grok` 命令行（xAI 自己的，2026-05 发布）一家，Cursor 编辑器一家；X 订阅的“统一账号”在 Cursor 那边用 `membershipType` 前缀 `unified_`、`isUnified` 识别，它刻意不凭邮箱去合并（`docs/cursor.md:107-119`）。我们照它，做两家。
- 对话这一层小助手已经有通用 ACP 驱动（Antigravity 在用）。`grok agent stdio` 是 ACP（CodexBar 用它读额度，T3 Code 以前用它对话）；Cursor 命令行官方支持 `agent acp`。
- 额度卡片在手机上是通用的，小助手发什么就显示什么；但“对话可以选哪些工具”在 iOS 里写死成 claude、codex、antigravity 三个，散在十几个文件里。

## 2. 目标、不做的、绝不能出现的

**目标**

1. 手机上对话能选什么工具、叫什么名字、什么颜色、能做什么，都由电脑上的小助手告诉手机。以后再接 Gemini CLI、Copilot 之类，只发新版小助手，不用改 iOS、不用送审。
2. 接入 **Grok**（`grok` 命令行）：
   - 额度卡片：每周额度用了多少、什么时候重置、套餐名（SuperGrok / SuperGrok Heavy）、预付余额；Grok Build / Chat / Imagine 各占多少；本地 30 天 token 用量。
   - 对话：发起对话、批准操作、选模型和思考强度、看电脑上已有的会话并接着聊、停止。
3. 接入 **Cursor**（编辑器 / Cursor 命令行）：
   - 额度卡片：本计费周期用了多少（总的、Auto、API 三条）、周期起止、套餐名；统一账号显示每周额度；按需付费的已用和上限；token 用量（来自 Cursor 后台的用量明细）。
   - 对话：通过 Cursor 命令行 `agent acp` 发起对话、批准、停止、接着聊（以官方 ACP 支持为准）。
4. 老版本互相兼容：新手机连老小助手，退回现在固定的三家；老手机连新小助手，照旧只看到三家（新的额度卡片老手机也能看到）。

**不做（这一版）**

- 不追踪在电脑上直接开的 Grok、Cursor 会话（不推“干完了”“等批准”），和 Antigravity 现在一样。
- 安卓端不改：继续用老的 `tools` 字段，看得到额度卡片，对话里没有新工具。
- 不读浏览器 Cookie（CodexBar 有这条路，但要读用户浏览器的 Cookie 库，而且 Grok 网页接口现在只带 Cookie 也读不到）；只用 Grok / Cursor 自己存在电脑上的登录。
- 不兑换 Grok 的“限额重置券”，也不显示（CodexBar 只显示不兑换，我们先不做）。
- 不刷新任何登录令牌（CodexBar 也不刷新）。

**绝不能出现**

- 电脑上没装、没登录时，手机上出现报错卡片或空卡片（12-02 修的 Antigravity 问题不能重演）。登录过期时同样不报错，卡片沿用上次读到的数据并标时间（现有的 `withFallback`）。
- 凭据不出这台电脑、不经过中转、不进日志；只调 Grok / Cursor 自己界面查额度用的接口。
- 老手机、老小助手任何一边因为这次改动出错或丢功能。

## 3. 做法

考虑过三种，用户 2026-12-02 选了甲。

- **甲、工具名单由小助手下发（选这个）。** 小助手里建一张工具登记表，`/v1/control` 多下发一个有序的 `toolList`，iOS 照着显示；iOS 本地只留老三家的表给老小助手兜底。这次 iOS 改动大一些，以后加工具不用送审。
- 乙、iOS 名单里再写死新工具。改得最少，但以后每加一家都要改 iOS、再审一次。
- 丙、只接额度不接对话。不满足用户要的“对话也接”。

Cursor 对话走 ACP（`agent acp`），不照 T3 Code 改用 `@cursor/sdk`：T3 Code 现在的 Cursor 用的是 SDK，但 SDK **不提供交互式批准请求**（T3 `packages/provider-cursor/src/server/adapter.ts:3711`），而在手机上批准是我们的核心功能；SDK 还要求 Node 22 子进程，小助手是编译好的 Bun 程序，带不进去。

## 4. 怎么做

### 4.1 小助手：工具登记表


新建 `helper/src/control/registry.ts`，每个工具一条：

```ts
interface ToolDef {
  id: string;                 // "claude" | "codex" | "antigravity" | "grok" | "cursor"
  name: string;               // 显示名，产品名不翻译
  shortName?: string;         // 手表、灵动岛这类窄地方
  color: string;              // "#8B7CFF"
  listWhenMissing: boolean;   // 没装时要不要在手机上列出来（带安装引导）：claude/codex 是，其他否
  kind: "claude" | "codex" | "acp";   // 用哪个驱动
  commands: string[];         // 按顺序找可执行文件（见 4.3、4.4 的路径候选）
  acp?: { args(cmd): string[]; env; modes: { ask, edits }; modelConfigId?; effortConfigId? };
  canFork: boolean;
  resumeCommand?: string;     // "agy --conversation {id}"，{id} 是会话编号
  install: () => { before: string; command?: string; after: string };  // 按当前语言
  loginHint: () => string;
  clientNames?: ...;          // pc-log 里“终端里的 X / 桌面端 X”的叫法，没有就用“电脑上的 {name}”
}
```

- `Tool` 类型从三个字符串的联合改成 `string`，合法性一律查登记表（`TOOLS`、`TOOL_NAME`、`bins.ts` 的 `COMMAND` 都改成从登记表取）。
- `server.ts` 组装驱动、历史会话、模型列表的硬接线，改成遍历登记表：`kind:"acp"` 的都用同一套（`makeAcpDriver`、`acpLister/Reader/Transcriber/Versioner`、`acpFetcher`）。
- 写死的地方按 2026-12-02 的盘点逐个换掉：`chat-routes.ts` 的工具校验和 75 行报错文案、403 行的 fork 拦截（改看 `canFork`）、`acp-driver.ts` 400 行的 fork 拦截和 338-339 行的 `"model"`/`"thought_level"`（改用 `modelConfigId`/`effortConfigId`，默认还是这两个）、`models.ts` 的 `failText`（改用 `loginHint`）、`history.ts` 534 行超时文案、`pc-log.ts` 的 `NAMES` 和 382 行（改成“`kind:"acp"` 不读会话文件”）、`hook-manager.ts` 的三家写死（改成遍历，不支持钩子的统一给原因）、`procs.ts` 的 `pids`、`projects.ts`（项目列表：`kind:"acp"` 且没有历史会话可读的工具，列出所有已知项目——别的工具用过的加上手动添加的——而不是只列手动添加的，免得选了新工具列表是空的）、`panel.ts` 的 `TOOL_INSTALL`/`HOOK_TOOLS` 和三处写死名字的文案。
- ACP 的可选能力按 `initialize` 返回的 `agentCapabilities` 决定：不支持 `session/list`/`session/load` 的工具，`hasHistory` 为否，手机不显示“最近的对话”。结果缓存，跟着 `binInfo` 的 10 分钟走。

### 4.2 小助手：下发给手机的 `toolList`

`GET /v1/control` 在原有字段之外加：

```json
"toolList": [
  { "id": "claude", "name": "Claude Code", "shortName": "Claude", "color": "#FF8A3D",
    "installed": true, "version": "2.1.3", "listWhenMissing": true,
    "canFork": true, "hasHistory": true, "hasModels": true, "hasEffort": true,
    "resumeCommand": null, "resumeHints": { "terminal": "…", "desktop": "…", "ide": "…" },
    "install": { "before": "…", "command": "npm install -g @anthropic-ai/claude-code", "after": "…" } },
  …
]
```

- 数组顺序就是手机上的顺序：claude、codex、antigravity、grok、cursor。
- 文案字段按请求的 `Accept-Language` 用 `tr()` 出中文或英文（中转白名单里已经放行了这个头）。
- 原来的 `tools` 字典和 `claude` 字段原样保留，给老手机和安卓。
- `hello` 的 `caps` 加 `"toolList"`。
- 只有 `installed` 为真或 `listWhenMissing` 为真的才下发（电脑上有什么就显示什么）。

### 4.3 Grok

**找命令**：`GROK_CLI_PATH` → PATH 里的 `grok` → `~/.grok/bin/grok`、`~/.local/bin/grok`、`/usr/local/bin/grok`、`/opt/homebrew/bin/grok`；Windows 加 `.exe`（CodexBar `PathEnvironment.swift:228-247`）。数据目录 `$GROK_HOME`，默认 `~/.grok`。

**额度**（新 provider `helper/src/providers/grok.ts`，id `grok`，名字“Grok”，订阅类）。照 CodexBar 的顺序，前一条失败才走下一条（`GrokProviderDescriptor.swift:126-133`）：

1. **`grok agent stdio` 的 `_x.ai/billing`**（`GrokRPCClient.swift`）：起 `grok agent stdio`，每行一条 JSON-RPC（不带 Content-Length）；先 `initialize`（`{"protocolVersion":"1","clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}}`，4 秒），再 `_x.ai/billing`（`{}`，3 秒），超时就杀进程。结果先按新版 credits 结构解析，不行再按旧版（`billingCycle`、`monthlyLimit`、`usage.totalUsed`，金额都是 `{val: 分}`）。错误码 `-32601` 表示没这个方法。
2. **命令行代理接口**（`GrokCreditsProxyFetcher.swift`）：读 `~/.grok/auth.json`，取键前缀 `https://auth.x.ai::` 的项（没有再取含 `/sign-in` 的键），用其中的 `key`；`expires_at` 已过就不发请求。`GET https://cli-chat-proxy.grok.com/v1/billing?format=credits`，请求头 `Authorization: Bearer <key>`、`x-xai-token-auth: xai-grok-cli`、`Accept: application/json`，15 秒。
   - `config.creditUsagePercent`：本周期已用百分比（钳到 0–100）；没有时用 `onDemandUsed.val / onDemandCap.val` 兜底。
   - 周期：`end` 取 `config.currentPeriod.end`，没有取 `billingPeriodEnd`；`start` 跟着同一组字段取，不混用。`currentPeriod.type` 为 `USAGE_PERIOD_TYPE_WEEKLY` 时窗口 10080 分钟。
   - `config.productUsage[]`（`{product, usagePercent}`，`GrokBuild`/`GrokChat`/`GrokImagine`/`GrokAppBuilder`）：各项相加和总百分比差不超过 1 个点才用，有一条坏数据整组丢弃；只有总百分比是接口直接给的才显示明细（`GrokCreditsProxyFetcher.swift:144-173`）。
   - `config.prepaidBalance.val`：预付余额（美分）。
3. **套餐名**：`GET https://cli-chat-proxy.grok.com/v1/settings`（同样的头，2 秒）的 `subscription_tier_display`；没有再用 billing 里的 `subscriptionTier`；再没有、`auth_mode=="oidc"` 时显示 SuperGrok。归一化照 `GrokPlan.swift:8-27`。失败不影响用量。

- 网页 gRPC 那条（`grok.com/...GetGrokCreditsConfig`）不做：现在要浏览器里的密钥，只带 Bearer 常常也读不到（CodexBar `docs/grok.md:126-129`）。
- 窗口：总的一条“本周”；产品明细做成同一张卡上的几条窗口（“Grok Build 占比”等），手机端现有的多环显示就能放下。具体呈现实现时在模拟器上看效果定。
- 团队身份（`principal_type=team`）且 `-32601`：只显示身份和套餐，不报错（`GrokStatusProbe.swift:185-197`）。

**本地用量**（`GrokLocalSessionScanner.swift`）：扫 `~/.grok/sessions/<编码后的目录>/<会话 id>/`（只看第二层），最近 30 天。优先读 `usage.json` 的 `turns[]`（`endedAt`、`totalTokens`、`modelUsage`、`primaryModelId`），按 `endedAt` 计入当天；没有就读 `signals.json`（`totalTokensBeforeCompaction + contextTokensUsed`，日期按文件修改时间）。T3 Code 另一种读法：`sessions/` 下递归找 `updates.jsonl`，`sessionUpdate=="turn_completed"` 的行带 `usage`（`inputTokens`、`cachedReadTokens`、`reasoningTokens`、`costUsdTicks`，除以 1e10 是美元），实现时两种都支持，哪个有用哪个。

**月费**：接口不给，按套餐名查我们自己的价格表（实现时按官网核对）。

**对话**（登记表 `kind:"acp"`，args `["agent","stdio"]`）：

- 通用 ACP 层照 T3 Code 补上 Grok 需要的处理（T3 `packages/provider-acp/src/server/adapter.ts`、`packages/effect-acp/src/protocol.ts`）：
  - JSON-RPC 通知绝不能带 `id`，否则 Grok 当成坏请求静默丢掉（`protocol.ts:1069-1070`）。
  - `session/load` 回放的更新带 `_meta.isReplay: true`；空文本的 `agent_message_chunk` 是保活，不算回放（`runtimeModel.ts:1492-1515`）。
  - 停止：先停掉本地等待，再发 `session/cancel`（`adapter.ts:772`）；停过之后进程可能一直报 `task_already_running`，要重起进程（`:795`）——我们本来就每条消息起一个进程，天然满足。
  - 收尾等 3 秒：Grok 的总结可能比工具结果晚两秒多（`:173-174`）。
  - 命令退出码只在 completed / failed 时采信（`:1520-1532`）。
  - 扩展通知 `_x.ai/session/prompt_complete`、`_x.ai/queue/changed`、`_x.ai/sessions/changed` 静默忽略；未知扩展请求回 `methodNotFound`。
- 认证：`initialize` 返回的 `authMethods` 里取 `type` 为空或 `"agent"` 的（Grok 是 `grok-login`）；错误码 `-32000` 先 `authenticate` 再重试（T3 `AcpSessionRuntime.ts:1091-1104, 2409-2455`）。都不行就提示“在电脑终端里运行 grok login”。
- 模式、模型、强度：`configOptions` 按 `category` 认（`mode`、`model`、`thought_level`；T3 `sessionConfig.ts:31-34`）；有 `category:"mode"` 就用 `session/set_config_option`，没有才退回 `session/set_mode`（`AcpSessionRuntime.ts:2968-2999`）。Grok 的模型 id 带版本号（`grok-4.6` 这类），思考强度在模型的 `_meta.reasoningEfforts` 里（T3 `probe.ts:68-98`）。
- 批准：照 T3 的选项选法——同意 `allow_once`，本会话都同意 `allow_always`（没有就 `allow_once`），拒绝 `reject_once`（`adapter.ts:1828-1847`）。“改文件不用问”对应 Grok 哪个模式，按 `configOptions` 里的模式列表对上（Grok 的自动模式只会就“分类器拒绝”来问，T3 `adapter.ts:599`）。
- 会话：恢复优先 `session/load`，没有再 `session/resume`（`AcpSessionRuntime.ts:2468-2498`）；`session/list` 有就提供“最近的对话”。

### 4.4 Cursor

**找登录**（`CursorAppAuth.swift`）：

- macOS `~/Library/Application Support/Cursor/User/globalStorage/state.vscdb`，Windows `%APPDATA%\Cursor\User\globalStorage\state.vscdb`，只读打开（WAL 模式没有侧车文件时用 immutable 方式，免得在 Cursor 目录里建文件，`:280-297`），取 `ItemTable` 里 `cursorAuth/accessToken`。
- 值以 `cursor-safe-storage:v1:` 开头时是加密的（macOS）：密码在钥匙串服务 `Cursor Safe Storage`（账户先试 `Cursor Key` 再试 `Cursor`），PBKDF2-SHA1、salt `saltysalt`、1003 轮、16 字节密钥，AES-128-CBC、IV 16 个空格（`ChromiumSafeStorage.swift:44-100`）。**读钥匙串第一次会弹系统授权框**，要在电脑面板上先说明再读（引导放进产品，不靠聊天）。
- 令牌是 JWT：`sub` 按 `|` 切取最后一段当 userId；`exp` 离现在不到 60 秒就不用。
- Cursor 命令行登录后留下的 `~/.config/cursor/auth.json` 的 `accessToken` 也认（`:376-403`）。
- 请求带 Cookie `WorkosCursorSessionToken=<userId>%3A%3A<jwt>`、`Accept: application/json`，15 秒；POST 再加 `Content-Type: application/json`、`Origin: https://cursor.com`、请求体 `{}`（`CursorStatusProbe.swift:1354-1393`）。

**额度**（新 provider `helper/src/providers/cursor.ts`，id `cursor`，名字“Cursor”，订阅类），接口都在 `https://cursor.com`：

- `GET /api/usage-summary`（必需）：`billingCycleStart/End`、`membershipType`、`limitType`、`individualUsage.plan.{used,limit,totalPercentUsed,autoPercentUsed,apiPercentUsed}`（金额美分、百分比已是 %）、`individualUsage.onDemand.{used,limit}`、`teamUsage`。主条用 `totalPercentUsed`，没有依次退到 auto/api 平均、`used/limit`（`CursorStatusProbe+UsageSummary.swift:44-62`）。
- `POST /api/dashboard/get-sand-usage-status`（5 秒，可选）：`usagePercent`、`nextResetTimestampUtc`、`currentPeriodStart`、`isUnified`。**统一账号**（`membershipType` 以 `unified_` 开头且 `limitType=="user"`，并且这里 `isUnified` 为真、窗口 7 天、重置时间在未来）时主条换成“本周”，隐藏旧的月度三条（`CursorStatusProbe.swift:459-485`）。
- `GET /api/dashboard/v2/usage-status?scope=user`（仅统一账号）：`monthlyUsage.{usedCents,limitCents,resetsAt}` 作按需付费的花费（旧 summary 统一后可能报 0）。
- `GET /api/usage?user=<sub>`（旧版按次计费，统一账号不调）：`gpt-4.{numRequests,maxRequestUsage}`。
- 可选接口失败都不影响主数据。
- 套餐名：`membershipType` 照 `CursorStatusProbe.swift:547-560` 的表映射（free→Free、pro→Pro、pro_plus→Pro+、ultra→Ultra、team→Team…，没映射的原样）。月费查我们自己的价格表。

**用量**：Cursor 本地记录的 token 数不准，不用。照 CodexBar 调 `POST /api/dashboard/get-filtered-usage-events`（`{page, pageSize:1000, startDate, endDate}`，日期毫秒字符串），每条有 `timestamp`、`model`、`tokenUsage.{inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalCents}`、`chargedCents`（`CursorUsageEventsFetcher.swift:460-492`），汇总成今天 / 30 天的 token 和花费。只拉增量，存进缓存，别每次刷新都拉 30 天。

**对话**（登记表 `kind:"acp"`，命令 `agent`/`cursor-agent`，args `["acp"]`）：

- 命令重名：Grok 命令行也装一个叫 `agent` 的命令（T3 `docs/user/providers-grok.md:37`）。找 `agent` 时跑 `--version` 看输出认是不是 Cursor 的，不是就跳过；`cursor-agent` 优先。
- 认证：Cursor 在 `authMethods` 里给 `cursor_login`；没登录提示“在电脑终端里运行 agent login”。
- 其余走 4.3 里同一套通用 ACP 处理；能不能列历史、能不能接着聊按 `initialize` 返回的能力开关。

### 4.5 iOS


- `AgentTools` 从写死的表改成数据：`ControlClient` 解码 `toolList`（新结构 `AgentToolInfo`），有就用它；没有（老小助手）就用本地内置的老三家，内容和现在完全一样。
- 下面这些地方都改成读 `AgentToolInfo`，不再按 id 分支：`AgentTools.all/visible/name/resumeCommand/canFork`、`ChatPicker.resumeHint`（272-284）、`ChatPickerViews.swift:577`（改用 `canFork`）、`InstallGuide.swift`（安装步骤由下发的 `install` 显示）、`ControlViews` 的“电脑上装了”列表、`ChatComposeView` 的工具选择器和色点、`PCHistory`（看 `hasHistory`）、`SessionAlerts.ToolColor`、`Sessions.toolName`、`Shared/PetActivity.swift`（灵动岛名字）、手表 `WatchSessions.swift` 的颜色。
- 不认识的颜色、名字都有兜底：名字用 id 首字母大写，颜色灰色。
- 本地化：三家名字连写的旧句子（“Claude Code、Codex、Antigravity …”）改成不点名的说法（“电脑上的 AI 工具”），或者用下发的名字拼。
- 手表、灵动岛、表盘小组件在别的进程里，看不到 `ControlClient`：手机把收到的 `toolList` 存进 App Group（`SharedStore`），并随现有的手表同步一起发过去；这几处按 id 查这份缓存，查不到用兜底（名字首字母大写、颜色灰色）。表盘上额度的缩写（`Pace.swift` 的 "AG" 这类）属于额度卡片那套，不归 `toolList` 管，`grok`、`cursor` 的缩写在 `shortProviderName` 里给 "GK"、"CU"（这一处随 1.2 一起改，以后新 provider 走首字母兜底）。
- 演示模式不变（演示数据仍是老三家）。
- 不调高 `minHelperVersion`。


### 4.6 实测

参考实现已经给了接口和字段，开工时不用摸索，只是对照实物核一遍（字段名、模式 id、版本差异）：

- 这台电脑：Cursor 没登录、没装 Cursor 命令行和 `grok`。需要用户在电脑上登录 Cursor、装好 `grok` 并 `grok login`（免费档就行），Cursor 命令行一并装上。安装和登录由用户自己做。
- 先做不依赖实物的部分（登记表、`toolList`、iOS、按参考实现写好的解析和假数据测试），实物到位后用真数据跑一遍、把差异写进本节。

**2026-12-02 真账号核对**（SuperGrok + Cursor Premium，同一个 X 订阅的统一账号；grok 1.0.98，Cursor 命令行 2026.12.02-5c6ebdc）。和参考实现不一样的地方，都已经改了代码：

- Grok 额度：`grok agent stdio` 的 `_x.ai/billing` 要 3.6 秒左右，等待从 3 秒放宽到 10 秒（原先总是超时退到代理接口）。命令行这条路的返回不带 `productUsage`，所以各产品占比只在退到代理接口时才有；产品名 `GrokBot` 显示成 “Grok Bot”。
- Grok 对话：模式只认 `default`、`plan`、`ask`、`agent`，没有“改文件不用问”（命令行只有一刀切的 `--always-approve`）。两档都用 `default`；“改文件不用问”时小助手自己同意改文件的批准，跑命令照样问手机。认证方式是 `cached_token`、`grok.com`（不带 type）。`allow_always` 的名字是 “allow edits … for this session”，确实只管本会话。能力：`loadSession`、`list`、`resume`、`close` 都有。简单的只读命令（`ls`）Grok 自己不问。
- Cursor 额度：新套餐的 `membershipType` 是 `premium`（还有 `plus`、`super`），**不带** `unified_` 前缀；统一账号要看 sand 接口的 `isUnified`，套餐名直接用它的 `cursorPlanName`。统一账号只剩“本周”一条，和 Grok 是同一个池子、同一个重置时间（Cursor 给 0.35%，Grok 接口取整成 1%）。v2 接口另有 `weeklyIncludedUsage`、`weeklyIncludedUsageByProduct`（Grok Bot / Grok Build 各花了多少），暂未用。
- Cursor 对话：没登录时 `authenticate`（`cursor_login`）一直不回，加了 15 秒上限后报“没登录、去终端 agent login”。建会话要 19 秒左右，登记表加 `startupMs: 45000`，读模型清单、准备对话按它放宽。**改文件从不先问**（agent 模式下没有改文件的批准，T3 Code 也标了 `supportsFileChangeApproval:false`），名单里发 `asksBeforeEdits:false`，手机新对话页照实说明；跑命令会问。`Allow always` 会写进 `~/.cursor/cli-config.json` 的永久白名单，按长期生效处理，不给“本会话都允许”。被拒绝的命令 Cursor 之后报 `completed`，按拒绝显示。Cursor 网络出错时把错误当回复文字发出、这一轮按正常结束。模型 id 带方括号参数（`default[]`、`gpt-5-mini[]`），显示名正常，没有思考强度这一项。
- 命令名：Cursor 命令行同时装了 `agent` 和 `cursor-agent`（`~/.local/bin`），`--version` 输出 `2026.12.02-5c6ebdc`；Grok Build 的 `agent` 输出 `grok 1.0.98 (…)`，靠这个区分。
- 模拟器、真机经中转的界面核对没做（这次直接用真命令行跑了对话驱动，覆盖了对话、批准、拒绝、停止、接着聊、历史、模型清单）。

### 4.7 测试

- 小助手：登记表和 `toolList` 的单元测试（字段齐全、顺序、按语言出文案、没装的不发）；Grok、Cursor 额度解析用 CodexBar 测试里的样例 JSON（`GrokCreditsProxyFetcherTests.swift:28-40`、`CursorSandUsageTests.swift:388-400`、`CursorUnifiedUsageStatusTests.swift` 等）做假数据测；本地用量扫描用造的 `usage.json`/`signals.json`/`updates.jsonl` 测；`showOnPhone` 加 `grok`、`cursor`；ACP 部分用现有的假 agent 测法加上 Grok 的几个坑（通知不带 id、回放标记、取消）。现有 728 个测试不能挂。
- iOS：`toolList` 解码（含字段缺失）、老小助手兜底、`AgentTools` 各个查询；现有 184 个测试不能挂。模拟器连真小助手：选 Grok、Cursor 各发起一次对话、批准、停止、看历史。
- 真机：手机经中转用新工具对话一次。

### 4.8 发布

- 小助手 0.5.0：Grok、Cursor 额度卡片、工具登记表、`toolList`。发出去后老手机就能看到两张新额度卡片。
- iOS 1.2：工具名单由电脑决定、Grok 和 Cursor 对话。1.1 已经在送审流程里，不等这个。

## 5. 我自己定的（你可以改）

- 照 CodexBar 分成 Grok、Cursor 两家，不合并。统一账号的人两张卡会显示同一个周额度池，这是 CodexBar 的做法，先照它。
- Cursor 对话走 `agent acp`，不走 T3 Code 用的 `@cursor/sdk`（SDK 没有批准请求，见第 3 节）。
- 不读浏览器 Cookie、不刷新令牌、不兑换重置券（第 2 节）。
- Cursor 加密令牌要读钥匙串，第一次会弹系统授权框；先在电脑面板上说明，用户点了再读。
- 手机上工具顺序：claude、codex、antigravity、grok、cursor。
- 安卓这次不改。
- 不等实物，先做不依赖实物的部分（4.6）。
- 手表、灵动岛、小组件拿名单靠手机缓存转发，不改小助手的会话接口（4.5）。
- 没历史会话的 ACP 工具，项目列表列出所有已知项目（4.1）。
- 新工具不做手机上的手动选档；套餐名从接口读，月费查自己的价格表。

## 6. 风险

- 这些额度接口都不公开（CodexBar 也是这么用的），以后可能变。对策：照 CodexBar 宽松解析、多条路兜底；解析失败沿用上次数据并标时间，小助手日志记一行，我们发现后发新版。CodexBar 更新时对照它的改动跟进。
- Cursor 改名 Grok Build 才几天，命令名、数据目录可能还会变；找命令和找登录都按候选列表来，改了加候选即可。

## 7. 留给实现的

- 登记表里各字段的具体文案（安装引导、回电脑接着聊的提示）。
- `toolList` 解码在 iOS 里放哪个文件、`AgentTools` 怎么改成可注入。
- Grok、Cursor 的颜色。
- 套餐价格表。
- Grok 产品明细在卡片上怎么摆。
