# 遥控：在手机上批准和对话 · 设计

日期：2026-11-26　状态：已确认（2026-11-26）；小助手一侧已实现（批准见第 15 节，对话见第 16 节）　范围：Claude Code 和 Codex，做小助手和 iOS

## 1. 为什么做

很多人在用 AI 写代码，但不太会用：终端里弹了确认框不知道，人走开了任务就卡在那里，想让 AI 接着干还得回到电脑前。TokenPet 现在只能告诉他们"AI 在等你"，却不能让他们当场处理。

这一期要做到：**装好小助手、手机配对、在电脑上点一次"允许遥控"，之后就能在手机上批准 AI 的操作、给 AI 发消息、让它持续干活。**

## 2. 这份设计推翻了昨天的两条决定

`2026-11-25-session-state-design.md` 第 14 节里有两条已确认的决定，这份设计把它们改掉。确认这份设计就等于确认推翻：

| 昨天的决定 | 现在改成 | 为什么可以改 |
|---|---|---|
| 给 Claude Code 装 hooks：**不装，永远只读日志** | 可以装，但只装一条、默认不装、用户在电脑上自己打开、随时能干净卸掉 | 不装钩子就没法批准终端里的会话。原则里"不要求客户装别的东西、不乱动配置"仍然保留，见 7.3 |
| 在手机上批准 / 拒绝权限：**不做**，"手机没有任何控制电脑的接口；通道不需要为此加固" | 做。因此通道必须加固，见第 8 节 | 这正是这一期的目的 |

另外两条不变：默认隐私档仍是"项目名 + 动作类别"；没有中转服务器，手机和电脑要在同一个网络里（离开家收提醒和遥控是以后接中转时的事）。

## 3. 目标、不做的、绝不能出现的

**目标**

1. 手机上发起一个 Claude Code 会话，选项目、输入要求，AI 在电脑上干活。
2. 同一个会话里持续对话：发消息、看回复、看它在用什么工具、随时叫停、隔天接着聊。
3. AI 要批准时，手机上看到它要做什么，点同意或拒绝。对手机发起的会话和终端里自己开的会话都有效。
4. 用户要做的设置只有一次：在电脑上点"允许这台手机遥控"。

**这一期不做**

- Codex。它的 app-server 握手和协议已确认可用，但没跑过完整一轮，放第二期。
- 安卓、手表上的批准按钮。iOS 稳定后照惯例移植。
- 从手机往终端里正在跑的会话发消息（做不到，进程的输入输出在终端手里）。
- 在手机上接着聊一个已经结束的终端会话（技术上可行，但要防两边同时写，放第二期）。
- 回复逐字流式显示。第一期按"一段回复一条消息"发。
- 离开局域网使用。

**绝不能出现的**

- 因为小助手没开、出错、超时，导致某个操作被自动同意。任何异常都只能退回"终端里照常弹确认框"。
- 手机能让 AI 跳过所有批准（`bypassPermissions`）。
- 没在电脑上点过允许的手机能发起会话或批准操作。
- 小助手改坏用户的 `~/.claude/settings.json`，或者卸载后留下东西。
- 坐在电脑前的用户因为钩子在等手机而看不到确认框，或者同一个操作在手机上出现两条待批准。

**第一期的使用前提（要写进应用里的说明）**

手机和电脑在同一个网络，并且 TokenPet 应用开着（挂机屏亮着，或刚打开）。应用退到后台几秒后连接就断了，这时收不到新的待批准，也批准不了。这是昨天"应用没开着时收不到提醒：接受"那条决定的延续，要等接了推送和中转服务器才能解决。所以这一期的典型场景是：手机立在桌上当备屏，人在旁边干别的，抬手点一下；或者人在沙发上打开应用跟 AI 对话。**不是**手机揣在兜里出门。

## 4. 已经实测过的（2026-11-26，本机）

环境：Claude Code 2.1.332、Bun 1.3.14、`@anthropic-ai/claude-agent-sdk` 0.3.332。

| 验证的事 | 结果 |
|---|---|
| Bun 里用 SDK、指向本机 `~/.local/bin/claude` 发起会话 | 通过，2.3 秒建立，用本机登录 |
| 同一会话连续三轮（流式输入，每轮结束再发下一条） | 通过 |
| `canUseTool` 回调里延迟 1.5 秒后同意 / 拒绝 | 通过；拒绝后工具没执行，AI 收到了拒绝理由 |
| `bun build --compile` 成单文件后，另一个进程用 `resume: 会话ID` 接着聊 | 通过，记得之前的内容 |
| 编译产物不带 SDK 自带的那份 Claude Code（368MB 的平台包） | 通过，只打包了 JS |
| 交互式终端里的会话，`PermissionRequest` 钩子输出同意 | 通过，终端显示 "Allowed by PermissionRequest hook" |
| 钩子退出码 0 且不输出任何东西 | 通过，终端照常弹出确认框 |
| 钩子收到的内容 | 有 `session_id`、`cwd`、`permission_mode`、`tool_name`、`tool_input`、`permission_suggestions` |
| 用户默认是自动模式时 | 钩子没触发（自动模式直接放行了），符合预期 |
| 钩子还在等（睡 25 秒）的时候终端的表现 | **终端同时显示确认框**，不用等钩子。钩子先答就按钩子的，见上面"同意"那一行 |
| 钩子输出拒绝（`"behavior":"deny"` 带 `message`） | 通过，终端显示 "Denied by PermissionRequest hook"，文件没创建，AI 拿到了 `message` 里的理由 |

钩子同意时的输出格式（实测可用）：

```json
{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}
```

**还没验证、开发时要先验的**（任何一条不成立都要回来改设计，不要硬做）：

1. 用户在终端里先点了确认框之后，还在等的钩子进程会怎样（被杀掉、还是放着不管）。这决定小助手怎么知道"终端那边已经处理了"，见 7.2。
2. 托管会话加载用户级设置后，也会触发装在用户级的这条钩子。要确认 `PermissionRequest` 钩子和 `canUseTool` 谁先执行，以及 7.2 里"托管会话直接不表态"之后 `canUseTool` 照常被调用。
3. Claude 桌面版、VS Code 插件里的会话是否也触发用户级的这条钩子。
4. Windows 上的全部行为（SDK、编译产物、钩子、找 `claude.exe`）。
5. `AskUserQuestion` 经过 `canUseTool` 时的输入结构，以及怎么把答案传回去。
6. 从访达启动的菜单栏应用里 `PATH` 很短，能否找到 `claude`。

## 5. 考虑过的三条路

| 路 | 做法 | 好处 | 代价 |
|---|---|---|---|
| A. 只做托管会话 | 小助手用 SDK 自己启动 Claude Code，手机只能控制这些会话 | 不碰用户配置，昨天"不装钩子"的原则原样保留；能力最完整 | 用户在终端里开的会话还是只能看，而这正是现有用户每天在用的 |
| B. 只做钩子批准 | 装一条钩子，手机批准终端里的会话 | 工作量最小，不改变用户习惯 | 不能对话，达不到"持续通话" |
| C. 两条都做（选这条） | 托管会话给完整对话，钩子给终端会话的批准；两边共用同一套"待批准"和同一条加固过的通道 | 两种用法都覆盖；钩子部分是独立开关，不想装的人不受影响 | 工作量是 A + B，但通道、批准界面、提醒是共用的，不是简单相加 |

选 C。用户把怎么做交给了我，这是我的判断：只做 A 的话老用户感受不到变化，只做 B 达不到目标。t3code（`pingdotgg/t3code`，MIT）走的是 A，它的 Claude 适配器（`apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts`）可以参考，但不照搬：它基于 Effect，体量比小助手大两个数量级。

## 6. 用户看到的样子

### 6.1 打开遥控（一次）

1. 手机：设置 →「遥控」，看到一张检查清单：

   ```
   遥控
   让手机批准 AI 的操作、给 AI 发消息

   ✓ 已连上 Mac mini
   ✓ 电脑上装了 Claude Code（2.1.332）
   ✓ Claude Code 已登录
   ○ 电脑上还没允许这台手机          [申请遥控]
   ```

2. 点「申请遥控」，手机显示 4 位数字，电脑上弹出系统对话框（沿用现有 `helper/src/confirm.ts` 的原生对话框，和配对确认同一种）："iPhone 15 想遥控这台电脑，手机上的数字是 4827 吗？"，下面写清楚后果（见 8.4），按钮是「允许」「不允许」。
3. 电脑上点允许，手机清单最后一行打勾。完成。

清单里任何一行没过，都给一句人话和下一步：没装就给安装链接；没登录就写"在电脑的终端里运行 `claude`，按提示登录"。

### 6.2 批准

会话进入"等你批准"时，手机上（挂机屏状态条、会话列表、会话详情三处）出现：

```
Claude · token-pet                    等你批准
要运行命令
  rm -rf build && xcodebuild -scheme TokenPet build
                              [拒绝]   [同意]
```

- 要做什么（命令全文、要改的文件路径）**一定显示**，不受内容档位限制。看不到内容就批准等于闭眼签字。
- 应用在前台时沿用现有的震动和声音提醒。应用刚退到后台、连接还没断的那几秒里收到的，发一条本地通知，带「同意」「拒绝」两个动作；锁屏上不显示命令内容（跟现有锁屏档位走），点动作要先解锁。连接断了之后就没有通知了，见第 3 节的使用前提。
- 批准后这条立刻从三处消失；别处（终端、另一台手机）先处理了，也立刻消失。
- 托管会话多一个选项「这次对话里同类的都同意」，只在 SDK 给了建议规则时出现。

### 6.3 对话

会话列表右上角加「新对话」：

1. 选项目。列表是电脑上最近 30 天用过的文件夹，加上用户在电脑面板里手动添加的。手机不能输入任意路径。
2. 选权限：「每一步都问我」（默认）或「改文件不用问，跑命令才问」。
3. 输入要求，发送。

托管会话的详情页是聊天界面：

```
‹ token-pet · Claude                              ■ 停
────────────────────────────────────────────────────
                          把登录页的按钮改成圆角  ›
  读了 LoginView.swift
  改了 LoginView.swift
‹ 改好了，圆角用的是 12。要不要顺便把注册页也改了？
────────────────────────────────────────────────────
[ 说点什么…                                    发送 ]
```

- 工具调用显示成一行小字（读了 / 改了 / 跑了什么），不展开结果。
- AI 在干活时输入框仍可用，发出去的消息排队到这一轮结束后处理；「停」中断当前这一轮。
- 托管会话在会话列表里带一个"手机"标记，和终端会话区分开；终端会话的详情页还是现在的样子，只多了批准按钮。

## 7. 小助手

新目录 `helper/src/control/`，每个文件一件事：

| 文件 | 管什么 |
|---|---|
| `runner.ts` | 托管会话：一个会话一个 SDK `query()`，管输入队列、中断、空闲关闭、按 ID 恢复 |
| `approvals.ts` | 待批准的事：两种来源（托管会话的 `canUseTool`、终端会话的钩子）进同一个表，统一超时、统一结果 |
| `hook.ts` | 钩子的安装 / 卸载 / 状态，和本机钩子接口的处理逻辑 |
| `presence.ts` | 人在不在电脑前（键盘鼠标多久没动） |
| `transcript.ts` | 给手机看的聊天记录 |
| `secure.ts` | 设备密钥、加密信封、防重放 |
| `claude-bin.ts` | 找本机的 `claude` 可执行文件，查版本和登录状态 |
| `audit.ts` | 遥控日志 |
| `routes.ts` | `/v1/control/*` 这些接口，从 `server.ts` 分出来，免得那个文件再长 |

### 7.1 托管会话（`runner.ts`）

- 用 `@anthropic-ai/claude-agent-sdk` 的 `query()`，流式输入（`prompt` 传异步迭代器），`pathToClaudeCodeExecutable` 指向用户本机的 `claude`。**不使用 SDK 自带的那份 Claude Code**，安装包里也不能带它。
- 配置来源用用户自己的（用户级、项目级设置都加载），这样用户的规则、技能、MCP 在手机发起的会话里一样生效。
- 权限模式只允许 `default` 和 `acceptEdits`。其他值一律拒绝。
- `canUseTool`：往 `approvals` 里登记一条，等结果；没有超时，等到有人处理或会话被停掉。`AskUserQuestion` 也走这里，手机上渲染成选项（结构见第 4 节待验证第 5 条）。
- 一轮结束后进程留着等下一条消息；15 分钟没有新消息就关掉进程，下次发消息时用 `resume` 接上。
- 同时在跑的托管会话最多 3 个，超了手机上提示"电脑上已经有 3 个对话在跑"。
- 小助手退出或重启：托管进程跟着结束。会话记录在 Claude Code 自己的日志里，下次发消息照常恢复。小助手自己只存一个小表（`~/.tokenpet/control-sessions.json`：会话 ID、项目路径、权限模式、发起的设备、时间），用来知道哪些会话是托管的。
- **会话状态仍以现有的 `SessionTracker` 为准。** 托管会话的日志同样写在 `~/.claude/projects/` 下，追踪器会自动看到，不要另起一套状态。只做两处补充：`Session` 加 `managed?: boolean`；某个会话在 `approvals` 里有未处理的条目时，它的状态直接是"等你批准"、可靠度 `high`，盖过追踪器的推断。
- 出错时给人话：没登录 → "Claude Code 没登录，去电脑上运行 claude 登录"；额度用完 → 沿用现有的出错状态和文案。

### 7.2 终端会话的批准（`hook.ts` + `presence.ts`）

钩子命令是小助手自己的可执行文件加一个子命令（`tokenpet hook permission`），不依赖 curl，Mac 和 Windows 一个写法。这个子命令只做一件事：把标准输入原样发给本机小助手的 `/local/hook/permission`，把回复原样打到标准输出。**连不上、超时、任何报错都是退出码 0、什么也不输出**，于是终端照常弹确认框。

实测钩子等待期间终端照常显示确认框，所以这是一场"谁先答算谁的"：终端和手机同时能处理，互不耽误。小助手收到后这样决定：

| 情况 | 怎么回 |
|---|---|
| 遥控没开，或没有一台允许遥控的手机正连着 | 立刻回"不表态" |
| 这个会话是托管会话（会话 ID 在托管表里，或钩子进程带着环境变量 `TOKENPET_MANAGED=1`） | 立刻回"不表态"，这类会话的批准走 `canUseTool`，不能出两条 |
| 其他 | 登记一条待批准，推给手机，然后等 |
| 等的过程中终端那边先处理了 | 撤掉手机上的这条 |
| 等了 10 分钟没人理 | 回"不表态"，撤掉手机上的这条（终端的确认框还在） |
| 手机点了同意 / 拒绝 | 回对应的决定 |

"正连着"指这台手机的遥控事件长连接此刻在线（或 60 秒内轮询过）。手机应用退到后台后连接会断，这时钩子直接不表态，不会白等。

"终端那边先处理了"用两个信号，哪个先到算哪个：钩子子命令的连接断了（进程被杀）；现有的 `SessionTracker` 看到这次工具调用有了结果或会话状态离开了"等你批准"。第二个是兜底，不依赖待验证第 1 条。

`presence.ts`（人在不在电脑前：Mac 读 `ioreg` 的 `HIDIdleTime`，Windows 用 `GetLastInputInfo`，拿不到按"在"处理）只用来决定**要不要打扰**：键盘鼠标 30 秒内动过时，这条待批准照样出现在手机屏幕上，但带 `quiet` 标记，手机不震不响。10 分钟和 30 秒先写成常量。

托管会话启动 `claude` 时通过 SDK 的 `env` 选项带上 `TOKENPET_MANAGED=1`，钩子子命令看到它就直接退出，连小助手都不问。

### 7.3 钩子的安装和卸载

- 只在用户于**电脑面板**上打开"在手机上批准终端里的会话"时才写，手机上不能触发。
- 只往 `~/.claude/settings.json` 的 `hooks.PermissionRequest` 里加一条，命令里带固定标记（可执行文件路径 + `hook permission`）用来认出是自己的。别的钩子、别的字段原样保留，JSON 格式（缩进）尽量保持。
- 第一次写之前把原文件备份到 `~/.tokenpet/backup/`。
- 关掉开关、关掉遥控总开关、运行 `tokenpet uninstall-hook`，都只删自己那一条；删完如果 `PermissionRequest` 数组空了就把这个键也删掉。
- 小助手换了安装位置（路径变了）时，启动时发现钩子指向的路径不存在就改成新的。
- 钩子的 `timeout` 设 900 秒，比小助手自己的 10 分钟长，保证是小助手先放手。
- 面板上一直显示钩子装没装，旁边有"查看我们写了什么"能看到那一条的原文。

### 7.4 接口

沿用现有的 Bearer 设备令牌。除了标着"只要令牌"的三个，下面的接口还要求设备已获准遥控，并且请求体和回复体用 8.2 的加密信封包着；没获准的设备一律 403。

| 接口 | 作用 |
|---|---|
| `GET /v1/hello` | `caps` 里加 `"control"`（小助手支持遥控就有，和开没开无关） |
| `GET /v1/control`（不加密，只要令牌） | 清单用的状态：总开关、这台设备是否获准、Claude Code 装没装 / 版本 / 登录没、钩子装没装 |
| `POST /v1/control/enroll`（不加密，只要令牌） | 申请遥控，交换公钥，见 8.1 |
| `GET /v1/control/enroll/:id`（不加密，只要令牌） | 手机轮询电脑上点没点允许 |
| `GET /v1/control/projects` | 可以发起会话的项目（名字 + 不透明的 id，不给完整路径之外的东西） |
| `POST /v1/control/sessions` | 发起会话：项目 id、第一句话、权限模式 → 会话 key |
| `POST /v1/control/sessions/:key/messages` | 发消息，带客户端生成的消息 id 用来去重 |
| `POST /v1/control/sessions/:key/interrupt` | 停掉当前这一轮 |
| `GET /v1/control/sessions/:key/messages?after=` | 聊天记录（翻页） |
| `GET /v1/control/approvals` | 当前所有待批准的 |
| `POST /v1/control/approvals/:id` | 同意 / 拒绝 / 本次对话同类都同意 |
| `GET /v1/control/events` | 遥控事件的长连接（SSE），事件体加密 |
| `GET /v1/control/events/poll` | 长轮询兜底，参数和行为照搬现有的 `/v1/events/poll`；手机端照 `SessionFeed` 现有的"SSE 不通就轮询"的写法 |

遥控事件单独一条长连接，不混进现有的 `/v1/events`：老版本的手机应用不认识新事件，混进去可能解码失败。事件有三种：`approval`（新增 / 撤销 / 已处理）、`message`（托管会话的一条新消息或一行工具动态）、`control`（总开关或本机授权变了）。带序号，断线后用 `since` 续传，续不上就让手机重新拉 `approvals` 和消息列表。

本机接口（只接受回环地址，沿用 `panel.ts` 的做法）：`POST /local/hook/permission`，以及面板用的开关、授权设备、项目白名单、遥控日志。

待批准一条的内容：

```ts
interface Approval {
  id: string;
  sessionKey: string;          // "claude:<sessionId>"
  source: "managed" | "hook";
  tool: string;                // 工具名
  kind: ActionKind;            // 复用 sessions/events.ts 的分类
  title: string;               // "要运行命令" / "要改文件" / "要问你一个问题"
  detail: string;              // 命令全文或文件路径，过一遍现有的 redact() 遮密钥。redact 默认截到 80 字，这里必须显式传 max=2000，否则用户会在截断的命令上点同意
  quiet?: boolean;             // 人在电脑前，手机只显示不打扰
  choices?: { question: string; options: string[] }[];  // AskUserQuestion
  canAllowForSession: boolean;
  project?: string;
  createdAt: string;
  expiresAt?: string;          // 只有钩子来源有
}
```

### 7.5 找 Claude Code（`claude-bin.ts`）

按顺序找：配置里手动指定的路径 → `PATH` → 常见位置（`~/.local/bin/claude`、Homebrew、npm 全局目录、Windows 的对应位置）。找到后查版本；登录状态用一次不带工具的 SDK 探测得到，结果缓存 10 分钟。找不到就在清单里说没装。

## 8. 安全

现在的通道是局域网明文 HTTP 加设备令牌，同一个 Wi-Fi 上的人能抓到令牌。只读的时候这个风险可以接受；能让电脑执行命令之后不行。

### 8.1 申请遥控时交换密钥

1. 手机生成一对 X25519 密钥，私钥存钥匙串。`POST /v1/control/enroll` 把公钥发给小助手。
2. 小助手也生成一对，把公钥回给手机。双方各自算出共享密钥，再用 HKDF 派生出会话密钥和一个 4 位数字的核对码。
3. 手机显示核对码，电脑面板弹出同一个核对码，用户在**电脑上**确认一致后点允许。这一步防的是有人在中间调包公钥。
4. 小助手把这台设备的公钥和"已获准遥控"存进配置（`devices[]` 里加字段）。

现在的 `PairedDevice` 只有 `token / name / pairedAt`，没有稳定的 id，`removeDevice` 按名字删，两台同名手机会一起被删。这一期先给设备加 `id`（读配置时给老记录补上），授权、收回、遥控日志都按 id 认设备，删除也改成按 id。

### 8.2 加密信封

所有遥控接口的请求体、回复体、事件体都用 AES-256-GCM 加密，密钥是 8.1 派生的（Bun 1.3.14 的 node:crypto 没有 ChaCha20-Poly1305，实测报 Unknown cipher）。每条消息带时间戳和随机数；附加认证数据里放请求方法和路径。小助手拒绝时间差超过 2 分钟的，以及 2 分钟内见过的随机数。这样抓包的人既看不到内容，也伪造、重放不了请求。

iOS 用 CryptoKit，小助手用 Bun 自带的 WebCrypto / `node:crypto`，两边不引入第三方加密库。开发时在小助手测试里生成一组测试向量，iOS 单元测试用同一组验证互通。

### 8.3 权限边界

- 遥控总开关默认关，**只能在电脑面板上开**。手机只能"申请"。
- 每台手机单独授权，可以在电脑面板上单独收回。取消配对同时收回。
- 手机发起会话只能选白名单里的项目。
- 权限模式只有两档，没有"全部跳过"。
- 每台设备每分钟发起会话不超过 5 次、发消息不超过 30 次。

### 8.4 让用户知道后果

电脑上点允许之前，弹窗里写明三件事：这台手机能让 AI 在你电脑上的这些项目里读写文件、运行命令；AI 要做的事和它的回复会发到这台手机上（不再受"内容档位"限制）；随时可以在这里关掉。

### 8.5 遥控日志

`~/.tokenpet/control.log`，每行一条：时间、哪台设备、做了什么（发起会话 / 发消息 / 同意 / 拒绝 / 停止）、哪个会话、哪个工具。不记消息正文和命令内容。面板上能看最近 50 条。超过 5MB 轮转。

## 9. iOS

| 改动 | 位置 |
|---|---|
| 模型：`Approval`、`ChatMessage`、`ControlStatus` | `Services/Models.swift`，字段和 `helper/src/types.ts` 对应 |
| `ControlClient`：密钥、加密信封、遥控接口、遥控事件长连接 | 新文件 `Services/ControlClient.swift`、`Services/ControlCrypto.swift` |
| `ApprovalCenter`：待批准列表、通知动作、处理结果 | 新文件 `Services/ApprovalCenter.swift`；通知沿用 `SessionAlerts` 的分组 |
| `ChatStore`：某个托管会话的消息、发送、排队中的消息 | 新文件 `Services/ChatStore.swift` |
| 遥控清单页、申请流程 | 新文件 `App/ControlViews.swift`，入口在 `SettingsView` |
| 批准卡片（状态条、列表、详情共用一个组件） | `App/SessionViews.swift` |
| 聊天页、新对话流程 | 新文件 `App/ChatViews.swift`；`SessionDetail` 按 `managed` 分流 |
| 付费开关 | 没有。2026-11-27 起取消 Pro，遥控免费 |

要点：

- 只有 `hello` 的 `caps` 里有 `"control"` 时才显示遥控相关的入口。不调高 `minHelperVersion`，老小助手照常用只读功能。
- 待批准的事以遥控事件为准，不看会话状态去猜。会话状态里的"等你批准"仍然显示（老逻辑不动），只是有对应 `Approval` 时才出现按钮。
- 通知动作在后台触发时应用只有几秒钟，直接发一个请求就结束；失败了发一条"没送到，打开应用再试"的本地通知，**不能默默失败**。
- 眼睛表情、灵动岛、手表都不改，它们已经会表现"等你批准"。
- 演示模式（`SessionFeed` 里的假数据）加一条带批准卡片的和一个托管会话，方便截图和审核。

**付费**：不收费。原先提议"看免费、动手要 Pro"，2026-11-27 取消了 Pro，批准、发起对话、发消息都免费（见内购设计的修订）。以后的订阅只管离开局域网的远程推送。

## 10. 电脑面板（`helper/src/panel.ts`）

加一个「遥控」分区：

- 总开关，旁边一句话说明。
- 已配对的手机列表，每台一个"允许遥控"状态和收回按钮。申请时的核对码走系统对话框（见 6.1），不在面板里弹，所以菜单栏应用不用改。
- "在手机上批准终端里的会话"开关（装 / 卸钩子），和"查看我们写了什么"。
- 可以发起对话的项目：自动列出的最近项目可以逐个去掉，可以手动加文件夹。
- 最近的遥控日志。

## 11. 打包

- `helper/package.json` 加依赖 `@anthropic-ai/claude-agent-sdk`。
- `desktop/build.sh` 打出来的安装包要检查体积：SDK 的平台包（`claude-agent-sdk-darwin-arm64`，368MB）不能进去。本机实测 `bun build --compile` 不会带，但 Windows 交叉编译和 Mac 应用内嵌这两条路径要各自确认，并在构建脚本里加一个体积上限检查。

## 12. 测试

- `runner.ts` 把 SDK 的 `query` 做成可注入的，测试里用假的：连续对话、排队、中断、批准同意 / 拒绝、空闲关闭后恢复、并发上限。
- `approvals.ts`：两种来源、超时、重复处理、处理一个已撤销的。
- `hook.ts`：往各种样子的 `settings.json` 里安装和卸载（不存在、空、已有别的钩子、已有 `PermissionRequest`、格式坏了的要原样不动并报错）；装完马上卸、中间没有别的改动时，和原文件逐字节一致；中间用户改过别的字段时，那些改动原样保留。
- 钩子子命令：小助手没开、超时、回了乱七八糟的东西时，都是退出码 0 且没有输出。
- 7.2 那张表的每一行一个测试，`presence` 可注入；托管会话触发钩子时手机上只出现一条。
- `secure.ts`：加解密往返、篡改、重放、过期、路径不匹配；导出测试向量给 iOS。
- iOS：`ControlCrypto` 用小助手的测试向量；`ApprovalCenter` 的列表增删；演示模式能走通批准和聊天界面。
- 真机走一遍第 6 节的三个流程，并把第 4 节的六条待验证逐条验掉，结果补进这份文档。

## 13. 我替你做的决定，和要你定的事

**我做的决定**（不同意就说）：

1. 三条路里选 C，两种会话都覆盖。
2. 通道用 X25519 + AES-256-GCM 加固，而不是上 TLS。TLS 要处理自签证书和 iOS 的传输安全例外，更麻烦；以后接中转服务器时再整体换。
3. 终端会话要批准时终端和手机同时能处理；人在电脑前（30 秒内动过键盘鼠标）时手机只显示、不震不响。
4. 手机只能在白名单项目里发起会话，只有两档权限模式。
5. 回复不做逐字流式，一段一条。
6. 批准时一定显示命令全文，不受内容档位限制；锁屏通知仍然不显示。
7. 托管会话最多同时 3 个，空闲 15 分钟关进程。
8. 申请遥控的核对码用现有的系统对话框弹，不改菜单栏应用。
9. 付费只在手机端卡，小助手不验证购买。

**要你定的**：

1. **确认推翻昨天那两条决定**（第 2 节）。只同意托管会话、不同意装钩子也可以，那就退回 A 路，第 14 节的第 3 步里钩子那部分和第 4 步里终端会话的批准不做。
2. **接受第一期的使用前提**（第 3 节末尾）：应用得开着才能批准和对话，手机揣兜里出门不行。要解决就得先做推送和中转服务器，那是另一个项目。
3. **付费怎么划**。2026-11-27 已定：遥控不收费，Pro 取消。
4. **条款风险**。这一条最晚要在第 14 节的第 5 步开工前有结论，否则托管会话那半边可能白做。第三方产品借用户的订阅登录来驱动 Claude Code，t3code 这么做并上了 App Store，但我没核对过 Anthropic 目前的条款是否明确允许，SDK 本身也受 Anthropic 的商用条款约束。上架前要有人读一遍条款；如果不允许，托管会话这半边要改成只支持 API Key，钩子批准那半边不受影响。

## 14. 开发顺序

每一步做完都能单独跑、单独验，不要并在一起：

1. **先验第 4 节的待验证项**（第 1、2、5、6 条在 Mac 上就能验）。结果和设计不符就停下来。
2. 小助手：`secure.ts` + 申请遥控 + 面板上的授权。
3. 小助手：`approvals.ts` + 钩子（7.2、7.3）+ 遥控事件。到这一步可以用 curl 模拟手机批准终端会话。
4. iOS：遥控清单 + `ControlClient` + 批准卡片和通知动作。到这一步"手机批准终端会话"完整可用。
5. 小助手：`runner.ts` + 会话和消息接口。
6. iOS：新对话 + 聊天页。
7. 面板收尾、打包体积检查、遥控日志、演示模式。
8. 把 `2026-11-25-session-state-design.md` 第 14 节标上"前两条已被本文取代"，更新 `CLAUDE.md` 的结构说明。

## 15. 实现后的修订（2026-11-26，小助手一侧做完后）

第一份计划（`docs/superpowers/plans/2026-11-26-remote-control-1-helper-approvals.md`）做完了：小助手的加密通道、待批准、钩子。下面是做的过程中验证出来的事，和前面写的不一样的地方以这一节为准。

### 15.1 第 4 节待验证项的结果

| 条目 | 结果 |
|---|---|
| 1. 终端先点了之后钩子进程会怎样 | **Claude Code 不会杀它**（12 秒后进程仍在）。所以"钩子连接断开"这个信号等不到，改成盯会话日志，见 15.2 |
| 2. 托管会话也触发钩子 | 还没验，托管会话在后面的计划里 |
| 3. 桌面版、VS Code 插件是否触发钩子 | 还没验 |
| 4. Windows | 还没验。另外要补验：安装包里的 `TokenPet.exe` 是窗口程序，被当钩子调用时标准输出能不能被读到；`presence.ts` 在 Windows 上每次起 PowerShell 要 1～2 秒 |
| 5. `AskUserQuestion` 的结构 | 还没验。这一期遇到 `AskUserQuestion`、`ExitPlanMode` 钩子直接不表态，不进手机 |
| 6. 菜单栏应用里找 `claude` | 还没验 |

端到端在真实的 Claude Code 2.1.332 上验过（模拟手机 `helper/scripts/fake-phone.ts`）：手机同意 → 终端显示 "Allowed by PermissionRequest hook"，文件写入；手机拒绝 → "Denied by PermissionRequest hook"；终端里 2 秒内先点同意或拒绝 → 手机上那条被撤掉，钩子进程退出。

两个环境上的坑：

- 从一个 Claude Code 会话里再启动 `claude`，子会话不存日志（环境变量 `CLAUDE_CODE_CHILD_SESSION`）。这种嵌套会话里"终端先处理"撤不掉手机上那条，只能等 10 分钟超时。正常用户不会这样用。
- 电脑设了 `HTTP_PROXY` 时，Bun 的 `fetch` 连 `127.0.0.1` 也走代理。钩子子命令和模拟手机都会把回环地址加进 `NO_PROXY`。

### 15.2 "终端那边先处理了"怎么判断（取代 7.2 里的两个信号）

三个信号，哪个先到算哪个：

1. 钩子子命令的连接断了。
2. 会话日志（钩子输入里的 `transcript_path`）里，名字和参数都对得上的那次工具调用有了结果。小助手每秒看一次日志尾部，只认开始盯之后写进去的结果。这是主要信号。
3. `SessionTracker` 发出这个会话的 done / aborted / failed / ended。**不含 resolved**：它会把同一会话里刚登记的下一条也撤掉。

"正连着"的准确定义：用当前密钥开着的事件长连接、正在等的长轮询，或 60 秒内轮询过。最后一台在线的手机断开时，等待中的钩子立刻放手。

同一个操作的钩子请求打进来两次（比如配置里有两条我们的钩子）时，按会话 + 工具名 + 参数去重，手机上只出现一条。

### 15.3 加密（修订第 8 节）

- 算法是 X25519 + HKDF-SHA256 + **AES-256-GCM**（Bun 没有 ChaCha20-Poly1305）。字节级的定义在计划的 Task 2 里，测试向量在 `helper/test/fixtures/control-vectors.json`，已用另一套接口独立复算过。
- 附加认证数据是 `方向|方法|路径|时间戳`，方向有 `req` / `res` / `evt`，查询串不参与。
- 随机数记 4 分钟（时间窗的两倍），否则时间戳偏未来的信封能在 2 分钟后重放一次。
- 回复和事件不绑定某个请求的随机数，2 分钟内可以被重放给同一路径，影响只是"看到旧列表"，接受。
- `GET` 没有请求体，信封做 base64url 后放在请求头 `x-tp-env`。错误回复不加密，带机器可读的 `code`（见 `helper/src/types.ts` 的 `ControlErrorCode`），手机按 `code` 决定是重新配对、重新申请，还是提示对时间。
- 总开关关着时事件接口回 409，手机不能当成 401 去重新申请。
- 事件序号从小助手启动时的毫秒时间戳起（约 1.8e12），手机要用 64 位整数存。第一次连接不要带 `since`；小助手重启后旧的 `since` 一律得到 resync，手机收到后重新拉一次待批准列表。重新获准的手机补收不到它没授权期间的事件。

### 15.4 申请遥控（修订 8.1）

- 弹框默认按钮是"拒绝"。
- 拒绝或超时后这台手机冷却 60 秒；同一时间只弹一个框。
- 申请 10 分钟后作废。弹框期间总开关被关或设备被删，点了允许也不授权。
- 弹框文案现在只写了"批准操作、看到命令和文件"。**托管会话上线时权限变大，`DeviceControl` 要加授权范围或版本，老授权要重新确认**，不能让第一期点过的允许默默覆盖第二期的能力。

### 15.5 钩子的安装和卸载（修订 7.3）

- settings.json 不是合法 JSON、顶层或 `hooks` 的类型不对、文件只读：一律报错，不动文件。
- 先写临时文件再改名，保留权限位，跟随软链接。
- Claude Code 的配置目录不存在时不安装（不替用户建目录）；文件是我们新建的，卸载后删掉，不留 `{}`。
- 配置里有多条我们的钩子时收拢成一条。
- 标准缩进的文件装完马上卸，逐字节一致；手工排版过的（单行数组、CRLF、`\u` 转义）只保证内容等价。
- 启动时自动修正过期路径要求总开关和钩子开关都开着。
- 把应用拖进废纸篓不会清钩子，`tokenpet uninstall`（取消开机自启）也不会。要卸钩子：面板里关掉，或运行 `tokenpet uninstall-hook`。**桌面端的卸载说明里要写这一条。**

### 15.6 批准内容（修订 7.4 的 `Approval`）

- 遮蔽密钥时保留换行，不遮标准 UUID；带引号的值跨行时整段遮，引号没闭合就遮到末尾。
- 命令、路径、网址这些字段都拿不到时，内容退回参数的 JSON，不会出现空内容。
- 标题有四种：要运行命令、要改文件、要访问网页、要用 X。

### 15.7 本机接口（修订第 10 节）

- `/ui` 和 `/local/*` 除了只认回环地址、拒绝外站 Origin，还查 Host 头：只认 `127.0.0.1` / `localhost` / `[::1]` 加端口。这是防 DNS 重绑定，**这个洞在遥控之前就有**（`/local/state` 里有配对码），这次一起补了。
- 遥控的本机接口是 `/local/control/enable`、`/local/control/hook`、`/local/control/revoke`，状态和最近 20 条遥控日志放在 `/local/state` 的 `control` 字段里。
- 这一期没做：项目白名单的界面（配置字段留了）、`claude` 的版本和登录状态检测（`GET /v1/control` 只回装没装）。

### 15.8 已知没处理的

- `tokenpet devices clear` 直接改配置文件，正在跑的小助手不知道：被清掉的手机照样能批准，小助手下次存配置还会把它们写回去。**iOS 上线前要改成走本机接口**；在那之前收回授权用面板。
- 人在电脑前的检测是同步起进程（Mac 上约 50～100 毫秒，有 2 秒缓存），Windows 上更慢，要改成异步。
- 每条待批准每秒读一次日志尾部（最多 512KB）。待批准很多时有开销，可以缓存已找到的调用 id。

## 16. 对话：Claude Code 和 Codex 一起接（2026-11-26 追加）

用户决定两家一起做。这一节取代 7.1 的托管会话设计、第 3 节"这一期不做 Codex"、7.4 里会话相关的接口。

### 16.1 已实测（本机，Claude Code 2.1.332、Codex 0.169.0）

| 验证的事 | 结果 |
|---|---|
| `codex app-server`（标准输入输出上的 JSON-RPC，一行一条）握手 | 通过，0.3 秒 |
| `thread/start`（`cwd`、`approvalPolicy:"untrusted"`、`sandbox:"workspace-write"`）+ 连续三次 `turn/start` | 通过，第二轮记得第一轮的文件名 |
| 服务端发来 `item/commandExecution/requestApproval`，回 `{decision:"accept"}` / `{decision:"decline"}` | 通过；拒绝后命令没执行，AI 知道被拒绝 |
| 另起一个进程 `thread/resume` 接着聊 | 通过 |
| 用到的通知 | `item/completed`（`agentMessage` 的 `text`、`commandExecution` 的 `command`/`status`/`exitCode`）、`turn/completed`（`turn.status`）、`item/agentMessage/delta`、`error` |
| Codex 的会话日志位置 | `~/.codex/sessions/年/月/日/rollout-…-<threadId>.jsonl`，现有的会话追踪会自动看到 |
| Claude 托管会话里 `PermissionRequest` 钩子和 `canUseTool` | **两个都会触发**，回调略早。钩子进程能拿到 SDK `env` 里的 `TOKENPET_MANAGED=1` |
| `AskUserQuestion` 经过 `canUseTool` | 输入是 `{questions:[{question, header, options:[{label, description}], multiSelect}]}`；回 `updatedInput` 里加 `answers:{[question]: label}`，AI 能拿到答案 |

协议类型用 `codex app-server generate-ts --out <目录>` 生成，以它为准，不要凭印象写。

### 16.2 结构

`helper/src/control/` 下新增：

| 文件 | 管什么 |
|---|---|
| `agent.ts` | 两家共用的接口和类型（下面的 `AgentDriver`、`AgentEvent`） |
| `claude-driver.ts` | 用 `@anthropic-ai/claude-agent-sdk` 驱动本机 `claude` |
| `codex-driver.ts` | 起 `codex app-server` 子进程，说 JSON-RPC |
| `chats.ts` | 托管会话表、聊天记录（自己存一份）、并发上限、空闲关闭、恢复 |
| `projects.ts` | 可以发起对话的项目清单 |
| `bins.ts` | 找本机的 `claude` / `codex`，查版本 |

```ts
export type ChatMode = "ask" | "edits";   // 每一步都问我 / 改文件不用问
export type AgentEvent =
  | { k: "session"; id: string }                                   // 拿到了会话 id（Claude 的 session_id / Codex 的 threadId）
  | { k: "text"; text: string }                                    // AI 的一段回复
  | { k: "activity"; kind: ActionKind; summary: string; status: "running" | "ok" | "error" | "denied"; id: string }
  | { k: "turnEnd"; outcome: "done" | "aborted" | "failed"; reason?: string }
  | { k: "fatal"; reason: string };                                // 进程没了、没登录等，会话不能继续
export interface AgentHandle { send(text: string): void; interrupt(): Promise<void>; close(): void }
export interface AgentDriver {
  tool: Tool;
  /** resumeId 有值就接着聊。ask 回调用来要批准，返回结局 */
  open(opts: { cwd: string; mode: ChatMode; resumeId?: string;
               onEvent: (e: AgentEvent) => void;
               ask: (a: Omit<Approval, "id" | "createdAt" | "expiresAt" | "sessionKey" | "source">) => Promise<ApprovalOutcome> }): AgentHandle;
}
```

两个驱动都把 SDK / 子进程做成可注入的，测试里不起真进程。

**权限模式的对应**（手机上只有这两档，没有"全部跳过"）：

| 手机上 | Claude Code | Codex |
|---|---|---|
| 每一步都问我 | `permissionMode: "default"` | `approvalPolicy: "untrusted"` + `sandbox: "workspace-write"` |
| 改文件不用问 | `permissionMode: "acceptEdits"` | `approvalPolicy: "on-request"` + `sandbox: "workspace-write"` |

Codex 永远不用 `danger-full-access` 和 `approvalPolicy: "never"`。

**Claude 驱动**：`query()` 流式输入；`pathToClaudeCodeExecutable` 指向本机 `claude`；加载用户自己的设置（`settingSources: ["user","project","local"]`）；`env` 带 `TOKENPET_MANAGED=1`，去掉 `CLAUDE_CODE_CHILD_SESSION`（否则不存日志）；`canUseTool` 转成 `ask`。`AskUserQuestion` 和 `ExitPlanMode` 这一期不做选项界面：直接拒绝并附一句"用户在手机上，看不到选项，请直接用文字问"，AI 会改成文字提问，用户在聊天里回。

**Codex 驱动**：一个托管会话一个 `codex app-server` 子进程。`initialize` → `initialized` 通知 → `thread/start` 或 `thread/resume` → `turn/start`（`input:[{type:"text", text, text_elements:[]}]`）。`item/commandExecution/requestApproval` 和 `item/fileChange/requestApproval` 转成 `ask`，结局对应 `accept` / `decline` / `acceptForSession`，不表态按 `decline`。服务端发来的其他请求（`item/tool/requestUserInput`、`mcpServer/elicitation/request`、`item/permissions/requestApproval`、`item/tool/call`、`account/chatgptAuthTokens/refresh`、`attestation/generate`、旧的 `applyPatchApproval` / `execCommandApproval`）一律回 JSON-RPC 错误（`code: -32601`，中文 `message`），**不能不回**，否则那一轮会一直挂着。停掉当前这一轮用 `turn/interrupt`。

**聊天记录自己存**：`~/.tokenpet/control-chats/<key>.jsonl`（权限 0600），每行一条 `ChatItem`。两家格式统一，不依赖各家日志的格式，小助手重启后手机还能翻。单个会话超过 2000 条时丢最早的。删除托管会话时删掉这个文件。

**会话表** `~/.tokenpet/control-sessions.json`：`key`、`tool`、`resumeId`、`cwd`、`mode`、发起的设备 id、标题（第一句话前 40 字）、创建和更新时间。

**生命周期**：一轮结束后进程留着；15 分钟没有新消息关进程；下次发消息用 `resumeId` 接上；同时在跑的最多 3 个（两家合计）；小助手退出时全部关掉。

**终端钩子不能和托管会话重复**：钩子子命令看到 `TOKENPET_MANAGED=1` 直接退出（已做）；小助手这边再加一道，`/local/hook/permission` 收到的 `session_id` 属于托管会话时直接不表态。

### 16.3 接口（都要信封，并且设备的授权范围是 `full`）

| 接口 | 作用 |
|---|---|
| `GET /v1/control`（只要令牌） | 回复加 `tools: { claude: {installed, version?}, codex: {installed, version?} }` 和这台设备的 `scope` |
| `GET /v1/control/projects` | `{ projects: [{ id, name, lastUsedAt? }] }`。`id` 是路径的哈希，手机拿不到完整路径之外的东西，也不能传路径 |
| `GET /v1/control/sessions` | 托管会话列表：`key`、`tool`、`project`、`title`、`mode`、`running`、`updatedAt` |
| `POST /v1/control/sessions` | `{ tool, projectId, text, mode, clientMsgId }` → `{ key }` |
| `POST /v1/control/sessions/:key/messages` | `{ text, clientMsgId }`，同一个 `clientMsgId` 重发不会重复 |
| `POST /v1/control/sessions/:key/interrupt` | 停掉当前这一轮 |
| `DELETE /v1/control/sessions/:key` | 关掉并从列表里删掉（聊天记录一起删；各家自己的日志不动） |
| `GET /v1/control/sessions/:key/messages?after=<n>` | `{ items: ChatItem[], last: number }`，一次最多 200 条 |

`:key` 形如 `claude:<id>`，放进路径时做百分号编码；信封的附加认证数据用的是编码后的路径，手机两边要用同一个字符串。

```ts
export interface ChatItem {
  n: number;                      // 会话内从 1 递增
  at: string;
  role: "user" | "assistant" | "activity" | "system";
  text: string;                   // activity 是"读了 / 改了 / 跑了 …"的那一行；system 是"已停止""出错了：…"
  kind?: ActionKind;              // 仅 activity
  status?: "running" | "ok" | "error" | "denied";  // 仅 activity；同一个工具调用状态变化时发同一个 n 的新版本
  clientMsgId?: string;           // 仅 user
}
```

`ControlEvent` 加两种：`{ type: "chat", key, item: ChatItem }` 和 `{ type: "chatState", key, running: boolean, title?: string }`。只发给授权范围是 `full` 的设备。

托管会话的待批准 `source` 是 `"managed"`，没有超时，`canAllowForSession` 为真（Claude 用 SDK 给的 `suggestions`，没有就按普通同意；Codex 用 `acceptForSession`）。

限流（8.3）：每台设备每分钟发起会话不超过 5 次、发消息不超过 30 次，超了回 429 `code: "rateLimited"`。

### 16.4 授权范围（落实 15.4）

`DeviceControl` 加 `scope: "approve" | "full"`，老记录按 `"approve"`。申请时请求体带 `scope`，默认 `"approve"`。申请 `full` 时电脑上的弹框多写两行："· 在你电脑上的这些项目里发起 AI 对话，让 AI 读写文件、运行命令" 和 "· 看到 AI 的全部回复"。只有 `approve` 的手机调会话接口回 403 `code: "scopeTooLow"`，手机据此提示"需要在电脑上再确认一次"并重新申请。

### 16.5 项目清单

来源：会话追踪里最近 30 天出现过的 `cwd`（两家都算），加配置里的 `extraProjects`，减 `hiddenProjects`；目录不存在的不列。面板的「遥控」分区加这块的管理：自动列出的可以逐个隐藏，可以手动加文件夹（输入路径，小助手检查是存在的目录）。

### 16.6 这一期仍然不做

- 回复逐字流式显示（`item/agentMessage/delta` 和 SDK 的增量消息先不用）。
- 选项题的专门界面（见上）。
- 在手机上接着聊一个终端里的会话。
- 图片、文件附件。
- 换模型、调思考强度：用各家自己配置里的默认值。

### 16.7 实现后的修订（2026-11-26，小助手对话做完后）

和上面几小节不一样的地方，以这里为准。第 3 节、7.1、7.4 里"这一期不做 Codex""AskUserQuestion 在手机上渲染成选项"两句已被本节取代：Codex 已接；选项题在托管会话里直接拒绝并让 AI 改用文字问。

**排队和收尾（改 16.2）**

- 排队由 `Chats` 做，一次只交一条消息给驱动；驱动里自己的排队用不到。"在跑" = 有一轮在驱动手里，或队列非空。
- 用户点停：这一轮记"已停止"，队列里没发的消息丢弃，再记一条"还有 N 条消息没有发出"。
- 进程没了（驱动报错、发送抛错、小助手重启、电脑上关掉遥控）：同样丢队列并记那一条；队列不落盘，会话表里只存条数，为的是重启后能说出 N。不自动重起进程，下一次发消息时用 `resumeId` 接上。
- 一轮被停、出错、进程没了、重启时，还停在"正在…"的操作条目改成 `error`，用同一个 `n` 重新发给手机。
- 托管会话的待批准在一轮结束、进程没了、删会话、关遥控时撤掉，理由是 `withdrawn`；追踪器的 `ended` 之类不撤它。
- `start` 在 30 秒内拿不到会话 id、或拿到之前驱动就报错：502 `agentFailed`。同一个 `clientMsgId` 在 5 分钟内重发，返回同一个会话。
- 关遥控总开关：关掉所有进程并按"进程没了"收尾，会话和聊天记录留着。收回某台手机的授权、取消配对：不动会话和进程。

**接口（改 16.3）**

- `POST /v1/control/sessions` 回 `{ session: ManagedSession }`；`GET /v1/control/sessions` 回 `{ sessions }`；`GET /v1/control/projects` 回 `{ projects: [{ id, name, lastUsedAt? }] }`（没有路径）；`GET …/messages?after=&limit=` 回 `{ items, last }`，`after` / `limit` 必须是非负整数，一次最多 200 条，要拉全量就拿 `last` 当下一页的 `after` 循环；其余成功回 `{ ok: true }`。
- 成功回复封在 `res` 信封里；**出错回复一律明文** `{ error, code }` 加状态码（和 15.3 一致）。
- 新错误码：`agentFailed`（502，电脑上的 AI 没起来；文字里的路径会抹掉）。`busy`（429）也表示"电脑上已经有 3 个对话在跑"。项目被隐藏后接着聊旧会话：404 `notFound`，文字说明原因。
- 判断顺序：令牌 → 这台设备在配对列表里 → 获准（403 `notGranted`）→ 信封（401）→ 授权范围是 `full`（403 `scopeTooLow`）→ 总开关（409 `notEnabled`）。
- `GET /v1/control`（只要令牌）回 `ControlStatus`：`enabled`、`granted`、`scope`、`tools: { claude, codex }`（各有 `installed`、`version?`），形状见 `types.ts`。
- 遥控日志多四种动作：`start`、`message`、`interrupt`、`delete`，不记正文。

**授权范围（改 16.4）**

- `source` 是 `managed` 的待批准（手机发起的对话里的）只属于 `full` 的设备：`approve` 的设备收不到它的事件、列表里没有、决定时回 403 `scopeTooLow`。钩子来的待批准两种设备都能处理。
- 已是 `approve` 的设备申请 `full` 走的就是重新申请：电脑上再确认一次，换新密钥；被拒时旧授权不变。

**项目清单（改 16.5）**

- 追踪器只留几小时的会话，所以见过的目录落盘在 `~/.tokenpet/control-recent-projects.json`（0600，30 天，最多 200 条，只在遥控开着时记）。
- 面板接口 `POST /local/control/projects { add? | hide? | unhide? }`：`add` 只收绝对路径或 `~` 开头的路径，必须是存在的目录，存真实路径。
- 用户隐藏一个项目后，它名下的旧会话还在列表里、记录能看能删，但不能再接着聊。只是因为 30 天没用而不在清单里的项目，旧会话可以接着聊。

**权限模式（补 16.2）**

- Claude 的"这次会话都同意"只把 SDK 给的建议里 `addRules` + `allow` 的条目交回去，并且一律改成只在本次会话有效；换模式、加目录之类的建议全部丢掉。
- Codex 的"改文件不用问"（`on-request`）比 Claude 的 `acceptEdits` 宽：沙箱里的命令也不问，只有要出沙箱（联网、写项目以外）才问。手机上的说明要照实写。
- 两个驱动收到不认识的模式都直接报错、不起进程。驱动的子进程用补全过的 PATH（菜单栏应用启动时系统给的 PATH 不够）。

**已知没做的**

聊天记录每次改写整个文件、会话数没有上限；Windows 上 npm 装的 `.cmd` 起不来（Windows 整体未验）；小助手被强杀后子进程会不会留下没验；追踪器对托管会话仍会按日志推断"可能卡住"；条款风险（借订阅登录驱动两家 CLI）上架前要有结论。

### 16.8 上手引导修订（2026-11-26，电脑这一侧）

起因：用户原来得靠别人口头告诉他"先在电脑面板打开遥控总开关 → 手机申请 → 电脑点允许"。改成用户每一步都由产品自己提示。

- **总开关关着也能申请**：`POST /v1/control/enroll` 不再回 409 `notEnabled`，照常弹确认框，申请记下"发起时总开关是关的"。这时确认框多一行"点允许会同时打开这台电脑的遥控。"；点允许先走和面板开关一样的开启逻辑（写审计 `enable`），再授权（审计 `enroll`）。拒绝、超时、确认框出错、保存授权出错都什么也不变，开关仍关（保存授权出错时把顺带打开的开关关回去）。不自动装钩子。手机自己仍然打不开总开关：必须有人在电脑上点允许。
- 发起时开着、等确认期间被关了：照旧不授权。冷却一分钟、同时只能有一个申请在确认，都不变。`GET /v1/control` 回报开关状态的方式不变；事件、对话接口在总开关关着时仍回 409。
- **面板"下一步"提示**：`panelState()` 多 `enrolling`（正在等确认的手机名字，没有是 null）和 `tools`（Claude Code、Codex 装没装和版本，与手机 status 同源，不带路径）。遥控分区标题下按状态显示一句该干什么：没连手机 → 先连手机；关着 → 遥控能做什么 + 手机「设置 → 遥控 → 开始设置」；有手机在申请 → 看确认框；开着没获准 → 同样指路到手机；已获准 → 怎么用。两个工具都没装时提示怎么装、怎么登录。面板 3 秒轮询一次，`enrolling` 的出现和消失几秒内就能看到。
- 钩子那一行去掉术语，改叫"终端里的 Claude Code 等批准时，也发到手机上"；遥控记录里 `hookInstall` / `hookUninstall` 显示成"打开了 / 关掉了终端会话的手机批准"，审计里存的值不变。

### 16.9 对话第二版：逐字回复和完整工具输出（2026-11-26，小助手一侧）

起因：手机只看得到 AI 的整段回复和每个工具调用的一行摘要，看不到命令输出、改动内容，回复也不是逐字出来的。数据约定见 `.superpowers/sdd/2026-11-26-chat-v2/contract.md`，下面只记实现上的取舍。

- **驱动接口**：`AgentEvent` 加 `textDelta { id, text }`（往同一段后面接字）、`toolOutput { id, text }`（运行中命令的输出增量）；`text` 可以带 `id`，带了就是那一段的最终版；`activity` 可以带 `detail / detailKind / detailMax / exitCode / durationMs`。驱动给原文，路径替换和截断统一在 `chats.ts` 做（`control/detail.ts`）。
- **Claude**：开 `includePartialMessages`，只取主线程（`parent_tool_use_id` 为空）`stream_event` 里的 `text_delta`；段落 id 是 `消息 id#块下标`。实测整段 assistant 消息在 `content_block_stop` 之前就到，按消息 id 取同一条消息里最早那一段对齐。工具结果取 `tool_result` 的 content（字符串或块数组）；Bash 的退出码从 `Exit code N` 那行取；Edit / MultiEdit / Write 的 diff 从调用参数自己算（行级 LCS，太大时整段删加），行号是相对那段文字的，不是文件里的行号。Bash 没有运行中的输出增量，结束时一次给。
- **Codex**（0.169.0，按 `generate-ts` 的协议）：`item/agentMessage/delta`、`item/commandExecution/outputDelta`（明文）、`item/fileChange/patchUpdated`。命令结束用 `aggregatedOutput` 全量替换、带 `exitCode`、`durationMs`。实测命令开头的一截输出 Codex 不发增量，只在 `aggregatedOutput` 里，所以运行中看到的可能少开头几行，结束时补齐。fileChange 的 `diff`：update 是 `@@` 块，add 是整个文件内容，补成全 `+`。
- **推送和落盘**：仍是 `chat` 事件、同一个 n 覆盖。逐字回复同一条 ≤150ms 一次、命令输出 ≤300ms 一次，到点推最新版。streaming 的回复和运行中的输出只在内存；条目定下来时往 jsonl **追加**一行同 n 的新版本，读的时候同一个 n 后写的为准，启动时发现有重复或没收尾的就整理一遍文件——不再每次状态变化重写整个文件。小助手正常退出时把还在吐的回复按已有文字落盘、运行中命令攒到的输出也记下来；被强杀的话丢掉没落盘的那截。一轮结束、停止、出错、进程没了时，没等到整段的回复按已有文字收尾。
- **限制**：事件环形缓冲仍是 200 条，长回复逐字推送时手机断线重连更容易拿到 `resync`，重新拉列表即可。detail 不过密钥遮挡（会破坏 diff 和输出原样），聊天内容本来就只给 `full` 的设备。
- hello 的 `caps` 加 `chatStream`，最低版本不调。

### 16.10 对话第三版：按工具分项目、选模型和强度、接着聊电脑上的会话（2026-11-26，小助手一侧）

数据约定见 `.superpowers/sdd/2026-11-26-chat-v2/contract-2.md`。hello 的 `caps` 加 `chatPicker`、`chatAdopt`，最低版本不调。代码：`control/history.ts`（两家历史）、`control/models.ts`（模型清单和白名单）、`chat-routes.ts`（新接口）、`chats.ts`（adopt、模型）、`tracker.ts`（`isOpen`、托管会话不重复列）。下面只记和约定的出入、实现上的取舍。

- **历史怎么读**：Claude 用 SDK `listSessions({ includeProgrammatic: true })`（`claude -p`、SDK 起的也算），上文用 `getSessionMessages`。Codex 用临时起的 `codex app-server`：列表是 `thread/list`（`sortKey: updated_at`，`sourceKinds` 取 cli / vscode / exec / appServer，子代理不列，翻页到 31 天前为止），上文是 `thread/turns/list`（倒序取最近 30 轮、`itemsView: full`），老版本没有这个方法时退回 `thread/read` + `includeTurns`。列表缓存 60 秒，过期先给旧的、后台重扫；第一次没扫完先用落盘记录和追踪器的。实测 `/v1/control/projects` 缓存命中约 1ms。小助手不往 `~/.claude`、`~/.codex` 写任何东西。
- **项目**：`Project` 加 `tools`、`manual`；`control-recent-projects.json` 的条目多一个可选的 `tool`，按 目录 + 工具 分开记，老文件照读。历史里 30 天以前的不算。
- **模型**：Claude 起一个不发消息、`persistSession: false` 的 query 问 `supportedModels()`，默认读 `resolveSettings()` 的 `model` / `effortLevel`。用户设置里的模型可能带后缀（实测 `opus[1m]`），去掉后缀对上清单里的项；对不上用 `default` 那项。SDK 不给各模型的默认强度，所以 Claude 的 `defaultEffort` 和 `default.effort` 只在设置里写了 `effortLevel` 时才有。Codex 的强度清单实测有 `ultra`（约定里的五档之外），照 `model/list` 给的列；默认以 `config/read` 的 `model` / `model_reasoning_effort` 为准，没写才用 `isDefault`。清单失败缓存 30 秒，成功 10 分钟。
- **白名单**：model 必须是清单里的 id；effort 必须是目标模型（这次传的 → 会话当前的 → 电脑默认的）支持的强度；另外 id 只认 `[A-Za-z0-9._:[]/@+-]`、不能以 `-` 开头。**发消息时不传 model / effort 是"保持会话当前的"**，不是退回电脑默认（约定写的是"不传 = 跟电脑上一样（不往 SDK / turn/start 里传）"；不往里传在两家的实际效果都是沿用上一次）。Claude 中途换模型用 `Query.setModel()`、换强度用 `Query.applyFlagSettings({ effortLevel })`（只改这个会话，不写设置文件），下一条消息起生效，不用重开进程；Codex 每轮 `turn/start` 都带。
- **接着聊**：key 带 `claude:` / `codex:` 前缀，id 只认 `[A-Za-z0-9._-]{1,128}`。会话目录先找追踪器、再找历史。"窗口还开着"＝追踪器里没退场、最后一行日志在 30 分钟内；另外**无界面的一次性会话（Claude 入口 `sdk-*`、Codex `exec`）空闲了就算关着**——它们一轮跑完进程就退出了，否则 `claude -p` 造的会话要等 30 分钟才能直接接。注意从 Claude 桌面版里起的 `claude -p` 会继承 `CLAUDE_CODE_ENTRYPOINT=claude-desktop`，那样就按桌面会话算开着。判断出错按开着处理。`fork: true` 不管窗口开没开都分一份。409 检查在模型白名单之前。
- **已被接管**：chats 表里已有这个 key（含它用过的 id）就不重复建，**这次带的 text 当成一条普通消息发进那个会话**，再回那个会话（`fork: true` 也一样）。走和 `POST .../messages` 同一段代码：隐藏项目 404、模型白名单、限流、审计记 `message`；同一个 clientMsgId 已经收过的不重发、不占额度、不记日志（发消息接口也一并这样）。`GET /v1/control/history` 不列手机接管着的会话。
- **上文**：最近 60 条（用户消息、AI 文字、工具一行摘要；Claude 的命令回显、system-reminder 这类不算），**分隔线"前面是电脑上的对话"放在上文之后、手机这句之前**（约定写"前面加一条"，按文字意思放在后面）。接过来的会话标题用电脑上那个会话的第一条用户消息。
- **实测**：Claude 接原会话后 session id 不变，`claude --resume <id>` 能看到手机上聊的；fork 出新 id，原文件不动。Codex 的 app-server 开着一个线程就占着它的写锁，电脑上 `codex resume` 同一个线程会报 "already has an active writer"。所以**接原会话（origin=pc、没 fork）的 Codex 会话每轮结束后空闲 60 秒就关进程**（`ADOPTED_CODEX_IDLE_MS`），下次发消息再 `thread/resume`；别的会话仍是 15 分钟。实测接过来聊一句、等 70 秒后 `codex exec resume <id> "…"` 能正常接上并答出手机上说的话。Claude 不占锁，不用改。
- **追踪器**：`hideKeys` 把托管会话（含接管的原 key、fork 出来的新 key）从 `/v1/sessions`、会话详情、`/v1/events`（补发和实时）里去掉，"手机发起的对话同时出现在两个分区"一并解决；遥控内部对追踪器事件的订阅不受影响。
- 删除手机这边的对话只删 `~/.tokenpet/control-chats/` 下的记录，电脑上的原会话文件不动。审计加 `adopt`，面板显示"接着聊电脑上的会话"。

### 16.11 对话第四版：接着聊电脑会话时不再猜窗口开没开（2026-11-27，小助手一侧）

数据约定见 `.superpowers/sdd/2026-11-26-chat-v2/contract-3.md`。起因：用户在 Claude 桌面端开着一个会话、三小时没动，小助手按"30 分钟内有动静才算开着"判成关着，直接接在原会话上；电脑窗口不会重读文件，再打字就分叉了。hello 的 `caps` 加 `adoptChoice`，最低版本不调。代码：`control/pc-log.ts`（只读原会话文件：认客户端、锚点、对账）、`chat-routes.ts`（`adopt/info`、409）、`chats.ts`（对账、松锁、failed）、`codex-driver.ts`（认写锁）。

- **不再拦**：adopt 不再看追踪器的 `isOpen`。Claude 由手机先让用户选"接在原对话上 / 另开一份"（fork 与否），选了就照办；Codex 直接 `thread/resume`，撞上写锁回 409 `sessionOpen`（文案带客户端名字），这时不建会话、不写聊天记录、不记审计。历史列表的 `open` 保留，只给手机显示一句提示。
- **写锁的真实报错**（codex 0.169.0，临时 `CODEX_HOME` 里起两个 app-server 实测）：`thread <id> already has an active writer`，JSON-RPC code -32600。按 `active writer|writer lock` 宽松匹配，驱动发的 `fatal` 带 `locked: true`。
- **`thread/unsubscribe` 有，但不放锁**：回 `{status: "unsubscribed"}` 之后线程仍在 `thread/loaded/list` 里，另一个进程 3 秒后 resume 照样撞锁；杀掉进程后马上就能 resume。所以接原会话的 Codex **每轮跑完、队列空了就关进程**（`ADOPTED_CODEX_IDLE_MS` 删了），下次发消息再 resume。对话中途重新 resume 撞锁：这条和排着队的标 `status: "failed"` + `failReason: "locked"`，补一句"电脑上…正开着这个对话，先在电脑上退出它，再重新发"，clientMsgId 不再算重复。
- **用什么开的**（`GET /v1/control/adopt/info`，接原会话的 `ManagedSession` 也带 `client`、`clientName`）：Claude 读会话文件尾部（先 256KB、最多 8MB）里最后一条用户 / 助手记录的 `entrypoint`，跳过 `sdk-ts`（小助手自己起的 claude 写的就是它）。实测本机取值：`claude-desktop`、`sdk-ts`、`sdk-cli`，`cli` 是终端。Codex 读 rollout 第一行 `session_meta` 前 64KB 里的 `originator` / `source`。实测 app-server 的客户端 `source` 一律是 `vscode`（Codex 桌面端、小助手、Claude Code 的 Codex 插件都是），**所以只看 `originator`**：`codex_cli_rs` / `codex-tui` → 终端，含 `desktop`（实测 `Codex Desktop`）→ 桌面端，含 `vscode` 等 → 编辑器；`codex_exec`、`tokenpet` 这类认不出。`source` 只在没有 originator 且是 `cli` 时当终端。
- **对账**：只对接原会话、没 fork 的。锚点：Claude 是最后一条带 `uuid` 的记录的 uuid；Codex 0.169.0 起每行有递增的 `ordinal`，锚点 `o:<ordinal>`，老文件没有就用文件大小 `b:<字节>`。锚点落盘在会话表的 `anchor`。**一轮结束（或进程半路没了）后等 2 秒再记锚点**（`ANCHOR_SETTLE_MS`），等 AI 把自己这一轮写完；这期间来消息只记锚点、不对账，免得把自己写的当成电脑上后来聊的。小助手重启时标着在跑的会话启动时重新记锚点。发消息前（不在跑时）读锚点之后的用户 / 助手 / 工具记录，有就插一条"下面是电脑上后来聊的"再插最多 30 条，进程还在就关掉、下面重新 resume，再发手机这句。读出错、找不到锚点（文件被改写过）只记日志、把锚点挪到末尾，照常发。Codex 新格式读 `event_msg/item_completed`（带命令、改文件、MCP），老格式只读 `user_message` / `agent_message`。
- **没发出去的都标 failed**：排着队被丢掉的（进程没了、点了停、交给驱动就出错的那条、重启前还排着的）用户消息标 `status: "failed"`（不带 failReason），"还有 n 条消息没有发出"那句照留。
- **路径**：Claude 会话文件按 `~/.claude/projects/<cwd 里非字母数字换成 ->/<id>.jsonl` 找，找不到再逐个目录找（路径太长时目录名会被截断加哈希）；`CLAUDE_CONFIG_DIR` 优先。Codex 先用 `thread/list` 给的路径，没有就在 `sessions/年/月/日/` 里按 `-<id>.jsonl` 从新往旧找；`CODEX_HOME` 优先。工具没装就不读。只读不写，删手机这边的对话也不碰这些文件。

### 16.12 对话第五版：终端会话审批三家一个开关（2026-11-27，小助手一侧）

数据约定见 `.superpowers/sdd/2026-11-26-chat-v2/contract-5.md` 的 A 节。面板「遥控」里原来的「终端里的 Claude Code 也发到手机批准」改成「电脑上直接开的 AI 会话也发到手机批准」：打开就给电脑上装了的每一家装钩子，关掉都卸；配置仍是 `cfg.control.hook`。代码：`control/hook.ts`（两家共用的 JSON 装卸、输入翻译）、`hook-codex.ts`（Codex 的信任）、`hook-manager.ts`（三家一个开关）、`hookcli.ts`、`index.ts`、`server.ts`。

**Codex 实测**（codex-cli 0.169.0，临时 `CODEX_HOME`，复制了 `auth.json` 用完即删；用 `codex app-server` 起会话，`approvalPolicy: untrusted`、`sandbox: read-only`，让它 `touch` 一个文件。`codex exec` 不行：它把批准策略强制成 `never`，根本不会问）：

- **钩子写在哪**：`$CODEX_HOME/hooks.json`，格式和 Claude Code 的 `settings.json` 一模一样：`{"hooks":{"PermissionRequest":[{"matcher":"*","hooks":[{"type":"command","command":"…","timeout":900}]}]}}`。`hooks` 特性 0.169 是 stable、默认开（`codex features list`），不用改 `[features]`。`timeout: 900` 照收不截断。
- **要先信任，否则不跑**：新写的钩子在 `hooks/list` 里是 `trustStatus: "untrusted"`，Codex 静默跳过（终端里只提示"有钩子要审核"）。信任记在 `config.toml` 的 `[hooks.state."<hooks.json 绝对路径>:permission_request:<组下标>:<条下标>"] trusted_hash = "sha256:…"`；钩子的命令、超时一改哈希就变，状态成 `modified`，要重新信任。小助手不自己算哈希、不自己写 TOML：起临时 `codex app-server`，`hooks/list` 拿到我们那条的 `key` 和 `currentHash`，再 `config/batchWrite`（`keyPath: hooks.state."<key>".trusted_hash`、`mergeStrategy: upsert`）让 Codex 自己写；卸载时同样发 `value: null` 删掉。实测写入只多出那一段，删掉后 `config.toml` 和原来逐字节一致（带注释、行尾注释、别的 `hooks.state` 都不动）；删一个不存在的 key 也回 ok；`config.toml` 不存在时 Codex 会建一个，删完留下空文件（我们记下了，空了就删）。`hooks/list`、`config/batchWrite` 都不需要登录。所以**用户不用在 Codex 里做任何事**，面板「看看加了什么」写明"已替你在 Codex 里信任了它"。信任失败（比如 Codex 太旧不认这两个方法）就把 `hooks.json` 撤回原样，这家写原因，不留一条不会跑的钩子。
- **输入**（标准输入，和 Claude 的字段名一样）：`session_id`（就是线程 id）、`turn_id`、`transcript_path`（Codex 的 rollout 文件，格式和 Claude 的日志不同）、`cwd`、`hook_event_name: "PermissionRequest"`、`model`、`permission_mode: "default"`、`tool_name`、`tool_input`。运行命令是 `tool_name: "Bash"`、`tool_input: {command, description}`（`command` 是原始命令，不带 `/bin/zsh -lc`）；改文件是 `tool_name: "apply_patch"`、`tool_input: {command: "*** Begin Patch…"}`。`describe.ts` 给 apply_patch 加了翻译：涉及的文件（新建 / 删除 / 改名写清楚）加 + / - 改动行，最多 30 行。
- **输出**：和 Claude 完全一样。`{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}` 直接放行、不再问；`behavior: "deny"` + `message` 拦下，message 会作为反馈给模型；**空输出 = 不表态**，照常弹批准；输出不是 JSON 也当不表态；钩子超时（实测 10 秒那次）记为失败、照常弹批准；退出码 2 是拒绝（我们的子命令永远退出 0）。
- **时序和 Claude 不同**：Codex 先跑完钩子才发批准请求（`hook/completed` 之后才有 `requestApproval`），钩子等手机的时候终端里什么都点不了。所以 **Codex 的钩子在人在电脑前（30 秒内动过键盘鼠标）时直接不表态**，让终端马上问；人不在才发到手机。Claude 照旧：两边同时问，手机上只显示不震。
- **环境变量会传给钩子**：实测 app-server 的环境（含 `TOKENPET_MANAGED`）原样传到钩子进程。手机发起的 Codex 对话的进程现在也带 `TOKENPET_MANAGED=1`，钩子直接不表态，批准只走 app-server 的 `requestApproval`；小助手这边也按 `codex:<id>` 查 Chats 去重。
- **分辨是哪家来的**：Codex 那条命令末尾多一个 `codex`（`"<exe>" hook permission codex`），子命令请求 `/local/hook/permission?tool=codex`；不带的是 Claude（老钩子不用动）。会话键 `codex:<线程 id>`，Codex 的 rollout 不交给 Claude 的日志监视。
- 交互式 TUI 没有逐键实测，钩子在 Codex 核心里跑，app-server 和 TUI 是同一条路径。

**Antigravity 实测**（agy 1.5.18）：**不装**，面板写"暂时不支持"。

- 程序里自带的文档（`strings` 出来的 `hooks.md`）说全局钩子在 `~/.gemini/config/hooks.json`（工作区的在 `<workspace>/.agents/hooks.json`），格式是按名字分组：`{"<名字>":{"PreToolUse":[{"matcher":"*","hooks":[{"type":"command","command":"…","timeout":30}]}]}}`，输入是 camelCase（`conversationId`、`toolCall: {id, name, args}`、`hookEventName` …），`PreToolUse` 回 `{"decision":"allow|deny|ask|force_ask","reason":"…"}`。
- 事件只有 `SessionStart`、`PreToolUse`、`PostToolUse`、`PreInvocation`、`PostInvocation`、`Stop`。**没有"要问人了"这类事件**（程序里的 `PermissionRequest` 字样都是内部的 `file_permission_request`、浏览器的 `toolPermissionRequester`）。`PreToolUse` 每个工具运行前都触发，读文件也触发，看不出 agy 自己这一步会不会问人；拿它转手机，要么每一步都发到手机，要么替它的权限规则做主，都不对。
- 临时 HOME 起不来：agy 要 Google 登录，复制 `~/.gemini/oauth_creds.json` 过去也照样要求重新登录（凭据不在那里），所以没能实测钩子的真实输入输出；结合上一条，这家先不装。手机发起的 Antigravity 对话不受影响（走 ACP 的 `session/request_permission`）。

**装卸规矩**：

- 一个开关管三家。打开：装了的每一家装上（Claude 没装 claude、也没有配置目录就当没有这家；Codex 要找得到 `codex`），某一家失败只记原因、不影响别的；一家都没装上才报错、开关不打开。关掉：三家都卸，Codex 先撤信任再删 `hooks.json` 里我们那条（撤信任失败只记日志：钩子已经没了，Codex 不会跑任何东西）。
- 读不懂就一个字节都不动：`settings.json` / `hooks.json` 不是合法 JSON、`hooks.PermissionRequest` 不是数组、只读文件，照 Claude 的老规矩报错不改；`config.toml` 解析不了时 Codex 自己拒绝写。写之前备份到 `~/.tokenpet/backup/`（`claude-settings-*.json`、`codex-hooks-*.json`、`codex-config-*.toml`），我们新建的文件卸载后删掉，写过的信任 key 记在 `codex-trusted.json`，卸载时一并删。
- 补装：小助手启动时开关开着就 `ensure()`（新装的工具补上、路径过时的重装、Codex 那条再确认一次信任，会起一次 `codex app-server`）；每次刷新额度时做一次只看文件的检查，文件里已有就不起 codex，上次装失败的那家也不反复试。`tokenpet uninstall-hook` 卸两家并把开关记成关，免得下次启动又补回来。
- 面板：开关下面一行写"已加到 Claude Code、Codex 的设置里"，没装上的每家一行原因（"电脑上没装"、"暂时不支持，…"、信任失败的原因），「看看加了什么」每家列文件路径和命令。主屏指路改成"在手机首页底栏点「对话」"。
- 安全约定不变：任何异常、超时、手机没回、小助手没开 → 钩子子命令输出空串，两家都照常在电脑上问，绝不变成同意。
