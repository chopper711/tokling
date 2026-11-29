# 遥控 第二份计划：小助手的对话（Claude Code + Codex）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一台获准的手机可以在电脑的某个项目里发起 Claude Code 或 Codex 会话、持续发消息、看回复、批准操作、叫停；用模拟手机脚本端到端走通。

**Architecture:** 两家各写一个驱动，实现同一个 `AgentDriver` 接口，把各自的输出翻译成统一的 `AgentEvent`。`Chats` 管会话表、聊天记录、并发上限、空闲关闭和恢复，把驱动要的批准接到已有的 `Approvals`，把聊天内容经已有的 `EventHub` 推给手机。接口挂在已有的 `Control` 下面，沿用信封和授权。

**Tech Stack:** Bun 1.3 + TypeScript，`bun:test`。新增一个依赖 `@anthropic-ai/claude-agent-sdk`（只在 Claude 驱动里用）。Codex 不加依赖，直接起 `codex app-server` 子进程说 JSON-RPC。

**Spec:** `docs/superpowers/specs/2026-11-26-remote-control-design.md` 第 16 节（接口、类型、权限模式对应、已实测的事实都在那里，本计划不重复）；第 3 节的"绝不能出现的"、第 8 节、第 15 节仍然有效。第一份计划做完的东西在 `helper/src/control/`，先读 `index.ts`、`events.ts`、`approvals.ts`、`secure.ts`。

## Global Constraints

- 所有注释、日志、报错文案用简体中文，不要翻译腔。
- **不提交 git**：不 `git add` / `commit` / `stash` / `checkout`，不切分支。工作区里有大量没提交的改动，改完留在工作区。
- 只加 `@anthropic-ai/claude-agent-sdk` 这一个依赖。它自带一份几百 MB 的 Claude Code（平台包），**安装包里不能带**；我们指向用户本机的 `claude`。
- 任何异常都只能得到"不表态 / 拒绝"，绝不能变成同意。驱动崩了、进程没了、解析失败，等待中的批准都按拒绝收尾。
- 手机不能选"全部跳过"：Claude 只用 `default` / `acceptEdits`；Codex 只用 `untrusted` / `on-request` 配 `workspace-write`。其他值在驱动里直接拒绝。
- 手机不能传路径，只能传项目 id；小助手自己把 id 换成路径，换不出来就 404。
- 没获准、或授权范围只有 `approve` 的手机，拿不到任何聊天内容，也发起不了会话。
- 聊天记录和会话表写在 `DATA_DIR` 下，文件权限 0600。
- 常量：同时在跑的托管会话最多 3 个；空闲 15 分钟关进程（`IDLE_CLOSE_MS = 900_000`）；每台设备每分钟发起会话 ≤ 5 次、发消息 ≤ 30 次；单个会话聊天记录最多 2000 条；标题取第一句话前 40 字；一次最多回 200 条消息。
- 测试：驱动里的 SDK 和子进程都要可注入，**自动测试不起真的 `claude` / `codex`**，不花用户的额度。临时目录（`TOKENPET_HOME`、`CLAUDE_CONFIG_DIR`、`CODEX_HOME`、随机 `TOKENPET_PORT`），不碰真实的 `~/.tokenpet`、`~/.claude`、`~/.codex`，不占 47615，不弹框。这台电脑设了 `HTTP_PROXY`，连本机服务的测试要像现有 `control-*.test.ts` 那样绕开代理。
- 现有测试必须全绿、输出干净：`cd helper && bun test`（开工前 259 pass / 0 fail）。

## Review Focus

1. 驱动的子进程中途死了（被杀、崩溃、`codex` 没登录）→ 手机收到一条 `system` 消息说明原因，`chatState.running` 变假，等待中的批准按拒绝收尾，会话还在列表里，下次发消息会重新起进程接上。
2. AI 正在干活时手机又发来消息 → 不丢、不乱序：排队到这一轮结束后发出；`clientMsgId` 重复的只算一次。
3. 小助手重启 → 会话列表和聊天记录都还在；重启时正在跑的那一轮在聊天记录里留一条"小助手重启了，这一轮没跑完"；下次发消息用 `resumeId` 接上。
4. 一台手机的授权从 `full` 被收回 → 它开着的事件流立刻收不到 `chat`；它发起的会话不被杀（别的 `full` 手机还能接着用）。
5. Codex 发来驱动不认识的请求（`item/tool/requestUserInput` 等）→ 回 JSON-RPC 错误，这一轮不会挂住。

## File Structure

| 文件 | 责任 |
|---|---|
| `helper/src/types.ts`（改） | `ChatMode`、`ChatItem`、`ManagedSession`、`ControlEvent` 加 `chat` / `chatState`、`ControlErrorCode` 加两个 |
| `helper/src/config.ts`（改） | `DeviceControl.scope` |
| `helper/src/confirm.ts`（改） | `askToControl` 支持 `full` 的文案 |
| `helper/src/control/agent.ts`（新） | `AgentDriver` / `AgentEvent` / `AgentHandle` |
| `helper/src/control/bins.ts`（新） | 找 `claude` / `codex`，查版本 |
| `helper/src/control/projects.ts`（新） | 项目清单和 id ↔ 路径 |
| `helper/src/control/claude-driver.ts`（新） | Claude 驱动 |
| `helper/src/control/codex-driver.ts`（新） | Codex 驱动 |
| `helper/src/control/chats.ts`（新） | 会话表、聊天记录、排队、上限、空闲关闭、恢复 |
| `helper/src/control/chat-routes.ts`（新） | `/v1/control/projects`、`/v1/control/sessions*` 的处理 |
| `helper/src/control/index.ts`、`events.ts`（改） | 授权范围、把 `chat` 事件只发给 `full` 的设备、挂上新路由、托管会话的钩子直接不表态 |
| `helper/src/server.ts`、`panel.ts`（改） | 接线、项目清单管理 |
| `helper/scripts/fake-phone.ts`（改） | 加对话模式 |
| `desktop/build.sh`（改） | 安装包体积上限检查 |

---

### Task 1: 类型、授权范围、事件分发

**Files:**
- Modify: `helper/src/types.ts`、`helper/src/config.ts`、`helper/src/confirm.ts`、`helper/src/control/index.ts`、`helper/src/control/events.ts`
- Create: `helper/src/control/agent.ts`
- Test: `helper/test/control-scope.test.ts`，并更新 `control-core.test.ts` 里受影响的用例

**Interfaces:**
- Produces（`types.ts`）：设计 16.2、16.3 里的 `ChatMode`、`ChatItem` 原样照抄；另加

```ts
export interface ManagedSession { key: string; tool: Tool; project: string; title: string; mode: ChatMode; running: boolean; updatedAt: string }
// ControlEvent 追加：
//   | { seq: number; type: "chat"; key: string; item: ChatItem }
//   | { seq: number; type: "chatState"; key: string; running: boolean; title?: string }
// ControlErrorCode 追加： "scopeTooLow"（403） | "rateLimited"（429）
export type ControlScope = "approve" | "full";
```

- Produces（`agent.ts`）：设计 16.2 里的 `AgentEvent`、`AgentHandle`、`AgentDriver` 原样照抄。
- Produces（`config.ts`）：`DeviceControl` 加 `scope: ControlScope`；读配置时老记录补 `"approve"`。
- Produces（`confirm.ts`）：`askToControl(deviceName, hostName, code, scope?: ControlScope, timeoutSec?)`。`full` 时在"允许之后，这台手机可以："下面多两行：`· 在你电脑上的项目里发起 AI 对话，让 AI 读写文件、运行命令` 和 `· 看到 AI 的全部回复`。
- Produces（`index.ts`）：`ControlDeps.confirm` 的签名加第四个参数 `scope`；`POST /v1/control/enroll` 的请求体接受 `scope`（缺省 `"approve"`，其他值 400）；授权成功写入 `scope`；`GET /v1/control` 的回复加 `scope`（没获准时是 `null`）。
- Produces（`events.ts`）：`EventHubDeps` 加 `scopeOf: (deviceId: string) => ControlScope | undefined`；`type` 是 `chat` / `chatState` 的事件，实时推送和补发都只给 `scope === "full"` 的设备。

- [ ] **Step 1: 写失败的测试**
  - `老配置里的 control 没有 scope → 读出来是 approve`。
  - `enroll 不带 scope → 授权后是 approve；带 full → confirm 收到的第四个参数是 full，授权后是 full；带别的值 → 400`。
  - `已经是 approve 的设备再申请 full → 换成新密钥，scope 变 full，旧密钥失效`。
  - `推一条 chat 事件：full 的设备收到，approve 的设备收不到；approval 事件两台都收到`。
  - `approve 的设备用 since 续传，补发里没有 chat`。
  - `设备从 full 重新申请成 approve 后，新来的 chat 收不到`（Review Focus 4 的一半）。
- [ ] **Step 2～4: 确认失败 → 实现 → `bun test` 全绿**

---

### Task 2: 找可执行文件（`bins.ts`）和项目清单（`projects.ts`）

**Files:**
- Create: `helper/src/control/bins.ts`、`helper/src/control/projects.ts`、`helper/test/control-projects.test.ts`

**Interfaces:**
- Consumes: `which`（`config.ts`）、`Config.control.extraProjects / hiddenProjects`、`Tool`。
- Produces:

```ts
// bins.ts
export interface BinInfo { installed: boolean; path?: string; version?: string }
/** 找本机的 claude / codex 并查版本（跑一次 `<bin> --version`，结果缓存 10 分钟）。find 和 run 可注入 */
export function binInfo(tool: Tool, deps?: { find?: (cmd: string) => string | null; run?: (bin: string) => string; now?: () => number }): BinInfo;
export function parseVersion(out: string): string | undefined; // "2.1.332 (Claude Code)" → "2.1.332"；"codex-cli 0.169.0" → "0.169.0"

// projects.ts
export interface Project { id: string; name: string; path: string; lastUsedAt?: string }
/** id 是路径 SHA-256 的前 16 位十六进制 */
export function projectId(path: string): string;
/** recent 是会话追踪给的最近用过的目录。合并 extra、去掉 hidden、去掉不存在的目录、按最近使用排序、同一路径只留一条 */
export function listProjects(opts: { recent: { cwd: string; at: string }[]; extra: string[]; hidden: string[]; exists?: (p: string) => boolean }): Project[];
export function resolveProject(id: string, projects: Project[]): Project | null;
```

`name` 是路径最后一段；两个不同路径最后一段相同时，各自带上上一级目录名（`a/app` 和 `b/app`）。

- [ ] **Step 1: 写失败的测试**
  - `parseVersion` 两个例子，认不出返回 `undefined`。
  - `binInfo`：找不到 → `{installed:false}`；找到 → 带路径和版本；10 分钟内第二次不再调 `run`；`run` 抛错 → `installed:true` 没有版本。
  - `listProjects`：合并去重；隐藏的不出现；不存在的目录不出现；按 `at` 新的在前，`extra` 里没用过的排最后；同名目录带上一级。
  - `projectId` 稳定且不含路径原文；`resolveProject` 找不到返回 `null`。
- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 3: Claude 驱动（`claude-driver.ts`）

**Files:**
- Modify: `helper/package.json`（加依赖并 `bun install`）
- Create: `helper/src/control/claude-driver.ts`、`helper/test/control-claude-driver.test.ts`

**Interfaces:**
- Consumes: `agent.ts`（Task 1）、`kindOf` / `CHOICE_TOOLS`（`sessions/events.ts`）、`redact`（`sessions/privacy.ts`，用 `{ keepNewlines: true, keepUuid: true }` 和上限 2000，和 `hook.ts` 的 `approvalFromHook` 同一套；标题和内容的取法也照它，把那段逻辑抽成两边共用的函数，不要抄一份）。
- Produces:

```ts
export function makeClaudeDriver(deps: {
  bin: () => string | null;                       // 本机 claude 的路径
  query?: typeof import("@anthropic-ai/claude-agent-sdk").query;   // 测试注入
  env?: Record<string, string | undefined>;
}): AgentDriver;
```

行为（已实测的事实见设计 16.1）：

- `open` 时 `bin()` 是 `null` → 发 `fatal`（"电脑上没找到 Claude Code"），不调 `query`。
- `query({ prompt: <异步迭代器>, options })`，`options`：`cwd`、`pathToClaudeCodeExecutable`、`settingSources: ["user","project","local"]`、`permissionMode`（`ask`→`"default"`，`edits`→`"acceptEdits"`）、`resume`（有 `resumeId` 时）、`env`（在传入的 env 基础上加 `TOKENPET_MANAGED=1`，删掉 `CLAUDE_CODE_CHILD_SESSION`）、`canUseTool`。
- 输入：`send(text)` 往迭代器里放一条 `{ type:"user", message:{ role:"user", content:text }, parent_tool_use_id:null, session_id:"" }`。一轮没结束时再 `send`，照样放进去（SDK 自己排队）。
- 输出翻译：`system/init` → `session`；`assistant` 消息里的 `text` 块 → `text`；`tool_use` 块 → `activity`（`status:"running"`，`summary` 用上面共用函数的内容那一行、截到 200 字，`id` 是 tool_use 的 id）；`user` 消息里的 `tool_result` 块 → 同一个 `id` 的 `activity`（`is_error` 为真是 `"error"`，否则 `"ok"`）；`result` → `turnEnd`（`subtype === "success"` 是 `done`，被 `interrupt` 打断的是 `aborted`，其余 `failed` 并带 `reason`）。
- `canUseTool(tool, input, { suggestions })`：
  - `CHOICE_TOOLS` 里的 → 直接 `{ behavior:"deny", message:"用户在手机上，看不到选项。请直接用文字把问题和选项写出来，等用户回复。" }`，不调 `ask`。
  - 其他 → `ask({ tool, kind, title, detail, canAllowForSession: true, project })`；结局 `allow` → `{ behavior:"allow", updatedInput: input }`；`allowSession` → 同上再加 `updatedPermissions: suggestions`（没有 `suggestions` 就不加）；`deny` → `{ behavior:"deny", message:"用户在手机上拒绝了" }`；`none` → `{ behavior:"deny", message:"没有人处理这次请求" }`；`ask` 抛错 → 按 `none`。
  - 被拒绝后发一条同 `id` 的 `activity`，`status:"denied"`（`id` 用回调参数里的 `toolUseID`）。
- `interrupt()` 调 `q.interrupt()`；`close()` 结束输入迭代器并调 `q.close()`。
- 迭代 `query` 的过程中抛错 → `fatal`，`reason` 里把常见情况翻成人话：消息里含 `login` / `auth` / `401` → "Claude Code 没登录，在电脑的终端里运行 claude 登录"；其他 → "Claude Code 出错了：<原文前 200 字>"。

- [ ] **Step 1: 写失败的测试**（假的 `query`：一个你能往里推消息、能读到它收到的输入和 `options` 的对象）
  - `open 传给 query 的 options`：两种模式的 `permissionMode`；有 `resumeId` 时带 `resume`；`env.TOKENPET_MANAGED === "1"`；`env` 里没有 `CLAUDE_CODE_CHILD_SESSION`；`settingSources` 三项。
  - `bin 返回 null → fatal，query 没被调`。
  - `init → session 事件带 id`。
  - `assistant 文本 → text；tool_use → activity running；tool_result → 同 id 的 ok / error`。
  - `result success → turnEnd done；interrupt 之后的 result → aborted；error 子类型 → failed 带 reason`。
  - `send 两次 → 假 query 的输入里按顺序有两条`。
  - `canUseTool`：五种结局各一条（allow / allowSession 带 suggestions / deny / none / ask 抛错），断言返回值；`AskUserQuestion` 和 `ExitPlanMode` 直接 deny 且 `ask` 没被调。
  - `canUseTool 给 ask 的 detail`：5 万字的命令截到 2000；`API_KEY=sk-abcdefgh12345678` 被遮；多行命令保留换行。
  - `query 迭代抛 "401 Unauthorized" → fatal 且文案是没登录那句`。
  - `close 之后再 send 不抛`。
- [ ] **Step 2: 确认失败**
- [ ] **Step 3: 加依赖并实现**　`cd helper && bun add @anthropic-ai/claude-agent-sdk`
- [ ] **Step 4: 确认编译产物不带平台包**　`cd helper && bun build src/cli.ts --compile --outfile "$TMPDIR/tp-size-check" && ls -l "$TMPDIR/tp-size-check"`，预期比加依赖之前大不超过 15MB（加之前先量一次记下来），量完删掉。超了就停下来报告，不要想办法绕。
- [ ] **Step 5: `bun test` 全绿**

---

### Task 4: Codex 驱动（`codex-driver.ts`）

**Files:**
- Create: `helper/src/control/codex-driver.ts`、`helper/test/control-codex-driver.test.ts`

**Interfaces:**
- Consumes: `agent.ts`（Task 1）、`redact`、和 Task 3 共用的"标题和内容"函数（如果 Task 3 还没抽出来，在这里只用 `redact`，由 Task 5 统一）。
- Produces:

```ts
/** 一条能收发 JSON-RPC 行的通道；真实实现是 `codex app-server` 子进程的标准输入输出 */
export interface RpcPipe { write(line: string): void; onLine(fn: (line: string) => void): void; onExit(fn: (reason: string) => void): void; kill(): void }
export function makeCodexDriver(deps: {
  bin: () => string | null;
  spawn?: (bin: string, env: Record<string, string | undefined>) => RpcPipe;   // 测试注入；默认 Bun.spawn([bin, "app-server"])
  env?: Record<string, string | undefined>;
}): AgentDriver;
```

协议以 `codex app-server generate-ts --out <临时目录>` 生成的类型为准（本机 0.169.0）。动手前先生成一份看 `v2/ThreadStartParams.ts`、`v2/TurnStartParams.ts`、`v2/ThreadItem.ts`、`ServerRequest.ts`、`ServerNotification.ts`、`v2/CommandExecutionRequestApprovalParams.ts`、`v2/FileChangeRequestApprovalParams.ts`。已实测可用的流程见设计 16.1。

- 一个会话一个子进程。`open` 后依次：`initialize`（`clientInfo: { name:"tokenpet", title:"TokenPet", version:<VERSION> }`，`capabilities: null`）→ 发 `initialized` 通知 → `thread/start { cwd, approvalPolicy, sandbox }` 或 `thread/resume { threadId, cwd, approvalPolicy, sandbox }` → 拿到 `thread.id` 发 `session`。
- 模式：`ask` → `approvalPolicy:"untrusted"`；`edits` → `"on-request"`；`sandbox` 一律 `"workspace-write"`。
- `send(text)`：线程还没建好、或上一轮没结束时先排队；轮到时 `turn/start { threadId, input:[{ type:"text", text, text_elements:[] }] }`，记下回复里的 `turn.id`。
- 通知翻译：`item/completed` 的 `agentMessage` → `text`；`item/started` 的 `commandExecution` / `fileChange` / `webSearch` / `mcpToolCall` → `activity running`；对应的 `item/completed` → 同 `id` 的 `ok` / `error` / `denied`（`status === "declined"` 是 denied；`commandExecution` 退出码非 0 是 error）；`turn/completed` → `turnEnd`（`completed`→`done`，`interrupted`→`aborted`，`failed`→`failed` 带 `turn.error` 里的说明）；`error` 通知 → 记下来作为这一轮失败的 `reason`。其他通知忽略。
- 服务端请求：
  - `item/commandExecution/requestApproval` → `ask({ tool:"exec_command", kind:"shell", title:"要运行命令", detail:<command，没有就用 reason>, canAllowForSession:true })`。
  - `item/fileChange/requestApproval` → `ask({ tool:"apply_patch", kind:"edit", title:"要改文件", detail:<reason 和 grantRoot，都没有就写"修改项目里的文件">, canAllowForSession:true })`。
  - 结局对应：`allow`→`"accept"`，`allowSession`→`"acceptForSession"`，`deny` / `none` / `ask` 抛错 →`"decline"`。回 `{ jsonrpc:"2.0", id, result:{ decision } }`。
  - 其他任何带 `id` 的请求 → `{ jsonrpc:"2.0", id, error:{ code:-32601, message:"TokenPet 不支持这个请求" } }`。
- `interrupt()`：有正在跑的一轮就 `turn/interrupt { threadId, turnId }`。
- `close()`：杀子进程。
- 子进程退出（不是我们 `close` 的）→ 等待中的 `ask` 不用管（上层会收尾），发 `fatal`：退出前见过含 `login` / `auth` / `401` 的错误 → "Codex 没登录，在电脑的终端里运行 codex login"；否则 "Codex 退出了：<原因>"。
- 一行不是合法 JSON → 忽略，不抛。调用的回复带 `error` → 这次 `turn/start` 失败的话发 `turnEnd failed`。

- [ ] **Step 1: 写失败的测试**（假的 `RpcPipe`：记录写出去的行，能往里塞行、触发退出）
  - `握手顺序`：依次写出 `initialize`、`initialized`（没有 id）、`thread/start`，参数里的 `approvalPolicy` / `sandbox` 对；`edits` 模式是 `on-request`。
  - `有 resumeId → thread/resume 带 threadId`。
  - `thread/start 的回复 → session 事件`。
  - `线程建好前 send → 建好后才写出 turn/start；一轮没结束再 send → turn/completed 之后才写出第二个`（Review Focus 2 的一半）。
  - 通知翻译各一条，包括 `declined` → denied、退出码非 0 → error、`interrupted` → aborted。
  - `两种批准请求 × 四种结局` 的回复；`ask` 抛错 → decline。
  - `不认识的请求（item/tool/requestUserInput）→ 回了带同一个 id 的 error`（Review Focus 5）。
  - `interrupt → 写出 turn/interrupt 带对的 turnId；没有正在跑的一轮时不写`。
  - `子进程意外退出 → fatal`；`close 之后的退出不发 fatal`（Review Focus 1 的一半）。
  - `塞一行乱码 → 不抛，后面的正常行照常处理`。
  - `bin 返回 null → fatal，没有 spawn`。
- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 5: 会话管理（`chats.ts`）

**Files:**
- Create: `helper/src/control/chats.ts`、`helper/test/control-chats.test.ts`

**Interfaces:**
- Consumes: `AgentDriver`（Task 1）、`Approvals`、`Project`（Task 2）、`ChatItem` / `ManagedSession` / `ChatMode`。
- Produces:

```ts
export const MAX_RUNNING = 3;
export const IDLE_CLOSE_MS = 900_000;
export class ChatError extends Error { constructor(public code: "notFound" | "busy" | "badRequest", message: string) }
export class Chats {
  constructor(deps: {
    drivers: Partial<Record<Tool, AgentDriver>>;
    approvals: Approvals;
    dir: string;                                  // 会话表和聊天记录放哪（DATA_DIR）
    now?: () => number;
    emit: (e: { type: "chat"; key: string; item: ChatItem } | { type: "chatState"; key: string; running: boolean; title?: string }) => void;
    setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout;
  });
  /** 发起会话并发出第一句话。会话 id 要等驱动给，所以是异步的；30 秒拿不到就报错并收尾 */
  start(opts: { tool: Tool; project: Project; mode: ChatMode; text: string; clientMsgId: string; deviceId: string }): Promise<ManagedSession>;
  send(key: string, text: string, clientMsgId: string): void;      // 进程不在就用 resumeId 重新起
  interrupt(key: string): Promise<void>;
  remove(key: string): void;
  list(): ManagedSession[];
  items(key: string, after?: number, limit?: number): { items: ChatItem[]; last: number };
  /** 这个会话 key 是不是托管的（给钩子去重用） */
  has(key: string): boolean;
  stop(): void;                                                    // 小助手退出：关掉所有进程
}
```

- `key` 是 `` `${tool}:${驱动给的 id}` ``。会话表 `control-sessions.json`、聊天记录 `control-chats/<安全文件名>.jsonl`（key 里的冒号换成下划线），权限 0600；写会话表用"先写临时文件再改名"。
- 驱动的 `ask` → `approvals.add({ ...a, sessionKey: key, source: "managed" })`（不传超时），把 `done` 还给驱动。
- 聊天记录：`user` 消息在 `send` / `start` 时立刻记一条并 `emit`；`text` → `assistant`；`activity` → 第一次见到这个 `id` 时新增一条，之后状态变化时用**同一个 `n`** 重新 `emit` 并改写记录里那一条；`turnEnd` 是 `aborted` 记 `system` "已停止"，`failed` 记 `system` "出错了：<reason>"；`fatal` 记 `system` 那句人话。`activity` 的 `text`：`read` "读了 X"、`edit` "改了 X"、`shell` "跑了 X"、`search` "搜了 X"、`web` "查了 X"、其他 "用了 <工具名>"；`running` 时把"了"换成"正在"（"正在读 X"）。
- `running`：发出消息到 `turnEnd` / `fatal` 之间为真；变化时 `emit chatState`。
- 上限：`start` 和需要重新起进程的 `send`，如果已有 3 个会话的进程开着且都在跑 → `ChatError("busy", "电脑上已经有 3 个对话在跑")`；有空闲着的进程就先关掉最久没动的那个腾位置。
- 空闲：一轮结束后起 15 分钟定时器，到点关进程（会话留在表里）；期间来了新消息就取消。
- `clientMsgId` 去重：每个会话记最近 50 个，重复的 `send` 什么也不做。
- 驱动 `fatal` 或进程没了：把这个会话名下等待中的批准全部 `withdraw`（`"withdrawn"`），`running` 置假，句柄丢掉；下次 `send` 重新 `open`（带 `resumeId`）。
- 启动时读会话表：表里的会话都没有进程；如果某个会话的聊天记录最后一条是 `user` 或 `running` 的 `activity`（说明上次没跑完），补一条 `system` "小助手重启了，这一轮没跑完"，并把残留的 `running` 改成 `error`（Review Focus 3）。
- `remove`：关进程、撤掉它的待批准、删会话表里的条目和聊天记录文件。
- 聊天记录超过 2000 条时丢最早的，`n` 不重排。

- [ ] **Step 1: 写失败的测试**（假驱动：`open` 返回可检查的句柄，测试能往 `onEvent` 里推事件、能看到 `ask` 的结局；假定时器；临时目录）
  - `start`：驱动收到第一句话；拿到 `session` 后返回的 key 是 `claude:<id>`；聊天记录第 1 条是 user；会话表落盘且权限 0600；标题是前 40 字。
  - `start 时驱动 30 秒没给 session → 报错，句柄被关，表里没有残留`。
  - `驱动事件 → 聊天记录和 emit`：text、activity running→ok 用同一个 n、turnEnd aborted / failed、fatal。
  - `running 的变化发了 chatState`。
  - `一轮没结束时 send → 交给了驱动（由驱动排队），记录里顺序对`；`同一个 clientMsgId 发两次只有一条`（Review Focus 2）。
  - `ask → approvals 里多一条 source=managed、sessionKey 对、没有 expiresAt；手机 decide 后驱动的 ask 得到结局`。
  - `fatal → 等待中的批准被撤掉，驱动的 ask 得到 none；running 为假；再 send → 重新 open 且带 resumeId`（Review Focus 1）。
  - `空闲 15 分钟 → 句柄被关，会话还在 list 里；再 send → 重新 open 带 resumeId`。
  - `第 4 个会话在前 3 个都在跑时 → ChatError busy；前 3 个里有一个空闲 → 关掉最久没动的，新的能起`。
  - `重启`：用同一个目录新建 `Chats` → `list` 还在、`items` 还在；上次没跑完的会话多了一条"小助手重启了"，残留的 running 变成 error（Review Focus 3）。
  - `remove`：进程关了、待批准撤了、表里没了、聊天记录文件没了。
  - `items(after, limit)` 的分页；`limit` 上限 200；超过 2000 条丢最早的。
  - `不存在的 key 的 send / interrupt / items → ChatError notFound`。
  - `驱动没有（比如没装 codex）→ start 报 ChatError badRequest，文案说明没装`。
- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 6: 接口和接线

**Files:**
- Create: `helper/src/control/chat-routes.ts`、`helper/test/control-chat-routes.test.ts`
- Modify: `helper/src/control/index.ts`、`helper/src/server.ts`、`helper/src/panel.ts`、`helper/src/control/audit.ts`
- Test: 上面的新文件；`control-server.test.ts` 补端到端用例；`control-core.test.ts` 补钩子去重用例

**Interfaces:**
- Consumes: `Chats`（Task 5）、`listProjects` / `resolveProject`（Task 2）、`binInfo`（Task 2）、两个驱动（Task 3、4）。
- Produces: 设计 16.3 那张表里的全部接口；`ControlDeps` 加 `chats?: Chats`、`projects?: () => Project[]`、`bins?: (tool: Tool) => BinInfo`。

- 这些接口都走信封，并且设备 `scope` 必须是 `full`，否则 403 `code:"scopeTooLow"`。信封的拆封和回复沿用 `index.ts` 里现有的那套（需要的话把它们抽成 `chat-routes.ts` 也能用的函数，不要抄一份）。
- `ChatError` 的映射：`notFound`→404 `code:"notFound"`；`busy`→429 `code:"busy"`；`badRequest`→400 `code:"badRequest"`。成功和这些错误的回复体都是 `res` 信封。
- 限流：每台设备滑动 60 秒窗口，`POST /sessions` 5 次、`POST …/messages` 30 次，超了 429 `code:"rateLimited"`。
- `tool` 只接受 `"claude"` / `"codex"`；`mode` 只接受 `"ask"` / `"edits"`；`text` 去掉首尾空白后不能为空，上限 20000 字；`clientMsgId` 必须是 1～64 字的字符串。不合格 400。
- `projectId` 换不出路径 → 404。
- `GET /v1/control`（只要令牌）加 `tools: { claude: BinInfo 去掉 path, codex: BinInfo 去掉 path }`。原来的 `claude` 字段保留但去掉 `path`（路径里有用户名，不该给手机）。
- 遥控日志加三种动作：`start`、`message`、`interrupt`（照旧不记正文）。`AuditAction` 加这三个值。
- `/local/hook/permission`：`chats.has("claude:" + session_id)` 为真时直接不表态。
- 总开关关掉时：`chats.stop()`（关掉所有进程，会话留着）。收回某台设备或把它降成 `approve`：不动会话。
- `server.ts`：构造两个驱动（`bin` 用 `binInfo(tool).path`）、`Chats`（`dir` 是 `DATA_DIR`，`emit` 接到 `EventHub`）、`projects`（`recent` 取自 `this.sessions.rawSessions()` 里最近 30 天的 `cwd` 和更新时间；先读 `tracker.ts` 看它给什么，字段不够就加一个只读的取数方法，不要改追踪器的逻辑）；退出时 `chats.stop()`。会话接口的长请求不需要关空闲超时（它们都立刻返回）。
- 面板「遥控」分区加"可以发起对话的项目"：列出 `listProjects` 的结果，每条一个「隐藏」；下面一个输入框加「添加文件夹」（`POST /local/control/projects { add?: string, hide?: string, unhide?: string }`，`add` 必须是存在的目录，否则 400 带中文原因）；已隐藏的列在下面可以「恢复」。设备列表里显示授权范围（"只能批准" / "可以对话"）。

- [ ] **Step 1: 写失败的测试**
  `control-chat-routes.test.ts`（真实的 `Control` + 假驱动的 `Chats` + 假 `projects`，用现有测试里的手机辅助函数）：
  - `approve 的设备调每一个会话接口都是 403 scopeTooLow`。
  - `没获准的设备是 403 notGranted；不带信封是 401`。
  - `projects 的回复里没有 path 字段`。
  - `发起会话 → 回 key；手机事件流收到 chat（user 那条）和 chatState running`。
  - `发消息、停止、删会话、翻聊天记录` 各一条。
  - `projectId 不存在 → 404；tool / mode / text / clientMsgId 不合格 → 400`。
  - `第 6 次发起 → 429 rateLimited`；`第 31 条消息 → 429`。
  - `ChatError busy → 429 busy`。
  - `托管会话要批准 → 手机收到 approval add（source managed）→ 同意 → 假驱动的 ask 得到 allow`。
  - `GET /v1/control 有 tools 字段，且任何地方都没有 path`。
  - `遥控日志里有 start / message / interrupt，且没有正文`。
  `control-core.test.ts`：
  - `托管会话的 session_id 打到 /local/hook/permission → none，没有登记待批准`。
  `control-server.test.ts`（真实服务端子进程；给测试夹具加一个环境变量，让它用假驱动而不是真的 `claude` / `codex`）：
  - `完整一圈`：打开总开关 → 手机申请 `full` → 列项目 → 发起会话 → 收到 AI 的回复 → 发第二条 → 翻聊天记录有四条 → 删掉。
  - `关总开关 → 假驱动的句柄被关`。
  - `面板加一个临时目录为项目 → 手机的项目列表里出现；隐藏后消失；加一个不存在的路径 → 400`。
- [ ] **Step 2～4: 确认失败 → 实现 → `bun test` 全绿**

---

### Task 7: 模拟手机的对话模式、体积检查、文档

**Files:**
- Modify: `helper/scripts/fake-phone.ts`、`desktop/build.sh`、`CLAUDE.md`

**Interfaces:**
- Consumes: Task 6 的接口。
- Produces: `bun run scripts/fake-phone.ts chat [--tool claude|codex] [--project <名字的一部分>] [--mode ask|edits] [--auto allow|deny] [其余选项同前]`

- `chat` 子命令：授权范围不是 `full` 就重新申请（带 `scope:"full"`）→ 列项目，按 `--project` 匹配名字，没给就列出来让人选序号 → 读一行作为第一句话，发起会话 → 之后每读一行就发一条消息；输入 `/stop` 停当前这一轮，`/quit` 退出（不删会话）→ 事件流里的 `chat` 打印出来：`user` 不重复打印自己发的；`assistant` 前面加 `AI：`；`activity` 缩进显示，状态变化时只在变成 `ok` / `error` / `denied` 时再打印一行；`system` 用方括号。待批准照原来的方式问 y/n（`--auto` 时自动答）。
- 不带子命令时行为和现在一样。
- `desktop/build.sh`：打完包后检查每个产物的大小，超过 150MB 就报错退出，并提示"是不是把 claude-agent-sdk 的平台包带进去了"。先看脚本现在怎么写的，把检查加在产物生成之后。
- `CLAUDE.md`：常用命令里模拟手机那一行后面加一行 `chat` 的用法。

- [ ] **Step 1: 改脚本**
- [ ] **Step 2: 用测试夹具（假驱动）冒烟**：起夹具服务端 → `fake-phone.ts chat --auto allow --project <临时项目> --code …`，标准输入喂两句话和 `/quit` → 输出里有两条 `AI：`。命令和输出写进报告。
- [ ] **Step 3: 停下来报告。** 接真实的 `claude` 和 `codex` 的端到端由控制者来做（要花用户的额度，还要弹确认框）。
