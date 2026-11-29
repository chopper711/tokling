# AI 任务状态感知与互动 · 设计

日期：2026-11-25　状态：已定稿（2026-11-25 用户确认）　范围：只做设计，不含实现

## 1. 目标

让 TokenPet 从"看用量"变成"看现场"：电脑上每个 AI 会话在干什么、干到哪一步、要不要人管，手机上的眼睛和手表都第一时间表现出来。

原则三条：

1. **状态一定展示，打扰可以屏蔽。** 眼睛表情和屏幕上的状态条不能关（那是产品本体）；震动、声音、手表提醒、实时活动都能按状态、按工具、按项目关。
2. **拿不准就说拿不准。** 每个状态都带来源和可靠度，推测出来的在界面上写"可能"，不装成确定。
3. **电脑端自包含、只读。** 不要求客户装别的东西；**不往客户的 AI 工具配置里写任何东西**（不装 hooks），所有状态都从日志和进程信息里读出来。

## 2. 现状（读代码得到的）

| 模块 | 现在的样子 | 对这次设计的影响 |
|---|---|---|
| `helper/src/server.ts` | 只有 `/v1/snapshot`、`/v1/refresh`、`/v1/settings` 和配对接口；每 5/10/20 分钟后台刷新一次 | 没有任何会话级数据，也没有推送通道 |
| `helper/src/logscan.ts` | 增量读 jsonl，但解析器只产出 token 记录 `Rec`，并且只在刷新时扫 | 增量读的底子可以复用，要加一条"盯活跃文件"的快通道 |
| `HelperClient.swift` | 手机每 60 秒拉一次快照 | 60 秒的延迟做不了状态提醒，必须加事件流 |
| `PetBrain.swift` | 情绪只由"最紧张的额度"和触摸决定；**10 分钟没摸就睡着**，不管电脑上有没有任务在跑 | 睡不睡要改成由任务空闲时长决定；"着急"要从主情绪降成叠加效果 |
| `PetLiveActivity.swift` / `PetActivity.swift` | 实时活动只装额度、省钱数、3 档小眼睛；只在应用开着时本地更新 | ContentState 要加任务字段；应用退到后台后内容会过期，这点改不了 |
| `TokenPetWatch/` | 三页（眼睛 / 额度 / 省钱），数据靠 `updateApplicationContext` | 要加任务页和提醒；提醒走哪条通道取决于真机测试 |
| `Reminders.swift` | 本地定时通知，只管额度 | 任务提醒可以复用这套通知权限和 `threadIdentifier` 分组 |

本机日志里实际看到的字段（2026-11-25 抽样，实现时以此为准）：

- **Codex** `~/.codex/sessions/**/rollout-*.jsonl`：`session_meta`（含 `session_id`、`cwd`）、`turn_context`（含 `model`）、`event_msg` 的 `task_started` / `item_completed` / `token_count` / `task_complete`（带 `last_agent_message`）/ `turn_aborted`（带 `reason:"interrupted"`、`duration_ms`）、`response_item` 的 `custom_tool_call` 与 `custom_tool_call_output`（靠 `call_id` 配对）。Codex 桌面版还会调用 `update_running_summary({summary})`，是现成的一句话进度。**没看到**任何"等待批准"的事件。
- **Claude Code** `~/.claude/projects/*/*.jsonl`：每行有 `sessionId`、`cwd`、`gitBranch`、`entrypoint`、`isSidechain`；`assistant` 行带 `stop_reason`（`tool_use` / `end_turn`）；`system` 行有 `api_error`、`compact_boundary`、`turn_duration`、`stop_hook_summary`；有 `queue-operation`（`enqueue` / `dequeue` / `remove`）、`custom-title`、`last-prompt`；权限结果事后写在 `permissionDecision`（`decision` + `source`）；中断是用户文本 `[Request interrupted by user]` 和 `[Request interrupted by user for tool use]`。
- `~/.claude/settings.json` 目前只挂了 `SessionStart` 一个 hook；`~/.codex/config.toml` 的 `notify` 被 Computer Use 占着。

## 3. 对初版方案的审查

初版的骨架（日志为主、按会话记状态、休息分档）是对的。初版里"给 Claude 装 hooks"这一条已确定不做（第 14 节），"需要操作"改为全靠日志和进程信息推断。下面是要补和要改的地方。

### 3.1 结构上要改的两点

**一，"状态"和"事件"要分开。** 初版用"需要操作 > 终止 > 完成 > 进行中"一条优先级排所有东西。问题是：A 会话还在跑，B 会话刚被中断，眼睛就一直垂着，A 的进展看不到了。

改成两层：

- **常驻状态**（一直挂着，直到情况变化）：需要操作、出错、进行中、各档休息。
- **一次性事件**（演 3～5 秒就回到常驻状态）：开始、完成、终止、恢复。

**二，睡不睡不能看"多久没摸"。** 现在 `PetBrain` 里 10 分钟没碰就睡着，这和"任务在跑要展示"直接冲突。改成：任务空闲时长 + 时间段决定休息档位；触摸只是把它临时叫醒一会儿。

### 3.2 漏掉的状态

| 漏掉的 | 为什么要有 | 信号 |
|---|---|---|
| **等你回复 / 等你选择** | AI 停下来问问题、交计划等批准，日志上看也是"一轮结束"，但意思完全不同于"干完了" | Claude：最后一个工具调用是 `AskUserQuestion` / `ExitPlanMode` 且没有结果（日志就能判，可靠） |
| **出错** | 接口报错、额度耗尽、进程崩了，和用户主动中断不是一回事，用户需要知道"不是我停的" | Claude：`system/api_error`（自动重试中）；连续报错或额度窗口打满后停下 → 出错。Codex：`task_complete` / `turn_aborted` 带 `error` 字段（见 4.3） |
| **可能卡住** | 很久没有任何输出，可能是命令挂了，也可能只是在跑长命令 | 进行中但 N 分钟没有新日志行（推测，默认 10 分钟） |
| **整理上下文** | 压缩时会停几十秒，不说明就像卡住 | Claude：`system/compact_boundary` |
| **排队中** | 用户提前塞了后续指令，本轮"完成"其实马上接着干 | Claude：`queue-operation` 的 enqueue 减 dequeue/remove |
| **子任务** | 子代理在跑时主会话日志很安静，容易误判成卡住 | Claude：`isSidechain` 行、`Task`/`Agent` 工具调用未返回 |
| **会话关闭** | 终端关了、应用退了，会话应该从列表里退场 | 进程不在了，或长时间无动静 |
| **电脑睡了 / 小助手退了** | 初版只有"离线"一种 | 小助手正常退出前发一条 `bye`；直接断开视为电脑睡眠或断网 |

### 3.3 边界情况

| 情况 | 处理 |
|---|---|
| 同一项目开了多个会话 | 主键是 `工具 + 会话 id`，项目只是展示用的标签；列表里同项目的会话用标题区分（Claude 的 `custom-title`，没有就用 `last-prompt` 截断；Codex 用 `update_running_summary`） |
| 会话中途换目录 | 项目名取**本轮**最后一次出现的 `cwd`，每轮开始时更新；会话 id 不变，状态不重置 |
| 恢复 / 分叉会话 | 新文件会把历史原样抄一遍。第一次见到的文件只**重建状态、不发事件**；只有时间戳晚于"小助手开始盯这个文件"的行才算新事件 |
| 小助手重启 | 启动时读最近 6 小时改过的文件尾部重建状态，重建出来的全部标 `replayed`，手机不震不弹；事件序号持久化，保证手机断点续传不重不漏 |
| 电脑休眠后醒来 | 小助手发现定时器间隔远大于预期就判定"刚醒"，这段时间内补读到的完成/终止只进历史，不提醒；超过 10 分钟前的事件一律不提醒 |
| 日志被截断或重写 | 沿用 `logscan` 的做法：文件变短就从头读，按"重建不发事件"处理 |
| 长命令（跑测试 5 分钟）期间日志没动静 | 有未返回的工具调用时，不降级成空闲，显示"跑命令 · 已 4:12"；超过"可能卡住"阈值才提示，且写明是推测 |
| 进程被杀、终端直接关掉 | 状态会永远停在"进行中"。小助手按会话的 `cwd` 找对应的 `claude` / `codex` 进程，找不到了就转"已失联"；进程对不上号时，30 分钟无任何动静同样转"已失联"。安静退场，不提醒 |
| 完成的误判 | Claude 的 `end_turn` 之后 stop hook 可能让它接着干；有排队指令时也会接着干。**完成事件延迟 3 秒发**，期间有新动静就撤销；日志里出现 `system/turn_duration` 或 `stop_hook_summary` 之后无后续，可提前确认 |
| 几秒钟的短对话 | 问一句答一句也是一轮"开始→完成"，每次都震会烦死人。**用时低于阈值（默认 20 秒）的轮次只给眼睛小反应，不震、不上手表** |
| 多个会话同时要操作 | 状态条显示"2 个在等你"，轮流展示；每个会话单独确认 |
| 提醒过了但人不在 | "需要操作"未处理时每 2 分钟再提醒一次，最多 3 次，可设置；点一下眼睛表示"知道了"就停 |
| 手机和电脑时钟不一致 | 每条消息带小助手的当前时间，手机按差值换算，用时一律按电脑时间算 |
| 同一个 Claude 会话被两处写入（桌面版 + 终端） | 以会话 id 合并，`entrypoint` 只当来源标签 |
| 云端会话 | 本机没有日志，看不到。在说明里写清楚 |

### 3.4 各工具能做到什么程度

| 工具 | 开始 / 进行中 / 完成 / 终止 | 需要操作 | 当前在干什么 |
|---|---|---|---|
| Claude Code | 可靠（完成有 3 秒延迟） | 等你选择：**可靠**；权限确认：**推断，较准**（见 4.2）；等你回复：推测 | 工具名 + 参数摘要 |
| Codex | 可靠 | **只能推测**（见 4.3） | 工具名 + 一句话进度 |
| Antigravity / DeepSeek / Kimi | 没有会话日志。只能从余额或用量变化看出"刚才有活动" | 做不到 | 做不到 |

Antigravity 本地有没有可读的会话记录还没查，列为后续调研项。界面上对这三家只显示"有活动"的小标记，不进状态机，避免给出假状态。

## 4. 状态机

### 4.1 会话状态

每个会话（`工具 + 会话 id`）在任一时刻处于下面一种：

```
            ┌──────────── 新一轮 ────────────┐
            ▼                                │
 [空闲] ──开始──▶ [进行中] ──完成──▶ [空闲]（记一条"完成"）
                    │  ▲
          要人管    │  │ 人处理了
                    ▼  │
                 [需要操作]
                    │
   中断 / 出错 / 失联 ──▶ [空闲]（记"终止" / 挂着"出错" / 悄悄退场）
```

| 状态 | 细分 | 含义 |
|---|---|---|
| `working` 进行中 | `thinking` 思考、`tool` 用工具、`writing` 写回复、`compacting` 整理上下文、`retrying` 重试、`subagent` 子任务在跑 | 本轮还没结束 |
| `needsAction` 需要操作 | `permission` 权限确认、`choice` 等你选择（提问/计划）、`reply` 等你回复 | 不处理就不会往下走 |
| `failed` 出错 | `apiError`、`quota` 额度用完、`crashed` 进程没了 | 非用户主动造成的停止，挂到用户看过为止 |
| `stalled` 可能卡住 | — | 推测。进行中但太久没动静 |
| `idle` 空闲 | 带上一轮的结局：`done` / `aborted` / 无 | 这个会话现在没活 |
| `gone` 已退场 | — | 会话关闭或失联，从列表移除 |

一次性事件：`started`、`progress`（细分阶段或当前工具变了）、`done`、`aborted`、`failed`、`needsAction`、`resolved`（人处理完了）、`stalled`、`resumed`、`ended`。

### 4.2 Claude Code 的判定规则

| 转移 | 日志信号 | 可靠度 |
|---|---|---|
| → 开始 | 出现非工具结果的 `user` 行（不是中断文本、不是 `isSidechain`） | 高 |
| 进行中细分 | `assistant` 行的内容块：`thinking` → 思考；`tool_use` → 用工具（记工具名）；`text` 且 `stop_reason` 不是 `end_turn` → 写回复 | 高 |
| → 整理上下文 | `system/compact_boundary` | 高 |
| → 重试 | `system/api_error` | 高 |
| → 需要操作·选择 | 最后一个 `tool_use` 是 `AskUserQuestion` 或 `ExitPlanMode`，没有对应结果 | 高 |
| → 需要操作·权限 | 见下面的"权限确认怎么推断" | 中，界面写"可能在等你批准" |
| → 需要操作·回复 | `end_turn` 且最后一段文本以问句结尾 | 低，只改状态条文字和眼睛表情，默认不震 |
| 需要操作 → 进行中 | 出现对应的工具结果，或新的 `permissionDecision` | 高 |
| → 完成 | `assistant` 行 `stop_reason: end_turn`，3 秒内无新动静且没有排队指令 | 中高 |
| → 终止 | 用户文本 `[Request interrupted by user]` / `…for tool use]` | 高 |
| → 出错 | 连续 `api_error` 后不再有动静；或该工具的额度窗口同时 ≥ 100% | 中 |
| → 退场 | 对应进程不在了，或 30 分钟无动静 | 中 |

**权限确认怎么推断（不装 hooks 的前提下尽量做准）**

日志里权限结果是事后才写的（`permissionDecision`），等待期间只能看到"工具调用发出了、结果没回来"。这和"命令正在跑"长得一样，要靠下面几条把两者分开：

1. **先排除不可能等批准的情况。** 日志行里有 `permissionMode`：是跳过权限的模式就直接判"在跑"。
2. **看这个会话的历史。** 同一会话里同名工具（Bash 再细到命令的第一个词）之前的 `permissionDecision.source`：是 `config`（配置自动放行）→ 这次多半也自动放行，判"在跑"；是 `user_…`（人工点的）或从没见过 → 有可能在等。
3. **看进程。** 工具是跑命令类的，查 Claude 进程下有没有子进程：有 → 在跑；没有 → 在等。
4. **看时间。** 满足"有可能在等"且超过 8 秒没结果才判定，避免每次正常的短暂停顿都闪一下。
5. 只读类工具（读文件、搜索）默认不需要批准，超过 8 秒没结果也判"在跑"。

前四条都指向"在等"、且不属于第 5 条才发 `needsAction`，并标 `confidence: guess`。事后出现 `permissionDecision` 时回头校对：source 是 `config` 说明误报了，记一笔，同类工具之后提高门槛。`tokenpet sessions` 里能看到误报统计，方便调阈值。

预期效果：漏报少（真在等批准的基本都能抓到，只是晚 8 秒），误报主要出在"启动很慢、还没来得及起子进程的命令"上。

子代理（`isSidechain` 或子代理目录里的文件）不算独立会话，只给父会话加"子任务 ×N"。

### 4.3 Codex 的判定规则

| 转移 | 信号 | 可靠度 |
|---|---|---|
| → 开始 | `event_msg/task_started` | 高 |
| 进行中细分 | `response_item/reasoning` → 思考；`custom_tool_call` → 用工具；`item_completed` 里的 `AgentMessage` → 写回复 | 高 |
| 一句话进度 | `update_running_summary({summary})`（桌面版才有） | 高，但不是所有入口都有 |
| → 完成 | `event_msg/task_complete` | 高 |
| → 终止 | `event_msg/turn_aborted`（`reason` 原样带上） | 高 |
| → 出错 | `task_complete` 带 `error`（`ErrorEvent { message, codex_error_info }`）；`reason` 不是 `interrupted` 的 `turn_aborted` 带 `error`；老版本 rollout 里独立的 `event_msg/error`。`codex_error_info` 是额度类（`usage_limit_exceeded`、`*_spend_limit_exceeded`、`rate_limit_exceeded`、`session_budget_exceeded`）→ "额度用完"，`thread_rollback_failed` / `active_turn_not_steerable` 不算，其余 → "接口报错"。`event_msg/stream_error`（老版本才落盘）→ 重试中 | 高（见 15.2） |
| → 需要操作 | **日志里没有。** 推测规则：有 `custom_tool_call` 发出后超过 30 秒没有 `custom_tool_call_output`，**并且** Codex 进程下面没有正在跑的子进程（有子进程说明命令在执行，不是在等批准） | 中低，界面写"可能在等你确认" |
| → 退场 | 30 分钟无动静，或进程不在了 | 中 |

`notify` 被 Computer Use 占着，而且它只在一轮结束时触发，帮不上"需要操作"；加上"不改客户配置"的决定，不去动它。

### 4.4 多会话聚合

眼睛只有一双，同一时刻只能表达一个常驻状态：

```
需要操作 > 出错（未看过）> 可能卡住 > 进行中 > 休息各档
```

同级里取最近有动静的那个会话当"主角"，状态条显示它；其余会话用小卫星表示（见 5.2）。

一次性事件按到达顺序排队播放，每个 3～5 秒，播完回到常驻状态。队列里有"需要操作"时它插队到最前。同一秒内来了多个"完成"合并成一次："3 个任务完成了"。

全局统计（跨会话）：正在跑的会话数、等你处理的数、今日完成轮数、今日被中断数、今日 AI 累计干活时长、最长的一轮。

## 5. 手机端

### 5.1 眼睛、震动、屏幕信息

| 状态 / 事件 | 眼睛 | 震动 | 状态条文字（中等隐私档） |
|---|---|---|---|
| 开始（事件） | 猛地睁大看向你，瞳孔缩一下再放开；睡着时是"惊醒" | 轻点一下 | `Claude · token-pet 开工了` |
| 进行中·思考 | 眼珠往右上看，偶尔眯一下，头顶冒小光点 | 无 | `思考中 · 0:42` |
| 进行中·用工具 | 眼珠左右规律扫动，像在读东西；跑命令时底部波形变密 | 无 | `跑命令 · 3:12 · 48k token` |
| 进行中·写回复 | 眼珠从左到右一行行扫 | 无 | `写回复 · 5:03` |
| 进行中·整理上下文 | 闭眼两秒再睁开，转一圈扫描线 | 无 | `整理记忆…` |
| 进行中·重试 | 眼睛闪一下故障效果 | 无 | `接口报错，重试第 2 次` |
| 进行中·子任务 | 主眼睛照常，卫星多出几颗小的 | 无 | `3 个子任务在跑` |
| 完成（事件） | 开心眯成弧，弹一下，撒火花；用时越长撒得越多 | 两下轻震 | `token-pet 完成 · 用时 12 分 · 310k token` |
| 终止（事件） | 眨一下，眼睛下垂半秒，恢复 | 一下钝震 | `token-pet 被中断 · 已跑 3 分` |
| 需要操作·权限 | 瞪大盯着你，边框跟着呼吸闪；每隔几秒往电脑方向瞥一眼 | 连续三下，之后按设置重复 | `⚠ token-pet 等你批准：跑命令` |
| 需要操作·选择 / 回复 | 歪头看你，头顶一个问号粒子 | 两下 + 停顿 + 一下 | `token-pet 在问你问题` |
| 可能卡住 | 眼睛半睁，慢慢左右找 | 一下轻震（只提醒一次） | `token-pet 10 分钟没动静，可能卡住了` |
| 出错 | 一只眼闪故障，另一只皱起 | 两下重震 | `token-pet 停了：额度用完` |
| 电脑离线 | 沿用现在的雪花和左右找 | 无 | `找不到电脑` |
| 小助手退出 | 眼睛变灰，不闪雪花 | 无 | `小助手已退出` |

额度告急（≥85%）不再抢主情绪，改成叠加：进行中时额头冒汗滴，状态条末尾加 `· 额度 91%`。

夜间调暗和各档休息的亮度照常生效；"需要操作"和"出错"无视调暗，短暂提亮。

### 5.2 卫星：一眼看清有几个会话

眼睛周围绕着小光点，每个活跃会话一颗：

- 颜色 = 工具（Claude 橙、Codex 青，跟面板里的服务商颜色一致）
- 动作 = 状态（进行中匀速绕、需要操作原地快闪、完成爆成火花后消失、出错变红停住）
- 最多画 6 颗，再多合并成一颗带数字的

极简模式下卫星缩成眼睛下方一排小点；纯净模式不画卫星，只保留眼睛表情。

### 5.3 状态条和"现场"页

- **状态条**：眼睛下方一行，显示主角会话。左右滑切换会话，点一下展开会话列表。
- **会话列表**：按"需要操作 → 进行中 → 刚结束"排。每行：工具图标、项目名、标题、状态、已用时、本轮 token。
- **会话详情**（点某一行）：本轮时间线（每个工具调用一条：类别、摘要、耗时）、模型、分支、本轮 token 和估算费用、上下文占用、最后一条回复的开头几十字（仅"详细"隐私档）。
- **面板新增"现场"页**，放在各服务商页之前：正在跑 N 个、等你 N 个、今日完成 N 轮、今日 AI 干活总时长、最长一轮；下面是最近十条事件流水。

### 5.4 互动

| 动作 | 时机 | 反应 |
|---|---|---|
| 单击眼睛 | 需要操作 / 出错 / 可能卡住 | "知道了"：停止重复提醒，眼睛点头；状态仍挂着直到真的处理 |
| 单击眼睛 | 其它时候 | 保留现有的眨眼弹一下，同时状态条闪一下当前主角 |
| 双击眼睛 | 完成后的"刚忙完"时段 | 击掌：撒金币，今日击掌数 +1（接进成长系统） |
| 长按眼睛 | 任何时候 | 保留呼噜反馈；松手后弹出主角会话详情 |
| 两指点屏幕 | 任何时候 | 静音 30 分钟，眼睛做"嘘"的表情；再点一次取消 |
| 睡着时有任务开始 | — | 惊醒动画（已有 `startle` 震动） |

手机只负责看和提醒，**不在手机上回应 AI**（批准权限、回答提问都回电脑上做，已确认）。单击眼睛的"知道了"只是停掉重复提醒，不会对电脑上的会话产生任何影响。

### 5.5 实时活动和灵动岛

`PetActivityAttributes.ContentState` 增加：主角会话的工具、项目名（按隐私档）、状态、细分、本轮开始时间、正在跑的会话数、等你处理的数。

| 位置 | 内容 |
|---|---|
| 灵动岛收起 | 左：小眼睛（表情跟状态）；右：进行中显示自己走的计时，需要操作显示 `!`，空闲显示剩余额度 |
| 灵动岛展开 / 锁屏卡片 | 项目名 + 状态 + 计时；第二行当前动作；右侧是正在跑 / 等你的数量；底部保留最紧张的额度 |
| 提醒 | 需要操作、完成（超过短任务阈值）、出错时带 `AlertConfiguration` 更新 |

`MiniEyes` 的 `mood` 从 3 档扩到 7 档：平常、开心、着急、专注（进行中）、瞪眼（需要操作）、故障（出错）、闭眼（睡觉）。

**绕不开的限制**：没有服务器就没有推送，实时活动只能在应用运行时本地更新。应用在前台时灵动岛不显示（屏幕上就是应用本身）；切到后台后大约半分钟系统就把应用挂起，卡片内容停在那一刻。处理办法：`staleDate` 从 20 分钟缩到 3 分钟，过期后卡片显示"打开 TokenPet 继续盯着"。所以实时活动的主要价值有两个：一是在手表智能叠放里镜像状态，二是当作给手表的提醒通道（等真机测试结论）。

## 6. 手表端

### 6.1 应用

| 页 | 内容 |
|---|---|
| 眼睛（已有） | 表情跟手机同步；底部那行从"省了多少"改成：有任务时显示主角会话的状态和计时，没任务时才显示省钱数 |
| **任务（新增，第二页）** | 会话列表，每行：项目名、状态、计时；点进去看当前动作和本轮 token；需要操作的排最前并高亮 |
| 额度、省钱（已有） | 不变 |

### 6.2 提醒

| 状态 | 手表 | 说明 |
|---|---|---|
| 开始 | 不提醒 | 人就在电脑前 |
| 进行中 | 不提醒 | — |
| 完成 | 震一下："token-pet 完成 · 用时 12 分" | 低于短任务阈值的不发 |
| 终止 | 不提醒，只进记录 | 是用户自己停的 |
| 需要操作 | **强提醒**（连续震 + 声音）："token-pet 等你批准" | 未处理时按设置重复 |
| 可能卡住 | 轻震一次 | 可关 |
| 出错 | 震两下："token-pet 停了：额度用完" | — |
| 进入休息 | 不提醒 | — |

### 6.3 提醒怎么送到手表

手机是横放常亮、解锁状态，这时本地通知不会转到手表，这是苹果的规则。按下面的顺序试，前一条在真机上不成立就用后一条：

1. **实时活动带提醒的更新**（`AlertConfiguration`）。不需要手表应用在前台。正在等真机测试结果。
2. **`transferUserInfo` 把事件送到手表，手表应用被后台唤醒后自己发一条本地通知。** 送达不保证即时，要实测延迟。
3. **手表应用在前台时用 `sendMessage` 直接震。** 一定能成，但要求手表上开着 TokenPet。
4. **手机锁屏或应用不在前台时**：普通本地通知会自动转到手表，但这时应用多半已被挂起，收不到新事件。只对"挂起前已经知道的事"有用。

设置页里放一个"测试手表提醒"按钮（已有实验代码 `testAlert`），让用户自己确认哪条通道在他的设备上有效。

**做不到的要写进说明**：手机上的 TokenPet 没开着时，手表收不到任何任务提醒。要彻底解决只有上中继服务器 + APNs，这是另一个量级的事（要付费开发者账号、要运营服务器、数据要出局域网），不在本次范围内。

### 6.4 表盘组件和智能叠放

表盘组件的刷新次数有系统配额，不能跟着状态实时变。所以只放**变得慢**的东西，计时用系统自带的走秒文本（不耗刷新次数）：

| 组件 | 内容 |
|---|---|
| 圆形 | 小眼睛 + 正在跑的会话数；有需要操作的变成 `!` |
| 矩形 | 第一行：项目名 + 状态；第二行：从本轮开始时间起自己走的计时；空闲时显示今日完成轮数 |
| 角落 / 行内 | `跑着 2 · 等你 1` |

只在状态**类别**变化时（空闲↔进行中↔需要操作）请求刷新，细分阶段变化不刷。

实时活动在手表上会自动出现在智能叠放里，等于白得一个实时状态卡。

## 7. 休息状态

没有任何会话处于进行中 / 需要操作 / 出错时，进入休息。按"距离最后一次任务活动多久"分档：

| 档 | 条件（默认，可调） | 眼睛 | 屏幕 |
|---|---|---|---|
| 刚忙完 | 完成后 5 分钟内 | 保持开心，偶尔得意地瞥一眼面板 | 状态条显示刚完成的任务、用时、token；可击掌 |
| 待机 | 5～30 分钟 | 正常眨眼、张望、现有的各种小动作 | 状态条显示今日战绩：`今天完成 14 轮 · AI 干了 3 小时 20 分` |
| 打瞌睡 | 30 分钟～2 小时 | 半闭眼，偶尔点头惊醒，打哈欠 | 整体调暗一档，状态条隐去，只留额度 |
| 睡觉 | 2 小时以上，或夜间时段且已空闲 10 分钟 | 闭眼冒 Zzz | 最暗，面板只留最紧张的那条额度 |

- 任何会话开始 → 从任何一档"惊醒"，回到进行中。
- 触摸 → 临时叫醒 2 分钟，然后回到原来该在的档。
- 夜间时段里有任务在跑，不算休息，眼睛照常工作，只是亮度按夜间调暗。
- 电脑离线和小助手退出**不属于休息**，各有自己的表现（5.1），恢复连接后按当时的真实状态落位。
- "刚忙完"之后如果上一轮是被中断的，跳过开心，直接进待机。

## 8. 用户可以屏蔽什么

眼睛表情和状态条不能关。其余全部可控：

**按状态 × 通道**（一张开关表）

| | 手机震动 | 手机声音 | 手表提醒 | 实时活动提醒 |
|---|---|---|---|---|
| 开始 | 开 | 关 | 关 | 关 |
| 完成 | 开 | 关 | 开 | 开 |
| 终止 | 开 | 关 | 关 | 关 |
| 需要操作 | 开 | 开 | 开 | 开 |
| 可能卡住 | 开 | 关 | 开 | 关 |
| 出错 | 开 | 关 | 开 | 开 |

（表里是默认值）

**其它设置**

- 按工具：Claude Code、Codex 各一个总开关（关掉后该工具的会话不提醒，但仍在列表里灰显）。
- 按项目：见过的项目自动进列表，可以逐个"静音"或"完全隐藏"。
- 短任务阈值：10 / 20 / 60 秒 / 关闭，低于它的轮次不提醒。
- 需要操作的重复提醒：间隔（1 / 2 / 5 分钟）、次数（0 / 3 / 一直）。
- 可能卡住的阈值：5 / 10 / 20 分钟 / 关闭。
- 免打扰时段：默认跟随现有的夜间时段（22:00～7:00）；时段内只有"需要操作"和"出错"能震，可改成全部静音。
- 临时静音：30 分钟 / 1 小时 / 到明早（两指点屏幕是快捷方式）。
- 休息各档的时间阈值。
- 系统的专注模式照常管着通知和手表，应用不另外处理。

设置存在手机上；只有"内容上传档位"（见下节）存在电脑上。

## 9. 隐私和安全

**内容分三档，电脑和手机各管一道**

| 档 | 上屏内容 | 例子 |
|---|---|---|
| 只显示工具 | 工具名、状态、计时 | `Claude · 进行中 · 3:12` |
| **项目和动作（默认）** | 加上项目文件夹名、动作类别 | `token-pet · 跑命令 · 3:12` |
| 详细 | 加上命令摘要、文件名、会话标题、最后一条回复开头 | `token-pet · bun test server · 3:12` |

- **电脑端是第一道闸**：小助手按设定的档位决定往外发什么，没选"详细"时命令和文件名根本不离开电脑。
- **手机端第二道**：屏幕、锁屏与灵动岛、手表可以分别再往下调。锁屏和手表默认比屏幕低一档（它们更容易被别人看到）。
- 项目名只取文件夹名，不发完整路径。
- "详细"档下命令截断到 80 字，并遮掉看起来像密钥的串（长的 base64 / hex、`sk-` 开头、`Bearer` 后面的内容、`KEY=` `TOKEN=` `PASSWORD=` 后面的值）。
- 用户的提问原文永远不发；会话标题只在"详细"档发。
- 小助手不把会话内容落盘，只在内存里留最近的事件。
- 所有数据只在局域网里走，不经过任何外部服务器。

**只读，不写**

- 小助手对 `~/.claude`、`~/.codex` 只读，不装 hooks、不改 `notify`、不改任何配置。
- 查进程只看有没有、有没有子进程，不读别的进程的内存和环境变量。
- 手机到电脑没有任何"控制"类接口：不能批准权限、不能发指令。就算局域网里有人拿到令牌，也只能看到状态，动不了电脑上的会话。

## 10. 小助手要加的东西

### 10.1 内部

- **会话追踪器**：独立于现有的 token 扫描。启动时列出最近 6 小时改过的会话文件，之后每 1 秒查一次这些文件的大小，变了就增量读；每 15 秒重新列一次目录找新文件。复用 `logscan.ts` 的分块读和半行处理。
- 两个解析器（Claude、Codex）把日志行翻译成统一的内部事件，交给同一个状态机。
- **事件环**：内存里留最近 500 条，每条有递增序号；序号和各文件读到的位置落盘，重启后接得上。
- 休眠检测：1 秒定时器的实际间隔超过 30 秒就判定刚醒。
- 进程检查：按需查某个 pid 还在不在、有没有子进程（Mac 用 `ps`，Windows 用 `tasklist` / `wmic`）。

### 10.2 接口

| 接口 | 说明 |
|---|---|
| `GET /v1/hello` | 回复里加 `caps: ["sessions","events"]`，手机据此判断小助手是否支持，旧版小助手照常只显示用量 |
| `GET /v1/sessions` | 当前全部会话 + 全局统计 + 当前事件序号 |
| `GET /v1/events?since=<序号>` | SSE 长连接，先补发漏掉的事件，再实时推；每 15 秒一个心跳。Bun 现在设了 60 秒空闲超时，这条连接要单独关掉超时 |
| `GET /v1/events/poll?since=<序号>&wait=25` | 长轮询备用，SSE 被路由器掐断时用 |
| `GET /v1/sessions/<key>` | 会话详情：`{ session, timeline, lastReply? }`。`timeline` 是本轮（没在跑时是上一轮）的工具调用，最多最近 50 条；`summary` 和 `lastReply`（最后一条回复开头 80 字）只在"详细"档给，已遮密钥。会话不存在或已退场 404。`hello` 的 `caps` 里有 `sessionDetail` 才支持 |
| `POST /v1/sessions/<id>/ack` | 手机说"知道了"，停止重复提醒（多台手机之间同步） |
| `POST /v1/settings` | 增加 `contentLevel`（内容档位） |

断线重连：手机带着上次的序号来，序号还在事件环里就补发；不在了就返回"请重新拉全量"，手机调 `/v1/sessions` 重建，**重建出来的状态不触发提醒**。

### 10.3 数据格式

```ts
type Tool = "claude" | "codex";
type State = "working" | "needsAction" | "failed" | "stalled" | "idle" | "gone";
type Phase = "thinking" | "tool" | "writing" | "compacting" | "retrying" | "subagent";
type Need = "permission" | "choice" | "reply";
type Outcome = "done" | "aborted" | "failed";
type Confidence = "high" | "guess"; // guess 的界面上要写"可能"

interface Session {
  key: string;              // "claude:<sessionId>"
  tool: Tool;
  entry?: string;           // 来源：终端 / 桌面版 / IDE
  project?: string;         // 文件夹名；"只显示工具"档不发
  title?: string;           // 仅"详细"档
  branch?: string;
  model?: string;
  state: State;
  phase?: Phase;
  need?: Need;
  confidence: Confidence;
  source: "log" | "infer";  // log 是日志里明写的，infer 是推断的
  action?: {                // 当前在干什么
    kind: "read" | "edit" | "shell" | "search" | "web" | "agent" | "other";
    name: string;           // 工具名
    summary?: string;       // 命令摘要，仅"详细"档，已遮密钥
    startedAt: string;
  };
  turn?: {                  // 本轮
    startedAt: string;
    tokens: number;
    costUSD: number;
    toolCalls: number;
    subagents: number;
    queued: number;         // 排队中的后续指令
  };
  last?: {                  // 上一轮结局
    outcome: Outcome;
    endedAt: string;
    durationSec: number;
    tokens: number;
    reason?: string;        // "interrupted" / "额度用完" …
  };
  contextPercent?: number;  // 上下文占用（Claude 的算法见 15.1）
  updatedAt: string;
  acked?: boolean;
}

interface SessionEvent {
  seq: number;
  at: string;
  key: string;
  type: "started" | "progress" | "needsAction" | "resolved" | "done"
      | "aborted" | "failed" | "stalled" | "resumed" | "ended";
  replayed?: boolean;       // 重建出来的，不提醒
  quiet?: boolean;          // 短任务，只给眼睛小反应
  session: Session;         // 事件发生后的会话全貌
}

interface SessionsState {
  version: 1;
  now: string;              // 小助手的当前时间，手机拿来对表
  seq: number;
  contentLevel: "tool" | "project" | "detail";
  sessions: Session[];
  today: {
    turnsDone: number;
    turnsAborted: number;
    workSec: number;        // AI 累计干活时长
    longestTurnSec: number;
  };
}
```

iOS 端在 `Models.swift` 里加一一对应的结构，和现有快照的约定一样：改字段两边一起改。

### 10.4 命令行

| 命令 | 作用 |
|---|---|
| `tokenpet sessions` | 打印当前会话状态和"需要操作"的误报统计（调试、对数） |
| `tokenpet watch` | 实时打印事件流（调试） |

## 11. 演示模式

没配对电脑时，`DemoData` 跑一段循环剧本，把所有状态都演一遍：开始 → 思考 → 跑命令 → 等批准 → 继续 → 完成 → 刚忙完 → 第二个会话并发 → 被中断 → 待机 → 打瞌睡 → 惊醒。拍视频和过审都靠它。

## 12. 分期建议

| 期 | 内容 | 交付后用户能得到 |
|---|---|---|
| 一 | 小助手会话追踪 + 事件流 + 权限确认推断；手机眼睛表情、状态条、卫星、会话列表、休息分档、演示剧本；屏蔽设置 | 手机上完整的状态展示和震动 |
| 二 | 手表任务页、手表提醒通道（按真机测试结论选）、表盘组件、实时活动扩展、"现场"页和会话详情 | 手表端全套 |
| 三 | 按真实使用中的误报统计调推断规则；Antigravity 调研；Windows 适配核对 | 覆盖面和准确度补齐 |

## 13. 实现前要验证的事

1. 实时活动带提醒的更新能不能让手表震（已在测）。
2. `transferUserInfo` 唤醒手表应用后发本地通知，延迟多大。
3. 权限确认推断的准确度：拿最近一个月的 Claude 日志回放，对照事后的 `permissionDecision` 算误报和漏报，定 8 秒这个阈值合不合适。
4. 按 `cwd` 把会话和进程对上号的办法在同项目多会话时够不够用（不够就退回"只看有没有任何子进程"）。
5. ~~Codex `event_msg` 里错误类事件的确切类型名。~~ 已确认，见 15.2。
6. ~~Windows 上 Claude / Codex 的日志路径和进程检查命令。~~ 已确认，见 15.3（没在 Windows 真机上跑过）。

## 14. 已确认的决定（2026-11-25）

> **2026-11-26 更新：** 下表前两条（不装 hooks、不做手机批准）已被 `2026-11-26-remote-control-design.md` 取代：钩子可以装，但默认不装、只能在电脑面板上打开、随时能卸；手机可以批准，通道因此做了加密。后两条不变。

| 问题 | 决定 | 带来的后果 |
|---|---|---|
| 给 Claude Code 装 hooks | **不装，永远只读日志** | Claude 的权限确认从"可靠"降为"推断"，靠 4.2 的五条规则尽量做准，界面写"可能" |
| 在手机上批准 / 拒绝权限 | **不做** | 手机没有任何控制电脑的接口；通道不需要为此加固 |
| 默认隐私档 | **项目名 + 动作类别** | 命令内容和文件名默认不离开电脑；锁屏和手表默认再低一档（只显示工具） |
| 应用没开着时收不到提醒 | **接受，写进说明** | 不做中继服务器；实时活动 3 分钟过期并提示打开应用 |

## 15. 后续调研（2026-11-25）

### 15.1 Claude 的上下文占用

能算，已接上。占用 = 最后一条主会话 `assistant` 行 `usage` 里 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`，窗口按下面定：

- `assistant` 行有 `requestedModel` 字段，选了 1M 版本时带 `[1m]` 后缀（`claude-opus-5-5[1m]`），窗口 100 万。`message.model` 里没有这个后缀，只看它分不出来。
- 不带后缀的当前这代模型（Opus / Sonnet 4.6 起、Fable、Haiku 5.5）在 Claude Code 里窗口按 50 万算。依据：本机 80 个日志里 `compact_boundary` 的 `preTokens`（自动压缩前的上下文）都停在 46.7 万～47.3 万，最大的单次上下文 46.7 万；第三方状态栏也报 50 万。API 文档写这些模型是 1M，但 Claude Code 默认不开。
- 更早的模型 20 万。老版本日志没有 `requestedModel`，算出来超过窗口就升一档。
- 子代理行不算。

风险：Claude Code 以后改默认窗口，百分比会偏；到时改 `contextWindowOf` 一处。

### 15.2 Codex 的出错

本机 `~/.codex/sessions` 和 `archived_sessions` 里，`event_msg` 只有 `item_completed / token_count / task_started / task_complete / thread_settings_applied / turn_aborted` 六种，**没有独立的 error 类事件**。出错藏在 `task_complete` 的 `error` 字段里：本机有 5 条，4 条 `codex_error_info: "usage_limit_exceeded"`（"You've hit your usage limit…"），1 条 `"other"`（请求参数错误）。对照 openai/codex 源码：

- `codex-rs/protocol/src/protocol.rs`：`EventMsg::Error(ErrorEvent)`、`EventMsg::StreamError(StreamErrorEvent)`，序列化成 `event_msg` 的 `type: "error"` / `"stream_error"`。`ErrorEvent { message, codex_error_info }`，`codex_error_info` 是 snake_case 的枚举，不带参数时是字符串，带参数时是单键对象（`{"http_connection_failed":{"http_status_code":502}}`）。
- `codex-rs/rollout/src/policy.rs`：`Error`、`StreamError`、`Warning` 都列在"临时事件"里，**不写进 rollout 文件**。
- 出错落盘的唯一位置是 `TurnCompleteEvent.error`（`task_complete` 行，v2 叫 `turn_complete`）和 `TurnAbortedEvent.error`。`ErrorEvent::affects_turn_status` 规定 `thread_rollback_failed`、`active_turn_not_steerable` 不影响本轮结局。

已按这个接上（4.3 表里"→ 出错"一行），老格式的独立 `error` / `stream_error` 行也认。测试夹具里放了本机那条额度用完的真实行；`turn_aborted` 带 `error`、独立 `error` 行没有真实样本，按源码结构写的。

### 15.3 Windows

- 日志目录：Claude Code `%USERPROFILE%\.claude\projects`，Codex `%USERPROFILE%\.codex\sessions`；`CLAUDE_CONFIG_DIR`、`CODEX_HOME` 覆盖（Mac 也认，`~` 会展开、引号会去掉）。统一在 `helper/src/paths.ts`，用量扫描和会话追踪共用；Claude 的 `.credentials.json` 也跟着 `CLAUDE_CONFIG_DIR` 走。
- 换行：`readLines` 去掉行尾 `\r`，JSON 解析本来也容忍。
- 进程：PowerShell `Get-CimInstance Win32_Process` 取 `ProcessId / ParentProcessId / Name / CreationDate`，只对 `node.exe` 取命令行（认 npm 装的 Claude Code / Codex），输出 JSON；PowerShell 起不来退回 `tasklist`（只知道在不在）。PowerShell 启动要几百毫秒，Windows 上进程表缓存 10 秒（Mac 3 秒）。
- 只在 Mac 上用夹具测过解析，**没在 Windows 真机上跑过**；`bun build --target=bun-windows-x64` 能编。

### 15.4 Antigravity

结论：**命令行 `agy` 有可读的本地会话库，编辑器没有；这次没接进追踪器**，原因是没见过"进行中"的样子，判断不了开始和完成。

找到的东西（只读，库是拷到临时目录再打开的）：

| 位置 | 内容 | 能不能读 |
|---|---|---|
| `~/.gemini/antigravity-cli/conversations/<会话 id>.db` | 每个会话一个 SQLite。`steps` 表一行一步：`step_type`、`status`、`metadata`（protobuf，含创建/完成时间、工具名和参数、`permissions` 里的 `allow`、状态变化历史）、`error_details`；`trajectory_metadata_blob` 里有工作目录（`file://` 路径）和分支 | 能，protobuf 没有 schema，字段号靠猜 |
| `~/.gemini/antigravity-cli/conversations/*.pb`、`~/.gemini/antigravity/conversations/*.pb`（编辑器） | 熵 8.0，是加密的 | 不能 |
| `~/.gemini/antigravity-cli/history.jsonl` | 输入历史（斜杠命令、提问、时间、工作目录），看不出进度和结局 | 没用 |
| `~/Library/Application Support/Antigravity` | VS Code 那套目录，没有会话记录 | 没用 |

从 42 个本机会话库看到的规律（推测）：`step_type` 14 像用户输入、15 是模型回复（带 token 用量和请求 id）、132 是工具调用（带工具名、参数、权限）、90 / 101 / 17 待定；`status` 只见过 3（完成）、6（取消？）、7（出错，同时有 `error_details`）。

为什么没接：

1. 库里全是已结束的会话，没见过进行中的 `status` 值，也不知道一步是做完才写还是边做边改，"开始 / 进行中 / 完成"的判定没有依据。
2. 库开着时是 WAL 模式，在原地只读打开也会碰 `-shm` 文件；要严格只读得每次拷一份再读。
3. 字段号是猜的、格式没有公开，Antigravity 升级随时会变。
4. 本机 `agy` 主要被脚本一次性调用（几十秒跑完就退），实时状态的价值不大。

下一步：在 `agy` 跑一个长任务时，每秒拷一次库看 `steps` 怎么变（新行什么时候出现、`status` 从几变到几、等批准时是什么值），确认后按"`trajectory_meta.cascade_id` 当会话 id、最后一个 15 号步骤完成且之后没有未完成步骤 = 完成"接进追踪器（tool 名 `antigravity`）。在那之前界面上 Antigravity 仍只显示"有活动"小标记（3.4）。
