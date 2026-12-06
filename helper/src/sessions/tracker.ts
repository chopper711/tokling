// 会话追踪器：盯着 Claude / Codex 的会话日志，增量读、喂状态机、把一次性事件放进事件环
// 启动时读最近 6 小时（且不早于今天 0 点之后改过的）文件尾部重建状态；之后每秒查文件大小，每 15 秒重新列目录。
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { DATA_DIR } from "../config";
import { isProbeDir, listJsonl, readLines } from "../logscan";
import { claudeProjectRoots, codexSessionRoots } from "../paths";
import { localDate } from "../summarize";
import type { ContentLevel, SessionDetail, SessionEvent, SessionsState, State, Tool } from "../types";
import { parseClaudeLine } from "./claude";
import { parseCodexLine } from "./codex";
import type { Parsed } from "./events";
import { newStats, Sess, type Cx, type Emit, type Stats } from "./machine";
import { emptyPerm, loadPermTotals, mergePerm, PERM_STATS_PATH, savePermTotals, type PermTotals } from "./permstats";
import { Procs, type ProcSnap } from "./procs";
import { bilingual } from "../i18n";

const RECENT_MS = 6 * 3600e3;
const TAIL_BYTES = 4 << 20; // 第一次见到的文件只读最后 4 MB
const RING_SIZE = 500;
const REPLAY_AGE_MS = 10 * 60_000; // 超过 10 分钟前的事件一律不提醒
const WAKE_GAP_MS = 30_000; // 1 秒定时器实际间隔超过这个就判"刚醒"
const NEW_FILE_SLACK_MS = 20_000; // 15 秒才列一次目录，新文件开头这点时间内的行仍算新事件
const SEQ_PATH = join(DATA_DIR, "sessions-seq.json");

interface Watch {
  path: string;
  tool: Tool;
  sub?: { parentSid: string; agent: string };
  offset: number;
  size: number;
  /** 时间戳早于这个的行只重建状态、不发事件（恢复/分叉出来的文件会把旧历史抄一遍） */
  watchSince: number;
  state: any;
}

export const claudeRoots = () => claudeProjectRoots();
export const codexRoot = () => codexSessionRoots().sessions;

function mtime(p: string) {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
}

function dirents(p: string) {
  try {
    return readdirSync(p, { withFileTypes: true });
  } catch {
    return [];
  }
}

/** 列出要盯的文件：Claude 主会话 <项目>/<id>.jsonl 和子代理 <项目>/<id>/subagents/*.jsonl；Codex rollout-*.jsonl */
export function listSessionFiles(since: number): { path: string; tool: Tool; sub?: Watch["sub"] }[] {
  const out: { path: string; tool: Tool; sub?: Watch["sub"] }[] = [];
  const seen = new Set<string>();
  for (const root of claudeRoots()) {
    if (!existsSync(root) || seen.has(root)) continue;
    seen.add(root);
    for (const proj of dirents(root)) {
      if (!proj.isDirectory() || isProbeDir(proj.name)) continue;
      const pdir = join(root, proj.name);
      for (const e of dirents(pdir)) {
        const p = join(pdir, e.name);
        if (e.isFile() && e.name.endsWith(".jsonl")) {
          if (mtime(p) >= since) out.push({ path: p, tool: "claude" });
        } else if (e.isDirectory()) {
          const sdir = join(p, "subagents");
          for (const s of dirents(sdir)) {
            if (!s.isFile() || !s.name.endsWith(".jsonl")) continue;
            const sp = join(sdir, s.name);
            if (mtime(sp) >= since) out.push({ path: sp, tool: "claude", sub: { parentSid: e.name, agent: s.name.replace(/^agent-|\.jsonl$/g, "") } });
          }
        }
      }
    }
  }
  for (const p of listJsonl(codexRoot(), [], since)) if (basename(p).startsWith("rollout-")) out.push({ path: p, tool: "codex" });
  return out;
}

function fileSid(w: Watch) {
  const b = basename(w.path, ".jsonl");
  if (w.tool === "codex") {
    const m = b.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    return m ? m[1] : b;
  }
  return b;
}

/** 从 from 往后找第一个换行，返回下一行开头的位置（尾读时跳过半行） */
function nextLineStart(path: string, from: number, size: number) {
  if (from <= 0) return 0;
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pos = from;
    while (pos < size) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, size - pos), pos);
      if (n <= 0) break;
      const i = buf.subarray(0, n).indexOf(10);
      if (i !== -1) return pos + i + 1;
      pos += n;
    }
    return size;
  } finally {
    closeSync(fd);
  }
}

const PRIORITY: Record<State, number> = { needsAction: 0, failed: 1, stalled: 2, working: 3, idle: 4, gone: 5 };

export interface TrackerOptions {
  level: () => ContentLevel;
  /** 事件序号落盘，重启后接着编（服务用；命令行调试不落盘） */
  persistSeq?: boolean;
  /** 权限推断的误报统计累计落盘（服务用）；传字符串是换个文件（测试用） */
  persistPermStats?: boolean | string;
}

export class SessionTracker {
  readonly stats: Stats = newStats();
  seq = 0;
  private sessions = new Map<string, Sess>();
  private watches = new Map<string, Watch>();
  private ring: SessionEvent[] = [];
  private listeners = new Set<(e: SessionEvent) => void>();
  private procs = new Procs();
  private lastProcAt = 0;
  private timers: ReturnType<typeof setInterval>[] = [];
  private lastTickAt = 0;
  private wokeUntil = 0;
  /** 正在重建（启动、或读一个新文件里早于开始盯它的那段），产出的事件只改状态不进事件环 */
  private rebuilding = false;
  /** 当前这行属于补读（刚醒 / 太旧），事件标 replayed */
  private lineReplay = false;
  private seqSaved = 0;
  private permBase: PermTotals | null = null;
  private permSaved = "";
  /** 手机接管着的会话（对话第三版）：它们在 /v1/control/sessions 那一路，这一路的列表、详情、事件都不再出现 */
  private hide: (key: string) => boolean = () => false;
  /** 最近看到过的会话模型（含已退场的），供手机新对话对比电脑上平时用的模型 */
  private recentModels = new Map<string, { tool: Tool; model: string; at: number }>();

  constructor(private opts: TrackerOptions) {
    if (opts.persistSeq) {
      try {
        const saved = Number(JSON.parse(readFileSync(SEQ_PATH, "utf8")).seq) || 0;
        // 崩溃时最后一两秒的序号可能没来得及落盘，跳过一段，宁可让手机重拉全量也不重号
        this.seq = saved > 0 ? saved + 50 : 0;
      } catch {}
      this.seqSaved = this.seq;
    }
  }

  // ───────── 生命周期 ─────────

  start() {
    this.rebuild();
    if (this.opts.persistPermStats) {
      // 重建时补推进出来的推断不算数：累计从这里开始记这次运行的
      Object.assign(this.stats.perm, emptyPerm());
      this.permBase = loadPermTotals(this.permPath());
      this.permSaved = JSON.stringify(this.stats.perm);
    }
    this.timers.push(setInterval(() => this.poll(), 1000));
    this.timers.push(setInterval(() => this.rescan(false), 15_000));
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.saveSeq(true);
    this.savePerm(true);
  }

  /** 启动时：读文件尾部重建状态，全部算重建，不发事件 */
  rebuild(now = Date.now()) {
    this.rebuilding = true;
    try {
      const midnight = new Date(now);
      midnight.setHours(0, 0, 0, 0);
      this.rescan(true, Math.min(now - RECENT_MS, midnight.getTime()));
      this.tickAll(now);
    } finally {
      this.rebuilding = false;
    }
    this.lastTickAt = Date.now();
  }

  /** 每秒：查文件大小、增量读、推进状态机 */
  poll() {
    const now = Date.now();
    if (this.lastTickAt && now - this.lastTickAt > WAKE_GAP_MS) {
      // 电脑刚醒：这段时间补读到的完成/终止只进历史，不提醒
      this.wokeUntil = now + 5000;
      this.lastProcAt = 0;
    }
    this.lastTickAt = now;
    for (const w of this.watches.values()) this.readFile(w);
    this.tickAll(Date.now());
    this.saveSeq(false);
    this.savePerm(false);
  }

  private permPath() {
    return typeof this.opts.persistPermStats === "string" ? this.opts.persistPermStats : PERM_STATS_PATH;
  }

  /** 推断统计有变化就落盘：历史累计 + 这次运行的 */
  savePerm(force: boolean) {
    if (!this.opts.persistPermStats) return;
    const cur = JSON.stringify(this.stats.perm);
    if (!force && cur === this.permSaved) return;
    try {
      savePermTotals(mergePerm(this.permBase, this.stats.perm), this.permPath());
      this.permSaved = cur;
    } catch {}
  }

  /** 跨重启的累计（含这次运行，还没落盘的也算上） */
  permTotals(): PermTotals | null {
    if (this.opts.persistPermStats) return mergePerm(this.permBase, this.stats.perm);
    return loadPermTotals(this.permPath());
  }

  /** 重新列目录找新文件；initial=true 时是启动重建 */
  rescan(initial: boolean, since = Date.now() - RECENT_MS) {
    const now = Date.now();
    const list = listSessionFiles(since);
    // 重建时先读子代理文件，父会话按日志时间推进时才知道那一刻有没有子任务在跑
    if (initial) list.sort((a, b) => (a.sub ? 0 : 1) - (b.sub ? 0 : 1) || mtime(a.path) - mtime(b.path));
    const keep = new Set<string>();
    for (const f of list) {
      keep.add(f.path);
      if (this.watches.has(f.path)) continue;
      const w: Watch = { path: f.path, tool: f.tool, sub: f.sub, offset: 0, size: 0, watchSince: initial ? now : now - NEW_FILE_SLACK_MS, state: {} };
      this.watches.set(f.path, w);
      if (!initial) this.readFile(w);
    }
    if (initial) for (const w of this.watches.values()) this.readFile(w);
    for (const p of [...this.watches.keys()]) if (!keep.has(p)) this.watches.delete(p);
  }

  // ───────── 读文件 ─────────

  private readFile(w: Watch) {
    let size: number;
    try {
      size = statSync(w.path).size;
    } catch {
      this.watches.delete(w.path);
      return;
    }
    if (size === w.offset) return;
    if (size < w.offset) {
      // 文件变短：被截断或重写，从头按"重建"读
      w.offset = 0;
      w.state = {};
      w.watchSince = Date.now();
    }
    let from = w.offset;
    if (from === 0 && size > TAIL_BYTES) from = nextLineStart(w.path, size - TAIL_BYTES, size);
    const parse = w.tool === "claude" ? parseClaudeLine : parseCodexLine;
    try {
      w.offset = readLines(w.path, from, size, (line) => {
        const p = parse(line, w.state);
        if (p && p.evs.length) this.route(w, p);
      });
    } catch {}
    w.size = size;
  }

  private route(w: Watch, p: Parsed) {
    const now = Date.now();
    const t = p.evs.find((e) => e.t !== undefined)?.t;
    const wasRebuilding = this.rebuilding;
    if (t !== undefined && t < w.watchSince) this.rebuilding = true;
    this.lineReplay = now < this.wokeUntil || (t !== undefined && now - t > REPLAY_AGE_MS);
    try {
      const cx = this.cx(now, false);
      if (w.sub || p.side) {
        // 子代理（Claude 的 subagents 目录 / isSidechain 行，Codex 的 thread_source=subagent 文件）不算独立会话
        const sid = w.sub?.parentSid ?? p.sid;
        if (!sid) return;
        this.session(w.tool, sid).applySubagent(w.sub?.agent ?? p.agentId ?? "sidechain", p.evs, cx);
        return;
      }
      const sid = p.sid ?? w.state.sid ?? fileSid(w);
      const s = this.session(w.tool, sid);
      for (const ev of p.evs) s.apply(ev, cx);
      if (s.model && s.lastT > 0) {
        this.recentModels.set(s.key, { tool: s.tool, model: s.model, at: s.lastT });
        if (this.recentModels.size > 300) {
          const cutoff = now - 7 * 24 * 3600e3;
          for (const [k, v] of this.recentModels) if (v.at < cutoff) this.recentModels.delete(k);
        }
      }
    } finally {
      this.rebuilding = wasRebuilding;
      this.lineReplay = false;
    }
  }

  private session(tool: Tool, sid: string) {
    const key = `${tool}:${sid}`;
    let s = this.sessions.get(key);
    if (!s) {
      s = new Sess(key, tool);
      this.sessions.set(key, s);
    }
    return s;
  }

  private tickAll(now: number) {
    const needProcs = now - this.lastProcAt > 15_000 || [...this.sessions.values()].some((s) => s.turn && s.pending.size);
    let procs: ProcSnap | undefined;
    if (needProcs) {
      procs = this.procs.get();
      this.lastProcAt = now;
    }
    const cx = this.cx(now, needProcs, procs);
    this.lineReplay = now < this.wokeUntil;
    try {
      for (const [k, s] of this.sessions) if (!s.tick(cx)) this.sessions.delete(k);
    } finally {
      this.lineReplay = false;
    }
  }

  private cx(now: number, _withProcs: boolean, procs?: ProcSnap): Cx {
    return { now, emit: this.emit, stats: this.stats, procs };
  }

  // ───────── 事件环 ─────────

  private emit: Emit = (type, s, { t, quiet }) => {
    if (this.rebuilding) return; // 重建：只改状态，不发事件
    const now = Date.now();
    s.markProgressSent(type === "progress" ? now : undefined);
    const e: SessionEvent = { seq: ++this.seq, at: new Date(t).toISOString(), key: s.key, type, session: bilingual(() => s.toPublic(this.opts.level(), now)) };
    if (this.lineReplay || now < this.wokeUntil || now - t > REPLAY_AGE_MS) e.replayed = true;
    if (quiet) e.quiet = true;
    this.ring.push(e);
    if (this.ring.length > RING_SIZE) this.ring.splice(0, this.ring.length - RING_SIZE);
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {}
    }
  };

  private saveSeq(force: boolean) {
    if (!this.opts.persistSeq || (!force && this.seq === this.seqSaved)) return;
    try {
      mkdirSync(dirname(SEQ_PATH), { recursive: true });
      writeFileSync(SEQ_PATH, JSON.stringify({ seq: this.seq, savedAt: new Date().toISOString() }));
      this.seqSaved = this.seq;
    } catch {}
  }

  subscribe(fn: (e: SessionEvent) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** 设置哪些会话不在这一路出现（托管的对话） */
  hideKeys(fn: (key: string) => boolean) {
    this.hide = fn;
  }

  /** 这个会话该不该在这一路出现；判断出错就照常出现 */
  shown(key: string): boolean {
    try {
      return !this.hide(key);
    } catch {
      return true;
    }
  }

  /** since 之后的事件；序号不在环里（太旧、或比当前还大）返回 null，手机应重拉 /v1/sessions */
  eventsSince(since: number): SessionEvent[] | null {
    if (!Number.isFinite(since) || since < 0 || since > this.seq) return null;
    if (since === this.seq) return [];
    const first = this.ring[0]?.seq;
    if (first === undefined || since < first - 1) return null;
    return this.ring.filter((e) => e.seq > since && this.shown(e.key));
  }

  /** 最近的非 progress 会话事件（最新的在前），给电脑端面板“现场”页用 */
  recentEvents(limit = 15): SessionEvent[] {
    const out: SessionEvent[] = [];
    for (let i = this.ring.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.ring[i]!;
      if (e.type === "progress" || !this.shown(e.key)) continue;
      out.push(e);
    }
    return out;
  }

  /** 长轮询：有新事件立刻回，没有就最多等 ms */
  waitEvents(since: number, ms: number): Promise<SessionEvent[] | null> {
    const now = this.eventsSince(since);
    if (now === null || now.length) return Promise.resolve(now);
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        off();
        resolve(this.eventsSince(since));
      };
      const off = this.subscribe(() => queueMicrotask(finish));
      const timer = setTimeout(finish, ms);
    });
  }

  // ───────── 对外 ─────────

  state(now = Date.now()): SessionsState {
    const level = this.opts.level();
    const today = this.stats.today;
    const list = [...this.sessions.values()]
      .filter((s) => s.state !== "gone" && s.lastT > 0 && this.shown(s.key))
      .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || b.activeT() - a.activeT());
    const sameDay = today.date === localDate(now);
    return {
      version: 1,
      now: new Date(now).toISOString(),
      seq: this.seq,
      contentLevel: level,
      sessions: list.map((s) => s.toPublic(level, now)),
      today: sameDay
        ? { turnsDone: today.turnsDone, turnsAborted: today.turnsAborted, workSec: today.workSec, longestTurnSec: today.longestTurnSec }
        : { turnsDone: 0, turnsAborted: 0, workSec: 0, longestTurnSec: 0 },
    };
  }

  /** 内部会话对象（命令行调试用） */
  rawSessions() {
    return [...this.sessions.values()].filter((s) => s.state !== "gone" && s.lastT > 0);
  }

  /**
   * 最近用过的工作目录和最后一行日志的时间（遥控的项目清单用），只读。
   * 含已退场的会话；追踪器本身只留最近几个小时的会话，更早的这里看不到
   */
  recentDirs(withinMs: number, now = Date.now()): { cwd: string; at: string; tool: Tool }[] {
    const out: { cwd: string; at: string; tool: Tool }[] = [];
    for (const s of this.sessions.values()) {
      if (s.cwd && s.lastT > 0 && now - s.lastT <= withinMs) out.push({ cwd: s.cwd, at: new Date(s.lastT).toISOString(), tool: s.tool });
    }
    return out;
  }

  /**
   * 电脑上这个会话的窗口是不是还开着（对话第三版：开着就不能直接接着写原会话）：
   * 追踪器认为没退场、最后一行日志在 openMs 内。无界面的一次性会话（claude -p、codex exec）
   * 这一轮结束后进程就退出了，空闲着就算关了
   */
  isOpen(key: string, now = Date.now(), openMs = 30 * 60_000): boolean {
    const s = this.sessions.get(key);
    if (!s || s.state === "gone" || s.lastT <= 0) return false;
    if (now - s.lastT >= openMs) return false;
    if ((s.entry === "sdk" || s.entry === "exec") && s.state === "idle") return false;
    return true;
  }

  /** 会话的工作目录（只给电脑这边用）；追踪器没有这个会话返回 undefined */
  cwdOf(key: string): string | undefined {
    return this.sessions.get(key)?.cwd;
  }

  /** 会话最后看到的模型（含已退场的，只读） */
  modelOf(key: string): string | undefined {
    return this.sessions.get(key)?.model ?? this.recentModels.get(key)?.model;
  }

  /** 同一个工具最近 withinMs 内电脑上（非手机托管）最新那个会话用的模型；拿不到返回 undefined */
  recentModel(tool: Tool, withinMs = 7 * 24 * 3600e3, now = Date.now()): string | undefined {
    let best: { model: string; at: number } | undefined;
    const consider = (key: string, sTool: Tool, model: string | undefined, at: number) => {
      if (sTool !== tool || !model || at <= 0 || now - at > withinMs) return;
      if (!this.shown(key)) return;
      if (!best || at > best.at) best = { model, at };
    };
    for (const [key, r] of this.recentModels) consider(key, r.tool, r.model, r.at);
    for (const [key, s] of this.sessions) consider(key, s.tool, s.model, s.lastT);
    return best?.model;
  }

  /** 会话详情；会话不存在（或已退场）返回 null */
  detail(key: string, now = Date.now()): SessionDetail | null {
    const s = this.sessions.get(key);
    if (!s || s.state === "gone" || s.lastT <= 0 || !this.shown(key)) return null;
    return s.toDetail(this.opts.level(), now);
  }

  /** 手机说"知道了"：停止重复提醒，并广播给其它手机 */
  ack(key: string): "ok" | "notFound" | "nothingToAck" {
    const s = this.sessions.get(key);
    if (!s || s.state === "gone") return "notFound";
    if (!s.ack()) return "nothingToAck";
    this.emit("progress", s, { t: Date.now() });
    return "ok";
  }

  watchedFiles() {
    return this.watches.size;
  }
}
