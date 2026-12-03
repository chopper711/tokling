import { projectName } from "../logscan";
// 会话状态机：吃统一内部事件，维护一个会话的常驻状态，产出一次性事件（设计文档第 4 节）
import { basename } from "node:path";
import { localDate } from "../summarize";
import type { Confidence, ContentLevel, Need, Outcome, Phase, Session, SessionDetail, SessionEventType, State, TimelineItem, Tool } from "../types";
import { CHOICE_TOOLS, NO_PERMISSION_TOOLS, type ActionKind, type Ev, type ToolStatus } from "./events";
import { allows, redact } from "./privacy";
import { hasProcess, newChildSince, type ProcSnap } from "./procs";
import { tr } from "../i18n";

/** 各种阈值，默认值见设计文档 */
export const RULES = {
  doneDelayMs: 3000, // end_turn 之后多久没新动静才算完成
  queueWaitMs: 10_000, // 有排队指令时最多再等多久（排队记录对不上时兜底）
  permWaitMs: 8000, // Claude 工具发出多久没结果才怀疑在等批准
  permMaxWaitMs: 60_000, // 误报后同类工具的门槛翻倍，最多到这里
  codexPermWaitMs: 30_000,
  stallMs: 10 * 60_000, // 进行中多久没动静算"可能卡住"
  goneMs: 30 * 60_000, // 多久没动静算退场
  procGoneMs: 60_000, // 进程不在了，再等这么久没动静就退场
  quietSec: 20, // 短任务阈值
  progressEveryMs: 3000, // progress 事件最密多久一条
  subagentFreshMs: 10 * 60_000, // 子代理文件多久没动就不算在跑
  timelineMax: 50, // 会话详情里本轮最多留多少条工具调用
  apiErrorGiveUpMs: 90_000, // 报错重试后这么久没动静就判出错
};

/** 本轮的一条工具调用（会话详情用，只在内存里） */
interface Step {
  id: string;
  at: number;
  kind: ActionKind;
  name: string;
  summary?: string;
  endedAt?: number;
  status: TimelineItem["status"];
}

/** 最后一条回复只留这么多字在内存里，发出去前再遮密钥、截到 80 字 */
const REPLY_KEEP = 200;

interface Pending {
  id: string;
  name: string;
  kind: ActionKind;
  summary?: string;
  permKey: string;
  startedAt: number;
  guessed?: boolean;
}

export interface PermStats {
  guesses: number; // 推断"在等批准"的次数
  confirmed: number; // 事后 permissionDecision 是人工点的
  falsePositives: number; // 事后是配置自动放行的（误报）
  unknown: number; // 事后没有 permissionDecision（Codex 没有这个字段）
  byTool: Record<string, { guesses: number; falsePositives: number }>;
}

export interface TodayStats {
  date: string;
  turnsDone: number;
  turnsAborted: number;
  workSec: number;
  longestTurnSec: number;
}

export interface Stats {
  perm: PermStats;
  today: TodayStats;
}

export function newStats(): Stats {
  return {
    perm: { guesses: 0, confirmed: 0, falsePositives: 0, unknown: 0, byTool: {} },
    today: { date: localDate(Date.now()), turnsDone: 0, turnsAborted: 0, workSec: 0, longestTurnSec: 0 },
  };
}

export type Emit = (type: SessionEventType, s: Sess, opts: { t: number; quiet?: boolean }) => void;

export interface Cx {
  now: number;
  emit: Emit;
  stats: Stats;
  procs?: ProcSnap;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** 一轮出错的原因码换成给人看的字；不认识的（Codex 的 interrupted 之类）原样给 */
export function reasonText(code: string): string {
  if (code === "quota") return tr("额度用完", "Out of quota");
  if (code === "apiError") return tr("接口报错", "API error");
  return code;
}

export class Sess {
  entry?: string;
  cwd?: string;
  branch?: string;
  model?: string;
  title?: string;
  titleRank = 0;
  permissionMode?: string;
  approvalNever = false;

  state: State = "idle";
  phase?: Phase;
  need?: Need;
  needId?: string;
  confidence: Confidence = "high";
  source: "log" | "infer" = "log";
  action?: { kind: ActionKind; name: string; summary?: string; startedAt: number };
  pending = new Map<string, Pending>();
  turn?: { startedAt: number; tokens: number; costUSD: number; toolCalls: number };
  queued = 0;
  last?: { outcome: Outcome; endedAt: number; durationSec: number; tokens: number; reason?: string };
  contextPercent?: number;
  acked = false;
  /** 本轮（没有进行中的轮次时是上一轮）的工具调用流水 */
  timeline: Step[] = [];
  lastReply?: string;

  lastT = 0; // 最后一行日志的时间
  private endTurnAt?: number;
  private endMsg?: string;
  private endQuestion = false;
  private endConfirmed = false;
  private apiErr?: { at: number; wait: number };
  private seenUsage = new Set<string>();
  private permHistory = new Map<string, string>(); // permKey → "config" / "user" / …
  private permThreshold = new Map<string, number>();
  private subagents = new Map<string, { running: boolean; firstT: number; lastT: number }>();
  private subLastT = 0;
  private subWasRunning = false;
  private subEndedAt = 0;
  private progressDirty = false;
  private lastProgressAt = 0;
  private lastProgressSig = "";

  constructor(public key: string, public tool: Tool) {}

  // ───────── 吃事件 ─────────

  apply(ev: Ev, cx: Cx) {
    if (ev.k === "meta") return this.applyMeta(ev);
    const t = ev.t;
    // 分叉/恢复出来的文件会把旧历史原样抄一遍：比已经见过的还早一分钟以上的行不再改状态
    if (t < this.lastT - 60_000) return;
    // 重建时一口气读很多行，中间没有定时器；先按这行的时间把"该过期的"推进一遍（3 秒完成、30 分钟退场等）
    if (this.lastT > 0 && t - this.lastT > 1000) this.tick({ ...cx, now: t, procs: undefined }, true);
    this.lastT = Math.max(this.lastT, t);
    if (this.state === "stalled") this.resume(t, cx);

    switch (ev.k) {
      case "prompt":
        if (this.turn) {
          // 本轮没结束又来一句（排队的、插话的、子任务通知）：接着算同一轮
          this.endTurnAt = undefined;
          this.setPhase("thinking");
        } else this.startTurn(t, cx);
        return;
      case "thinking":
      case "writing":
      case "toolUse": {
        if (!this.turn) this.startTurn(t, cx);
        if (this.endTurnAt !== undefined && ev.msgId !== this.endMsg) this.endTurnAt = undefined; // stop hook 让它接着干了
        this.apiErr = undefined;
        if (ev.k === "toolUse") {
          const p: Pending = { id: ev.id, name: ev.name, kind: ev.kind, summary: ev.summary, permKey: ev.permKey, startedAt: t };
          this.pending.set(ev.id, p);
          this.turn!.toolCalls++;
          this.timeline.push({ id: ev.id, at: t, kind: ev.kind, name: ev.name, summary: ev.summary, status: "running" });
          if (this.timeline.length > RULES.timelineMax) this.timeline.splice(0, this.timeline.length - RULES.timelineMax);
          this.setAction(p);
          this.setPhase(ev.kind === "agent" ? "subagent" : "tool");
          if (CHOICE_TOOLS.has(ev.name)) this.enterNeed("choice", "high", "log", p, cx);
        } else if (!this.pending.size) this.setPhase(ev.k);
        return;
      }
      case "toolResult": {
        const p = this.pending.get(ev.id);
        this.pending.delete(ev.id);
        this.endStep(ev.id, t, resultStatus(ev.status, ev.decision?.decision));
        if (p && ev.decision?.source) this.permHistory.set(p.permKey, ev.decision.source.startsWith("user") ? "user" : ev.decision.source);
        if (p?.guessed) this.verify(p, ev.decision?.source, cx);
        const rest = [...this.pending.values()];
        if (rest.length) {
          this.setAction(rest[rest.length - 1]);
          this.setPhase("tool");
        } else {
          this.setAction(undefined);
          if (this.turn) this.setPhase("thinking");
        }
        if (this.state === "needsAction" && (this.needId === ev.id || !this.pending.has(this.needId ?? ""))) {
          this.state = "working";
          this.need = undefined;
          this.needId = undefined;
          this.confidence = "high";
          this.source = "log";
          this.acked = false;
          cx.emit("resolved", this, { t });
          this.markProgressSent();
        }
        return;
      }
      case "endTurn":
        if (!this.turn) return;
        this.endTurnAt = t;
        this.endMsg = ev.msgId;
        this.endQuestion = ev.question;
        this.endConfirmed = false;
        this.pending.clear();
        this.setAction(undefined);
        this.setPhase("writing");
        if (this.state === "needsAction") {
          this.state = "working";
          this.need = undefined;
          this.confidence = "high";
          this.source = "log";
        }
        return;
      case "turnEndConfirm":
        if (this.endTurnAt !== undefined) this.endConfirmed = true;
        return;
      case "complete":
        if (this.turn) this.finish("done", t, cx);
        return;
      case "aborted":
        if (this.turn) this.finish("aborted", t, cx, ev.reason);
        else if (this.state === "needsAction") this.toIdle();
        return;
      case "apiError":
        if (!this.turn) return;
        this.apiErr = { at: t, wait: ev.retryInMs };
        this.setPhase("retrying");
        return;
      case "fatal":
        if (!this.turn) this.startTurn(t, cx);
        // 存原因码，发出去时再按请求的语言出字（见 state()），手机切语言后立刻跟上
        this.finish("failed", t, cx, ev.reason);
        return;
      case "compact":
        if (this.turn) this.setPhase("compacting");
        return;
      case "queue":
        if (ev.op === "enqueue") this.queued++;
        else if (ev.op === "dequeue" || ev.op === "remove") this.queued = Math.max(0, this.queued - 1);
        else if (ev.op === "popAll" || ev.op === "clear") this.queued = 0;
        return;
      case "usage":
        if (this.seenUsage.has(ev.id)) return;
        this.seenUsage.add(ev.id);
        if (this.seenUsage.size > 2000) this.seenUsage = new Set([...this.seenUsage].slice(-500));
        if (ev.contextPercent !== undefined) this.contextPercent = ev.contextPercent;
        if (this.turn) {
          this.turn.tokens += ev.tokens;
          this.turn.costUSD += ev.costUSD;
        }
        return;
      case "reply":
        if (ev.text.trim()) this.lastReply = [...ev.text.trim()].slice(0, REPLY_KEEP).join("");
        return;
      case "activity":
        return;
    }
  }

  private endStep(id: string, t: number, status: ToolStatus) {
    for (let i = this.timeline.length - 1; i >= 0; i--) {
      const st = this.timeline[i];
      if (st.id !== id) continue;
      if (st.status === "running") {
        st.status = status;
        st.endedAt = t;
      }
      return;
    }
  }

  private applyMeta(ev: Extract<Ev, { k: "meta" }>) {
    if (ev.cwd) this.cwd = ev.cwd.replace(/^file:\/\//, "");
    if (ev.branch) this.branch = ev.branch;
    if (ev.entry) this.entry = ev.entry;
    if (ev.model) this.model = ev.model;
    if (ev.permissionMode) this.permissionMode = ev.permissionMode;
    if (ev.approvalNever !== undefined) this.approvalNever = ev.approvalNever;
    if (ev.title && (ev.titleRank ?? 0) >= this.titleRank) {
      this.title = ev.title;
      this.titleRank = ev.titleRank ?? 0;
    }
  }

  /** 子代理文件里的一行：不算独立会话，只给父会话记"子任务在跑"，并算作父会话有动静 */
  applySubagent(agent: string, evs: Ev[], cx: Cx) {
    const a = this.subagents.get(agent) ?? { running: false, firstT: Infinity, lastT: 0 };
    for (const ev of evs) {
      if (ev.k === "meta" || ev.t === undefined) continue;
      a.firstT = Math.min(a.firstT, ev.t);
      a.lastT = Math.max(a.lastT, ev.t);
      if (ev.k === "endTurn" || ev.k === "complete" || ev.k === "aborted" || ev.k === "fatal") a.running = false;
      else if (ev.k === "prompt" || ev.k === "thinking" || ev.k === "writing" || ev.k === "toolUse" || ev.k === "toolResult") a.running = true;
      if (ev.t > this.subLastT) {
        this.subLastT = ev.t;
        if (this.state === "stalled") this.resume(ev.t, cx);
      }
    }
    this.subagents.set(agent, a);
  }

  /** now 这一刻有几个子代理在跑：按它的日志起止时间算，最后一行之后还没结束的，10 分钟内都算 */
  runningSubagents(now: number) {
    let n = 0;
    for (const a of this.subagents.values()) {
      if (a.firstT > now) continue;
      if (now <= a.lastT || (a.running && now - a.lastT < RULES.subagentFreshMs)) n++;
    }
    return n;
  }

  /** 到 now 为止最后一次有动静的时间（含子代理）。重建时子代理文件先读完，所以要按 now 截一下 */
  activeT(now = Infinity) {
    let t = this.lastT;
    if (this.subLastT <= now) return Math.max(t, this.subLastT);
    for (const a of this.subagents.values()) if (a.firstT <= now) t = Math.max(t, Math.min(a.lastT, now));
    return t;
  }

  // ───────── 按时间推进（每秒一次） ─────────

  /** 返回 false 表示会话已退场，应从列表里拿掉。virtual=true 是按日志时间补推进，只做到期类的转移 */
  tick(cx: Cx, virtual = false): boolean {
    if (this.state === "gone") return false;
    const now = cx.now;
    const subs = this.runningSubagents(now);
    if (this.subWasRunning && subs === 0) this.subEndedAt = now;
    this.subWasRunning = subs > 0;

    if (this.turn) {
      // 完成：end_turn 后 3 秒没新动静、没排队、没有子代理在跑
      if (this.endTurnAt !== undefined) {
        if (subs > 0) this.setPhase("subagent");
        else {
          const base = Math.max(this.endTurnAt, this.subEndedAt);
          const waitQueue = this.queued > 0 && now - base < RULES.queueWaitMs;
          if (!waitQueue && (this.endConfirmed || now - base >= RULES.doneDelayMs)) {
            this.queued = 0;
            this.finish("done", this.endTurnAt, cx);
          }
        }
      } else if (subs > 0 && !this.pending.size && this.state === "working") this.setPhase("subagent");
    }

    if (this.turn && this.apiErr && this.lastT <= this.apiErr.at && now - this.apiErr.at > this.apiErr.wait + RULES.apiErrorGiveUpMs) {
      this.finish("failed", this.apiErr.at, cx, tr("接口报错", "API error"));
    }

    if (!virtual && this.turn && this.state === "working" && this.endTurnAt === undefined) {
      for (const p of this.pending.values()) {
        if (p.guessed || !this.mayWaitForPermission(p, now, cx.procs)) continue;
        p.guessed = true;
        cx.stats.perm.guesses++;
        const bt = (cx.stats.perm.byTool[p.permKey] ??= { guesses: 0, falsePositives: 0 });
        bt.guesses++;
        this.enterNeed("permission", "guess", "infer", p, cx);
        break;
      }
    }

    const quietFor = now - this.activeT(now);
    const procGone = cx.procs ? hasProcess(cx.procs, this.tool) === false : false;
    if (quietFor >= RULES.goneMs || (procGone && quietFor >= RULES.procGoneMs)) {
      this.state = "gone";
      this.phase = undefined;
      this.need = undefined;
      this.action = undefined;
      this.turn = undefined; // 没结束的那一轮不进统计
      this.endTurnAt = undefined;
      this.pending.clear();
      this.confidence = "guess";
      this.source = "infer";
      cx.emit("ended", this, { t: now });
      return false;
    }

    if (!virtual && this.turn && this.state === "working" && now - this.activeT(now) >= RULES.stallMs) {
      this.state = "stalled";
      this.confidence = "guess";
      this.source = "infer";
      this.acked = false;
      cx.emit("stalled", this, { t: now });
    }

    if (!virtual && this.progressDirty && this.state === "working" && now - this.lastProgressAt >= RULES.progressEveryMs) {
      this.progressDirty = false;
      // 中间来回变了几次、最后又变回上次发过的样子，就不发
      if (this.progressSig() !== this.lastProgressSig) {
        this.markProgressSent(now);
        cx.emit("progress", this, { t: now });
      }
    }
    return true;
  }

  /** 设计文档 4.2 的五条（Claude）和 4.3 的推测规则（Codex） */
  private mayWaitForPermission(p: Pending, now: number, procs?: ProcSnap): boolean {
    if (CHOICE_TOOLS.has(p.name)) return false;
    if (this.tool === "codex") {
      if (this.approvalNever) return false;
      if (now - p.startedAt < RULES.codexPermWaitMs) return false;
      return procs ? newChildSince(procs, "codex", p.startedAt) === false : false;
    }
    // 1. 跳过权限的模式
    const mode = this.permissionMode;
    if (mode === "bypassPermissions" || mode === "dontAsk") return false;
    if (mode === "acceptEdits" && p.kind === "edit") return false;
    // 5. 只读类工具、子代理
    if (NO_PERMISSION_TOOLS.has(p.name) || p.kind === "read" || p.kind === "search" || p.kind === "agent") return false;
    // 2. 同一会话里同类工具之前是配置自动放行的
    if (this.permHistory.get(p.permKey) === "config") return false;
    // 4. 时间（误报过的同类工具门槛更高）
    if (now - p.startedAt < (this.permThreshold.get(p.permKey) ?? RULES.permWaitMs)) return false;
    // 3. 跑命令类：Claude 进程下面有新起的子进程就是在跑
    if (p.kind === "shell" && procs && newChildSince(procs, "claude", p.startedAt) === true) return false;
    return true;
  }

  private verify(p: Pending, source: string | undefined, cx: Cx) {
    const s = cx.stats.perm;
    if (!source) s.unknown++;
    else if (source.startsWith("user")) s.confirmed++;
    else {
      s.falsePositives++;
      (s.byTool[p.permKey] ??= { guesses: 0, falsePositives: 0 }).falsePositives++;
      const cur = this.permThreshold.get(p.permKey) ?? RULES.permWaitMs;
      this.permThreshold.set(p.permKey, Math.min(cur * 2, RULES.permMaxWaitMs));
    }
  }

  // ───────── 状态切换 ─────────

  private startTurn(t: number, cx: Cx) {
    this.turn = { startedAt: t, tokens: 0, costUSD: 0, toolCalls: 0 };
    this.timeline = [];
    this.state = "working";
    this.need = undefined;
    this.needId = undefined;
    this.confidence = "high";
    this.source = "log";
    this.acked = false;
    this.pending.clear();
    this.action = undefined;
    this.endTurnAt = undefined;
    this.apiErr = undefined;
    this.phase = "thinking";
    this.progressDirty = false;
    cx.emit("started", this, { t });
  }

  private finish(outcome: Outcome, t: number, cx: Cx, reason?: string) {
    const turn = this.turn!;
    const durationSec = Math.max(0, Math.round((t - turn.startedAt) / 1000));
    this.last = { outcome, endedAt: t, durationSec, tokens: turn.tokens, reason };
    const today = cx.stats.today;
    const d = localDate(cx.now);
    if (today.date !== d) Object.assign(today, { date: d, turnsDone: 0, turnsAborted: 0, workSec: 0, longestTurnSec: 0 });
    if (localDate(t) === d) {
      if (outcome === "done") today.turnsDone++;
      if (outcome === "aborted") today.turnsAborted++;
      today.workSec += durationSec;
      today.longestTurnSec = Math.max(today.longestTurnSec, durationSec);
    }
    const question = outcome === "done" && this.endQuestion;
    // 没等到结果就收尾的工具调用：完成的算成功，中断/出错的算出错
    for (const st of this.timeline) {
      if (st.status !== "running") continue;
      st.status = outcome === "done" ? "ok" : "error";
      st.endedAt = Math.max(st.at, t);
    }
    this.turn = undefined;
    this.endTurnAt = undefined;
    this.endQuestion = false;
    this.apiErr = undefined;
    this.pending.clear();
    this.action = undefined;
    this.phase = undefined;
    this.needId = undefined;
    this.acked = false;
    this.progressDirty = false;
    if (outcome === "failed") {
      this.state = "failed";
      this.need = undefined;
      this.confidence = "high";
      this.source = "log";
    } else if (question) {
      // 最后一段以问句结尾：推测在等你回复（低可靠，只改状态，不单独发 needsAction 事件）
      this.state = "needsAction";
      this.need = "reply";
      this.confidence = "guess";
      this.source = "infer";
    } else this.toIdle();
    const type: SessionEventType = outcome === "done" ? "done" : outcome === "aborted" ? "aborted" : "failed";
    cx.emit(type, this, { t, quiet: outcome === "done" && durationSec < RULES.quietSec });
  }

  private toIdle() {
    this.state = "idle";
    this.need = undefined;
    this.needId = undefined;
    this.confidence = "high";
    this.source = "log";
  }

  private enterNeed(need: Need, confidence: Confidence, source: "log" | "infer", p: Pending, cx: Cx) {
    this.state = "needsAction";
    this.need = need;
    this.needId = p.id;
    this.confidence = confidence;
    this.source = source;
    this.acked = false;
    this.setAction(p);
    cx.emit("needsAction", this, { t: Math.max(p.startedAt, Math.min(cx.now, this.lastT || cx.now)) });
  }

  private resume(t: number, cx: Cx) {
    this.state = "working";
    this.confidence = "high";
    this.source = "log";
    this.acked = false;
    cx.emit("resumed", this, { t });
  }

  private progressSig() {
    return `${this.state}|${this.phase ?? ""}|${this.action?.name ?? ""}|${this.action?.startedAt ?? ""}`;
  }

  /** 发了一条带会话全貌的事件，手机已经知道现在的样子了 */
  markProgressSent(now?: number) {
    this.lastProgressSig = this.progressSig();
    this.progressDirty = false;
    if (now !== undefined) this.lastProgressAt = now;
  }

  private setPhase(p: Phase | undefined) {
    if (this.phase !== p) {
      this.phase = p;
      this.progressDirty = true;
    }
  }

  private setAction(p: Pending | undefined) {
    const next = p ? { kind: p.kind, name: p.name, summary: p.summary, startedAt: p.startedAt } : undefined;
    if (this.action?.name !== next?.name || this.action?.startedAt !== next?.startedAt) this.progressDirty = true;
    this.action = next;
  }

  ack() {
    if (this.state === "needsAction" || this.state === "failed" || this.state === "stalled") {
      this.acked = true;
      return true;
    }
    return false;
  }

  // ───────── 对外格式 ─────────

  /** 会话详情：本轮工具调用流水 + 最后一条回复开头（按内容档位裁剪） */
  toDetail(level: ContentLevel, now: number): SessionDetail {
    const detail = allows(level, "detail");
    // "只显示工具"档连动作流水也不发（设计文档第 9 节）
    const timeline: TimelineItem[] = !allows(level, "project") ? [] : this.timeline.slice(-RULES.timelineMax).map((st) => {
      const it: TimelineItem = { at: iso(st.at), kind: st.kind, name: st.name, status: st.status };
      if (detail && st.summary) it.summary = redact(st.summary);
      if (st.endedAt !== undefined) it.durationSec = Math.max(0, Math.round((st.endedAt - st.at) / 100) / 10);
      return it;
    });
    const out: SessionDetail = { session: this.toPublic(level, now), timeline };
    if (detail && this.lastReply) out.lastReply = redact(this.lastReply, 80);
    return out;
  }

  toPublic(level: ContentLevel, now: number): Session {
    const proj = allows(level, "project");
    const detail = allows(level, "detail");
    const s: Session = {
      key: this.key,
      tool: this.tool,
      state: this.state,
      confidence: this.confidence,
      source: this.source,
      updatedAt: iso(this.activeT(now) || now),
    };
    if (this.entry) s.entry = this.entry;
    if (proj && this.cwd) s.project = projectName(this.cwd) ?? basename(this.cwd.replace(/[\\/]+$/, "")); // 和花费分析同一套：先找仓库根
    if (proj && this.title) s.title = redact(this.title, 60); // 会话名称在“项目和动作”档就发：首页要显示（录屏模式下手机自己隐藏）
    if (proj && this.branch) s.branch = this.branch;
    if (this.model) s.model = this.model;
    if (this.phase && (this.state === "working" || this.state === "stalled" || this.state === "needsAction")) s.phase = this.phase;
    if (this.need && this.state === "needsAction") s.need = this.need;
    if (proj && this.action) {
      s.action = { kind: this.action.kind, name: this.action.name, startedAt: iso(this.action.startedAt) };
      if (detail && this.action.summary) s.action.summary = redact(this.action.summary);
    }
    if (this.turn) {
      s.turn = {
        startedAt: iso(this.turn.startedAt),
        tokens: this.turn.tokens,
        costUSD: Math.round(this.turn.costUSD * 10000) / 10000,
        toolCalls: this.turn.toolCalls,
        subagents: this.runningSubagents(now),
        queued: this.queued,
      };
    }
    if (this.last) {
      s.last = { outcome: this.last.outcome, endedAt: iso(this.last.endedAt), durationSec: this.last.durationSec, tokens: this.last.tokens };
      if (this.last.reason) s.last.reason = reasonText(this.last.reason);
    }
    if (this.contextPercent !== undefined) s.contextPercent = this.contextPercent;
    if (this.acked) s.acked = true;
    return s;
  }
}

/** 工具结果 → 流水里的状态：解析器给了就用；权限记录是拒绝的算 denied */
export function resultStatus(status: ToolStatus | undefined, decision: string | undefined): ToolStatus {
  if (decision === "reject" || decision === "deny") return "denied";
  return status ?? "ok";
}
