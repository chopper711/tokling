# 遥控 第一份计划：小助手的加密通道、待批准、钩子 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 小助手这一侧做到"一台获准遥控的手机可以批准终端里 Claude Code 会话的操作"，用一个模拟手机的脚本就能端到端走通。

**Architecture:** 新目录 `helper/src/control/`。`Control` 类把设备授权、加密信封、待批准表、钩子、遥控事件串起来，`server.ts` 只负责把 `/v1/control/*` 和 `/local/hook/*`、`/local/control/*` 转给它。所有外部依赖（时间、人在不在、确认框、配置读写、会话事件）都从构造函数注入，测试里换成假的。

**Tech Stack:** Bun 1.3 + TypeScript，`bun:test`，`node:crypto`（X25519、HKDF-SHA256、AES-256-GCM），不加任何新依赖。

**Spec:** `docs/superpowers/specs/2026-11-26-remote-control-design.md`（第 14 节的第 1～3 步，加第 7 步里和小助手有关的部分）。托管会话（`runner.ts`、SDK）和 iOS 是后面两份计划，这份不碰。

## Global Constraints

- 所有注释、日志、报错文案用简体中文，不要翻译腔。
- **不提交 git。** 工作区里有大量没提交的改动（包括 `helper/src/server.ts`），改完留在工作区，不要 `git add` / `git commit` / `git stash`，不要切分支。
- 不加 npm 依赖。
- 任何异常（小助手没开、超时、解析失败、内部报错）都只能得到"不表态"，绝不能变成同意。
- 手机不能打开遥控总开关，不能触发装钩子；这两件事只有 `/local/*`（回环地址）能做。
- 批准内容里的命令和路径过 `redact(s, 2000)`（`helper/src/sessions/privacy.ts`），**必须显式传 2000**，默认值是 80。
- 常量：钩子等待上限 10 分钟（`HOOK_WAIT_MS = 600_000`），钩子配置里的 `timeout` 是 900 秒，人在电脑前的判定 30 秒（`PRESENT_MS = 30_000`），信封时间窗 ±2 分钟（`SKEW_MS = 120_000`），手机"正连着"的轮询宽限 60 秒。
- 测试用 `TOKENPET_HOME` 指到临时目录，不许读写真实的 `~/.tokenpet` 和 `~/.claude`。
- 跑测试：`cd helper && bun test`。现有测试必须全绿。

## Review Focus

1. `~/.claude/settings.json` 不是合法 JSON，或顶层不是对象 → 安装钩子要报错并且文件一个字节都不动。
2. 手机在钩子等待期间断线 → 这条待批准要立刻放手（回"不表态"），不能白等 10 分钟。
3. 同一条待批准被两台手机几乎同时处理 → 第一个生效，第二个得到"已经处理过了"，钩子只收到一个结果。
4. 收回某台手机的遥控授权时它还连着 → 它的事件长连接立刻断开，之后的请求 403，它正在等的批准不受影响（别的手机还能批）。
5. 钩子输入里的命令特别长（几万字）或带密钥 → `detail` 截到 2000 字并遮掉密钥，不撑爆事件。

## File Structure

| 文件 | 责任 |
|---|---|
| `helper/src/config.ts`（改） | `PairedDevice` 加 `id`、`control`；`Config` 加 `control`；老配置补 id |
| `helper/src/control/secure.ts`（新） | 密钥交换、派生、加密信封、防重放 |
| `helper/src/control/approvals.ts`（新） | 待批准表 |
| `helper/src/control/presence.ts`（新） | 键盘鼠标空闲秒数 |
| `helper/src/control/hook.ts`（新） | 钩子输入 → 待批准内容；`settings.json` 的安装 / 卸载 / 状态 |
| `helper/src/control/hookcli.ts`（新） | `tokenpet hook permission` 子命令 |
| `helper/src/control/audit.ts`（新） | 遥控日志 |
| `helper/src/control/index.ts`（新） | `Control` 类：授权流程、事件、路由 |
| `helper/src/confirm.ts`（改） | 加 `askToControl` |
| `helper/src/server.ts`（改） | 把请求转给 `Control`；`hello` 加 cap；设备按 id 删 |
| `helper/src/panel.ts`（改） | 「遥控」分区和 `/local/control/*` |
| `helper/src/cli.ts`（改） | `hook`、`uninstall-hook` 子命令 |
| `helper/src/types.ts`（改） | 对外的遥控类型，iOS 照这个解码 |
| `helper/scripts/fake-phone.ts`（新） | 模拟手机：申请遥控、听事件、批准 |
| `helper/test/control-*.test.ts`（新） | 每个模块一个测试文件 |
| `helper/test/fixtures/control-vectors.json`（新） | 给 iOS 用的加密测试向量 |

---

### Task 1: 设备 id 和遥控配置

**Files:**
- Modify: `helper/src/config.ts`、`helper/src/server.ts`（`addDevice`、`panel.removeDevice`）、`helper/src/panel.ts`（设备列表和删除按 id）
- Test: `helper/test/control-config.test.ts`

**Interfaces:**
- Produces:

```ts
export interface DeviceControl { pub: string; key: string; grantedAt: string } // pub=手机公钥，key=派生密钥，都是 base64url
export interface PairedDevice { id: string; token: string; name: string; pairedAt: string; control?: DeviceControl }
export interface ControlConfig { enabled: boolean; hook: boolean; extraProjects: string[]; hiddenProjects: string[] }
// Config 加一个字段：control: ControlConfig，默认 { enabled:false, hook:false, extraProjects:[], hiddenProjects:[] }
export function newDeviceId(): string // randomUUID()
```

- [ ] **Step 1: 写失败的测试**（`TOKENPET_HOME` 指临时目录，动态 `import("../src/config")`）

  - `老配置里的设备没有 id → loadConfig 后每台都有 id，并且已写回文件`：写一个 `devices:[{token:"t1",name:"iPhone",pairedAt:"x"},{token:"t2",name:"iPhone",pairedAt:"y"}]` 的配置，断言两个 id 都非空且不同，再读文件确认 id 落盘了。
  - `没有 control 字段 → 默认全关`：断言 `control` 等于上面的默认值。
  - `control 字段残缺 → 缺的补默认`：文件里 `control:{enabled:true}`，断言 `hook===false`、两个数组是 `[]`。

- [ ] **Step 2: 跑测试确认失败**　`cd helper && bun test test/control-config.test.ts`
- [ ] **Step 3: 实现**。`loadConfig` 里补 id 后如果有变化就 `saveConfig`。`server.ts` 的 `addDevice` 带上 `id`；`PanelHost.removeDevice` 的参数从名字改成 id，`panel.ts` 的页面和 `/local/*` 删除接口跟着改（页面里显示名字，传 id）。
- [ ] **Step 4: 跑全部测试**　`cd helper && bun test`　预期全绿。

---

### Task 2: 加密信封（`secure.ts`）

**Files:**
- Create: `helper/src/control/secure.ts`、`helper/test/control-secure.test.ts`、`helper/test/fixtures/control-vectors.json`

**Interfaces:**
- Produces:

```ts
export const SKEW_MS = 120_000;
export interface KeyPair { pub: string; priv: string }          // 32 字节原始密钥的 base64url
export function newKeyPair(): KeyPair;                           // X25519
/** 双方各自调用，结果相同。phonePub / helperPub 顺序固定，不能换 */
export function derive(myPriv: string, peerPub: string, phonePub: string, helperPub: string): { key: string; code: string };
export type Dir = "req" | "res" | "evt";
export interface Envelope { v: 1; ts: number; n: string; c: string } // n=12 字节随机数，c=密文+16 字节标签，都是 base64url
export function seal(key: string, dir: Dir, method: string, path: string, plain: unknown, now?: number): Envelope;
/** 解不开、过期、方向或路径不对都抛 SecureError，message 是中文 */
export function open<T = unknown>(key: string, dir: Dir, method: string, path: string, env: Envelope, now?: number): T;
export class SecureError extends Error {}
/** 记住 2 分钟内见过的随机数；见过返回 false */
export class NonceCache { check(n: string, now?: number): boolean }
```

固定下来的算法（iOS 要照着做，一个字节都不能差）：

- 共享密钥 `ss = X25519(myPriv, peerPub)`。
- `salt = SHA-256(phonePub原始32字节 ‖ helperPub原始32字节)`。
- `key = HKDF-SHA256(ikm=ss, salt, info="tokenpet-control-v1 key", 32 字节)`。
- `codeBytes = HKDF-SHA256(ikm=ss, salt, info="tokenpet-control-v1 code", 4 字节)`；`code = (大端 uint32 % 10000)` 左补零到 4 位。
- 加密：AES-256-GCM，12 字节随机数，16 字节标签，明文是 `JSON.stringify(plain)` 的 UTF-8。
- 附加认证数据：UTF-8 字符串 `` `${dir}|${METHOD大写}|${path}|${ts}` ``。`path` 只含路径不含查询串。
- `node:crypto` 导入原始 X25519 公钥要拼 SPKI 头 `302a300506032b656e032100`，私钥拼 PKCS8 头 `302e020100300506032b656e04220420`。

- [ ] **Step 1: 写失败的测试**

  - `两边派生出同样的 key 和 code`：`a=newKeyPair()`（手机）、`b=newKeyPair()`（小助手），`derive(a.priv,b.pub,a.pub,b.pub)` 深等于 `derive(b.priv,a.pub,a.pub,b.pub)`；`code` 匹配 `/^\d{4}$/`；`key` 解码后 32 字节。
  - `封了能拆`：`open(key,"req","POST","/v1/control/approvals/x", seal(key,"req","POST","/v1/control/approvals/x",{decision:"allow"}))` 深等于 `{decision:"allow"}`；中文内容 `{t:"要运行命令"}` 也往返一致。
  - `方法、路径、方向任何一个不对都拆不开`：三个用例各改一项，都 `toThrow(SecureError)`。
  - `改了密文一个字节拆不开`。
  - `时间差超过 2 分钟拆不开`：`seal(..., now=1_000_000)`，`open(..., now=1_000_000+120_001)` 抛；`+119_999` 不抛。
  - `NonceCache`：同一个 n 第二次 `check` 返回 false；2 分钟零 1 毫秒后再 `check` 返回 true。
  - `测试向量文件和实现一致`：读 `control-vectors.json`，对里面每一条用给定的私钥、公钥重新 `derive`，断言 `key`、`code` 相等，并能 `open` 出给定明文（`now` 用向量里的 `ts`）。

- [ ] **Step 2: 跑测试确认失败**
- [ ] **Step 3: 实现 `secure.ts`**
- [ ] **Step 4: 生成向量文件**：写一个一次性脚本（不留在仓库里）用实现生成 3 条向量，格式：

```json
[{ "phonePriv": "...", "phonePub": "...", "helperPriv": "...", "helperPub": "...", "key": "...", "code": "0427",
   "dir": "req", "method": "POST", "path": "/v1/control/approvals/abc", "ts": 1795660000000,
   "plain": { "decision": "allow" }, "envelope": { "v": 1, "ts": 1795660000000, "n": "...", "c": "..." } }]
```

  三条分别覆盖 `req` / `res` / `evt`，其中一条明文带中文。
- [ ] **Step 5: 跑测试**　`bun test test/control-secure.test.ts`　预期全绿。

---

### Task 3: 待批准表（`approvals.ts`）和对外类型

**Files:**
- Create: `helper/src/control/approvals.ts`、`helper/test/control-approvals.test.ts`
- Modify: `helper/src/types.ts`

**Interfaces:**
- Produces（`types.ts`，iOS 照这个解码）：

```ts
export interface Approval {
  id: string; sessionKey: string; source: "managed" | "hook";
  tool: string; kind: NonNullable<Session["action"]>["kind"];
  title: string; detail: string;
  choices?: { question: string; options: string[] }[];
  canAllowForSession: boolean; project?: string;
  createdAt: string; expiresAt?: string; quiet?: boolean;
}
export type ApprovalDecision = "allow" | "deny" | "allowSession";
/** 一条待批准的结局。none = 不表态（超时、撤销、别处处理了） */
export type ApprovalOutcome = { decision: ApprovalDecision; by: string /* 设备 id */ } | { decision: "none"; reason: "timeout" | "withdrawn" | "elsewhere" | "offline" };
export type ControlEvent =
  | { seq: number; type: "approval"; op: "add"; approval: Approval }
  | { seq: number; type: "approval"; op: "remove"; id: string; reason: "allowed" | "denied" | "timeout" | "withdrawn" | "elsewhere" | "offline" }
  | { seq: number; type: "control"; enabled: boolean; granted: boolean };
```

- Produces（`approvals.ts`）：

```ts
export class Approvals {
  constructor(opts?: { now?: () => number; onChange?: (e: { op: "add"; approval: Approval } | { op: "remove"; id: string; reason: string }) => void });
  /** 登记并等结局。timeoutMs 不传就一直等 */
  add(a: Omit<Approval, "id" | "createdAt" | "expiresAt">, timeoutMs?: number): { approval: Approval; done: Promise<ApprovalOutcome> };
  list(): Approval[];
  /** 手机处理。找不到或已经处理过返回 false */
  decide(id: string, decision: ApprovalDecision, deviceId: string): boolean;
  /** 不表态地结束一条 */
  withdraw(id: string, reason: "withdrawn" | "elsewhere" | "offline"): boolean;
  /** 某个会话名下所有未处理的都按 elsewhere 结束，返回结束了几条 */
  withdrawSession(sessionKey: string): number;
  /** 所有 source==="hook" 的按 offline 结束 */
  releaseHooks(): number;
}
```

`allowSession` 在 `canAllowForSession===false` 的条目上按 `allow` 处理。

- [ ] **Step 1: 写失败的测试**

  - `登记后在列表里，同意后 done 得到结果并从列表消失`。
  - `拒绝同理`。
  - `处理过的再处理返回 false，done 只有一个结果`（Review Focus 3）：连续 `decide(id,"allow","d1")`、`decide(id,"deny","d2")`，第二个 `false`，`done` 是 `{decision:"allow",by:"d1"}`。
  - `超时得到 {decision:"none",reason:"timeout"}`：`timeoutMs=20`，等 40ms。
  - `withdrawSession 只结束那个会话的`。
  - `releaseHooks 不动 managed 来源的`（Review Focus 2 的一半）。
  - `onChange 的顺序`：add → remove，`reason` 分别是 `allowed` / `denied` / `timeout` / `withdrawn` / `elsewhere` / `offline`。
  - `不存在的 id 返回 false 不抛`。

- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 4: 钩子输入的翻译和 `settings.json` 的安装卸载（`hook.ts`）

**Files:**
- Create: `helper/src/control/hook.ts`、`helper/test/control-hook.test.ts`

**Interfaces:**
- Consumes: `redact`（`sessions/privacy.ts`）、`kindOf`（`sessions/events.ts`）、`Approval`（Task 3）。
- Produces:

```ts
export const HOOK_TIMEOUT_SEC = 900;
/** Claude Code 发给 PermissionRequest 钩子的东西里我们用到的字段 */
export interface HookInput { session_id: string; cwd?: string; permission_mode?: string; tool_name: string; tool_input?: Record<string, unknown> }
/** 不认识的结构返回 null */
export function parseHookInput(raw: unknown): HookInput | null;
export function approvalFromHook(h: HookInput): Omit<Approval, "id" | "createdAt" | "expiresAt">;
/** 小助手回给钩子子命令的；子命令再翻译成 Claude Code 要的格式 */
export type HookReply = { decision: "allow" } | { decision: "deny"; message: string } | { decision: "none" };
/** Claude Code 要的标准输出；none 返回空串 */
export function hookStdout(r: HookReply): string;

export function claudeSettingsPath(): string; // (CLAUDE_CONFIG_DIR ?? ~/.claude)/settings.json
/** 钩子里要写的命令。编译后是 "<execPath>" hook permission；开发时是 "<bun>" "<cli.ts 绝对路径>" hook permission */
export function hookCommand(): string;
export type HookState = { installed: boolean; command?: string; stale?: boolean /* 装了但路径和 hookCommand() 不一样 */ };
export function hookState(path?: string, command?: string): HookState;
/** 返回 null 表示成功，否则是给用户看的中文报错。文件不合法时一个字节都不动 */
export function installHook(path?: string, command?: string, backupDir?: string): string | null;
export function uninstallHook(path?: string): string | null;
```

`approvalFromHook` 的规则：

| `kindOf(tool_name)` | `title` | `detail` 取自 |
|---|---|---|
| `shell` | 要运行命令 | `tool_input.command` |
| `edit` | 要改文件 | `tool_input.file_path`（没有就 `notebook_path`） |
| `web` | 要访问网页 | `tool_input.url`（没有就 `query`） |
| 其他 | `要用 ${tool_name}` | `JSON.stringify(tool_input)` |

`detail` 一律 `redact(x, 2000)`。`sessionKey` 是 `` `claude:${session_id}` ``，`project` 是 `cwd` 的最后一段，`source:"hook"`，`canAllowForSession:false`。

同意时的标准输出逐字是：`{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`；拒绝是 `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"<message>"}}}`。这两个格式已在本机 Claude Code 2.1.332 上实测可用。

安装规则：

- 写入的条目是 `{"matcher":"*","hooks":[{"type":"command","command":<hookCommand()>,"timeout":900}]}`，追加到 `hooks.PermissionRequest` 数组末尾。
- "是我们的条目"的判定：某个 `hooks[].command` 以 `` hook permission`` 结尾并且包含 `tokenpet`（不分大小写）。开发时的命令（`bun … cli.ts hook permission`）路径里没有 tokenpet 的话也要能认出来，所以再加一条：命令和 `hookCommand()` 完全相等也算。
- 已经装了且命令相同 → 什么也不做。装了但命令不同（`stale`）→ 把那一条的命令改成新的。
- 文件不存在 → 新建 `{"hooks":{"PermissionRequest":[…]}}`。
- 第一次写之前把原文件复制到 `backupDir`（默认 `~/.tokenpet/backup/`，受 `TOKENPET_HOME` 影响），文件名 `claude-settings-<时间戳>.json`；原文件不存在就不备份。
- 保持原文件的缩进（探测第一处缩进是 2 空格、4 空格还是 tab，探测不出用 2 空格）和结尾换行。
- 卸载：只删我们的条目；`PermissionRequest` 空了删这个键；`hooks` 空了删 `hooks`。

- [ ] **Step 1: 写失败的测试**

  翻译：
  - `Bash → 要运行命令，detail 是命令原文`。
  - `Write → 要改文件，detail 是路径`。
  - `不认识的工具 → 要用 X，detail 是参数的 JSON`。
  - `命令 5 万字 → detail 不超过 2000 字`（Review Focus 5）。
  - `命令里有 API_KEY=sk-abcdefgh12345678 → detail 里没有 abcdefgh12345678`（Review Focus 5）。
  - `parseHookInput：缺 session_id 或 tool_name 返回 null；不是对象返回 null`。
  - `hookStdout` 三种情况的逐字输出，`none` 是 `""`。

  安装卸载（每个用例一个临时目录）：
  - `文件不存在 → 安装后是合法 JSON，有且只有我们一条`。
  - `已有别的 hooks（SessionStart）和别的字段 → 安装后它们原样还在`。
  - `已有别人的 PermissionRequest 钩子 → 我们的追加在后面，别人的不动`。
  - `装两次 → 只有一条`。
  - `路径变了 → 命令被更新，仍然只有一条`，`hookState` 在更新前 `stale===true`。
  - `装完马上卸 → 和原文件逐字节一致`：分别用 2 空格、4 空格、tab 缩进的原文件各测一次。
  - `装完后用户加了别的字段再卸 → 用户加的还在，我们的没了`。
  - `文件不是合法 JSON → installHook 返回报错字符串，文件逐字节没变，没有产生备份以外的任何文件`（Review Focus 1）。
  - `顶层是数组 → 同上`（Review Focus 1）。
  - `第一次安装产生了备份，内容等于原文件`。
  - `卸载一个没装过的 → 返回 null，文件不变`。

- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 5: 人在不在电脑前（`presence.ts`）、遥控日志（`audit.ts`）、核对码确认框

**Files:**
- Create: `helper/src/control/presence.ts`、`helper/src/control/audit.ts`、`helper/test/control-misc.test.ts`
- Modify: `helper/src/confirm.ts`

**Interfaces:**
- Produces:

```ts
// presence.ts
/** 键盘鼠标多久没动（毫秒）。拿不到返回 0（当作人在） */
export function idleMs(): number;
export function parseIoreg(out: string): number | null; // 从 `ioreg -c IOHIDSystem` 的输出里取 HIDIdleTime（纳秒）换成毫秒

// audit.ts
export type AuditAction = "enroll" | "revoke" | "allow" | "deny" | "enable" | "disable" | "hookInstall" | "hookUninstall";
export interface AuditLine { at: string; device?: string; deviceName?: string; action: AuditAction; session?: string; tool?: string }
export class Audit {
  constructor(path?: string /* 默认 DATA_DIR/control.log */, maxBytes?: number /* 默认 5MB */);
  write(l: Omit<AuditLine, "at">): void;   // 一行一个 JSON；超过 maxBytes 时把旧文件改名成 .1 再写
  recent(n?: number): AuditLine[];          // 最近 n 条，新的在前，默认 50
}

// confirm.ts
export function askToControl(deviceName: string, hostName: string, code: string, timeoutSec?: number): Promise<Decision>;
```

`idleMs`：Mac 跑 `ioreg -c IOHIDSystem`；Windows 跑 PowerShell 调 `GetLastInputInfo`（照 `confirm.ts` 里 Windows 分支的写法，脚本不拼接外部输入）；结果缓存 2 秒，免得每次钩子都起进程；其他系统返回 0。

`askToControl` 照 `askToPair` 的写法（设备名和核对码都当参数传，不拼进脚本）。文案：

```
「<设备名>」想遥控这台电脑（<主机名>）。

手机上显示的数字是 <code> 吗？

允许之后，这台手机可以：
· 批准或拒绝 AI 要做的操作
· 看到 AI 要运行的命令和要改的文件

随时可以在 TokenPet 面板里收回。
```

按钮和 `askToPair` 一样（拒绝 / 允许，默认按钮是**拒绝**，这点和 `askToPair` 不同）。

- [ ] **Step 1: 写失败的测试**
  - `parseIoreg`：给一段含 `"HIDIdleTime" = 4321000000` 的文本，得到 `4321`；没有这个字段得到 `null`。
  - `Audit`：写三条后 `recent()` 是三条且新的在前；写入的内容里**没有** `detail` 之类的正文字段；`maxBytes=200` 时写到超限后旧文件变成 `.1`，新文件继续可写。
  - `Audit.recent` 在文件不存在时返回 `[]`；文件里夹着一行坏 JSON 时跳过那一行。
- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**。`askToControl` 和 `idleMs` 本身不写自动测试（要弹窗、要起系统进程），在 Task 9 手动验。

---

### Task 6: `Control` 核心：授权、鉴权、事件

**Files:**
- Create: `helper/src/control/index.ts`、`helper/test/control-core.test.ts`

**Interfaces:**
- Consumes: Task 1～5 的全部产出。
- Produces:

```ts
export interface ControlDeps {
  cfg: Config; save: () => void; hostName: string;
  now?: () => number;
  idleMs?: () => number;
  confirm?: (deviceName: string, hostName: string, code: string) => Promise<"allow" | "deny" | "timeout">;
  /** 订阅会话事件，返回取消订阅的函数（SessionTracker.subscribe 就是这个形状） */
  onSessionEvent?: (fn: (e: SessionEvent) => void) => () => void;
  audit?: Audit;
  hook?: { state: () => HookState; install: () => string | null; uninstall: () => string | null };
}
export class Control {
  constructor(deps: ControlDeps);
  readonly approvals: Approvals;
  /** 处理 /v1/control/*。不归它管返回 null。device 是已经用令牌认出来的设备 */
  handle(req: Request, url: URL, device: PairedDevice): Promise<Response | null>;
  /** 处理 /local/hook/permission 和 /local/control/*（调用方已确认是回环地址） */
  handleLocal(req: Request, url: URL): Promise<Response | null>;
  /** 给面板用的状态 */
  panelState(): { enabled: boolean; hook: HookState; devices: { id: string; name: string; granted: boolean; online: boolean }[]; log: AuditLine[] };
  stop(): void;
}
```

接口行为（鉴权列的"令牌"= 调用方已验过 Bearer；"信封"= 另外要求设备已获准，且请求和回复都走 `secure.ts`）：

| 接口 | 鉴权 | 行为 |
|---|---|---|
| `GET /v1/control` | 令牌 | `{ enabled, granted, hook: boolean, claude: { installed: boolean, path?: string } }`。`claude` 用 `which("claude")`。 |
| `POST /v1/control/enroll` | 令牌 | 请求体 `{ pub }`。总开关没开 → 409 `{error:"电脑上还没打开遥控，在 TokenPet 面板里打开"}`。否则小助手生成密钥对、派生、记一条待定申请（10 分钟有效），**异步**弹 `confirm`，立刻回 `{ id, pub: <小助手公钥> }`。同一时间只弹一个框；同一台设备 60 秒内被拒绝过 → 429。 |
| `GET /v1/control/enroll/:id` | 令牌 | `{ status: "pending" | "allow" | "deny" | "timeout" }`。只有发起申请的那台设备能查，别人查是 404。`allow` 时已经把 `control` 写进这台设备的配置并保存。 |
| `GET /v1/control/approvals` | 信封 | `{ approvals: Approval[] }` |
| `POST /v1/control/approvals/:id` | 信封 | 请求明文 `{ decision }`。成功 `{ ok: true }`；找不到或已处理 `{ ok: false, error: "已经处理过了" }`（HTTP 仍是 200，错误放在信封里）。写遥控日志。 |
| `GET /v1/control/events?since=` | 信封 | SSE。每条 `data:` 是一个 `evt` 方向的信封，明文是 `ControlEvent`。15 秒一个心跳注释行。连上先补发 `since` 之后的；续不上发一条明文是 `{type:"resync",seq}` 的信封。 |
| `GET /v1/control/events/poll?since=&wait=` | 信封 | 长轮询，语义照搬 `server.ts` 里的 `/v1/events/poll`，回复明文 `{ seq, events }` 或 `{ type:"resync", seq }`。 |

信封的传法：有请求体的接口，请求体就是 `Envelope` 的 JSON；`GET` 没有请求体，把一个明文为 `{}` 的 `req` 信封做 `JSON.stringify` 后再 base64url，放在请求头 `x-tp-env` 里。回复体是 `res` 信封的 JSON。信封校验失败一律 401 `{error:"…"}`（明文，因为没法加密），随机数重放也是 401。没获准的设备访问信封接口是 403。

"在线"：某台设备此刻有一条 `events` 长连接开着，或 60 秒内调过 `events/poll`。

本机接口（`handleLocal`）：

| 接口 | 行为 |
|---|---|
| `POST /local/hook/permission` | 请求体是钩子的标准输入原文。回 `HookReply`。决策见下表。 |
| `POST /local/control/enable` `{ on: boolean }` | 开关总开关。关的时候：卸钩子、`approvals.releaseHooks()`、断开所有事件连接。回 `panelState()`。 |
| `POST /local/control/hook` `{ on: boolean }` | 装 / 卸钩子；总开关没开时装是 400。失败把 `installHook` 的报错原样放进 `{error}`。 |
| `POST /local/control/revoke` `{ id }` | 收回一台设备的授权：删它的 `control`，断开它的事件连接（Review Focus 4）。 |

`/local/hook/permission` 的决策（对应设计 7.2）：

| 情况 | 回复 |
|---|---|
| 输入 `parseHookInput` 是 `null` | `none` |
| 总开关没开，或没有一台获准的设备在线 | `none` |
| 其他 | `approvals.add(approvalFromHook(h) 加 quiet: idleMs() < 30_000, 600_000)`，等结局 |
| 结局 `allow` / `allowSession` | `{decision:"allow"}` |
| 结局 `deny` | `{decision:"deny", message:"用户在手机上拒绝了"}` |
| 结局 `none` | `none` |
| 等的过程中请求被对方断开（`req.signal` abort） | `approvals.withdraw(id,"elsewhere")` |
| 等的过程中收到同一个 `sessionKey` 的会话事件，类型是 `resolved` / `done` / `aborted` / `failed` / `ended` | `approvals.withdrawSession(key)` |
| 等的过程中最后一台在线的获准设备掉线了 | `approvals.releaseHooks()`（Review Focus 2） |

（托管会话的判断留给第三份计划，这份里没有托管会话。）

事件：`approvals` 的 `onChange` 转成 `ControlEvent` 进一个 200 条的环形缓冲，序号从 1 递增（不持久化，小助手重启后手机会收到 resync）；总开关或某台设备的授权变了，给相关设备发 `{type:"control",enabled,granted}`。

- [ ] **Step 1: 写失败的测试**（全部用假的 `deps`：内存里的 `cfg`、可控的 `now`、可控的 `idleMs`、可编程的 `confirm`、手动触发的 `onSessionEvent`、临时文件的 `Audit`、假的 `hook`。写一个测试辅助 `phone(control, device)`，封装"带信封地调接口"和"读事件流"。）

  授权：
  - `总开关没开 → enroll 是 409`。
  - `开了 → enroll 回小助手公钥；confirm 收到的核对码等于手机自己 derive 出来的`。
  - `confirm 允许 → 轮询得到 allow，配置里这台设备有 control，save 被调过`。
  - `confirm 拒绝 → deny，配置没变；60 秒内再申请是 429`。
  - `别的设备查这个申请 id 是 404`。

  鉴权：
  - `没获准的设备调 approvals 是 403`。
  - `信封用错密钥 → 401`；`同一个信封发两次 → 第二次 401`；`时间差 3 分钟 → 401`。
  - `回复能用同一把密钥按 res 方向解开`。

  钩子决策（每一行一个测试）：
  - `总开关没开 → none`。
  - `没有设备在线 → none，并且没有登记任何待批准`。
  - `有设备在线 → 手机的事件流收到 add；手机同意 → 钩子得到 allow，事件流收到 remove/allowed，日志多一条 allow`。
  - `手机拒绝 → 钩子得到 deny 和那句 message`。
  - `idleMs 返回 5000 → approval.quiet === true；返回 60000 → 没有 quiet`。
  - `等待中触发同会话的 resolved 事件 → 钩子得到 none，事件流收到 remove/elsewhere`。
  - `等待中 abort 请求 → 待批准被撤掉`。
  - `等待中唯一在线的手机断开事件流 → 钩子很快得到 none`（Review Focus 2）。
  - `两台手机几乎同时处理 → 一个 ok:true 一个 ok:false，钩子只得到第一个的结果`（Review Focus 3）。
  - `输入是乱七八糟的东西 → none，不抛`。

  事件：
  - `since 续传：断开期间发生的 add 重连后补发`。
  - `since 太老 → 收到 resync`。
  - `poll 在有事件时立刻返回，没事件时等到 wait 再返回空`。

  本机接口：
  - `revoke 一台在线设备 → 它的事件流结束，再调 approvals 是 403；另一台设备仍能处理同一条待批准`（Review Focus 4）。
  - `关总开关 → hook.uninstall 被调，等待中的钩子得到 none`。
  - `总开关没开时装钩子 → 400`。

- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 7: 钩子子命令（`hookcli.ts`）和命令行入口

**Files:**
- Create: `helper/src/control/hookcli.ts`、`helper/test/control-hookcli.test.ts`
- Modify: `helper/src/cli.ts`

**Interfaces:**
- Consumes: `hookStdout`、`HookReply`（Task 4），`loadConfig`、`portFor`（`config.ts`）。
- Produces:

```ts
/** 读完标准输入，问本机小助手，返回要打到标准输出的东西。任何失败都返回 ""。永不抛 */
export async function runPermissionHook(stdin: string, opts?: { port?: number; env?: Record<string, string | undefined>; timeoutMs?: number /* 默认 870_000 */ }): Promise<string>;
```

`cli.ts` 新增：

- `tokenpet hook permission`：读标准输入 → `runPermissionHook` → 把结果写到标准输出 → **退出码永远是 0**。这个分支要放在 `cli.ts` 里任何会打印东西、会加载配置失败的代码之前，保证标准输出里只有钩子的回复。
- `tokenpet uninstall-hook`：调 `uninstallHook()`，打印结果。

`runPermissionHook` 的规则：`env.TOKENPET_MANAGED === "1"` → 直接 `""`（不发请求）；`POST http://127.0.0.1:<port>/local/hook/permission`，请求体是标准输入原文；回复解析成 `HookReply` 后过 `hookStdout`；连不上、超时、状态码不是 200、回复不是合法的 `HookReply` → `""`。

- [ ] **Step 1: 写失败的测试**（用 `Bun.serve({port:0})` 起假的小助手）
  - `小助手回 allow → 输出是同意那串 JSON`。
  - `回 deny → 输出带 message`。
  - `回 none → ""`。
  - `端口上没人听 → ""，不抛`。
  - `小助手回 500 → ""`；`回一段不是 JSON 的东西 → ""`；`回 {decision:"yes"} → ""`。
  - `小助手 2 秒不回，timeoutMs=100 → ""`。
  - `env.TOKENPET_MANAGED="1" → ""，并且假小助手一个请求都没收到`。
  - `端到端：用 Bun.spawn 跑 bun run src/cli.ts hook permission，标准输入喂一段 JSON，TOKENPET_PORT 指到假小助手 → 退出码 0，标准输出正好是同意那串`；端口没人听时退出码仍是 0、标准输出为空。
- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**

---

### Task 8: 接进 `server.ts` 和面板

**Files:**
- Modify: `helper/src/server.ts`、`helper/src/panel.ts`
- Test: `helper/test/control-server.test.ts`

**Interfaces:**
- Consumes: `Control`（Task 6）。
- Produces: 真实小助手上可用的全部遥控接口；面板的「遥控」分区。

`server.ts`：

- 构造 `Control`，`onSessionEvent` 接 `this.sessions.subscribe`，`hook` 接 Task 4 的三个函数，`confirm` 接 `askToControl`，`idleMs` 接 `presence.idleMs`。
- `/v1/hello` 的 `caps` 加 `"control"`。
- `authed(req)` 现在只返回布尔值；加一个 `deviceFor(req): PairedDevice | null`，`/v1/control/*` 用它拿到设备再交给 `control.handle`。
- `/local/hook/permission`、`/local/control/*` 在 `panelRoute` **之前**判断回环地址后交给 `control.handleLocal`（回环判断和外站 `Origin` 的拒绝规则照 `panel.ts` 现有的两行，抽成一个共用函数，不要抄两份）。
- `/v1/control/events` 和 `/v1/control/events/poll` 要像现有的 `/v1/events` 一样 `srv.timeout(req, 0)`。
- 退出时调 `control.stop()`。
- 启动时：如果 `cfg.control.hook` 为真且 `hookState().stale`，重新安装一次（小助手换了位置）。
- 设备被取消配对时，它的事件连接也要断。

`panel.ts`：`/local/state` 的回复加 `control: control.panelState()`；页面加「遥控」分区，照页面现有分区的写法和样式：

- 总开关 + 一句说明："让已允许的手机批准 AI 要做的操作"。
- 已配对的手机，每台显示是否已允许遥控、是否在线，已允许的有「收回」按钮。
- 开关「在手机上批准终端里的会话」，下面一行小字写钩子的状态；装了的话有「查看我们写了什么」，点开显示那条命令原文。装失败时把报错显示在这一行。
- 最近 20 条遥控日志（时间、设备名、动作的中文、工具名）。

- [ ] **Step 1: 写失败的测试**（起真实的 `Helper`：`TOKENPET_HOME` 临时目录、`TOKENPET_PORT` 随机端口、`CLAUDE_CONFIG_DIR` 临时目录；`confirm` 需要能注入，给 `Helper` 构造函数加一个可选的第二参数 `{ confirmControl? }` 只为测试用）
  - `hello 的 caps 里有 control`。
  - `没带令牌调 /v1/control → 401`。
  - `/local/control/enable 带外站 Origin → 403`。
  - `完整一圈：本机打开总开关 → 手机 enroll → 允许 → 手机连上事件流 → 往 /local/hook/permission 发一段 Bash 的钩子输入 → 手机收到 add，detail 是那条命令 → 手机同意 → 钩子那个请求得到 {decision:"allow"}`。
  - `本机打开钩子开关 → 临时 CLAUDE_CONFIG_DIR 里的 settings.json 多了我们的条目；关总开关 → 条目没了`。
  - `/local/state 里有 control 字段`。
- [ ] **Step 2～4: 确认失败 → 实现 → 全绿**　`cd helper && bun test`

---

### Task 9: 模拟手机脚本和真机走一遍

**Files:**
- Create: `helper/scripts/fake-phone.ts`
- Modify: `docs/superpowers/specs/2026-11-26-remote-control-design.md`（把验证结果补进第 4 节）、`CLAUDE.md`（结构说明加一行 `helper/src/control/`，常用命令加模拟手机那一条）

**Interfaces:**
- Consumes: `secure.ts`、真实小助手的接口。
- Produces: `bun run scripts/fake-phone.ts [--port 47699] [--auto allow|deny]`

脚本做的事：用 `/v1/pair/request` 配对（电脑上会弹配对确认框）→ 把令牌和密钥存在 `~/.tokenpet/fake-phone.json`（下次直接用）→ 没获准就 `enroll`，打印核对码，轮询到允许 → 连事件流，每来一条待批准就打印 `title` 和 `detail`，在终端里问 `同意(y) / 拒绝(n)`，`--auto` 时自动答 → 打印结果。

- [ ] **Step 1: 写脚本**
- [ ] **Step 2: 用测试端口起小助手**　`cd helper && TOKENPET_PORT=47699 TOKENPET_HOME="$TMPDIR/tp-ctl" bun run src/cli.ts serve`（用临时目录，不动真实配置）
- [ ] **Step 3: 另开一个终端跑模拟手机，走通配对和申请遥控。** 这一步会弹两个系统对话框，需要人点。**做到这里停下来，把要人配合的事报告给调用方，不要自己想办法绕过对话框。**
- [ ] **Step 4（人配合后）: 验证设计第 4 节的待验证项**，结果写回设计文档：
  - 第 1 条：钩子在等的时候在终端里手动点确认框，看钩子子命令的进程是被杀掉还是留着，小助手那边的请求有没有收到断开。
  - 第 3 条：在 Claude 桌面版和 VS Code 插件里各触发一次要批准的操作，看模拟手机有没有收到。
  - 第 6 条：从访达启动打包好的菜单栏应用时 `which("claude")` 能不能找到（这条要先 `desktop/build.sh mac`，如果构建环境不具备就写明没验）。
