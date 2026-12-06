// 电脑上原会话文件的只读访问（对话第四版 contract-3.md 第 1、3 节）：
// 认出会话是用什么开的（终端、桌面端、编辑器），记"锚点"，发消息前找出锚点之后电脑上又聊了什么。
// 只读文件尾部（先 256KB，不够再多读，最多 8MB），真实文件可能有几十 MB。这里绝不往 ~/.claude、~/.codex 写东西
import { toolDef } from "./registry";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ActionKind, PcClient, Tool } from "../types";
import { activityText } from "./chats";
import { claudeItems, claudeLastModel, type PrefaceItem } from "./history";
import { currentLang, tr } from "../i18n";

const TAIL_FIRST = 256 * 1024;
const TAIL_MAX = 8 * 1024 * 1024;
/** Codex 会话文件第一行（session_meta）里 originator、source 都在前面，读这么多就够 */
const HEAD_BYTES = 64 * 1024;
const TEXT_MAX = 20_000;
const SUMMARY_MAX = 200;

const NAMES = (): Partial<Record<Tool, Record<PcClient, string>>> => ({
  claude: {
    terminal: tr("终端里的 Claude Code", "Claude Code in Terminal"),
    desktop: tr("Claude 桌面端", "the Claude desktop app"),
    ide: tr("编辑器里的 Claude Code", "Claude Code in your editor"),
    unknown: tr("电脑上的 Claude Code", "Claude Code on your computer"),
  },
  codex: {
    terminal: tr("终端里的 Codex", "Codex in Terminal"),
    desktop: tr("Codex 桌面端", "the Codex desktop app"),
    ide: tr("编辑器里的 Codex", "Codex in your editor"),
    unknown: tr("电脑上的 Codex", "Codex on your computer"),
  },
  antigravity: {
    terminal: tr("电脑上的 Antigravity", "Antigravity on your computer"),
    desktop: tr("电脑上的 Antigravity", "Antigravity on your computer"),
    ide: tr("电脑上的 Antigravity", "Antigravity on your computer"),
    unknown: tr("电脑上的 Antigravity", "Antigravity on your computer"),
  },
});

/** 给人看的名字，比如"终端里的 Claude Code"（按当前语言） */
export function clientName(tool: Tool, client: PcClient | undefined): string {
  const n = NAMES();
  const own = n[tool]?.[client ?? "unknown"] ?? n[tool]?.unknown;
  if (own) return own;
  const def = toolDef(tool);
  return def ? tr(`电脑上的 ${def.name}`, `${def.name} on your computer`) : tr("电脑上的 AI", "the AI on your computer");
}

/** "电脑上的<名字>正开着这个对话"里的前半句；名字本身已经是"电脑上的…"就不再加 */
export function onPc(name: string): string {
  // i18n-ok 只拼中文句子用，英文见 openOnPc
  if (name.startsWith("电脑上")) return name;
  return /^[A-Za-z]/.test(name) ? `电脑上 ${name}` : `电脑上${name}`; // i18n-ok
}

/** “<名字>正开着这个对话”：中文补“电脑上”，英文名字本身已经说了在哪 */
export function openOnPc(name: string): string {
  if (currentLang() === "en") return `${name.charAt(0).toUpperCase()}${name.slice(1)} has this chat open`;
  return joinName(onPc(name), "正开着这个对话"); // i18n-ok 英文在上面
}

/** 句子里接在名字后面，英文结尾补个空格 */
export function joinName(name: string, rest: string): string {
  return /[A-Za-z]$/.test(name) ? `${name} ${rest}` : `${name}${rest}`;
}

/** Claude 记录里的 entrypoint → 用什么开的。sdk-ts / sdk-py 这类程序调用的认不出 */
export function claudeClient(entrypoint: unknown): PcClient {
  if (typeof entrypoint !== "string") return "unknown";
  const e = entrypoint.toLowerCase();
  if (e === "cli") return "terminal";
  if (e.startsWith("claude-desktop")) return "desktop";
  if (/vscode|jetbrains|cursor|windsurf|ide|zed|emacs|vim/.test(e)) return "ide";
  return "unknown";
}

/**
 * Codex 会话文件 session_meta 里的 originator / source → 用什么开的。
 * 实测（0.169.0）：app-server 的客户端 source 一律是 "vscode"，originator 是客户端名
 * （"Codex Desktop"、"tokenpet"、"Claude Code"……），所以先看 originator；source 只在是 "cli" 时当终端
 */
export function codexClient(originator: unknown, source: unknown): PcClient {
  const o = typeof originator === "string" ? originator.toLowerCase() : "";
  if (/^codex[_-](cli_rs|cli|tui)$/.test(o)) return "terminal";
  if (o.includes("desktop")) return "desktop";
  if (/vscode|jetbrains|cursor|windsurf|zed|ide/.test(o)) return "ide";
  if (!o && source === "cli") return "terminal";
  return "unknown";
}

/** 锚点之后电脑上新聊的内容；anchor 是读到的最后一条，之后从它往后看 */
export interface PcSince {
  items: PrefaceItem[];
  anchor: string;
}

/** 对账和"用什么开的"要的只读访问；测试里换成假的 */
export interface PcLog {
  /** 读不出来就是 unknown，不抛 */
  client(tool: Tool, id: string, cwd: string): PcClient;
  /** 原会话文件里最后一条记录的标识；文件找不到返回 null，读出错往外抛 */
  anchor(tool: Tool, id: string, cwd: string): string | null;
  /** 锚点之后别人写的新记录（从旧到新）；找不到锚点（文件被改写过）返回 null，读出错往外抛 */
  since(tool: Tool, id: string, cwd: string, anchor: string): PcSince | null;
  /** 原会话文件里最后一条 assistant 消息实际用的模型（跳过 <synthetic>）；读不出来返回 undefined，不抛 */
  lastModel?(tool: Tool, id: string, cwd: string): string | undefined;
}

/** 读文件尾部的若干字节，切成行；没从开头读的话丢掉第一行（可能是半行） */
function tailLines(path: string, bytes: number): { lines: string[]; whole: boolean; size: number } {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const n = Math.min(size, bytes);
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) {
      const r = readSync(fd, buf, got, n - got, size - n + got);
      if (r <= 0) break;
      got += r;
    }
    const lines = buf.subarray(0, got).toString("utf8").split("\n");
    const whole = n === size;
    if (!whole) lines.shift();
    return { lines: lines.filter((l) => l.trim()), whole, size };
  } finally {
    closeSync(fd);
  }
}

/** 从 offset 读到文件末尾（最多 max 字节，多了只要最后 max 字节） */
function readFrom(path: string, offset: number, max: number): string[] {
  const fd = openSync(path, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(offset, size - max);
    const n = size - start;
    if (n <= 0) return [];
    const buf = Buffer.alloc(n);
    let got = 0;
    while (got < n) {
      const r = readSync(fd, buf, got, n - got, start + got);
      if (r <= 0) break;
      got += r;
    }
    const lines = buf.subarray(0, got).toString("utf8").split("\n");
    if (start > offset) lines.shift();
    return lines.filter((l) => l.trim());
  } finally {
    closeSync(fd);
  }
}

function headText(path: string, bytes: number): string {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const r = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, Math.max(0, r)).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

function parse(line: string): any {
  try {
    return JSON.parse(line);
  } catch {
    return null; // 写到一半的行
  }
}

/** 先读 256KB，pred 没找到就读 8MB；返回读到的行 */
function tailUntil(path: string, found: (lines: string[]) => boolean): { lines: string[]; size: number } {
  const first = tailLines(path, TAIL_FIRST);
  if (first.whole || found(first.lines)) return first;
  return tailLines(path, TAIL_MAX);
}

// ───────── Claude ─────────

/** 我们自己（SDK 起的 claude）写的记录 entrypoint 是这个，认"用什么开的"时跳过 */
const OURS_ENTRY = "sdk-ts";

const isTalk = (r: any) => r && (r.type === "user" || r.type === "assistant") && r.isSidechain !== true;

/** Claude 会话文件里的记录 → 对话条目（用户说的、AI 回复、工具调用一行摘要） */
export function claudeRecordItems(records: any[]): PrefaceItem[] {
  const msgs = records.filter(isTalk).map((r) => ({
    type: r.type,
    message: r.message,
    timestamp: r.timestamp,
    isCompactSummary: r.isCompactSummary,
    is_meta: r.isMeta === true ? true : undefined,
  }));
  return claudeItems(msgs).map((i) => ({ role: i.role, text: i.text, ...(i.kind ? { kind: i.kind } : {}), ...(i.status ? { status: i.status } : {}) }));
}

/** 尾部记录里最后一条不是我们写的用户 / 助手记录的 entrypoint；没有就是 undefined */
export function claudeEntrypoint(records: any[]): string | undefined {
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (!isTalk(r) || typeof r.entrypoint !== "string") continue;
    if (r.entrypoint !== OURS_ENTRY) return r.entrypoint;
  }
  return undefined;
}

/** 锚点之后的记录；锚点（记录的 uuid）不在里面返回 null */
export function claudeAfter(records: any[], anchor: string): { after: any[]; anchor: string } | null {
  const i = records.findIndex((r) => r && r.uuid === anchor);
  if (i < 0) return null;
  const after = records.slice(i + 1);
  return { after, anchor: lastUuid(after) ?? anchor };
}

function lastUuid(records: any[]): string | undefined {
  for (let i = records.length - 1; i >= 0; i--) if (typeof records[i]?.uuid === "string" && records[i].uuid) return records[i].uuid;
  return undefined;
}

// ───────── Codex ─────────

const str = (v: unknown) => (typeof v === "string" ? v : "");
const clip = (s: string) => (s.length > TEXT_MAX ? s.slice(0, TEXT_MAX) + "…" : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX);

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: any) => (c && (c.type === "text" || c.type === "Text" || c.type === "input_text" || c.type === "output_text") && typeof c.text === "string" ? c.text : ""))
    .filter(Boolean)
    .join("\n");
}

/** 命令：数组形式的 ["/bin/zsh", "-lc", "真正的命令"] 只要最后那段 */
function commandText(cmd: unknown): string {
  if (typeof cmd === "string") return cmd;
  if (Array.isArray(cmd)) {
    const parts = cmd.filter((x) => typeof x === "string") as string[];
    if (parts.length >= 3 && /^-\w*c$/.test(parts[parts.length - 2]!)) return parts[parts.length - 1]!;
    return parts.join(" ");
  }
  return "";
}

function statusOf(it: any): "ok" | "error" | "denied" {
  const s = str(it?.status).toLowerCase();
  if (s === "declined" || s === "denied" || s === "rejected") return "denied";
  if (s === "failed" || s === "error") return "error";
  const code = it?.exit_code ?? it?.exitCode;
  if (typeof code === "number" && code !== 0) return "error";
  return "ok";
}

function act(kind: ActionKind, summary: string, status: "ok" | "error" | "denied"): PrefaceItem {
  return { role: "activity", text: activityText(kind, summary, status), kind, status };
}

/** 会话文件里 item_completed 的一条（0.169.0 起的格式）→ 对话条目 */
function codexItem(it: any): PrefaceItem | null {
  const t = str(it?.type).replace(/_/g, "").toLowerCase();
  switch (t) {
    case "usermessage": {
      const text = contentText(it.content);
      return text.trim() ? { role: "user", text: clip(text) } : null;
    }
    case "agentmessage": {
      const text = contentText(it.content) || str(it.text);
      return text.trim() ? { role: "assistant", text: clip(text) } : null;
    }
    case "commandexecution":
      return act("shell", oneLine(commandText(it.command)), statusOf(it));
    case "filechange": {
      const ch = it.changes;
      const paths = Array.isArray(ch) ? ch.map((c: any) => str(c?.path)).filter(Boolean) : ch && typeof ch === "object" ? Object.keys(ch) : [];
      return act("edit", oneLine(paths.join(", ")), statusOf(it));
    }
    case "mcptoolcall":
      return act("other", oneLine([str(it.server), str(it.tool)].filter(Boolean).join(".")), statusOf(it));
    case "websearch":
      return act("web", oneLine(str(it.query)), statusOf(it));
    default:
      return null;
  }
}

/**
 * Codex 会话文件里的若干行 → 对话条目。新格式（event_msg/item_completed）带工具调用；
 * 老格式只有 event_msg 的 user_message / agent_message，只取文字。两种都有时只用新格式，免得重复
 */
export function codexRecordItems(records: any[]): PrefaceItem[] {
  const events = records.filter((r) => r?.type === "event_msg" && r.payload && typeof r.payload === "object");
  const done = events.filter((r) => r.payload.type === "item_completed");
  const out: PrefaceItem[] = [];
  if (done.length) {
    for (const r of done) {
      const it = codexItem(r.payload.item);
      if (it) out.push(it);
    }
    return out;
  }
  for (const r of events) {
    const p = r.payload;
    if (p.type === "user_message" && typeof p.message === "string" && p.message.trim()) out.push({ role: "user", text: clip(p.message) });
    else if (p.type === "agent_message" && typeof p.message === "string" && p.message.trim()) out.push({ role: "assistant", text: clip(p.message) });
  }
  return out;
}

/** Codex 的锚点：有 ordinal（0.169.0 起每行都有，递增）用 "o:<ordinal>"，没有就用文件大小 "b:<字节数>" */
function codexAnchorOf(records: any[], size: number): string {
  for (let i = records.length - 1; i >= 0; i--) if (typeof records[i]?.ordinal === "number") return `o:${records[i].ordinal}`;
  return `b:${size}`;
}

// ───────── 真实现 ─────────

/** Claude Code 存会话的目录名：路径里不是字母数字的都换成 - */
export function claudeDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

export function makePcLog(
  deps: {
    /** ~/.claude（或 CLAUDE_CONFIG_DIR） */
    claudeDir?: string;
    /** ~/.codex（或 CODEX_HOME） */
    codexHome?: string;
    /** Codex 会话文件在哪（thread/list 给的）；不知道就到 sessions 目录里找 */
    codexPath?: (id: string) => string | undefined;
    /** 这个工具能不能读（没装就不读，测试里假驱动也不会碰真实目录） */
    enabled?: (tool: Tool) => boolean;
  } = {},
): PcLog {
  const claudeDir = deps.claudeDir ?? process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
  const codexHome = deps.codexHome ?? process.env.CODEX_HOME ?? join(homedir(), ".codex");
  const paths = new Map<string, string>();

  const claudePath = (id: string, cwd: string): string | null => {
    const k = `claude:${id}`;
    const hit = paths.get(k);
    if (hit && existsSync(hit)) return hit;
    const projects = join(claudeDir, "projects");
    const direct = join(projects, claudeDirName(cwd), `${id}.jsonl`);
    let found: string | null = existsSync(direct) ? direct : null;
    if (!found) {
      // 路径太长时目录名会被截断加哈希，只好一个个目录找
      for (const d of safeList(projects)) {
        const p = join(projects, d, `${id}.jsonl`);
        if (existsSync(p)) {
          found = p;
          break;
        }
      }
    }
    if (found) paths.set(k, found);
    return found;
  };

  const codexPath = (id: string): string | null => {
    const k = `codex:${id}`;
    const hit = paths.get(k) ?? deps.codexPath?.(id);
    if (hit && existsSync(hit)) return hit;
    // sessions/年/月/日/rollout-…-<id>.jsonl，从最近的找起
    const root = join(codexHome, "sessions");
    const suffix = `-${id}.jsonl`;
    let found: string | null = null;
    outer: for (const y of safeList(root).sort().reverse()) {
      for (const m of safeList(join(root, y)).sort().reverse()) {
        for (const d of safeList(join(root, y, m)).sort().reverse()) {
          const f = safeList(join(root, y, m, d)).find((x) => x.endsWith(suffix));
          if (f) {
            found = join(root, y, m, d, f);
            break outer;
          }
        }
      }
    }
    if (found) paths.set(k, found);
    return found;
  };

  const pathOf = (tool: Tool, id: string, cwd: string) => (tool === "claude" ? claudePath(id, cwd) : codexPath(id));
  // 只读 Claude、Codex 的会话文件；ACP 工具（Antigravity 等）的不读，一律当作没开着
  const on = (tool: Tool) => (tool === "claude" || tool === "codex") && (deps.enabled?.(tool) ?? true);

  return {
    client(tool, id, cwd) {
      if (!on(tool)) return "unknown";
      try {
        const p = pathOf(tool, id, cwd);
        if (!p) return "unknown";
        if (tool === "codex") {
          const head = headText(p, HEAD_BYTES);
          const o = /"originator"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head)?.[1];
          const s = /"source"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head)?.[1];
          return codexClient(o, s);
        }
        const { lines } = tailUntil(p, (ls) => claudeEntrypoint(ls.map(parse)) !== undefined);
        return claudeClient(claudeEntrypoint(lines.map(parse)));
      } catch (e) {
        console.error("读电脑上的会话文件出错：", e instanceof Error ? e.message : e);
        return "unknown";
      }
    },
    anchor(tool, id, cwd) {
      if (!on(tool)) return null;
      const p = pathOf(tool, id, cwd);
      if (!p) return null;
      if (tool === "claude") {
        // 尾部可能全是没有 uuid 的记录（请求日志之类），不够就多读一些
        const { lines } = tailUntil(p, (ls) => lastUuid(ls.map(parse)) !== undefined);
        return lastUuid(lines.map(parse)) ?? null;
      }
      const { lines, size } = tailLines(p, TAIL_FIRST);
      return codexAnchorOf(lines.map(parse), size);
    },
    since(tool, id, cwd, anchor) {
      if (!on(tool)) return null;
      const p = pathOf(tool, id, cwd);
      if (!p) return null;
      if (tool === "claude") {
        const { lines } = tailUntil(p, (ls) => ls.some((l) => l.includes(anchor)));
        const r = claudeAfter(lines.map(parse), anchor);
        return r ? { items: claudeRecordItems(r.after), anchor: r.anchor } : null;
      }
      const m = /^([ob]):(\d+)$/.exec(anchor);
      if (!m) return null;
      const n = Number(m[2]);
      if (m[1] === "b") {
        const { size } = tailLines(p, 0);
        if (size < n) return null; // 文件被改写短了
        const recs = readFrom(p, n, TAIL_MAX).map(parse);
        return { items: codexRecordItems(recs), anchor: codexAnchorOf(recs, size) };
      }
      const has = (ls: string[]) => ls.some((l) => l.includes(`"ordinal":${n},`) || l.includes(`"ordinal":${n}}`));
      const { lines, size } = tailUntil(p, has);
      const recs = lines.map(parse);
      const i = recs.findIndex((r) => r?.ordinal === n);
      if (i < 0) return null;
      const after = recs.slice(i + 1);
      return { items: codexRecordItems(after), anchor: after.length ? codexAnchorOf(after, size) : anchor };
    },
    lastModel(tool, id, cwd) {
      if (!on(tool) || tool !== "claude") return undefined;
      try {
        const p = pathOf(tool, id, cwd);
        if (!p) return undefined;
        const { lines } = tailUntil(p, (ls) => claudeLastModel(ls.map(parse)) !== undefined);
        return claudeLastModel(lines.map(parse));
      } catch (e) {
        console.error("读电脑上会话的模型出错：", e instanceof Error ? e.message : e);
        return undefined;
      }
    },
  };
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
