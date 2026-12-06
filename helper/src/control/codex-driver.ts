// Codex 驱动（设计文档第 16.2 节）：一个托管会话起一个 `codex app-server` 子进程，
// 在它的标准输入输出上说 JSON-RPC（一行一条），翻译成统一的 AgentEvent。
// 协议以 `codex app-server generate-ts` 生成的类型为准（本机 0.169.0）。
import { CHAT_MODES, type ApprovalOutcome, type ChatMode } from "../types";
import type { ActionKind } from "../sessions/events";
import { redact } from "../sessions/privacy";
import { VERSION } from "../version";
import type { AgentDriver, AgentEvent, AgentHandle, ToolDetail } from "./agent";
import { looksLikeLoginError as looksLikeAuth } from "./describe";
import { DETAIL_MAX as LIMIT, diffHeader, diffHunks, relTo } from "./detail";
import { tr } from "../i18n";

/** 一条能收发 JSON-RPC 行的通道；真实实现是 `codex app-server` 子进程的标准输入输出 */
export interface RpcPipe {
  write(line: string): void;
  onLine(fn: (line: string) => void): void;
  onExit(fn: (reason: string) => void): void;
  kill(): void;
}

const LOGIN_HINT = () => tr("Codex 没登录，在电脑的终端里运行 codex login", "Codex isn’t signed in. Run codex login in a terminal on your computer.");
const LOCKED_HINT = () => tr("电脑上正开着这个对话，Codex 同一时间只让一个地方写", "This chat is open on your computer, and Codex only lets one place write at a time");

/**
 * Codex 的单写者锁：另一个进程已经打开了这个线程时，thread/resume 回
 * "thread <id> already has an active writer"（0.169.0 实测，code -32600）。匹配放宽一点，换个说法也认
 */
export function looksLocked(msg: string): boolean {
  return /active writer|writer lock/i.test(msg);
}
const DETAIL_MAX = 2000;
const SUMMARY_MAX = 120;
const INTERRUPT_WAIT_MS = 5_000;
const ERRORS_KEPT = 5;
const NO_DETAIL = () => tr("Codex 没有说明要做什么，建议到电脑上看一眼再决定", "Codex didn’t say what it wants to do. Check on your computer before deciding.");
const FILE_LINES_MAX = 20;
/** 记住最近几个 fileChange 条目的改动清单，批准请求按 itemId 来查 */
const FILE_ITEMS_KEPT = 20;

type Id = number | string;
type Msg = { id?: Id; method?: string; params?: any; result?: any; error?: { message?: string } };

export function makeCodexDriver(deps: {
  bin: () => string | null;
  spawn?: (bin: string, env: Record<string, string | undefined>) => RpcPipe;
  env?: Record<string, string | undefined>;
}): AgentDriver {
  const spawn = deps.spawn ?? spawnAppServer;
  return {
    tool: "codex",
    open(opts) {
      const emit = (e: AgentEvent) => {
        try {
          opts.onEvent(e);
        } catch {}
      };
      let pipe: RpcPipe | null = null;
      let dead = false; // 子进程没了、出了 fatal 或我们关掉了：不再写
      let closed = false;
      let threadId: string | null = null;
      let busy = false; // 有一轮已经发出 turn/start、还没 turn/completed
      let turnId: string | null = null;
      let turnError: string | undefined; // 这一轮 error 通知里的说明
      let turnSeq = 0; // 每发一次 turn/start 加一，迟到的旧回复靠它认出来
      let stopWaiters: (() => void)[] = []; // 已经要停、但还没拿到 turnId 时在这里等
      const queue: string[] = [];
      /** 当前选的模型和强度，下一次 turn/start 带上 */
      const model: { model?: string; effort?: string } = {
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
      };
      /** 中途换过权限模式时记下来，下一轮 turn/start 带上 approvalPolicy 和 sandboxPolicy */
      let modeOverride: ChatMode | undefined;
      const errorsSeen: string[] = []; // 判断"没登录"用，只留最近几条
      const noteError = (msg: string) => {
        errorsSeen.push(msg);
        if (errorsSeen.length > ERRORS_KEPT) errorsSeen.shift();
      };
      const releaseStop = () => {
        const ws = stopWaiters;
        stopWaiters = [];
        ws.forEach((w) => w());
      };
      let nextId = 1;
      const pending = new Map<Id, (m: Msg) => void>();
      /** fileChange 条目 id → 它的 changes；改文件的批准请求带 itemId，靠它写出改哪些文件 */
      const fileItems = new Map<string, unknown[]>();
      const noteFileItem = (it: any) => {
        if (it?.type !== "fileChange" || !Array.isArray(it.changes) || !it.changes.length) return;
        const id = String(it.id);
        fileItems.delete(id);
        fileItems.set(id, it.changes);
        while (fileItems.size > FILE_ITEMS_KEPT) fileItems.delete(fileItems.keys().next().value!);
      };

      const fatal = (reason: string, locked = false) => {
        if (dead) return;
        dead = true;
        for (const done of pending.values()) done({ error: { message: reason } });
        pending.clear();
        releaseStop();
        emit(locked ? { k: "fatal", reason, locked: true } : { k: "fatal", reason });
      };
      const write = (o: object) => {
        if (dead || !pipe) return;
        try {
          pipe.write(JSON.stringify({ jsonrpc: "2.0", ...o }));
        } catch {}
      };
      const call = (method: string, params: unknown, done: (m: Msg) => void) => {
        if (dead) return done({ error: { message: tr("Codex 已经停了", "Codex has stopped") } });
        const id = nextId++;
        pending.set(id, done);
        write({ id, method, params });
      };
      const errText = (m: Msg) => String(m.error?.message ?? tr("未知错误", "unknown error"));

      const pump = () => {
        if (dead || !threadId || busy || !queue.length) return;
        const text = queue.shift()!;
        busy = true;
        turnId = null;
        turnError = undefined;
        const seq = ++turnSeq;
        // 模型、强度、换过的权限模式每轮都带（Codex 的语义是"这一轮和之后"）；没选过就不带，跟电脑上平时一样
        const pick = {
          ...(model.model ? { model: model.model } : {}),
          ...(model.effort ? { effort: model.effort } : {}),
          ...(modeOverride ? { approvalPolicy: approvalPolicyOf(modeOverride), sandboxPolicy: sandboxPolicyOf(modeOverride) } : {}),
        };
        call("turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }], ...pick }, (m) => {
          // turn/completed 可能已经先到了、下一轮也发出去了：这是迟到的旧回复，不能动当前这一轮
          const current = !dead && busy && seq === turnSeq;
          if (m.error) {
            noteError(errText(m));
            if (!current) return;
            busy = false;
            releaseStop();
            emit({ k: "turnEnd", outcome: "failed", reason: errText(m) });
            pump();
            return;
          }
          if (!current) return;
          const id = m.result?.turn?.id;
          turnId = typeof id === "string" ? id : null;
          // 拿到 turnId 之前就说过要停：现在补发
          if (turnId && stopWaiters.length) {
            const ws = stopWaiters;
            stopWaiters = [];
            sendInterrupt(turnId).then(() => ws.forEach((w) => w()));
          }
        });
      };

      const onNotification = (method: string, p: any) => {
        if (method === "item/started" || method === "item/completed") {
          const it = p?.item;
          if (!it || typeof it !== "object") return;
          noteFileItem(it);
          if (it.type === "agentMessage") {
            // 开始时的空壳不管；完成时的全文是这一段的最终版，id 和增量的 itemId 一样
            if (method === "item/completed" && typeof it.text === "string") {
              if (it.id !== undefined && it.id !== null) emit({ k: "text", text: it.text, id: String(it.id) });
              else if (it.text) emit({ k: "text", text: it.text });
            }
            return;
          }
          const act = activityOf(it);
          if (!act) return;
          const status = method === "item/started" ? "running" : finishedStatus(it);
          emit({ k: "activity", ...act, status, id: String(it.id), ...safeDetail(it, opts.cwd, status) });
        } else if (method === "item/agentMessage/delta") {
          if (typeof p?.delta === "string" && p.delta && p?.itemId != null) emit({ k: "textDelta", id: String(p.itemId), text: p.delta });
        } else if (method === "item/commandExecution/outputDelta") {
          if (typeof p?.delta === "string" && p.delta && p?.itemId != null) emit({ k: "toolOutput", id: String(p.itemId), text: p.delta });
        } else if (method === "item/fileChange/patchUpdated") {
          // 补丁有了新内容：记下改动清单（批准请求要用），手机上那条也换成新的 diff
          if (p?.itemId == null || !Array.isArray(p?.changes)) return;
          const it = { type: "fileChange", id: p.itemId, changes: p.changes, status: "inProgress" };
          noteFileItem(it);
          const act = activityOf(it);
          if (act) emit({ k: "activity", ...act, status: "running", id: String(p.itemId), ...safeDetail(it, opts.cwd, "running") });
        } else if (method === "turn/completed") {
          const t = p?.turn ?? {};
          const reason = t.error?.message || turnError;
          busy = false;
          turnId = null;
          turnError = undefined;
          releaseStop(); // 这一轮已经结束，等着补发停止的不用再发了
          if (t.status === "interrupted") emit({ k: "turnEnd", outcome: "aborted" });
          else if (t.status === "failed") emit(reason ? { k: "turnEnd", outcome: "failed", reason } : { k: "turnEnd", outcome: "failed" });
          else emit({ k: "turnEnd", outcome: "done" });
          pump();
        } else if (method === "error") {
          // willRetry 的是 Codex 自己会重试的临时错误，不算这一轮的结局
          const msg = p?.error?.message;
          if (typeof msg === "string" && msg && p?.willRetry !== true) {
            turnError = msg;
            noteError(msg);
          }
        }
      };

      const answer = async (id: Id, a: Parameters<typeof opts.ask>[0]) => {
        let decision = "decline"; // 任何异常、不表态都只能是拒绝
        try {
          decision = decisionOf(await opts.ask(a));
        } catch {}
        write({ id, result: { decision } });
      };

      const onRequest = (id: Id, method: string, p: any) => {
        if (method === "item/commandExecution/requestApproval") {
          void answer(id, { tool: "exec_command", ...commandApproval(p), canAllowForSession: true });
        } else if (method === "item/fileChange/requestApproval") {
          const changes = fileItems.get(String(p?.itemId ?? ""));
          const files = changes ? fileLines(changes, opts.cwd) : [];
          const parts = [...files, str(p?.reason), str(p?.grantRoot) ? tr(`允许写入：${str(p?.grantRoot)}`, `Allow writes to: ${str(p?.grantRoot)}`) : ""].filter(Boolean);
          const detail = parts.length ? parts.join("\n") : tr("修改项目里的文件", "Edit files in the project");
          void answer(id, { tool: "apply_patch", kind: "edit", title: tr("要改文件", "Wants to edit files"), detail: clip(detail), canAllowForSession: true });
        } else {
          // 不回的话那一轮会一直挂着
          write({ id, error: { code: -32601, message: "Tokling 不支持这个请求" } }); // i18n-ok 回给 Codex 的，不给人看
        }
      };

      const onLine = (line: string) => {
        if (dead) return; // 关掉或出错之后，后到的行一律不管
        let m: Msg;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (!m || typeof m !== "object" || Array.isArray(m)) return;
        const hasId = typeof m.id === "number" || typeof m.id === "string";
        if (hasId && typeof m.method === "string") return onRequest(m.id!, m.method, m.params);
        if (hasId) {
          const done = pending.get(m.id!);
          pending.delete(m.id!);
          done?.(m);
          return;
        }
        if (typeof m.method === "string") onNotification(m.method, m.params);
      };

      const onExit = (reason: string) => {
        if (closed) {
          dead = true;
          return;
        }
        fatal([...errorsSeen, reason].some(looksLikeAuth) ? LOGIN_HINT() : tr(`Codex 退出了：${reason}`, `Codex exited: ${reason}`));
      };

      const sendInterrupt = (tid: string) =>
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, INTERRUPT_WAIT_MS);
          (timer as any).unref?.();
          call("turn/interrupt", { threadId, turnId: tid }, () => {
            clearTimeout(timer);
            resolve();
          });
        });

      const start = () => {
        if (!(CHAT_MODES as readonly unknown[]).includes(opts.mode)) return queueMicrotask(() => fatal(tr("不支持的权限模式", "Unsupported permission mode")));
        const bin = deps.bin();
        if (!bin) return queueMicrotask(() => fatal(tr("电脑上没找到 codex，先装好 Codex 命令行", "Couldn’t find codex on your computer. Install the Codex CLI first.")));
        try {
          pipe = spawn(bin, deps.env ?? process.env);
        } catch (e) {
          return queueMicrotask(() => fatal(tr(`Codex 没能启动：${e instanceof Error ? e.message : String(e)}`, `Codex couldn’t start: ${e instanceof Error ? e.message : String(e)}`)));
        }
        pipe.onLine(onLine);
        pipe.onExit(onExit);
        const sandbox = { approvalPolicy: approvalPolicyOf(opts.mode), sandbox: sandboxModeOf(opts.mode) };
        call("initialize", { clientInfo: { name: "tokenpet", title: "Tokling", version: VERSION }, capabilities: null }, (m) => {
          if (dead) return;
          if (m.error) return failStart(errText(m));
          write({ method: "initialized" });
          // fork：从原会话分出一份新的（原会话不动），拿到的是新 id
          const [method, params] = opts.resumeId
            ? [opts.fork ? "thread/fork" : "thread/resume", { threadId: opts.resumeId, cwd: opts.cwd, ...sandbox }]
            : ["thread/start", { cwd: opts.cwd, ...sandbox }];
          call(method as string, params, (r) => {
            if (dead) return;
            const id = r.result?.thread?.id;
            if (r.error || typeof id !== "string") return failStart(r.error ? errText(r) : tr("没拿到会话 id", "Didn’t get a session id"));
            threadId = id;
            emit({ k: "session", id });
            pump();
          });
        });
      };
      const failStart = (msg: string) => {
        noteError(msg);
        // 别的地方（电脑上的 codex、Codex 桌面端）正占着这个线程的写锁，单独标出来
        if (looksLocked(msg)) fatal(LOCKED_HINT(), true);
        else fatal(looksLikeAuth(msg) ? LOGIN_HINT() : tr(`Codex 没能开始会话：${msg}`, `Codex couldn’t start the session: ${msg}`));
        try {
          pipe?.kill();
        } catch {}
      };

      start();

      const handle: AgentHandle = {
        configure(m) {
          // 空字符串表示回到电脑上的默认：之后的 turn/start 不再带
          if (m.model !== undefined) {
            if (m.model) model.model = m.model;
            else delete model.model;
          }
          if (m.effort !== undefined) {
            if (m.effort) model.effort = m.effort;
            else delete model.effort;
          }
          if (m.mode !== undefined && (CHAT_MODES as readonly unknown[]).includes(m.mode)) {
            modeOverride = m.mode;
          }
        },
        send(text) {
          if (dead) return;
          queue.push(text);
          pump();
        },
        interrupt() {
          if (dead || !threadId || !busy) return Promise.resolve();
          if (turnId) return sendInterrupt(turnId);
          // turn/start 已经发出、还没回 turnId：记下来，拿到就补发
          return new Promise<void>((resolve) => stopWaiters.push(resolve));
        },
        close() {
          if (closed) return;
          closed = true;
          dead = true;
          for (const done of pending.values()) done({ error: { message: tr("已关闭", "Closed") } });
          pending.clear();
          releaseStop();
          try {
            pipe?.kill();
          } catch {}
        },
      };
      return handle;
    },
  };
}

function approvalPolicyOf(mode: ChatMode): "untrusted" | "on-request" | "never" {
  // 手机上的三档：每步都问 → untrusted，改文件不用问 → on-request，全部放行 → never
  if (mode === "bypass") return "never";
  return mode === "edits" ? "on-request" : "untrusted";
}

function sandboxModeOf(mode: ChatMode): "workspace-write" | "danger-full-access" {
  return mode === "bypass" ? "danger-full-access" : "workspace-write";
}

function sandboxPolicyOf(mode: ChatMode) {
  if (mode === "bypass") return { type: "dangerFullAccess" as const };
  return {
    type: "workspaceWrite" as const,
    writableRoots: [] as string[],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

function decisionOf(o: ApprovalOutcome): "accept" | "acceptForSession" | "decline" {
  if (o.decision === "allow") return "accept";
  if (o.decision === "allowSession") return "acceptForSession";
  return "decline";
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const clip = (s: string) => redact(s, DETAIL_MAX, { keepNewlines: true, keepUuid: true });
const short = (s: string) => redact(s, SUMMARY_MAX);

/** 命令类批准的标题、类型和内容。内容绝不能是空的 */
function commandApproval(p: any): { kind: ActionKind; title: string; detail: string } {
  const net = p?.networkApprovalContext;
  const host = str(net?.host);
  const netText = host ? tr(`访问网络：`, `Network access: `) + `${PROTOCOL[str(net?.protocol)] ?? (str(net?.protocol) || "net")}://${host}` : "";
  // 命令和网络上下文都有时两样都写，免得只看到其中一半就点了同意
  const detail = clip([str(p?.command) || str(p?.reason), netText].filter(Boolean).join("\n")) || NO_DETAIL();
  if (p?.kind === "writeStdin") return { kind: "shell", title: tr("要给正在运行的命令输入内容", "Wants to type into a running command"), detail };
  if (host) return { kind: "web", title: tr("要访问网络", "Wants network access"), detail };
  return { kind: "shell", title: tr("要运行命令", "Wants to run a command"), detail };
}
const PROTOCOL: Record<string, string> = { http: "http", https: "https", socks5Tcp: "socks5", socks5Udp: "socks5" };

const CHANGE_VERB = (): Record<string, string> => ({ add: tr("新建", "Add"), delete: tr("删除", "Delete"), update: tr("修改", "Edit") });

/** fileChange 的改动清单 → 每行一个"<新建|修改|删除> <相对项目的路径>"，最多 20 行 */
function fileLines(changes: unknown[], cwd: string): string[] {
  const root = cwd.replace(/[\\/]+$/, "");
  const lines: string[] = [];
  for (const c of changes as any[]) {
    const path = str(c?.path);
    if (!path) continue;
    // 协议里 kind 是 { type: "add" | "delete" | "update" }；老版本可能直接是字符串
    const k = typeof c?.kind === "string" ? c.kind : str(c?.kind?.type);
    const rel = (p: string) => (root && (p.startsWith(root + "/") || p.startsWith(root + "\\")) ? p.slice(root.length + 1) : p);
    // update 带 move_path（PatchChangeKind 里的字段）是改名 / 移动
    const moveTo = str(c?.kind?.move_path);
    lines.push(moveTo ? `${tr("移动", "Move")} ${rel(path)} → ${rel(moveTo)}` : `${CHANGE_VERB()[k] ?? tr("修改", "Edit")} ${rel(path)}`);
  }
  if (lines.length <= FILE_LINES_MAX) return lines;
  return [...lines.slice(0, FILE_LINES_MAX), tr(`…还有 ${lines.length - FILE_LINES_MAX} 个文件`, `…and ${lines.length - FILE_LINES_MAX} more files`)];
}

/** 需要在手机上显示成"正在干什么"的条目；别的类型返回 null */
export function activityOf(it: any): { kind: ActionKind; summary: string } | null {
  switch (it.type) {
    case "commandExecution":
      return { kind: "shell", summary: short(str(it.command)) };
    case "fileChange": {
      const paths = Array.isArray(it.changes) ? it.changes.map((c: any) => str(c?.path)).filter(Boolean) : [];
      return { kind: "edit", summary: short(paths.join(", ")) };
    }
    case "webSearch":
      return { kind: "web", summary: short(str(it.query)) };
    case "mcpToolCall":
      return { kind: "other", summary: short([str(it.server), str(it.tool)].filter(Boolean).join(".")) };
    default:
      return null;
  }
}

/** fileChange 的改动清单 → 统一 diff。diff 字段：update 是 @@ 块；add / delete 可能是整个文件的内容，按全加 / 全删补成 diff */
export function changesDiff(changes: unknown[], cwd: string): string {
  const parts: string[] = [];
  for (const c of changes as any[]) {
    const path = str(c?.path);
    if (!path) continue;
    const k = typeof c?.kind === "string" ? c.kind : str(c?.kind?.type);
    const op = k === "add" || k === "delete" ? k : "update";
    const move = str(c?.kind?.move_path);
    const head = diffHeader(relTo(cwd, path), op, move ? relTo(cwd, move) : undefined);
    const raw = typeof c?.diff === "string" ? c.diff.replace(/\n$/, "") : "";
    // 改动内容还没出来的修改，光一个文件头没用，等补丁更新
    if (!raw && op === "update" && !move) continue;
    let body = raw;
    if (raw && !/^(@@|---|\+\+\+|diff )/m.test(raw)) body = op === "delete" ? diffHunks(raw, "") : diffHunks("", raw);
    // 已经带了 ---/+++ 头的不再加一遍
    parts.push(/^--- /m.test(body) ? body : body ? `${head}\n${body}` : head);
  }
  return parts.join("\n");
}

/** mcpToolCall 的结果：content 里的文字块，出错时是报错 */
function mcpText(it: any): string {
  const err = str(it?.error?.message);
  if (err) return err;
  const content = it?.result?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b: any) => (b?.type === "text" && typeof b.text === "string" ? b.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** 详情算出错就不带，不能连累状态更新 */
function safeDetail(it: any, cwd: string, status: "running" | "ok" | "error" | "denied"): ToolDetail {
  try {
    return itemDetail(it, cwd, status);
  } catch {
    return {};
  }
}

/** 条目 → detail。命令：运行中靠 outputDelta 往上接，结束时 aggregatedOutput 是全量；改文件：diff；MCP：结果文字 */
export function itemDetail(it: any, cwd: string, status: "running" | "ok" | "error" | "denied"): ToolDetail {
  if (status === "denied") return {};
  const done = status !== "running";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  switch (it?.type) {
    case "commandExecution": {
      if (!done) return {};
      const out: ToolDetail = {};
      if (typeof it.aggregatedOutput === "string") Object.assign(out, { detail: it.aggregatedOutput, detailKind: "output", detailMax: LIMIT.output });
      const exitCode = num(it.exitCode);
      const durationMs = num(it.durationMs);
      if (exitCode !== undefined) out.exitCode = exitCode;
      if (durationMs !== undefined) out.durationMs = durationMs;
      return out;
    }
    case "fileChange": {
      if (status === "error") return {};
      const diff = Array.isArray(it.changes) ? changesDiff(it.changes, cwd) : "";
      return diff ? { detail: diff, detailKind: "diff", detailMax: LIMIT.diff } : {};
    }
    case "mcpToolCall": {
      if (!done) return {};
      const text = mcpText(it);
      const durationMs = num(it.durationMs);
      return {
        ...(text ? { detail: text, detailKind: status === "error" ? "output" : "text", detailMax: status === "error" ? LIMIT.output : LIMIT.other } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
    }
    default:
      return {};
  }
}

export function finishedStatus(it: any): "ok" | "error" | "denied" {
  if (it.status === "declined") return "denied";
  if (it.status === "failed") return "error";
  if (it.type === "commandExecution" && typeof it.exitCode === "number" && it.exitCode !== 0) return "error";
  return "ok";
}

/**
 * 起一个临时的 `codex app-server`，初始化后按顺序发 calls，全部回来（或出错、超时）就关掉。
 * 列模型、读配置、列历史、读会话内容用；超时、没装、没登录都以 Error 抛出
 */
export async function codexCall(
  bin: string,
  env: Record<string, string | undefined>,
  /** 固定的一串调用；也可以是函数：拿已经回来的结果决定下一个（翻页用），返回 null 就结束 */
  calls: { method: string; params: unknown }[] | ((done: unknown[]) => { method: string; params: unknown } | null),
  opts: { timeoutMs?: number; spawn?: (bin: string, env: Record<string, string | undefined>) => RpcPipe } = {},
): Promise<unknown[]> {
  const pipe = (opts.spawn ?? spawnAppServer)(bin, env);
  return new Promise<unknown[]>((resolve, reject) => {
    let done = false;
    const results: unknown[] = [];
    let i = 0;
    const finish = (err: Error | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        pipe.kill();
      } catch {}
      if (err) reject(err);
      else resolve(results);
    };
    const timer = setTimeout(() => finish(new Error(tr("Codex 没有及时回应", "Codex didn’t respond in time"))), opts.timeoutMs ?? 10_000);
    (timer as any).unref?.();
    const write = (o: object) => {
      try {
        pipe.write(JSON.stringify({ jsonrpc: "2.0", ...o }));
      } catch (e) {
        finish(e instanceof Error ? e : new Error(String(e)));
      }
    };
    const next = () => {
      let c: { method: string; params: unknown } | null | undefined;
      try {
        c = typeof calls === "function" ? calls(results) : calls[i];
      } catch (e) {
        return finish(e instanceof Error ? e : new Error(String(e)));
      }
      if (!c) return finish(null);
      write({ id: i + 1, method: c.method, params: c.params });
    };
    pipe.onLine((line) => {
      if (done) return;
      let m: Msg;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (!m || typeof m !== "object") return;
      // 服务端发来的请求（不该有）一律回不支持，免得它挂着
      if ((typeof m.id === "number" || typeof m.id === "string") && typeof m.method === "string") {
        write({ id: m.id, error: { code: -32601, message: "Tokling 不支持这个请求" } }); // i18n-ok 回给 Codex 的
        return;
      }
      if (m.id === 0) {
        if (m.error) return finish(new Error(looksLikeAuth(String(m.error.message)) ? LOGIN_HINT() : String(m.error.message ?? tr("初始化失败", "Initialization failed"))));
        write({ method: "initialized" });
        return next();
      }
      if (typeof m.id !== "number" || m.id !== i + 1) return;
      if (m.error) {
        const msg = String(m.error.message ?? tr("未知错误", "unknown error"));
        return finish(new Error(looksLikeAuth(msg) ? LOGIN_HINT() : msg));
      }
      results.push(m.result);
      i++;
      next();
    });
    pipe.onExit((reason) => finish(new Error(looksLikeAuth(reason) ? LOGIN_HINT() : tr(`Codex 退出了：${reason}`, `Codex exited: ${reason}`))));
    write({ id: 0, method: "initialize", params: { clientInfo: { name: "tokenpet", title: "Tokling", version: VERSION }, capabilities: null } });
  });
}

/** 真起 `codex app-server`。stderr 不进小助手的标准输出，只留最后几行放进退出原因，用来判断"没登录" */
function spawnAppServer(bin: string, env: Record<string, string | undefined>): RpcPipe {
  const proc = Bun.spawn([bin, "app-server"], { stdin: "pipe", stdout: "pipe", stderr: "pipe", env, windowsHide: true });
  const lineFns: ((l: string) => void)[] = [];
  const tail: string[] = [];
  const readLines = async (stream: ReadableStream<Uint8Array>, fn: (l: string) => void) => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for await (const chunk of stream) {
        buf += dec.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (line) fn(line);
        }
      }
    } catch {}
    if (buf.trim()) fn(buf.trim());
  };
  const out = readLines(proc.stdout, (l) => lineFns.forEach((f) => f(l)));
  const err = readLines(proc.stderr, (l) => {
    tail.push(l);
    if (tail.length > 5) tail.shift();
  });
  return {
    write(line) {
      proc.stdin.write(line + "\n");
      proc.stdin.flush();
    },
    onLine: (fn) => void lineFns.push(fn),
    onExit(fn) {
      void Promise.all([proc.exited, out, err]).then(([code]) => {
        const last = tail.length ? `：${redact(tail.join(" "), 300)}` : "";
        fn(tr(`退出码 ${code}`, `exit code ${code}`) + last.replace(/^：/, tr("：", ": ")));
      });
    },
    kill: () => proc.kill(),
  };
}
