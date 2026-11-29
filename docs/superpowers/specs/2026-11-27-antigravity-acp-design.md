# 遥控对接 Antigravity（通用 ACP 驱动）· 设计

日期：2026-11-27　状态：待确认（审阅过一轮，2026-11-27 补了实测结果和“每条消息重新接上”的决定）　范围：小助手（helper）、iOS 应用

## 1. 为什么做

手机上现在能遥控电脑上的 Claude Code 和 Codex：发起对话、批准操作、接着聊电脑上的会话。额度面板里已经显示的第三家 Antigravity 还不能遥控。

这次把 Antigravity 接进来，有两个目的：

- 遥控覆盖到额度面板里的三家，和 T3 Code 这类竞品在“支持哪些工具”上不落下风。
- 驱动做成通用的 ACP 驱动。以后接 Cursor、OpenCode、Kiro 等支持 ACP 的工具，主要工作只剩加一份配置和逐个测试。这也是以后远程推送订阅的基础。

## 2. 目标、不做的、绝不能出现的

**目标**

- 手机上能选 Antigravity 发起对话，选“每一步都问我”或“改文件不用问”。
- Antigravity 要执行命令、改文件时，手机上出现批准卡片，同意或拒绝后它照着做。
- 手机上能看到 Antigravity 的回复（逐字出现）、它调了哪些工具、工具的结果。
- 手机上能选 Antigravity 的模型和思考强度。
- 手机上能看到电脑上已有的 Antigravity 会话，点进去看最近的对话，接着聊。
- 手机上能停止正在跑的一轮。

**不做（第一版）**

- 不追踪在电脑上直接开的 Antigravity 会话（IDE 或 `agy` 命令行里自己开的）：手机的会话列表看不到它在跑，也不提醒“完成”“等批准”。T3 Code 也不做这个。以后摸清 Antigravity 有没有类似 Claude 的钩子再单独做。
- 不做“另开一份接着聊”（分叉）。`agy acp` 1.5.18 没有声明支持分叉。接着聊一律在原会话上继续。
- 不接 Cursor、OpenCode 等其他 ACP 工具，只留好接口。
- 安卓端没有遥控对话功能，这次不改。
- 不改额度面板、用量统计里 Antigravity 的部分。

**绝不能出现**

- 不能另建一份 Antigravity 配置目录让用户重新登录。T3 Code 为了隔离设了独立的 `GEMINI_HOME`，我们**反着做**：直接用用户自己的 `~/.gemini`，共用登录和历史，否则手机上看不到电脑上的会话。
- 不能往用户的 Antigravity 历史里塞一堆空会话（例如为了查模型列表而建的会话），见 4.4。
- 手机传来的模型名、思考强度，不在 Antigravity 给的列表里的一律不用（和现在 Claude、Codex 的白名单一样）。

## 3. 做法

考虑过三种，选了甲。

- **甲、用 ACP 官方 TypeScript 库做协议层，自己写一层薄驱动（选这个）。** 依赖 `@agentclientprotocol/sdk`（目前 2.12.0，要求同时装 `zod`；它的另一个依赖 `@modelcontextprotocol/server` 是可选的，不装）。协议收发和消息格式由官方库保证，驱动只负责把 ACP 事件翻译成小助手现有的事件格式。参数和坑照抄 T3 Code（MIT 许可）的 Antigravity 实现。
- 乙、照 Codex 驱动那样手写 JSON-RPC 收发。零依赖，但协议细节要自己维护，ACP 升级要跟着改。
- 丙、把 T3 Code 的 ACP 包整个搬进来。它建立在 Effect 框架上，光通用适配器就有 50 多万字符，引进来等于多一套写法、多一大块不熟的代码。

## 4. 怎么做

### 4.1 实测过的 `agy acp` 行为（1.5.18，2026-11-27 在本机试过）

- `agy acp` 起一个走标准输入输出的 ACP 服务，`initialize` 返回协议版本 1，会话能力有 `resume`、`close`、`load`、`list`，没有 `fork`。
- `session/new` 返回：
  - `modes`：`default`（编辑和命令都先问）、`accept-edits`（工作区里改文件不问）、`auto`、`plan`。
  - `configOptions`：`model`（如 `gemini-4-neon`、`claude-opus-5-5`）、`thought_level`（`low`、`medium`、`high`、`xhigh`）、`mode`。
- 一轮对话里依次收到 `session/update`：`session_info_update`（带标题）、`agent_thought_chunk`、`agent_message_chunk`、`tool_call`、`tool_call_update`（状态 `pending` → `in_progress` → `completed` 或 `failed`）、`usage_update`。
- 要权限时发 `session/request_permission`，带 `toolCall`（`kind` 如 `edit`、`execute`，`title` 如 `ls -la`，改文件时 `content` 里有 diff），选项只有 `allow`（`allow_once`）和 `deny`（`reject_once`）。
- `session/prompt` 在这一轮结束时返回 `stopReason`（试到的是 `end_turn`）和用量。
- `session/list` 能列出电脑上全部 Antigravity 会话（试到 46 个），每个带 `sessionId`、`cwd`、`title`、`updatedAt`，包括 IDE 和命令行里开的。
- 带上 T3 Code 用的 `AGY_ACP_FORCE_FILE_STORAGE=1` 和不带，`session/list` 列出的是同一批会话（都是 46 个），说明用的是同一份存储。
- 只 `session/new` 不发消息，会话不会出现在 `session/list` 里，不会留下空会话。
- `session/set_config_option` 改模型和思考强度只影响这个会话：改完后 `~/.gemini` 下的设置文件没有任何变化。
- `session/load` 一个旧会话会把历史重放成 `session/update`，但不改这个会话的 `updatedAt`，读历史不会打乱电脑上的会话顺序。

### 4.2 小助手：工具类型

- `Tool` 加一个 `"antigravity"`。`UsageTool` 原来是 `Tool | "antigravity"`，改成等于 `Tool`。
- 所有写死 `["claude", "codex"]` 的地方改成从一份工具清单读（`chat-routes.ts`、`history.ts`、`projects.ts`、`index.ts` 的工具状态等）。会话追踪（`sessions/`）只会产生 claude、codex 两种，不用动。
- `bins.ts` 找命令行时，Antigravity 的命令名是 `agy`（T3 Code 还会找 macOS 上叫 `antigravity` 的托管版，我们只找 `agy`）。
- 工具状态接口 `tools` 里加 `antigravity`，手机据此决定显不显示这个选项。

### 4.3 小助手：通用 ACP 驱动

新文件 `helper/src/control/acp-driver.ts`，实现现有的 `AgentDriver` 接口（`helper/src/control/agent.ts`）。按工具传一份配置：

```ts
// 示意
{
  tool: "antigravity",
  bin: () => bins("antigravity").path,
  args: ["acp"],
  env: { AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "1" },
  modes: { ask: "default", edits: "accept-edits" },
}
```

**进程怎么起（你定的）：每条消息重新接上。** 手机每发一条消息，驱动新起一个 `agy acp` 进程，`session/resume` 接上会话，跑完这一轮就结束进程。这样你在电脑上同一个会话里聊过的内容，手机下一条消息一定能接上。代价是每条消息多一两秒启动时间。两边恰好同时在跑同一轮时会怎样说不准，第一版接受这个风险，不做冲突检测（Antigravity 没有 Codex 那样的写锁可查）。

所以 `AgentHandle` 的实现是：`open()` 只记下参数（第一次是新对话时，先起进程建好会话、拿到 `sessionId` 再结束）；`send()` 起进程 → `initialize` → `session/resume` → 设执行模式和模型 → `session/prompt` → 等这一轮返回 → 结束进程。同一个对话的消息排队，一轮没完不起下一个进程。

**打开会话**

- 新对话：`initialize` → `session/new`（`cwd` 是项目目录，`mcpServers` 为空）→ 设执行模式 → 有模型、强度就设上。拿到 `sessionId` 后发 `{ k: "session", id }`。
- 接着聊：`initialize` → `session/resume`（照 T3 Code，用 resume 不用 load，不重放整段历史）。
- `fork: true`：驱动不支持，直接回 `fatal`，原因写“Antigravity 不支持另开一份，可以直接接着聊”。手机端本来就不该发（见 4.6）。

**事件翻译**

| ACP | 小助手事件 |
|---|---|
| `agent_message_chunk` | `textDelta`；一轮结束时按已有文字收尾 |
| `agent_thought_chunk` | 丢掉（现有两家也不给手机看思考过程） |
| `tool_call`、`tool_call_update` | `activity`，同一个 `toolCallId` 用同一个 id；状态 `pending`、`in_progress` → `running`，`completed` → `ok`，`failed` → `error`，被拒绝的 → `denied` |
| 工具内容里的 diff、终端输出 | `activity` 的 `detail`（`detailKind` 分别为 `diff`、`output`） |
| `session/prompt` 返回 `end_turn` | `turnEnd: done` |
| 返回 `cancelled` | `turnEnd: aborted` |
| 返回其他原因（`refusal`、`max_tokens` 等）或报错 | `turnEnd: failed`，原因转成中文 |
| 进程退出、没登录 | `fatal` |
| `session_info_update`、`usage_update`、`available_commands_update` | 不转 |

`tool_call` 的 `kind` 对到现有的动作类别（`ActionKind`）：`edit`、`delete`、`move` → `edit`，`execute` → `shell`，`read` → `read`，`search` → `search`，`fetch` → `web`，其他 → `other`。摘要用 `title`。

**批准**

收到 `session/request_permission` 时调 `ask()`，用 `toolCall` 里的类别、标题、diff 组成批准卡片。结局是同意就选 `kind` 为 `allow_once` 的选项，拒绝或超时就选 `reject_once` 的选项。

**停止**

`interrupt()` 给正在跑这一轮的进程发 `session/cancel`，等 `session/prompt` 返回、进程结束后才算停下（T3 Code 的 `wait-for-prompt`）。期间权限请求一律回 `cancelled`。

**换模型、强度**

`configure()` 只记下新的模型和强度；每次 `send()` 起进程后用 `session/set_config_option` 设 `model` 和 `thought_level`，所以下一条消息起生效。实测这只影响这个会话，不改电脑上的默认设置。

**登录**

没登录时 `agy acp` 会报需要认证。驱动不在手机上走登录，回 `fatal`，原因写“电脑上的 Antigravity 还没登录，先在电脑上打开一次 agy 登录”。

### 4.4 小助手：模型列表

`models.ts` 加 Antigravity：起一个 `agy acp`，`session/new` 读出 `configOptions` 里的 `model` 和 `thought_level`，整理成现有的 `ModelList`（每个模型的强度都是 `thought_level` 那一组，默认值用 `currentValue`）。缓存规则和现有两家一样（成功 10 分钟，失败 30 秒）。

实测只建会话不发消息不会留下空会话（见 4.1），读完 `session/close` 再结束进程即可。

### 4.5 小助手：电脑上的会话（接着聊、最近的对话）

`history.ts` 给 Antigravity 补齐四个函数：

- 列表：`session/list`，转成 `HistSession`（`updatedAt` 转毫秒，标题用 `title`）。
- 读上文、读整个会话：起一个 `agy acp`，`session/load` 那个会话，收集它重放出来的 `session/update`，按 4.3 同一套规则转成 `HistItem`，收完关掉进程。
- 版本：用列表里的 `updatedAt`（实测 `session/load` 不改它，缓存能命中）。

`pc-log.ts`（第四版的“认出会话是用什么开的、电脑上后来又聊了什么”）对 Antigravity 不做：用什么开的一律算“电脑上的 Antigravity”，不查电脑上后来的新内容。

### 4.6 iOS

把写死的两家放开成三家（目前约 40 处判断）：

- 发起对话、接着聊里的工具选项加 Antigravity，电脑上没装（工具状态里 `installed` 为假）就不显示。
- 显示名“Antigravity”；“改文件不用问”那档说明写“改文件不用问，运行命令问我”。
- 接着聊 Antigravity 的会话时，不出现“另开一份”的选择，直接接着聊。
- 回电脑上继续的命令提示写 `agy --conversation <会话 id>`。
- 工具颜色、图标给 Antigravity 补一个。
- `Snapshot.minHelperVersion` **不调高**：调高会让还没更新小助手的用户整台电脑都连不上。旧小助手的工具状态里没有 `antigravity`，手机据此不显示这个选项就够了。

### 4.7 测试

- 驱动用 ACP 官方库自带的 agent 端在进程内起一个假 Antigravity，测：新对话、事件翻译、批准同意和拒绝、停止、接着聊、换模型、子进程退出。不在测试里起真的 `agy`。
- 历史：给几段录下来的 `session/load` 重放内容，测转成的条目。
- `scripts/fake-phone.ts` 的 `--tool` 加 `antigravity`，手动在真机上走一遍：发起、批准、拒绝、停止、接着聊电脑上的会话。
- iOS：现有的选择器测试补 Antigravity 的用例（没装不显示、接着聊不出现分叉）。

## 5. 我自己定的（你可以改）

- 思考过程不给手机看，和 Claude、Codex 一致。
- 执行模式只用 `default` 和 `accept-edits` 两档，不开放 `auto`（安全命令也不问）和 `plan`。
- 只找 `agy` 这个命令，不去找 Antigravity 桌面应用里带的托管版。
- 第一版不支持分叉；以后 `agy` 声明支持时再加。

## 6. 开工前

- 当前分支 `feat/adopt-choice` 上还有没提交的对话第四版改动（`pc-log.ts` 等）。这次的改动建立在它之上，建议先把它提交了再开新分支。
- 本机试 `agy acp` 时在 Antigravity 历史里留了两个测试会话（标题 “Create File And List Directory”、“Count Shell Command Entries”），可以手动删掉。

## 7. 留给实现的

驱动内部怎么拆函数、工具清单放在哪个文件、iOS 上每处判断具体怎么改、Antigravity 的颜色和图标选什么、错误原因的具体措辞。
