// 电脑上两家的全部历史会话（对话第三版 contract-2.md 第 1、3 节），只读：
// Claude 用 SDK 的 listSessions / getSessionMessages，Codex 用 app-server 的 thread/list / thread/turns/list。
// 列表缓存 60 秒，过期了先给旧的、后台再扫；第一次还没扫完就先给空的（项目清单照样有 RecentDirs 和追踪器那两路）。
// 这里绝不往 ~/.claude、~/.codex 写东西
import { getSessionInfo as sdkGetInfo, getSessionMessages as sdkGetMessages, listSessions as sdkListSessions } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { TOOL_NAME, TOOLS, type ActionKind, type ChatItem, type Tool } from "../types";
import type { ToolDetail } from "./agent";
import { activityText } from "./chats";
import { connectAcp, acpHistItems, type AcpConnect, type AcpHandlers, type AcpLink, type AcpToolConfig } from "./acp";
import { toolDetail } from "./claude-driver";
import { activityOf, codexCall, finishedStatus, itemDetail, type RpcPipe } from "./codex-driver";
import { describeTool } from "./describe";
import { finishDetail } from "./detail";
import { tr } from "../i18n";

export interface HistSession {
  tool: Tool;
  id: string;
  cwd: string;
  /** 最后改动的时间（毫秒） */
  updatedAt: number;
  /** 第一条用户消息（原文，没截断） */
  title: string;
  /** 会话文件在哪（Codex 的 thread/list 给；只在电脑这边用，判断文件改没改） */
  path?: string;
}

/** 接过来时放在聊天记录开头的一条上文 */
export type PrefaceItem = Pick<ChatItem, "role" | "text" | "kind" | "status">;

/**
 * 电脑会话转出来的一条（还没编号）：detail 是原文，路径替换和截断在 History.items 里统一做。
 * 接着聊的上文和"最近的对话"接口共用这一种
 */
export type HistItem = PrefaceItem & ToolDetail & { atMs?: number };

/** GET /v1/control/history/{key}/items 的一页 */
export interface HistPage {
  items: ChatItem[];
  total: number;
  /** 前面还有更早的 */
  more: boolean;
}

export const HISTORY_TTL_MS = 60_000;
/** 上文最多放这么多条 */
export const PREFACE_MAX = 60;
const TEXT_MAX = 20_000;
const SUMMARY_MAX = 200;
/** Codex 翻页列历史最多翻几页（每页 100 个）、最早到多久以前 */
const CODEX_PAGES = 10;
const CODEX_SINCE_MS = 31 * 24 * 3600e3;
/** 上文取最近几轮（Codex 按轮取） */
const CODEX_TURNS = 30;

/** 最近的对话一页默认几条、最多几条 */
export const ITEMS_PAGE = 40;
export const ITEMS_PAGE_MAX = 100;
/** 整个会话转好的条目缓存多久：文件没改（版本一样）时 60 秒内不重新解析；拿不到版本只缓存 10 秒 */
export const ITEMS_TTL_MS = 60_000;
const ITEMS_TTL_UNVERSIONED_MS = 10_000;
/** 最多缓存几个会话 */
const ITEMS_CACHE_MAX = 8;
/** "最近的对话"里 AI 回复留多长（全文，只防极端情况） */
const FULL_TEXT_MAX = 60_000;
/** 一个会话最多转出多少条（太老的不要） */
const ITEMS_MAX = 3_000;

type Lister = () => Promise<HistSession[]>;
type Reader = (id: string, cwd: string) => Promise<PrefaceItem[]>;
/** 读整个会话（带工具详情），从旧到新 */
type Transcriber = (id: string, cwd: string) => Promise<HistItem[]>;
/** 会话文件的版本（修改时间 + 大小之类）；拿不到给 null */
type Versioner = (id: string, cwd: string, path?: string) => Promise<string | null>;

/** 会话被压缩过：摘要不当成用户说的话，换成一句提示 */
export const COMPACTED = "前面的对话被压缩成了摘要"; // i18n-ok 英文见 compacted
const compacted = () => tr(COMPACTED, "Earlier messages were compacted into a summary");

export class History {
  private data = new Map<Tool, HistSession[]>();
  private at = new Map<Tool, number>();
  private inflight = new Map<Tool, Promise<void>>();

  constructor(
    private readonly deps: {
      list: Partial<Record<Tool, Lister>>;
      read?: Partial<Record<Tool, Reader>>;
      /** 最近的对话：读整个会话、看文件版本 */
      transcript?: Partial<Record<Tool, Transcriber>>;
      version?: Partial<Record<Tool, Versioner>>;
      /** 用户目录，detail 里的路径替换成 ~ 用；测试可以换 */
      home?: string;
      now?: () => number;
      ttlMs?: number;
    },
  ) {}

  /** `工具:id` → 转好编号的全部条目；Map 的顺序就是最近用过的顺序 */
  private itemCache = new Map<string, { ver: string | null; at: number; items: ChatItem[] }>();
  private itemInflight = new Map<string, Promise<ChatItem[]>>();

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** 马上返回缓存（可能是空的）；过期或没扫过就在后台扫一遍 */
  sessions(tool?: Tool): HistSession[] {
    const tools: Tool[] = tool ? [tool] : [...TOOLS];
    const out: HistSession[] = [];
    for (const t of tools) {
      if (!this.inflight.has(t) && this.now() - (this.at.get(t) ?? -Infinity) >= (this.deps.ttlMs ?? HISTORY_TTL_MS)) void this.load(t);
      out.push(...(this.data.get(t) ?? []));
    }
    return out;
  }

  /** 扫一遍（两家并行）。已经在扫的等它扫完 */
  async refresh(tool?: Tool): Promise<void> {
    const tools: Tool[] = tool ? [tool] : [...TOOLS];
    await Promise.all(tools.map((t) => this.inflight.get(t) ?? this.load(t)));
  }

  /** 这个工具扫过没有（不管成没成功） */
  loaded(tool: Tool): boolean {
    return this.at.has(tool);
  }

  /** 还没扫过就等第一次扫完，最多等 ms 毫秒；扫过了马上返回 */
  async ensure(tool: Tool, ms: number): Promise<void> {
    if (this.loaded(tool)) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.refresh(tool), new Promise<void>((r) => (t = setTimeout(r, ms)))]);
    if (t) clearTimeout(t);
  }

  find(tool: Tool, id: string): HistSession | undefined {
    return this.data.get(tool)?.find((s) => s.id === id);
  }

  /** 这个会话最近的内容，最多 60 条；读不出来就是空的 */
  async preface(tool: Tool, id: string, cwd: string): Promise<PrefaceItem[]> {
    const r = this.deps.read?.[tool];
    if (!r) return [];
    try {
      const items = await r(id, cwd);
      return items.slice(-PREFACE_MAX);
    } catch (e) {
      console.error("读电脑上的会话内容出错：", e instanceof Error ? e.message : e);
      return [];
    }
  }

  /** 有没有"最近的对话"可读 */
  canTranscribe(tool: Tool): boolean {
    return !!this.deps.transcript?.[tool];
  }

  /**
   * 电脑会话最近的对话（只读）：before 之前（不含）最近 limit 条，按 n 从旧到新。
   * n 是这条在整个会话里的位置（从 1 起），往前翻就把这一页第一条的 n 当 before 传回来。
   * 读出错往外抛
   */
  async items(tool: Tool, id: string, cwd: string, opts: { limit?: number; before?: number } = {}): Promise<HistPage> {
    const all = await this.allItems(tool, id, cwd);
    const limit = Math.max(1, Math.min(ITEMS_PAGE_MAX, Math.floor(opts.limit ?? ITEMS_PAGE)));
    const end = opts.before !== undefined ? Math.max(0, Math.min(all.length, opts.before - 1)) : all.length;
    const start = Math.max(0, end - limit);
    return { items: all.slice(start, end), total: all.length, more: start > 0 };
  }

  private async allItems(tool: Tool, id: string, cwd: string): Promise<ChatItem[]> {
    const t = this.deps.transcript?.[tool];
    if (!t) return [];
    const k = `${tool}:${id}`;
    const ver = await this.versionOf(tool, id, cwd);
    const hit = this.itemCache.get(k);
    const ttl = ver === null ? ITEMS_TTL_UNVERSIONED_MS : ITEMS_TTL_MS;
    if (hit && hit.ver === ver && this.now() - hit.at < ttl) {
      // 挪到最后，算最近用过
      this.itemCache.delete(k);
      this.itemCache.set(k, hit);
      return hit.items;
    }
    // 同一个会话同时来几个请求只解析一遍
    const running = this.itemInflight.get(k);
    if (running) return running;
    const p = (async () => {
      const raw = await t(id, cwd);
      const items = numberItems(raw.slice(-ITEMS_MAX), cwd, this.deps.home ?? homedir());
      this.itemCache.delete(k);
      this.itemCache.set(k, { ver, at: this.now(), items });
      while (this.itemCache.size > ITEMS_CACHE_MAX) this.itemCache.delete(this.itemCache.keys().next().value!);
      return items;
    })().finally(() => this.itemInflight.delete(k));
    this.itemInflight.set(k, p);
    return p;
  }

  private async versionOf(tool: Tool, id: string, cwd: string): Promise<string | null> {
    const v = this.deps.version?.[tool];
    if (!v) return null;
    try {
      return await v(id, cwd, this.find(tool, id)?.path);
    } catch {
      return null;
    }
  }

  private load(tool: Tool): Promise<void> {
    const f = this.deps.list[tool];
    const p = (async () => {
      try {
        if (f) {
          const list = await f();
          this.data.set(tool, list.filter((s) => s && s.id && s.cwd && Number.isFinite(s.updatedAt)));
        }
      } catch (e) {
        // 扫失败了留着上次的，等下次过期再试
        console.error(`读 ${tool} 历史会话出错：`, e instanceof Error ? e.message : e);
      }
      this.at.set(tool, this.now());
    })().finally(() => this.inflight.delete(tool));
    this.inflight.set(tool, p);
    return p;
  }
}

// ───────── Claude ─────────

export function claudeLister(deps: { list?: typeof sdkListSessions } = {}): Lister {
  const list = deps.list ?? sdkListSessions;
  return async () => {
    // 带上无界面的（claude -p、SDK 起的）：它们也是电脑上的会话，也能接着聊
    const all = await list({ includeProgrammatic: true });
    const out: HistSession[] = [];
    for (const s of all ?? []) {
      if (!s?.sessionId || !s.cwd) continue;
      out.push({ tool: "claude", id: s.sessionId, cwd: s.cwd, updatedAt: s.lastModified, title: s.firstPrompt || s.customTitle || s.summary || "" });
    }
    return out;
  };
}

type ClaudeMsg = { type?: string; message?: unknown; timestamp?: unknown; isCompactSummary?: unknown; is_meta?: unknown; parent_tool_use_id?: unknown };

/** 被拒绝的调用，SDK 回的 tool_result 是 is_error 加这些话 */
const CLAUDE_DENIED = /The user doesn't want to proceed|tool use was rejected|Permission to use \S+ (?:has been|was) denied/i;

/**
 * Claude 的会话消息 → 对话条目：用户说的、AI 回复的文字、工具调用（一行摘要 + 状态，withDetail 时带工具结果）。
 * 接着聊的上文和"最近的对话"共用
 */
export function claudeItems(messages: ClaudeMsg[], opts: { cwd?: string; withDetail?: boolean; textMax?: number } = {}): HistItem[] {
  const out: HistItem[] = [];
  const max = opts.textMax ?? TEXT_MAX;
  /** tool_use 的 id → 那一条和调用参数，tool_result 回来时补状态和详情 */
  const calls = new Map<string, { item: HistItem; name: string; input: Record<string, unknown>; summary: string }>();
  for (const m of messages ?? []) {
    if (!m || m.parent_tool_use_id) continue;
    const content = (m.message as { content?: unknown } | undefined)?.content;
    const atMs = typeof m.timestamp === "string" ? Date.parse(m.timestamp) : NaN;
    const at = Number.isFinite(atMs) ? { atMs } : {};
    if (m.type === "user") {
      if (m.isCompactSummary === true) {
        out.push({ role: "system", text: compacted(), ...at });
        continue;
      }
      if (m.is_meta === true) continue;
      if (typeof content === "string") pushUser(out, content, max, at);
      else if (Array.isArray(content)) {
        for (const b of content) {
          if (b?.type === "text" && typeof b.text === "string") pushUser(out, b.text, max, at);
          else if (b?.type === "tool_result" && typeof b.tool_use_id === "string") {
            const c = calls.get(b.tool_use_id);
            if (!c) continue;
            calls.delete(b.tool_use_id);
            const isError = b.is_error === true;
            const denied = isError && CLAUDE_DENIED.test(typeof b.content === "string" ? b.content : JSON.stringify(b.content ?? ""));
            const status = denied ? "denied" : isError ? "error" : "ok";
            c.item.status = status;
            c.item.text = activityText(c.item.kind!, c.summary, status);
            if (opts.withDetail && !denied) {
              try {
                Object.assign(c.item, toolDetail(c.name, c.input, b.content, isError, opts.cwd ?? ""));
              } catch {
                // 详情算不出来就只有一行摘要
              }
            }
          }
        }
      }
    } else if (m.type === "assistant" && Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) out.push({ role: "assistant", text: clip(b.text, max), ...at });
        else if (b?.type === "tool_use" && typeof b.name === "string") {
          const input = b.input && typeof b.input === "object" ? b.input : {};
          const { kind, target } = describeTool(b.name, input);
          const summary = oneLine(target);
          const item = { ...activity(kind, summary, "ok"), ...at };
          out.push(item);
          if (typeof b.id === "string") calls.set(b.id, { item, name: b.name, input, summary });
        }
      }
    }
  }
  return out;
}

/** Claude 的会话消息 → 上文：用户说的、AI 回复的文字、工具调用一行摘要；工具结果不带 */
export function claudePreface(messages: ClaudeMsg[]): PrefaceItem[] {
  return claudeItems(messages).map(prefaceOf);
}

/** Claude 会话消息里最后一条主链 assistant 的 message.model（跳过 <synthetic>）；没有就是 undefined */
export function claudeLastModel(messages: (ClaudeMsg & { isSidechain?: unknown })[]): string | undefined {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    const m = messages[i];
    if (!m || m.type !== "assistant" || m.parent_tool_use_id || m.isSidechain === true) continue;
    const model = (m.message as { model?: unknown } | undefined)?.model;
    if (typeof model === "string" && model && model !== "<synthetic>") return model;
  }
  return undefined;
}

/** Claude Code 塞进用户消息里的命令回显、系统提示这些不是人说的话 */
const NOT_HUMAN = /^\s*(<(command-|local-command-|system-reminder|bash-|user-prompt-submit-hook|task-notification)|Caveat: )/;

function pushUser(out: HistItem[], text: string, max: number, at: { atMs?: number }): void {
  if (!text.trim() || NOT_HUMAN.test(text)) return;
  out.push({ role: "user", text: clip(text, max), ...at });
}

export function claudeReader(deps: { get?: typeof sdkGetMessages } = {}): Reader {
  const get = deps.get ?? sdkGetMessages;
  return async (id, cwd) => claudePreface((await get(id, { dir: cwd })) as any);
}

/** 最近的对话：整个会话，带工具结果 */
export function claudeTranscriber(deps: { get?: typeof sdkGetMessages } = {}): Transcriber {
  const get = deps.get ?? sdkGetMessages;
  return async (id, cwd) => claudeItems((await get(id, { dir: cwd })) as any, { cwd, withDetail: true, textMax: FULL_TEXT_MAX });
}

/** Claude 会话文件的版本：最后修改时间 + 大小 */
export function claudeVersioner(deps: { info?: typeof sdkGetInfo } = {}): Versioner {
  const info = deps.info ?? sdkGetInfo;
  return async (id, cwd) => {
    const s = await info(id, { dir: cwd });
    return s ? `${s.lastModified}:${s.fileSize ?? ""}` : null;
  };
}

// ───────── Codex ─────────

type CodexDeps = {
  bin: () => string | null;
  env?: Record<string, string | undefined>;
  spawn?: (bin: string, env: Record<string, string | undefined>) => RpcPipe;
  now?: () => number;
  timeoutMs?: number;
};

const CODEX_SOURCES = ["cli", "vscode", "exec", "appServer"];

/** thread/list 的一项 → 历史会话；子代理、临时会话不算 */
export function codexSession(t: any): HistSession | null {
  if (!t || typeof t.id !== "string" || typeof t.cwd !== "string" || !t.cwd || t.ephemeral === true) return null;
  if (t.parentThreadId || t.threadSource === "subagent") return null;
  const sec = typeof t.updatedAt === "number" ? t.updatedAt : typeof t.createdAt === "number" ? t.createdAt : NaN;
  if (!Number.isFinite(sec)) return null;
  const title = typeof t.preview === "string" && t.preview ? t.preview : typeof t.name === "string" ? t.name : "";
  return { tool: "codex", id: t.id, cwd: t.cwd, updatedAt: sec * 1000, title, ...(typeof t.path === "string" && t.path ? { path: t.path } : {}) };
}

export function codexLister(deps: CodexDeps): Lister {
  return async () => {
    const bin = deps.bin();
    if (!bin) return [];
    const since = (deps.now ?? Date.now)() - CODEX_SINCE_MS;
    const pages = await codexCall(
      bin,
      deps.env ?? process.env,
      (done) => {
        if (done.length >= CODEX_PAGES) return null;
        const last = done[done.length - 1] as any;
        if (done.length) {
          const data = Array.isArray(last?.data) ? last.data : [];
          const oldest = data.length ? data[data.length - 1]?.updatedAt : undefined;
          if (!last?.nextCursor || (typeof oldest === "number" && oldest * 1000 < since)) return null;
        }
        return {
          method: "thread/list",
          params: { limit: 100, sortKey: "updated_at", sourceKinds: CODEX_SOURCES, ...(done.length ? { cursor: last.nextCursor } : {}) },
        };
      },
      { timeoutMs: deps.timeoutMs ?? 20_000, ...(deps.spawn ? { spawn: deps.spawn } : {}) },
    );
    const out: HistSession[] = [];
    for (const page of pages as any[]) for (const t of Array.isArray(page?.data) ? page.data : []) {
      const s = codexSession(t);
      if (s) out.push(s);
    }
    return out;
  };
}

/** Codex 的若干轮（从旧到新）→ 对话条目；withDetail 时带命令输出、diff。接着聊的上文和"最近的对话"共用 */
export function codexItems(turns: any[], opts: { cwd?: string; withDetail?: boolean; textMax?: number } = {}): HistItem[] {
  const out: HistItem[] = [];
  const max = opts.textMax ?? TEXT_MAX;
  for (const turn of turns ?? []) {
    for (const it of Array.isArray(turn?.items) ? turn.items : []) {
      const atMs = typeof it?.startedAtMs === "number" ? it.startedAtMs : NaN;
      const at = Number.isFinite(atMs) ? { atMs } : {};
      if (it?.type === "userMessage") {
        const text = (Array.isArray(it.content) ? it.content : [])
          .map((c: any) => (c?.type === "text" && typeof c.text === "string" ? c.text : ""))
          .filter(Boolean)
          .join("\n");
        if (text.trim()) out.push({ role: "user", text: clip(text, max), ...at });
      } else if (it?.type === "agentMessage") {
        if (typeof it.text === "string" && it.text.trim()) out.push({ role: "assistant", text: clip(it.text, max), ...at });
      } else {
        const act = activityOf(it);
        if (!act) continue;
        const status = finishedStatus(it);
        let d: ToolDetail = {};
        if (opts.withDetail) {
          try {
            d = itemDetail(it, opts.cwd ?? "", status);
          } catch {
            // 详情算不出来就只有一行摘要
          }
        }
        out.push({ ...activity(act.kind, act.summary, status), ...d, ...at });
      }
    }
  }
  return out;
}

/** Codex 的若干轮（从旧到新）→ 上文 */
export function codexPreface(turns: any[]): PrefaceItem[] {
  return codexItems(turns).map(prefaceOf);
}

export function codexReader(deps: CodexDeps): Reader {
  return async (id) => {
    const bin = deps.bin();
    if (!bin) return [];
    const env = deps.env ?? process.env;
    const opts = { timeoutMs: deps.timeoutMs ?? 10_000, ...(deps.spawn ? { spawn: deps.spawn } : {}) };
    try {
      // 只要最近几轮：倒序取一页再翻回来
      const [r] = (await codexCall(bin, env, [{ method: "thread/turns/list", params: { threadId: id, limit: CODEX_TURNS, sortDirection: "desc", itemsView: "full" } }], opts)) as any[];
      const turns = Array.isArray(r?.data) ? [...r.data].reverse() : [];
      return codexPreface(turns);
    } catch {
      // 老版本没有 thread/turns/list：读整个会话
      const [r] = (await codexCall(bin, env, [{ method: "thread/read", params: { threadId: id, includeTurns: true } }], opts)) as any[];
      return codexPreface(Array.isArray(r?.thread?.turns) ? r.thread.turns : []);
    }
  };
}

/** 最近的对话：倒着一页页翻轮次，最多翻这么多页（每页 50 轮） */
const CODEX_ALL_PAGES = 20;
const CODEX_ALL_PAGE = 50;

/** 最近的对话：整个会话（太长的只要最近 1000 轮），带命令输出和 diff */
export function codexTranscriber(deps: CodexDeps): Transcriber {
  return async (id, cwd) => {
    const bin = deps.bin();
    if (!bin) return [];
    const env = deps.env ?? process.env;
    const opts = { timeoutMs: deps.timeoutMs ?? 20_000, ...(deps.spawn ? { spawn: deps.spawn } : {}) };
    const conv = (turns: any[]) => codexItems(turns, { cwd, withDetail: true, textMax: FULL_TEXT_MAX });
    let pages: any[];
    try {
      pages = (await codexCall(
        bin,
        env,
        (done) => {
          if (done.length >= CODEX_ALL_PAGES) return null;
          const last = done[done.length - 1] as any;
          if (done.length && !last?.nextCursor) return null;
          return {
            method: "thread/turns/list",
            params: { threadId: id, limit: CODEX_ALL_PAGE, sortDirection: "desc", itemsView: "full", ...(done.length ? { cursor: last.nextCursor } : {}) },
          };
        },
        opts,
      )) as any[];
    } catch {
      // 老版本没有 thread/turns/list：读整个会话
      const [r] = (await codexCall(bin, env, [{ method: "thread/read", params: { threadId: id, includeTurns: true } }], opts)) as any[];
      return conv(Array.isArray(r?.thread?.turns) ? r.thread.turns : []);
    }
    // 每页都是从新到旧，整体翻过来
    const turns: any[] = [];
    for (const p of pages) if (Array.isArray(p?.data)) turns.push(...p.data);
    return conv(turns.reverse());
  };
}

/** Codex 会话文件的版本：rollout 文件的修改时间 + 大小（路径来自 thread/list）；不知道路径给 null */
export function codexVersioner(): Versioner {
  return async (_id, _cwd, path) => {
    if (!path) return null;
    const st = statSync(path);
    return `${st.mtimeMs}:${st.size}`;
  };
}

// ───────── Antigravity（ACP） ─────────

/** session/list 整个过程最多等多久 */
const ACP_LIST_MS = 15_000;
/** session/load 最多等多久；load 返回后再等一会儿，让重放的 update 收完 */
const ACP_LOAD_MS = 20_000;
const ACP_SETTLE_MS = 300;
/** session/list 翻页最多翻几页 */
const ACP_LIST_PAGES = 10;

/**
 * 起一个 agy acp 连接跑 fn，不管成功、出错还是超时，连接都关掉（超时后才连上的也关）。
 * 超时抛错，由调用方决定回空还是往外抛
 */
async function withAcp<T>(connect: AcpConnect, cfg: AcpToolConfig, cwd: string, ms: number, h: AcpHandlers, fn: (l: AcpLink) => Promise<T>): Promise<T> {
  let link: AcpLink | null = null;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      (async () => {
        const l = await connect(cfg, cwd, h);
        link = l;
        if (over) l.close();
        return fn(l);
      })(),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error(tr(`${TOOL_NAME[cfg.tool]} 没有及时回应`, `${TOOL_NAME[cfg.tool]} didn’t respond in time`))), ms);
        (timer as any).unref?.();
      }),
    ]);
  } finally {
    over = true;
    clearTimeout(timer);
    (link as AcpLink | null)?.close();
  }
}

const refuse: AcpHandlers["onPermission"] = async () => ({ outcome: { outcome: "cancelled" } });

/** 会话的目录没了（删了、挪了）就在临时目录起进程；session/load 仍带原来的 cwd */
const spawnCwd = (cwd: string) => (cwd && existsSync(cwd) ? cwd : tmpdir());

/** 列电脑上全部 Antigravity 会话（IDE 和命令行里开的都在）；seen 记下 id → updatedAt，给版本号用 */
export function acpLister(cfg: AcpToolConfig, seen: Map<string, number>, deps: { connect?: AcpConnect; timeoutMs?: number } = {}): Lister {
  const connect = deps.connect ?? connectAcp;
  return async () => {
    if (!cfg.bin()) return [];
    const out: HistSession[] = [];
    // 超时或出错直接抛：History 会留着上次的列表（回 [] 会被当成扫描成功而清空缓存）
    await withAcp(connect, cfg, tmpdir(), deps.timeoutMs ?? ACP_LIST_MS, { onUpdate: () => {}, onPermission: refuse }, async (l) => {
      let cursor: string | undefined;
      for (let i = 0; i < ACP_LIST_PAGES; i++) {
        const r = await l.request<any>("session/list", cursor ? { cursor } : {});
        for (const s of Array.isArray(r?.sessions) ? r.sessions : []) {
          const at = Date.parse(s?.updatedAt);
          if (typeof s?.sessionId !== "string" || !s.sessionId || typeof s.cwd !== "string" || !s.cwd || !Number.isFinite(at)) continue;
          seen.set(s.sessionId, at);
          out.push({ tool: cfg.tool, id: s.sessionId, cwd: s.cwd, title: typeof s.title === "string" ? s.title : "", updatedAt: at });
        }
        cursor = typeof r?.nextCursor === "string" && r.nextCursor ? r.nextCursor : undefined;
        if (!cursor) break;
      }
    });
    return out;
  };
}

/** session/load 把历史重放成 update：收齐后交给 acpHistItems */
async function acpReplay(connect: AcpConnect, cfg: AcpToolConfig, id: string, cwd: string, ms: number, opts: { withDetail?: boolean }): Promise<HistItem[]> {
  const updates: any[] = [];
  return withAcp(connect, cfg, spawnCwd(cwd), ms, { onUpdate: (u) => void updates.push(u), onPermission: refuse }, async (l) => {
    await l.request("session/load", { sessionId: id, cwd, mcpServers: [] });
    await new Promise((r) => setTimeout(r, ACP_SETTLE_MS));
    return acpHistItems(updates, { ...opts, cwd });
  });
}

export function acpReader(cfg: AcpToolConfig, deps: { connect?: AcpConnect } = {}): Reader {
  const connect = deps.connect ?? connectAcp;
  return async (id, cwd) => {
    if (!cfg.bin()) return [];
    return (await acpReplay(connect, cfg, id, cwd, ACP_LOAD_MS, {})).slice(-PREFACE_MAX).map(prefaceOf);
  };
}

export function acpTranscriber(cfg: AcpToolConfig, deps: { connect?: AcpConnect } = {}): Transcriber {
  const connect = deps.connect ?? connectAcp;
  return async (id, cwd) => {
    if (!cfg.bin()) return [];
    return (await acpReplay(connect, cfg, id, cwd, ACP_LOAD_MS, { withDetail: true })).slice(-ITEMS_MAX);
  };
}

/** 版本号用列表里看到的 updatedAt；没列到过就是 null */
export function acpVersioner(seen: Map<string, number>): Versioner {
  return async (id) => (seen.has(id) ? String(seen.get(id)) : null);
}

// ───────── 共用 ─────────

function clip(s: string, max = TEXT_MAX): string {
  return s.length > max ? s.slice(0, max) + "…" : s;
}

function prefaceOf(it: HistItem): PrefaceItem {
  return { role: it.role, text: it.text, ...(it.kind ? { kind: it.kind } : {}), ...(it.status ? { status: it.status } : {}) };
}

/** 编号（从 1 起）、时间、工具详情的路径替换和截断；没有时间的沿用前一条的 */
export function numberItems(raw: HistItem[], cwd: string, home: string): ChatItem[] {
  const out: ChatItem[] = [];
  let lastAt = 0;
  for (const r of raw) {
    if (!r || typeof r.text !== "string") continue;
    if (typeof r.atMs === "number" && Number.isFinite(r.atMs)) lastAt = r.atMs;
    const it: ChatItem = { n: out.length + 1, at: new Date(lastAt).toISOString(), role: r.role, text: r.text };
    if (r.kind) it.kind = r.kind;
    if (r.status) it.status = r.status;
    if (r.role === "activity") Object.assign(it, finishDetail(r, cwd, home, true));
    out.push(it);
  }
  return out;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX);
}

function activity(kind: ActionKind, summary: string, status: "ok" | "error" | "denied"): HistItem {
  return { role: "activity", text: activityText(kind, summary, status), kind, status };
}
