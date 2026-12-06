// ACP（Agent Client Protocol）协议层：起 `agy acp` 这类走标准输入输出的 ACP 服务、完成 initialize，
// 再把 ACP 的工具类别、状态、结束原因、工具内容、错误翻译成小助手现有的格式。
// 设计见 docs/superpowers/specs/2026-11-27-antigravity-acp-design.md 第 4.1、4.3 节。
// 协议收发用官方库 @agentclientprotocol/sdk 的稳定入口（ACP v1），不用 /unstable、/experimental。
import { toolDef, type ToolDef } from "./registry";
import { client, ndJsonStream, PROTOCOL_VERSION, RequestError, type AgentApp } from "@agentclientprotocol/sdk";
import { redact } from "../sessions/privacy";
import { TOOL_NAME, type ActionKind, type ChatMode, type Tool } from "../types";
import { VERSION } from "../version";
import type { ToolDetail } from "./agent";
import { COMMAND } from "./bins";
import { activityText } from "./chats";
import { looksLikeLoginError } from "./describe";
import { relTo, unifiedDiff } from "./detail";
import type { HistItem } from "./history";
import { tr } from "../i18n";

export interface AcpToolConfig {
  tool: Tool;
  bin: () => string | null;
  args: string[]; // Antigravity: ["acp"]
  env: Record<string, string | undefined>;
  modes: { ask: string; edits: string; bypass?: string }; // Antigravity: { ask: "default", edits: "accept-edits", bypass: "auto" }
  /** configOptions 里模型、思考强度那两项的 id */
  modelConfigId?: string; // 不给按 "model"
  effortConfigId?: string; // 不给按 "thought_level"
  /** prompt 返回后再等多久收尾，毫秒，不给按 0 */
  finalizeDelayMs?: number;
  /** allow_always 会长期生效：不给“本会话都允许” */
  allowAlwaysPersistent?: boolean;
  /** edits 档自动同意改文件的批准 */
  autoApproveEdits?: boolean;
  /** 起进程到建好会话要多久（毫秒），没有按默认时限 */
  startupMs?: number;
}

/** 按登记表里的一项拼 ACP 配置。env 由调用方给（PATH 用 augmentedPath()），登记表里的环境变量叠在上面 */
export function acpConfig(def: ToolDef, bin: () => string | null, env: Record<string, string | undefined>): AcpToolConfig {
  const a = def.acp;
  if (!a) throw new Error(`${def.id} 不是 ACP 工具`); // i18n-ok 只进日志
  return {
    tool: def.id,
    bin,
    args: a.args,
    env: { ...env, ...(a.env ?? {}) },
    modes: a.modes,
    modelConfigId: a.modelConfigId ?? "model",
    effortConfigId: a.effortConfigId ?? "thought_level",
    finalizeDelayMs: a.finalizeDelayMs ?? 0,
    allowAlwaysPersistent: a.allowAlwaysPersistent ?? false,
    autoApproveEdits: a.autoApproveEdits ?? false,
    ...(a.startupMs ? { startupMs: a.startupMs } : {}),
  };
}

/**
 * Antigravity 的配置。env 由调用方给（PATH 用 augmentedPath()），这里只加两个开关：
 * 强制文件存储（T3 Code 的做法，实测和不加列出的是同一批会话）、不自动更新。
 * 不设 GEMINI_HOME、不加 --gemini-dir：直接用用户自己的 ~/.gemini，共用登录和历史
 */
export function antigravityConfig(bin: () => string | null, env: Record<string, string | undefined>): AcpToolConfig {
  return acpConfig(toolDef("antigravity")!, bin, env);
}

/** 一个连上的 agy acp 进程。spawn 可注入：测试里换成进程内的假 agent（SDK 的 agent() 应用） */
export interface AcpLink {
  request<T = any>(method: string, params: unknown): Promise<T>;
  notify(method: string, params: unknown): Promise<void>;
  /** 进程退出时 resolve，带 stderr 尾部（最多 2KB）；假 agent 永不 resolve */
  exited: Promise<string>;
  /** initialize 的返回（能力、登录方式） */
  init?: any;
  close(): void;
}

export interface AcpHandlers {
  onUpdate: (u: any /* schema.SessionUpdate */) => void;
  onPermission: (p: any /* schema.RequestPermissionRequest */) => Promise<any /* RequestPermissionResponse */>;
}

/** 起进程、连上、完成 initialize 后返回 */
export type AcpConnect = (cfg: AcpToolConfig, cwd: string, h: AcpHandlers) => Promise<AcpLink>;

/** 起出来的子进程：字节流的标准输入输出，exited 在退出时 resolve 成“退出码 N：stderr 尾部” */
export interface AcpProc {
  stdin: WritableStream<Uint8Array>;
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<string>;
  kill(): void;
}

export type AcpSpawn = (bin: string, args: string[], env: Record<string, string | undefined>, cwd: string) => AcpProc;

/**
 * 进程退出导致的报错（握手时就退了、建会话时退了）。reason 是“退出码 N：stderr 尾部”，
 * 只用来拼报错文字；登录判断不看它（agy 的启动日志里常有 OAuth 之类的字样），只认几句明确说没登录的
 */
export class AcpExitError extends Error {
  constructor(
    prefix: string,
    readonly reason: string,
  ) {
    super(`${prefix}：${reason}`);
  }
}

/** stderr 里明确说没登录的几种说法：进程没登录就直接退出、不回 RPC 错误时的兜底 */
const EXIT_LOGIN_RE = /not logged in|authentication required|please (?:log|sign) ?in|login required/i;
/** JSON-RPC 错误里说没授权的几种说法 */
const UNAUTHORIZED_RE = /auth_required|unauthori[sz]ed|unauthenticated|not authenticated|auth(?:entication)? (?:failed|error|expired)/i;

/** 进程退出的原因里是不是明确说了没登录 */
export function exitLooksLikeLogin(reason: string): boolean {
  return EXIT_LOGIN_RE.test(reason);
}

/** ACP 规定的“需要认证”错误码 */
const AUTH_REQUIRED_CODE = -32000;

/** stderr 留多长 */
const STDERR_TAIL = 2048;
/** 握手（initialize）最多等多久；冷启动的 agy、grok 要几秒，留足余量 */
const INIT_TIMEOUT_MS = 30_000;

/** 我们不替 agent 读写文件、不开终端：initialize 时如实声明 */
const CLIENT_CAPABILITIES = { fs: { readTextFile: false, writeTextFile: false }, terminal: false };

/**
 * deps.spawn 换掉起子进程；deps.target 是进程内的 agent 应用（只给测试用），给了就不起进程，直接接上它
 */
export function makeConnectAcp(deps: { spawn?: AcpSpawn; target?: unknown /* AgentApp，测试用 */; initTimeoutMs?: number }): AcpConnect {
  const spawn = deps.spawn ?? spawnAcp;
  const initMs = deps.initTimeoutMs ?? INIT_TIMEOUT_MS;
  return async (cfg, cwd, h) => {
    const app = client({ name: "tokenpet" })
      .onNotification("session/update", (cx) => {
        try {
          h.onUpdate(cx.params.update);
        } catch {}
      })
      .onRequest("session/request_permission", async (cx) => {
        try {
          return await h.onPermission(cx.params);
        } catch {
          // 批准流程自己出错了：按取消回，别让 agent 一直等
          return { outcome: { outcome: "cancelled" } };
        }
      })
      // 读写文件、终端等其他客户端请求一律回“不支持”
      .onRequest("*", (cx) => {
        throw RequestError.methodNotFound(cx.method);
      });

    let proc: AcpProc | null = null;
    let conn: ReturnType<typeof app.connect>;
    if (deps.target) {
      conn = app.connect(deps.target as AgentApp);
    } else {
      const bin = cfg.bin();
      if (!bin) throw new Error(tr(`电脑上没找到 ${COMMAND[cfg.tool]}，先装好 ${TOOL_NAME[cfg.tool]} 命令行`, `Couldn’t find ${COMMAND[cfg.tool]} on your computer. Install the ${TOOL_NAME[cfg.tool]} CLI first.`));
      proc = spawn(bin, cfg.args, cfg.env, cwd);
      conn = app.connect(ndJsonStream(proc.stdin, proc.stdout));
    }
    // 假 agent 永不退出
    const exited: Promise<string> = proc ? proc.exited : new Promise<string>(() => {});
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      try {
        conn.close();
      } catch {}
      try {
        proc?.kill();
      } catch {}
    };
    // 握手时进程就没了：报错带上退出原因。这个回调要比下面“关掉连接”的先注册，同一个 promise 的回调按注册顺序跑
    const exitedEarly = exited.then((reason) => {
      throw new AcpExitError(tr(`${TOOL_NAME[cfg.tool]} 没能启动`, `${TOOL_NAME[cfg.tool]} couldn’t start`), reason);
    });
    exitedEarly.catch(() => {});
    // 进程没了：关掉连接，还在等的请求都会失败
    void exited.then((reason) => {
      try {
        conn.close(new Error(tr(`${TOOL_NAME[cfg.tool]} 退出了：${reason}`, `${TOOL_NAME[cfg.tool]} exited: ${reason}`)));
      } catch {}
    });

    let init: any;
    let initTimer: ReturnType<typeof setTimeout> | undefined;
    // 握手一直不回（进程卡住）：到时间报错，下面的 close() 会杀掉进程，免得留下孤儿进程
    const initTimeout = new Promise<never>((_, rej) => {
      initTimer = setTimeout(() => rej(new Error(tr(`${TOOL_NAME[cfg.tool]} 没有及时回应`, `${TOOL_NAME[cfg.tool]} didn’t respond in time`))), initMs);
      (initTimer as any).unref?.();
    });
    initTimeout.catch(() => {});
    try {
      init = await Promise.race([
        conn.agent.request("initialize", {
          protocolVersion: PROTOCOL_VERSION,
          clientCapabilities: CLIENT_CAPABILITIES,
          clientInfo: { name: "tokenpet", version: VERSION },
        }),
        exitedEarly,
        initTimeout,
      ]);
    } catch (e) {
      close();
      throw e;
    } finally {
      clearTimeout(initTimer);
    }

    return {
      request: <T = any>(method: string, params: unknown) => conn.agent.request<T>(method, params),
      notify: (method: string, params: unknown) => conn.agent.notify(method, params),
      exited,
      close,
      init,
    };
  };
}

/** 真实现：起子进程 + ndJsonStream + client() */
export const connectAcp: AcpConnect = makeConnectAcp({});

/** 用 Bun.spawn 起子进程；Windows 上 .cmd / .bat 要经 cmd 才能跑（同 bins.ts） */
function spawnAcp(bin: string, args: string[], env: Record<string, string | undefined>, cwd: string): AcpProc {
  const cmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin) ? ["cmd", "/c", bin, ...args] : [bin, ...args];
  const p = Bun.spawn(cmd, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  let tail = "";
  const err = (async () => {
    const dec = new TextDecoder();
    try {
      for await (const chunk of p.stderr) {
        tail = (tail + dec.decode(chunk, { stream: true })).slice(-STDERR_TAIL);
      }
    } catch {}
  })();
  // Bun 的 stdin 是 FileSink，包成 WritableStream 给 ndJsonStream
  const stdin = new WritableStream<Uint8Array>({
    write(chunk) {
      try {
        p.stdin.write(chunk);
        p.stdin.flush();
      } catch {}
    },
    close() {
      try {
        p.stdin.end();
      } catch {}
    },
  });
  const exited = Promise.all([p.exited, err]).then(([code]) => {
    const t = tail.trim();
    return t ? tr(`退出码 ${code}：${t}`, `exit code ${code}: ${t}`) : tr(`退出码 ${code}`, `exit code ${code}`);
  });
  return { stdin, stdout: p.stdout, exited, kill: () => p.kill() };
}

// ───────── 翻译 ─────────

/** ACP 的工具类别 → 小助手的动作类别 */
export function acpKind(kind: string | undefined): ActionKind {
  switch (kind) {
    case "edit":
    case "delete":
    case "move":
      return "edit";
    case "execute":
      return "shell";
    case "read":
      return "read";
    case "search":
      return "search";
    case "fetch":
      return "web";
    default:
      return "other";
  }
}

/** ACP 的工具状态 → activity 的状态；没给状态的按还在跑算 */
export function acpStatus(status: string | undefined): "running" | "ok" | "error" {
  if (status === "completed") return "ok";
  if (status === "failed") return "error";
  return "running";
}

/**
 * 工具调用的内容（tool_call / tool_call_update / 权限请求里的 toolCall）→ 工具详情。
 * diff 转统一 diff；文字内容按输出算（读文件、搜索、网页这几类按读到的内容算）。
 * 终端（terminal）内容只有 id，我们没开终端能力，拿不到输出，跳过
 */
export function acpDetail(toolCall: any, cwd = ""): ToolDetail {
  const content: any[] = Array.isArray(toolCall?.content) ? toolCall.content : [];
  const diffs: string[] = [];
  const texts: string[] = [];
  for (const c of content) {
    if (c?.type === "diff" && typeof c.path === "string") {
      const oldText = typeof c.oldText === "string" ? c.oldText : null;
      const newText = typeof c.newText === "string" ? c.newText : "";
      diffs.push(unifiedDiff(relTo(cwd, c.path), oldText ?? "", newText, oldText === null ? "add" : "update"));
    } else if (c?.type === "content" && c.content?.type === "text" && typeof c.content.text === "string") {
      texts.push(c.content.text);
    }
  }
  if (diffs.length) return { detail: diffs.join("\n"), detailKind: "diff" };
  if (texts.length) {
    const k = acpKind(toolCall?.kind);
    return { detail: texts.join("\n"), detailKind: k === "read" || k === "search" || k === "web" ? "text" : "output" };
  }
  return {};
}

/** session/prompt 返回的结束原因 → turnEnd */
export function stopOutcome(stopReason: string): { outcome: "done" | "aborted" | "failed"; reason?: string } {
  switch (stopReason) {
    case "end_turn":
      return { outcome: "done" };
    case "cancelled":
      return { outcome: "aborted" };
    case "max_tokens":
      return { outcome: "failed", reason: tr("回复太长，到了输出上限", "The reply hit the output limit") };
    case "max_turn_requests":
      return { outcome: "failed", reason: tr("这一轮调用工具的次数到了上限", "This turn hit the tool call limit") };
    case "refusal":
      return { outcome: "failed", reason: tr("AI 拒绝了这个请求", "The AI refused this request") };
    default:
      return { outcome: "failed", reason: tr(`这一轮意外结束了（${stopReason || "没有原因"}）`, `This turn ended unexpectedly (${stopReason || "no reason given"})`) };
  }
}

/** 报错的原文：Error、JSON-RPC 错误（message + data）、字符串都认 */
function errMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e && typeof e === "object") {
    const o = e as { message?: unknown; data?: unknown };
    const msg = typeof o.message === "string" ? o.message : "";
    let data = "";
    if (o.data !== undefined && o.data !== null) {
      try {
        data = typeof o.data === "string" ? o.data : JSON.stringify(o.data);
      } catch {}
    }
    const s = [msg, data].filter(Boolean).join(" ");
    if (s) return s;
  }
  return String(e);
}

/**
 * 是不是没登录：JSON-RPC 错误只看错误码和 message（不看 data）；
 * 进程退出的报错只认 stderr 里明确说没登录的几句
 */
function isLoginError(e: unknown): boolean {
  if (e instanceof AcpExitError) return exitLooksLikeLogin(e.reason);
  // 只认明确说没登录 / 没授权的话；单个 "auth" 太宽，崩溃日志里带 OAuth 字样也会被误报成没登录
  const said = (s: string) => EXIT_LOGIN_RE.test(s) || UNAUTHORIZED_RE.test(s) || looksLikeLoginError(s);
  if (typeof e === "string") return said(e);
  if (e && typeof e === "object") {
    const o = e as { code?: unknown; message?: unknown };
    if (o.code === AUTH_REQUIRED_CODE) return true;
    return said(typeof o.message === "string" ? o.message : "");
  }
  return false;
}

/**
 * 报错转成给手机看的话；没登录单独认出来。
 * text 是整句（带工具名，fatal 直接用）；detail 只是原因（一轮的 turnEnd 用，chats.ts 会再加“出错了：”）
 */
export function acpErrorText(tool: Tool, e: unknown): { text: string; login: boolean; detail: string } {
  if (isLoginError(e)) {
    // 登录要跑专门的子命令（grok login、agent login）就照登记表说；打开一次就能登录的（agy）还是原来的说法
    const lc = toolDef(tool)?.loginCommand;
    const text = lc && lc !== COMMAND[tool]
      ? toolDef(tool)!.loginHint()
      : tr(`电脑上的 ${TOOL_NAME[tool]} 还没登录，先在电脑上打开一次 ${COMMAND[tool]} 登录`, `${TOOL_NAME[tool]} isn’t signed in on your computer. Open ${COMMAND[tool]} there once to sign in.`);
    return { text, login: true, detail: text };
  }
  const detail = redact(errMessage(e), 300);
  return { text: tr(`${TOOL_NAME[tool]} 出错了：${detail}`, `${TOOL_NAME[tool]} error: ${detail}`), login: false, detail };
}

/** 一段文字内容块里的字 */
function chunkText(u: any): string {
  return u?.content?.type === "text" && typeof u.content.text === "string" ? u.content.text : "";
}

/**
 * 一串 session/update（重放的历史或一轮的输出）→ 历史条目，从旧到新。
 * 连续的 user_message_chunk 合成一条 user，连续的 agent_message_chunk 合成一条 assistant，
 * 思考过程丢掉；同一 toolCallId 合成一条 activity（以最后的状态为准，摘要用 title），
 * 历史里没收尾的工具按 ok 算（同 Codex）。withDetail 时带工具详情
 */
export function acpHistItems(updates: any[], opts: { withDetail?: boolean; cwd?: string } = {}): HistItem[] {
  type Tc = { kind?: string; title?: string; status?: string; content?: any[] };
  const out: (HistItem | { tc: Tc })[] = [];
  const calls = new Map<string, Tc>();
  // 正在拼的那条文字：遇到别的更新就断开
  let open: { role: "user" | "assistant"; parts: string[] } | null = null;
  const flush = () => {
    if (open) {
      const text = open.parts.join("");
      if (text.trim()) out.push({ role: open.role, text });
    }
    open = null;
  };
  for (const u of updates ?? []) {
    const t = u?.sessionUpdate;
    if (t === "user_message_chunk" || t === "agent_message_chunk") {
      const role = t === "user_message_chunk" ? "user" : "assistant";
      if (open?.role !== role) {
        flush();
        open = { role, parts: [] };
      }
      open.parts.push(chunkText(u));
    } else if (t === "tool_call" || t === "tool_call_update") {
      const id = typeof u.toolCallId === "string" ? u.toolCallId : "";
      let tc = calls.get(id);
      if (!tc) {
        flush();
        tc = {};
        if (id) calls.set(id, tc);
        out.push({ tc });
      }
      if (typeof u.kind === "string") tc.kind = u.kind;
      if (typeof u.title === "string") tc.title = u.title;
      if (typeof u.status === "string") tc.status = u.status;
      if (Array.isArray(u.content)) tc.content = u.content;
    } else if (t === "agent_thought_chunk") {
      // 思考过程不给手机看，也不打断正在拼的回复
    } else {
      // session_info_update、usage_update 等不转，也不打断
    }
  }
  flush();
  return out.map((it) => {
    if (!("tc" in it)) return it;
    const tc = it.tc;
    const kind = acpKind(tc.kind);
    const status = acpStatus(tc.status) === "error" ? "error" : "ok";
    const item: HistItem = { role: "activity", text: activityText(kind, tc.title ?? "", status), kind, status };
    return opts.withDetail ? { ...item, ...acpDetail(tc, opts.cwd ?? "") } : item;
  });
}
