# 遥控对接 Antigravity（通用 ACP 驱动）实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 手机能遥控电脑上的 Antigravity：发起对话、批准、看回复和工具、换模型、停止、接着聊电脑上的会话。

**Architecture:** 小助手加一个通用 ACP 驱动（`acp.ts` 协议层 + `acp-driver.ts` 驱动），用 `@agentclientprotocol/sdk` 和 `agy acp` 子进程通信，**每条消息起一个进程、`session/resume` 接上、这一轮跑完就结束进程**。工具类型从两家放开成三家，iOS 去掉写死的两家判断。

**Tech Stack:** Bun + TypeScript（小助手），`@agentclientprotocol/sdk` 2.12.0 + `zod`，SwiftUI（iOS）。

**Spec:** `docs/superpowers/specs/2026-11-27-antigravity-acp-design.md`

## Global Constraints

- 所有注释、文案、提交信息用简体中文。
- 只用用户自己的 `~/.gemini`：不设 `GEMINI_HOME`，不加 `--gemini-dir`。
- 起 `agy acp` 时的环境变量：`AGY_ACP_FORCE_FILE_STORAGE=1`、`AGY_CLI_DISABLE_AUTO_UPDATE=1`，PATH 用 `augmentedPath()`。
- 手机的执行模式对应：`ask` → `default`，`edits` → `accept-edits`。不开放 `auto`、`plan`。
- 手机传来的模型、思考强度不在 Antigravity 列表里的一律不用（沿用 `models.ts` 的白名单）。
- Antigravity 不支持分叉：`fork: true` 一律拒绝。
- `Snapshot.minHelperVersion` 不改。
- 用 ACP 官方库的稳定入口 `@agentclientprotocol/sdk`（不用 `/unstable`、`/experimental/*`）。
- 不在测试里起真的 `agy`；真机验证只在最后一个任务里手动做。
- 开工前：当前分支 `feat/adopt-choice` 上没提交的对话第四版改动先提交，再从它切新分支 `feat/antigravity-acp`。

## Review Focus

1. **电脑上没登录 Antigravity**：手机上应看到“电脑上的 Antigravity 还没登录，先在电脑上打开一次 agy 登录”，对话不能卡在“启动中”。测试放在任务 3。
2. **一轮跑到一半 `agy` 进程自己退出了**：手机上这一轮应以“出错了”结束，正在跑的工具标成失败，下一条消息还能重新起进程接上。测试放在任务 3。
3. **停止时 Antigravity 正在等批准**：手机上的批准卡片应撤掉，这一轮以“已停止”结束，不会因为没人回权限请求而一直挂着。测试放在任务 3。
4. **手机连续发两条消息，第一轮还没跑完**：第二条要排队，等第一轮结束再起进程，不能同时起两个进程写同一个会话。测试放在任务 3。
5. **电脑上 `session/list` 很慢或 `agy` 没装**：会话列表、模型列表不能拖住手机的其他请求，没装时返回空，不报错。测试放在任务 4。

---

### Task 1: 工具类型放开成三家

**Files:**
- Modify: `helper/src/types.ts`（`Tool`、`UsageTool`，新增 `TOOLS`）
- Modify: `helper/src/control/bins.ts`（按工具找命令名）
- Modify: `helper/src/control/chat-routes.ts`（`TOOLS` 改用 types 里的；错误文案；`adopt` 拒绝 Antigravity 分叉）
- Modify: `helper/src/control/chats.ts`（`TOOL_NAME`、`normalizeRec`）
- Modify: `helper/src/control/history.ts`、`helper/src/control/projects.ts`、`helper/src/control/index.ts`（`toolsInfo`）、`helper/src/control/pc-log.ts`（`NAMES`）、`helper/src/control/models.ts`（`failText`）、`helper/src/panel.ts`（`TOOL_NAME`）
- Test: `helper/test/control-chat-routes.test.ts`、`helper/test/control-misc.test.ts`

**Interfaces:**
- Produces:
  - `export type Tool = "claude" | "codex" | "antigravity"`；`export type UsageTool = Tool`
  - `export const TOOLS: readonly Tool[] = ["claude", "codex", "antigravity"]`（`types.ts`）
  - `export const TOOL_NAME: Record<Tool, string>`（`types.ts`，`antigravity` 为 `"Antigravity"`），`chats.ts`、`panel.ts`、`models.ts` 都改用它
  - `bins.ts` 里 `const COMMAND: Record<Tool, string> = { claude: "claude", codex: "codex", antigravity: "agy" }`，`binInfo(tool)` 用 `find(COMMAND[tool])`

- [ ] **Step 1: 写失败的测试**

`control-chat-routes.test.ts` 加：
```ts
test("tool=antigravity 是合法的工具名", async () => {
  // 照文件里现有的“tool 只能是 claude 或 codex”用例的写法，换成 antigravity
  // 期望：不再回 400「tool 只能是 …」；没有驱动时回“电脑上没装 Antigravity，装好后再试”
});
test("接着聊 Antigravity 的会话不能分叉", async () => {
  // POST /v1/control/sessions/adopt { key: "antigravity:<合法 id>", fork: true, ... }
  // 期望：400，错误文案包含 "Antigravity 不支持另开一份"
});
```
`control-misc.test.ts` 加：
```ts
test("找 Antigravity 用的是 agy 命令", () => {
  const seen: string[] = [];
  binInfo("antigravity", { find: (c) => (seen.push(c), null) });
  expect(seen).toEqual(["agy"]);
});
test("工具状态里有 antigravity", () => {
  // 照现有 toolsInfo 用例：注入 bins，返回的对象 keys 为 ["claude","codex","antigravity"]
});
```
测试里调用 `binInfo` 前先调 `_resetBinCache()`。

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd helper && bun test test/control-chat-routes.test.ts test/control-misc.test.ts`
Expected: 新加的 4 个用例 FAIL。

- [ ] **Step 3: 实现**

按 Interfaces 改类型和常量，所有写死 `["claude", "codex"]`、`tool === "claude" || tool === "codex"` 的地方改用 `TOOLS.includes(...)`。路由的错误文案改成“tool 只能是 claude、codex 或 antigravity”。`adopt` 里 `tool === "antigravity" && fork` 时回 400：“Antigravity 不支持另开一份，可以直接接着聊”。`pc-log.ts` 的 `NAMES` 补 `antigravity`（四种都写“电脑上的 Antigravity”）；`makePcLog` 对 `antigravity` 一律当作 `enabled` 为假（不读任何文件，`client()` 回 `"unknown"`，`since()` 回空）。`failText` 里登录提示：Antigravity 写“Antigravity 没登录，在电脑的终端里运行 agy 登录”。

- [ ] **Step 4: 跑全部小助手测试**

Run: `cd helper && bun test`
Expected: 全部 PASS（`tsc` 层面的类型错误会在 `Record<Tool, …>` 缺键处暴露，逐个补上）。
再跑：`cd helper && bunx tsc --noEmit -p .`（如果项目没有 tsconfig，就跳过这一句，以 `bun test` 为准）

- [ ] **Step 5: 提交**

```bash
git add helper/src helper/test
git commit -m "小助手：工具类型加上 Antigravity"
```

---

### Task 2: ACP 协议层（连接、事件翻译）

**Files:**
- Modify: `helper/package.json`（加依赖 `"@agentclientprotocol/sdk": "2.12.0"`、`"zod": "^4"`）
- Create: `helper/src/control/acp.ts`
- Test: `helper/test/control-acp.test.ts`

**Interfaces:**
- Consumes: `Tool`、`ChatMode`、`ActionKind`（types.ts）；`AgentEvent`、`ToolDetail`（agent.ts）；`unifiedDiff`（detail.ts）；`HistItem`（history.ts）
- Produces（全部从 `acp.ts` 导出）：
  ```ts
  export interface AcpToolConfig {
    tool: Tool;
    bin: () => string | null;
    args: string[];                                  // Antigravity: ["acp"]
    env: Record<string, string | undefined>;
    modes: Record<ChatMode, string>;                 // Antigravity: { ask: "default", edits: "accept-edits" }
  }
  export function antigravityConfig(bin: () => string | null, env: Record<string, string | undefined>): AcpToolConfig;

  /** 一个连上的 agy acp 进程。spawn 可注入：测试里换成进程内的假 agent（SDK 的 agent() 应用） */
  export interface AcpLink {
    request<T = any>(method: string, params: unknown): Promise<T>;
    notify(method: string, params: unknown): Promise<void>;
    /** 进程退出时 resolve，带 stderr 尾部（最多 2KB）；假 agent 永不 resolve */
    exited: Promise<string>;
    close(): void;
  }
  export interface AcpHandlers {
    onUpdate: (u: any /* schema.SessionUpdate */) => void;
    onPermission: (p: any /* schema.RequestPermissionRequest */) => Promise<any /* RequestPermissionResponse */>;
  }
  export type AcpConnect = (cfg: AcpToolConfig, cwd: string, h: AcpHandlers) => Promise<AcpLink>; // 已完成 initialize
  export const connectAcp: AcpConnect;                // 真实现：起子进程 + ndJsonStream + client()

  export function acpKind(kind: string | undefined): ActionKind;
  export function acpStatus(status: string | undefined): "running" | "ok" | "error";
  export function acpDetail(toolCall: any): ToolDetail;               // diff → detailKind "diff"（unifiedDiff），terminal/text 输出 → "output"
  export function stopOutcome(stopReason: string): { outcome: "done" | "aborted" | "failed"; reason?: string };
  export function acpErrorText(tool: Tool, e: unknown): { text: string; login: boolean };
  /** 一串 session/update（重放的历史或一轮的输出）→ 历史条目，从旧到新 */
  export function acpHistItems(updates: any[], opts?: { withDetail?: boolean }): HistItem[];
  ```

- [ ] **Step 1: 装依赖**

Run: `cd helper && bun add @agentclientprotocol/sdk@2.12.0 zod@^4`
Expected: `package.json` 出现两个依赖，`bun.lock` 更新。

- [ ] **Step 2: 写失败的测试**

`control-acp.test.ts`：
```ts
test("工具类别对照", () => {
  expect(acpKind("edit")).toBe("edit"); expect(acpKind("delete")).toBe("edit"); expect(acpKind("move")).toBe("edit");
  expect(acpKind("execute")).toBe("shell"); expect(acpKind("read")).toBe("read");
  expect(acpKind("search")).toBe("search"); expect(acpKind("fetch")).toBe("web"); expect(acpKind("think")).toBe("other");
});
test("工具状态对照", () => {
  expect(acpStatus("pending")).toBe("running"); expect(acpStatus("in_progress")).toBe("running");
  expect(acpStatus("completed")).toBe("ok"); expect(acpStatus("failed")).toBe("error");
});
test("一轮结束的原因", () => {
  expect(stopOutcome("end_turn")).toEqual({ outcome: "done" });
  expect(stopOutcome("cancelled")).toEqual({ outcome: "aborted" });
  expect(stopOutcome("max_tokens").outcome).toBe("failed");
  expect(stopOutcome("refusal").outcome).toBe("failed");
});
test("改文件的内容转成 diff", () => {
  const d = acpDetail({ content: [{ type: "diff", path: "/p/a.txt", oldText: "a\n", newText: "b\n" }] });
  expect(d.detailKind).toBe("diff"); expect(d.detail).toContain("-a"); expect(d.detail).toContain("+b");
});
test("没登录的错误认得出来", () => {
  expect(acpErrorText("antigravity", new Error("Authentication required")).login).toBe(true);
  expect(acpErrorText("antigravity", new Error("Authentication required")).text).toBe("电脑上的 Antigravity 还没登录，先在电脑上打开一次 agy 登录");
});
test("重放的历史转成条目", () => {
  const items = acpHistItems([
    { sessionUpdate: "user_message_chunk", content: { type: "text", text: "列一下文件" } },
    { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "想一想" } },
    { sessionUpdate: "tool_call", toolCallId: "t1", kind: "execute", title: "ls -la", status: "pending" },
    { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed" },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "有 3 个" } },
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "文件" } },
  ]);
  expect(items.map((i) => [i.role, i.kind, i.status])).toEqual([["user", undefined, undefined], ["activity", "shell", "ok"], ["assistant", undefined, undefined]]);
  expect(items[2].text).toBe("有 3 个文件");
});
test("connectAcp 和假 agent 握手", async () => {
  // 注入 spawn：用 SDK 的 agent() 起进程内假 agent，onRequest("initialize") 回 { protocolVersion: 1 }
  // 期望：connectAcp 返回的 link.request("session/new", …) 能拿到假 agent 回的 sessionId；
  //       假 agent 发 session/update 时 onUpdate 收到；发 session/request_permission 时 onPermission 被调，返回值原样回给假 agent
});
```
`connectAcp` 的可测性：在 `acp.ts` 里另导出 `makeConnectAcp(deps: { spawn?: (bin: string, args: string[], env: Record<string, string | undefined>, cwd: string) => { stdin: WritableStream<Uint8Array>; stdout: ReadableStream<Uint8Array>; exited: Promise<string>; kill(): void } ; target?: unknown /* AgentApp，测试用 */ }): AcpConnect`，`connectAcp = makeConnectAcp({})`。

- [ ] **Step 3: 跑测试，确认失败**

Run: `cd helper && bun test test/control-acp.test.ts`
Expected: FAIL（`acp.ts` 不存在）。

- [ ] **Step 4: 实现 `acp.ts`**

用 SDK 的 `client()` 应用：`onNotification("session/update", …)` 转给 `onUpdate`，`onRequest("session/request_permission", …)` 转给 `onPermission`；其他客户端请求（读写文件、终端）回“不支持”错误——`initialize` 时 `clientCapabilities` 写 `{ fs: { readTextFile: false, writeTextFile: false }, terminal: false }`。连接用 `ndJsonStream(stdin, stdout)`；`connect()` 之后 `conn.agent.request("initialize", { protocolVersion: PROTOCOL_VERSION, clientCapabilities, clientInfo: { name: "tokenpet", version: <小助手版本> } })`。子进程用 `Bun.spawn`，Windows 上 `.cmd` 照 `bins.ts` 的写法经 `cmd /c`。`acpErrorText` 识别登录：消息里含 `auth`（不分大小写）或 `looksLikeLoginError` 为真。`acpHistItems` 规则：连续的 `user_message_chunk` 合成一条 user，连续的 `agent_message_chunk` 合成一条 assistant，`agent_thought_chunk` 丢掉，同一 `toolCallId` 合成一条 activity（以最后状态为准，摘要用 `title`，`withDetail` 时带 `acpDetail`）。

- [ ] **Step 5: 跑测试，确认通过**

Run: `cd helper && bun test test/control-acp.test.ts`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add helper/package.json helper/bun.lock helper/src/control/acp.ts helper/test/control-acp.test.ts
git commit -m "小助手：ACP 协议层和事件翻译"
```

---

### Task 3: 通用 ACP 驱动

**Files:**
- Create: `helper/src/control/acp-driver.ts`
- Test: `helper/test/control-acp-driver.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `AcpToolConfig`、`AcpConnect`、`AcpLink`、`acpKind`、`acpStatus`、`acpDetail`、`stopOutcome`、`acpErrorText`；`AgentDriver`、`AgentHandle`、`AgentEvent`（agent.ts）
- Produces: `export function makeAcpDriver(cfg: AcpToolConfig, deps?: { connect?: AcpConnect }): AgentDriver`

行为（设计 4.3 节，按这里写）：
- `open()` 新对话：`connect` → `session/new { cwd, mcpServers: [] }` → 发 `{ k: "session", id }`。这个连接**留给第一条消息用**，第一轮结束后 `close()`。
- `open()` 接着聊（有 `resumeId`）：不起进程，马上发 `{ k: "session", id: resumeId }`。
- `open()` 带 `fork: true`：发 `{ k: "fatal", reason: "Antigravity 不支持另开一份，可以直接接着聊" }`。
- `send(text)`：没有现成连接就 `connect` → `session/resume { sessionId, cwd, mcpServers: [] }`；然后 `session/set_mode { sessionId, modeId: cfg.modes[mode] }`；有模型就 `session/set_config_option { sessionId, configId: "model", value }`，有强度就 `configId: "thought_level"`；再 `session/prompt { sessionId, prompt: [{ type: "text", text }] }`；返回后按 `stopOutcome` 发 `turnEnd`，`close()`。
- 同一个对话的 `send` 排队：上一轮没结束，下一条等着。
- 事件：`agent_message_chunk` → `textDelta`（同一轮一个 id，例如 `t<轮次>-<段号>`，遇到工具调用就开新段）；一轮结束前把每段用 `{ k: "text", id, text: 全文 }` 收尾。`tool_call`/`tool_call_update` → `activity`（id 用 `toolCallId`，状态 `acpStatus`，被拒绝的工具在拒绝后收到 `failed` 时发 `denied`），带 `acpDetail`。`agent_thought_chunk`、`usage_update`、`session_info_update`、`available_commands_update` 不转。
- 权限：`onPermission` 调 `ask({ tool: cfg.tool, kind: acpKind(toolCall.kind), title: toolCall.title, detail: <acpDetail 的 detail 或 title>, canAllowForSession: false })`；同意选 `kind === "allow_once"` 的 `optionId`，其他结局选 `reject_once` 的；`interrupt` 之后到来的权限请求直接回 `{ outcome: { outcome: "cancelled" } }`。
- `interrupt()`：有在跑的一轮就 `notify("session/cancel", { sessionId })`，等 `session/prompt` 返回（`stopOutcome` 得到 `aborted`）再 resolve；没有就直接 resolve。
- `configure(m)`：记下，下一次 `send` 生效。
- 连接或请求报错：`acpErrorText(...)`，`login` 为真或还没拿到会话 id 时发 `fatal`；一轮中途进程退出（`link.exited` 先于 `prompt` 返回）发 `turnEnd: failed`，原因“Antigravity 中途退出了”，并把还在 `running` 的 activity 发一次 `error`。
- `close()`：关掉现有连接，丢弃排队的消息。

- [ ] **Step 1: 写失败的测试**

`control-acp-driver.test.ts` 用注入的 `connect` 返回一个手写的假 `AcpLink`（记录 `request` 调用、可按脚本推送 update 和权限请求）。用例：
```ts
test("新对话：发 session 事件，第一条消息复用 open 时的连接", …)          // request 顺序: session/new, session/set_mode, session/prompt；connect 只调 1 次
test("接着聊：不建会话，每条消息都 resume 一次", …)                        // 两条消息 → connect 2 次，每次先 session/resume
test("ask 模式用 default，edits 模式用 accept-edits", …)
test("换模型：下一条消息起用 set_config_option 设上", …)                   // configId "model"、"thought_level"
test("逐字回复：textDelta 之后用同 id 的 text 收尾", …)
test("工具调用：pending→completed 发两次同 id 的 activity", …)            // kind shell, status running → ok
test("批准同意选 allow_once，拒绝选 reject_once", …)
test("一轮结束：end_turn→done，cancelled→aborted", …)
test("分叉直接 fatal", …)
test("没登录：fatal，文案是去电脑上登录", …)                              // Review Focus 1
test("一轮中途进程退出：turnEnd failed，跑着的工具标 error，下一条还能接上", …) // Review Focus 2
test("停止时正在等批准：权限请求回 cancelled，turnEnd aborted", …)         // Review Focus 3
test("第一轮没完时发第二条：排队，不同时起两个连接", …)                     // Review Focus 4
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd helper && bun test test/control-acp-driver.test.ts`
Expected: FAIL（`acp-driver.ts` 不存在）。

- [ ] **Step 3: 实现 `makeAcpDriver`**

- [ ] **Step 4: 跑测试，确认通过**

Run: `cd helper && bun test test/control-acp-driver.test.ts`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add helper/src/control/acp-driver.ts helper/test/control-acp-driver.test.ts
git commit -m "小助手：通用 ACP 驱动"
```

---

### Task 4: 模型列表、电脑上的会话，接到小助手里

**Files:**
- Modify: `helper/src/control/models.ts`（`acpModelList`、`acpFetcher`）
- Modify: `helper/src/control/history.ts`（`acpLister`、`acpReader`、`acpTranscriber`、`acpVersioner`）
- Modify: `helper/src/server.ts`（`makeDrivers`、`makeCatalog` 接上 Antigravity）
- Modify: `helper/scripts/fake-phone.ts`（`--tool` 接受 `antigravity`）
- Test: `helper/test/control-acp-catalog.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `AcpToolConfig`、`AcpConnect`、`connectAcp`、`acpHistItems`、`antigravityConfig`；Task 3 的 `makeAcpDriver`
- Produces:
  ```ts
  // models.ts
  export function acpModelList(newSession: any /* NewSessionResponse */): ModelList;
  export function acpFetcher(cfg: AcpToolConfig, deps?: { connect?: AcpConnect; timeoutMs?: number }): () => Promise<ModelList>;
  // history.ts
  export function acpLister(cfg: AcpToolConfig, seen: Map<string, number>, deps?: { connect?: AcpConnect }): Lister;     // seen: id → updatedAt(ms)
  export function acpReader(cfg: AcpToolConfig, deps?: { connect?: AcpConnect }): Reader;
  export function acpTranscriber(cfg: AcpToolConfig, deps?: { connect?: AcpConnect }): Transcriber;
  export function acpVersioner(seen: Map<string, number>): Versioner;                                                    // 回 String(seen.get(id)) 或 null
  ```

规则：
- `acpModelList`：从 `configOptions` 里取 `id === "model"` 的选项当模型（`id` = `value`，`name` = `name`，`description` = `""`），`id === "thought_level"` 的选项值当每个模型的 `efforts`；`default` = `{ model: model.currentValue, effort: thought_level.currentValue }`。没有这两个选项就回 `{ models: [], default: null }`。
- `acpFetcher`：`bin()` 为空就抛“电脑上没找到 Antigravity”；在 `os.tmpdir()` 里 `session/new`，读完 `session/close`，再 `close()`；超时用 `MODELS_TIMEOUT_MS`。
- `acpLister`：`bin()` 为空回 `[]`；在 `os.tmpdir()` 起连接，`session/list {}`，把每项转成 `HistSession { tool, id: sessionId, cwd, title, updatedAt: Date.parse(updatedAt) }`，同时写进 `seen`；超时 15 秒回 `[]`。
- `acpReader` / `acpTranscriber`：在会话的 `cwd` 起连接，`session/load { sessionId, cwd, mcpServers: [] }`，收集期间的全部 update，`load` 返回后再等 300 毫秒收尾，`close()`；`acpHistItems(updates, { withDetail })`。Reader 只取最后 `PREFACE_MAX` 条、转成 `PrefaceItem`。
- `server.ts`：`makeDrivers` 加 `antigravity: makeAcpDriver(antigravityConfig(() => bins("antigravity").path ?? null, env))`；`makeCatalog` 的 `list`、`read`、`transcript`、`version` 和 `Models` 的 `fetch` 都加 `antigravity`，共用一个 `seen` Map。

- [ ] **Step 1: 写失败的测试**

`control-acp-catalog.test.ts`（全部注入假 `connect`）：
```ts
test("模型列表从 configOptions 来，默认值用 currentValue", …)   // 用 4.1 节实测的 configOptions 结构造数据
test("没装 agy：列表回空，不起进程", …)                         // Review Focus 5
test("session/list 超过 15 秒：回空，不报错", …)                // Review Focus 5
test("列表转成 HistSession，seen 里记下 updatedAt", …)
test("读会话：load 重放的 update 转成条目，用完关掉连接", …)
test("版本号用 seen 里的 updatedAt，没有就是 null", …)
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd helper && bun test test/control-acp-catalog.test.ts`
Expected: FAIL。

- [ ] **Step 3: 按 Interfaces 和规则实现，接进 `server.ts`，`fake-phone.ts` 的 `--tool` 校验加 `antigravity`**

- [ ] **Step 4: 跑全部小助手测试**

Run: `cd helper && bun test`
Expected: 全部 PASS。

- [ ] **Step 5: 提交**

```bash
git add helper/src helper/test helper/scripts/fake-phone.ts
git commit -m "小助手：Antigravity 的模型列表和电脑上的会话"
```

---

### Task 5: iOS 放开 Antigravity

**Files:**
- Modify: `ios/TokenPet/App/ChatHubView.swift:94`、`ios/TokenPet/App/ChatViews.swift:23,28,154,431`、`ios/TokenPet/App/ControlViews.swift:68,395`、`ios/TokenPet/App/PCHistory.swift:43,138`、`ios/TokenPet/App/ChatPicker.swift:179,203,268-273`、`ios/TokenPet/Services/Sessions.swift:51`、`ios/TokenPet/Services/ControlClient.swift:481`、`ios/TokenPet/Services/SessionAlerts.swift`（`ToolColor`）
- Create: `ios/TokenPet/Services/AgentTools.swift`
- Test: `ios/TokenPetTests/ChatPickerTests.swift`

**Interfaces:**
- Produces（`AgentTools.swift`）：
  ```swift
  enum AgentTools {
      static let all = ["claude", "codex", "antigravity"]
      static func name(_ tool: String) -> String          // "Claude Code" / "Codex" / "Antigravity" / 原样
      static func editsHint(_ tool: String) -> String     // codex: "沙箱里的操作不用问，要出沙箱时问我"；其余: "改文件不用问，运行命令问我"
      static func editsShort(_ tool: String) -> String    // codex: "沙箱内不问"；其余: "改文件不问"
      static func resumeCommand(_ tool: String) -> String // "claude --resume" / "codex resume" / "agy --conversation"
      static func canFork(_ tool: String) -> Bool         // 只有 claude 为真
  }
  ```
- 各处写死的数组、三元判断改成调 `AgentTools`。工具列表仍按工具状态里 `installed` 过滤（没装的不显示）。`ChatPicker.swift:179` 用 `AgentTools.canFork` 决定 `.choose` / `.direct`。`PCHistory.swift:43` 用 `AgentTools.all.contains(tool)`。`ChatPicker.swift` 回电脑继续的提示：Antigravity 写“回到电脑上，用 `agy --conversation <会话 id>` 接着聊”。`ToolColor` 给 Antigravity 一个颜色（实现者选）。演示数据不动。

- [ ] **Step 1: 写失败的测试**

`ChatPickerTests.swift` 加：
```swift
func testAntigravityNamesAndHints() {
    XCTAssertEqual(AgentTools.name("antigravity"), "Antigravity")
    XCTAssertEqual(AgentTools.editsHint("antigravity"), "改文件不用问，运行命令问我")
    XCTAssertEqual(AgentTools.resumeCommand("antigravity"), "agy --conversation")
    XCTAssertFalse(AgentTools.canFork("antigravity"))
    XCTAssertTrue(AgentTools.canFork("claude"))
}
func testAntigravityResumeGoesDirect() {
    // 照现有 Claude 用 .choose、Codex 用 .direct 的用例，antigravity 期望 .direct
}
func testAntigravityHistoryNotHidden() {
    // 照 PCHistory 现有用例，tool = "antigravity" 不再是 .hidden
}
```

- [ ] **Step 2: 跑测试，确认失败**

Run: `cd ios && xcodegen && xcodebuild -project TokenPet.xcodeproj -scheme TokenPet -destination 'id=C897EC8F-64BF-4165-A0DD-309074DA9926' -derivedDataPath build test -only-testing:TokenPetTests/ChatPickerTests`
Expected: 编译失败（`AgentTools` 不存在）。

- [ ] **Step 3: 新建 `AgentTools.swift`，替换各处写死的判断**

- [ ] **Step 4: 跑全部 iOS 测试**

Run: `cd ios && xcodebuild -project TokenPet.xcodeproj -scheme TokenPet -destination 'id=C897EC8F-64BF-4165-A0DD-309074DA9926' -derivedDataPath build test`
Expected: `** TEST SUCCEEDED **`。

- [ ] **Step 5: 提交**

```bash
git add ios
git commit -m "iOS：遥控里加上 Antigravity"
```

---

### Task 6: 真机走一遍

**Files:** 无代码改动（发现问题回到对应任务修）。

- [ ] **Step 1: 用模拟手机走通小助手**

Run（两个终端）：
```bash
cd helper && bun run src/cli.ts serve
```
```bash
cd helper && bun run scripts/fake-phone.ts chat --tool antigravity --mode ask
```
依次检查：发一句“列一下当前目录的文件”→ 出现批准 → 同意 → 看到回复；再发一句要改文件的 → 拒绝 → Antigravity 说没改成；发一条长任务 → `/stop` → 显示已停止。
Expected: 三项都符合，小助手日志里没有未处理的异常。

- [ ] **Step 2: 接着聊电脑上的会话**

Run: `cd helper && bun run scripts/fake-phone.ts chat --tool antigravity --resume`
Expected: 能列出电脑上的 Antigravity 会话，选一个后能看到最近的对话并接着聊；之后在电脑上 `agy --conversation <id>` 能看到手机聊的内容。

- [ ] **Step 3: 模拟器上看手机界面**

编译安装到模拟器（CLAUDE.md 里的模拟器命令），配对本机小助手，检查：发起对话的工具选项里有 Antigravity；会话页能看到它的历史会话；接着聊时没有“另开一份”的选择；模型选择里是 Gemini 的模型。截图留证。

- [ ] **Step 4: 清理测试会话，提交（如有修复）**

在电脑上删掉这次测试在 Antigravity 历史里留下的会话。
