// 手机发起的对话（设计文档第 16.2 节）：会话表、聊天记录落盘、并发上限、空闲关进程、重启恢复，
// 并把驱动要的批准接到待批准表。驱动只管翻译事件，这里管"一个对话"的全部状态。
// 消息由这里排队，一次只交给驱动一条：上一轮 turnEnd 之后才发下一条，"在跑"的判断不依赖驱动怎么排队。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { redact, scrubPaths } from "../sessions/privacy";
import { CHAT_MODES, TOOLS, TOOL_NAME, type ActionKind, type ApprovalOutcome, type ChatItem, type ChatMode, type ManagedSession, type ModelMismatch, type PcClient, type Tool } from "../types";
import type { AgentDriver, AgentEvent, AgentHandle, AgentModel, ToolDetail } from "./agent";
import type { Approvals } from "./approvals";
import { clipDetail, DETAIL_MAX, finishDetail, relPaths } from "./detail";
import type { ModelEntry, Models } from "./models";
import { clientName, openOnPc, type PcLog } from "./pc-log";
import type { Project } from "./projects";
import { currentLang, tr, withLang, type Lang } from "../i18n";

export const MAX_RUNNING = 3;
export const IDLE_CLOSE_MS = 900_000;
/**
 * 一轮结束后过这么久再记锚点（毫秒）：等 AI 把这一轮的记录写完，免得把自己写的当成电脑上后来聊的。
 * 这段时间里来了新消息就只记锚点、不对账
 */
export const ANCHOR_SETTLE_MS = 2_000;
/** 对账时插进来的电脑上后来聊的内容最多几条 */
export const PC_SINCE_MAX = 30;
/** 电脑上后来聊的内容前面那条分隔线 */
export const PC_SINCE_DIVIDER = "下面是电脑上后来聊的"; // i18n-ok 英文见 pcSinceDivider
const pcSinceDivider = () => tr(PC_SINCE_DIVIDER, "Continued on your computer");
const START_TIMEOUT_MS = 30_000;
const START_DEDUPE_MS = 5 * 60_000;
const MAX_ITEMS = 2000;
/** 攒到这么多条才剪回 MAX_ITEMS，免得每条都重写整个文件 */
const TRIM_AT = 2200;
const MAX_PAGE = 200;
const RECENT_IDS = 50;
const TITLE_MAX = 40;
const ACTIVITY_MAX = 120;
const RESTART_NOTE = () => tr("小助手重启了，这一轮没跑完", "The Helper restarted before this turn finished");
/** 接过来的电脑会话：上文后面的分隔线 */
export const PC_DIVIDER = "前面是电脑上的对话"; // i18n-ok 英文见 pcDivider
const pcDivider = () => tr(PC_DIVIDER, "Earlier messages are from your computer");
const PREFACE_MAX = 60;
/** 逐字回复同一条最多这么久推一次（毫秒） */
export const TEXT_PUSH_MS = 150;
/** 运行中命令的输出同一条最多这么久推一次（毫秒） */
export const OUTPUT_PUSH_MS = 300;
/** 运行中输出的原文在内存里最多留这么多（比上限多留一点，路径替换后还够 16000） */
const OUTPUT_BUF = DETAIL_MAX.output + 4_000;

const WITHDRAWN: ApprovalOutcome = { decision: "none", reason: "withdrawn" };

export class ChatError extends Error {
  constructor(
    /** locked：电脑上正开着这个对话（Codex 的写锁），第四版 */
    public code: "notFound" | "busy" | "badRequest" | "failed" | "locked",
    message: string,
  ) {
    super(message);
    this.name = "ChatError";
  }
}

type AskInput = Parameters<Parameters<AgentDriver["open"]>[0]["ask"]>[0];
type Timer = ReturnType<typeof setTimeout>;
export type ChatEmit =
  | { type: "chat"; key: string; item: ChatItem }
  | { type: "chatState"; key: string; running: boolean; title?: string; mode?: ChatMode; activeModel?: string; activeModelName?: string; modelMismatch?: ModelMismatch | null };

/** 会话表里的一条（control-sessions.json） */
interface Rec {
  key: string;
  tool: Tool;
  resumeId: string;
  /** 这个会话用过的所有会话 id（Claude 接着聊时可能换 id），钩子去重要全认 */
  ids: string[];
  cwd: string;
  project: string;
  mode: ChatMode;
  deviceId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** 开始跑和跑完时落盘；重启时还标着就说明那一轮没跑完 */
  running: boolean;
  /** 排队中的消息条数，只用来在重启后说"还有 N 条消息没有发出"；消息本身不落盘 */
  queued: number;
  /** 手机选的模型、强度（第三版）；没选过就不带，跟电脑上平时一样 */
  model?: string;
  effort?: string;
  /** 手机发起的，还是接过来的电脑会话 */
  origin?: "phone" | "pc";
  /** 接过来时分出了一份新会话（原会话没动） */
  forked?: boolean;
  /** 电脑上这个会话是用什么开的（第四版，接原会话的才有） */
  client?: PcClient;
  /** 接过来之前电脑上聊的在哪（原会话 key、到第几条为止），手机对话页上面自动拉出来 */
  earlier?: { key: string; before: number };
  /** 原会话文件里我们最后看到的那条记录（第四版对账用）；没有就是还不知道 */
  anchor?: string;
  /** AI 实际在用的模型（1.1.2，驱动报上来的）；没报过就不带 */
  activeModel?: string;
  /** 电脑上用的模型（1.1.2：接管时读原会话最后一条 assistant 的 model，新对话取最近 7 天电脑会话的模型） */
  pcModel?: string;
  /** 跟电脑上一样时，实际模型和 pcModel 不一致的提醒信息；一致或手机自己选了模型就清掉 */
  modelMismatch?: ModelMismatch;
}

/** 发起对话 / 接着聊电脑上的会话共用的参数 */
export interface StartOpts {
  tool: Tool;
  project: Project;
  mode: ChatMode;
  text: string;
  clientMsgId: string;
  deviceId: string;
  model?: string;
  effort?: string;
  /** 手机新开对话时电脑上最近用的模型（由路由从会话追踪器取） */
  pcModel?: string;
  /** 接着聊电脑上的会话：原会话 id、要不要分一份、放在开头的上文 */
  adopt?: {
    id: string;
    fork: boolean;
    title?: string;
    preface: { role: ChatItem["role"]; text: string; kind?: ChatItem["kind"]; status?: ChatItem["status"] }[];
    /** 电脑上这个会话是用什么开的（第四版） */
    client?: PcClient;
    /** 接手时电脑上这个会话已经有多少条（读会话记录时的 total + 1）：n 小于它的是接手前聊的，手机对话页上面拉出来 */
    earlierBefore?: number;
    /** 原会话里电脑上最后用的模型（没传时由 pcLog.lastModel 补读） */
    pcModel?: string;
  };
}

/** 排着队、还没交给驱动的一条；n 是它在聊天记录里那条 user 的编号，没发出去时标 failed 用 */
interface Queued {
  text: string;
  clientMsgId: string;
  model: AgentModel;
  n?: number;
}

interface Conv {
  rec: Rec;
  items: ChatItem[];
  nextN: number;
  recentIds: string[];
  handle?: AgentHandle;
  /** 每开一次进程、关一次进程都加一，旧进程迟到的事件和批准按它丢掉 */
  gen: number;
  /** 有一轮在驱动手里 */
  inFlight: boolean;
  /** 还没交给驱动的消息；进程没了、用户点停时整个丢掉。model 是发这条时选的模型和强度 */
  queue: Queued[];
  /** 已经交给驱动、这一轮还没结束的那条 */
  current?: Queued;
  /** 刚跑完一轮（或进程半路没了），锚点要等记录写完再记；为真时不对账 */
  anchorStale?: boolean;
  anchorTimer?: Timer;
  /** 当前进程用的模型、强度和批准模式（开进程时传的，或之后 configure 过的） */
  applied?: AgentModel;
  /** 驱动的工具调用 id → 聊天记录里的 n */
  actN: Map<string, number>;
  /** 驱动的回复段落 id → 还在 streaming 的那一条的 n */
  textN: Map<string, number>;
  /** 运行中工具的输出原文（路径没替换、只留末尾一段），按 n 存；cut 表示前面丢过 */
  outBuf: Map<number, { raw: string; cut: boolean }>;
  /** activity 的 n → 开始的时间，算 durationMs 用 */
  actStart: Map<number, number>;
  idle?: Timer;
  activeAt: number;
}

/** 还没拿到会话 id 的启动中对话 */
interface Starting {
  fail: (err: Error) => void;
}

const toolName = (t: Tool) => TOOL_NAME[t] ?? t;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export class Chats {
  private readonly drivers: Partial<Record<Tool, AgentDriver>>;
  private readonly approvals: Approvals;
  private readonly dir: string;
  private readonly chatDir: string;
  private readonly tablePath: string;
  private readonly now: () => number;
  private readonly emitFn: (e: ChatEmit) => void;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private readonly convs = new Map<string, Conv>();
  /** `工具:用过的会话 id` → 会话 key */
  private readonly alias = new Map<string, string>();
  private readonly starting = new Set<Starting>();
  /** clientMsgId → 最近 5 分钟内的 start，重发时直接给同一个结果 */
  private readonly starts = new Map<string, { at: number; p: Promise<ManagedSession>; key?: string }>();
  /** `会话 key#n` → 上次推给手机的时间和攒着的定时器（节流合并） */
  private readonly pushes = new Map<string, { last: number; timer?: Timer }>();
  private readonly home: string;
  private readonly pcLog?: PcLog;
  private readonly models?: Pick<Models, "get" | "cached">;
  private readonly oldBin?: (tool: Tool) => { version: string; newer: string } | undefined;
  private readonly recentPcModel?: (tool: Tool) => string | undefined;
  /** 设备 id → 它的语言；对话里后来补的说明按发起对话的手机的语言写。没有就用当前语言 */
  private readonly langOf?: (deviceId: string) => Lang;
  private genSeq = 0;

  constructor(deps: {
    drivers: Partial<Record<Tool, AgentDriver>>;
    approvals: Approvals;
    dir: string;
    now?: () => number;
    emit: (e: ChatEmit) => void;
    setTimer?: typeof setTimeout;
    clearTimer?: typeof clearTimeout;
    /** 用户目录，detail 里的路径替换成 ~ 用；测试可以换 */
    home?: string;
    /** 读电脑上的原会话文件（第四版：认客户端、发消息前对账）；没有就不对账 */
    pcLog?: PcLog;
    /** 模型清单（用来反查 modelMismatch.pickId）；没有就不带 pickId */
    models?: Pick<Models, "get" | "cached">;
    /** 检查小助手当前用的工具是不是旧版（本机还有更高版本） */
    oldBin?: (tool: Tool) => { version: string; newer: string } | undefined;
    /** 手机新开对话时查最近 7 天电脑会话的模型；路由没传 pcModel 时兜底 */
    recentPcModel?: (tool: Tool) => string | undefined;
    /** 设备 id → 语言（server.ts 从配置里查）；测试可以不给 */
    langOf?: (deviceId: string) => Lang;
  }) {
    this.drivers = deps.drivers;
    this.approvals = deps.approvals;
    this.dir = deps.dir;
    this.chatDir = join(deps.dir, "control-chats");
    this.tablePath = join(deps.dir, "control-sessions.json");
    this.now = deps.now ?? Date.now;
    this.emitFn = deps.emit;
    this.setTimer = deps.setTimer ?? setTimeout;
    this.clearTimer = deps.clearTimer ?? clearTimeout;
    this.home = deps.home ?? homedir();
    if (deps.pcLog) this.pcLog = deps.pcLog;
    if (deps.models) this.models = deps.models;
    if (deps.oldBin) this.oldBin = deps.oldBin;
    if (deps.recentPcModel) this.recentPcModel = deps.recentPcModel;
    if (deps.langOf) this.langOf = deps.langOf;
    this.load();
  }

  /**
   * 发起会话并发出第一句话；带 adopt 时是接着聊电脑上的会话（第三版）。
   * 会话 id 要等驱动给，所以是异步的；30 秒拿不到就报错并收尾
   */
  start(opts: StartOpts): Promise<ManagedSession> {
    const t = this.now();
    for (const [id, s] of this.starts) if (t - s.at >= START_DEDUPE_MS) this.starts.delete(id);
    const id = opts.clientMsgId;
    const hit = id ? this.starts.get(id) : undefined;
    if (hit) {
      if (hit.key === undefined) return hit.p; // 还在进行中
      const c = this.convs.get(hit.key);
      if (c) return Promise.resolve(this.view(c));
      this.starts.delete(id); // 已经被删掉了，当成新的 start
    }
    let p: Promise<ManagedSession>;
    try {
      p = this.doStart(opts);
    } catch (e) {
      return Promise.reject(e);
    }
    if (id) {
      const entry: { at: number; p: Promise<ManagedSession>; key?: string } = { at: t, p };
      this.starts.set(id, entry);
      p.then(
        (v) => {
          entry.key = v.key;
        },
        // 失败了允许用同一个 clientMsgId 重试
        () => {
          if (this.starts.get(id) === entry) this.starts.delete(id);
        },
      );
    }
    return p;
  }

  /** 这个 clientMsgId 的 start 会不会命中去重（进行中，或 5 分钟内成功、会话还在） */
  startDuplicate(clientMsgId: string): boolean {
    const hit = clientMsgId ? this.starts.get(clientMsgId) : undefined;
    if (!hit || this.now() - hit.at >= START_DEDUPE_MS) return false;
    return hit.key === undefined || this.convs.has(hit.key);
  }

  /**
   * 进程不在就用 resumeId 重新起；有一轮在跑时先排队。
   * pick 里带了模型 / 强度 / 批准模式就从这一条起换掉（调用方已按白名单校验）；不带的保持会话当前的
   */
  send(key: string, text: string, clientMsgId: string, pick: AgentModel = {}): void {
    const c = this.get(key);
    if (!text.trim()) throw new ChatError("badRequest", tr("消息不能是空的", "Message can’t be empty"));
    if (clientMsgId && c.recentIds.includes(clientMsgId)) return;
    const modeChanged = !!(pick.mode && pick.mode !== c.rec.mode);
    const clearedMismatch = !!(pick.model && c.rec.modelMismatch);
    if (pick.model) {
      c.rec.model = pick.model;
      delete c.rec.modelMismatch;
    }
    if (pick.effort) c.rec.effort = pick.effort;
    if (modeChanged) c.rec.mode = pick.mode!;
    // 接原会话的：先看电脑上后来又聊了没有（有的话插进来，进程关掉重开让 AI 也看到）
    if (!this.isRunning(c)) this.reconcile(c);
    if (!c.handle) {
      this.makeRoom();
      this.openProcess(c);
    }
    this.clearIdle(c);
    const it = this.addItem(c, { role: "user", text, ...(clientMsgId ? { clientMsgId } : {}) });
    this.remember(c, clientMsgId);
    c.queue.push({ text, clientMsgId, model: modelOf(c.rec), n: it.n });
    this.touch(c);
    this.pump(c);
    const emitted = this.syncState(c);
    if ((modeChanged || clearedMismatch) && !emitted) this.emitState(c);
    this.saveTable();
  }

  async interrupt(key: string): Promise<void> {
    const c = this.get(key);
    if (c.handle && c.inFlight) await c.handle.interrupt();
  }

  remove(key: string): void {
    const c = this.get(key);
    // 马上要删的会话：不发事件、不改写记录，直接关进程、撤批准。电脑上的原会话文件不动
    this.clearIdle(c);
    this.clearAnchorTimer(c);
    c.gen = ++this.genSeq;
    const h = c.handle;
    c.handle = undefined;
    this.convs.delete(key);
    this.cancelPushes(c);
    for (const [a, k] of [...this.alias]) if (k === key) this.alias.delete(a);
    this.approvals.withdrawSession(key, "withdrawn");
    this.closeHandle(h);
    this.saveTable();
    try {
      rmSync(this.chatPath(key), { force: true });
    } catch (e) {
      console.error("删除聊天记录出错：", e);
    }
  }

  list(): ManagedSession[] {
    return [...this.convs.values()]
      .map((c) => this.view(c))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }

  items(key: string, after = 0, limit = MAX_PAGE): { items: ChatItem[]; last: number } {
    const c = this.get(key);
    const n = Math.max(1, Math.min(MAX_PAGE, Math.floor(limit) || MAX_PAGE));
    const items = c.items.filter((i) => i.n > after).slice(0, n).map((i) => ({ ...i }));
    const last = items.length ? items[items.length - 1]!.n : c.nextN - 1;
    return { items, last };
  }

  /** 这个会话 key 是不是托管的（给钩子去重用）；会话用过的旧 id 也算 */
  has(key: string): boolean {
    return this.convs.has(key) || this.alias.has(key);
  }

  /** 这条消息（clientMsgId）这个会话是不是已经收过了；收过的再 send 不会重发 */
  seen(key: string, clientMsgId: string): boolean {
    const c = this.convs.get(key);
    return !!c && !!clientMsgId && c.recentIds.includes(clientMsgId);
  }

  /** 会话 key 或用过的 id 对应的托管会话；没有返回 null */
  find(key: string): ManagedSession | null {
    const c = this.convs.get(key) ?? this.convs.get(this.alias.get(key) ?? "");
    return c ? this.view(c) : null;
  }

  /** 会话的工作目录，只给电脑这边判断用（比如项目是不是被隐藏了），不进回给手机的东西 */
  cwdOf(key: string): string {
    return this.get(key).rec.cwd;
  }

  /** 电脑上的会话是用什么开的（第四版）；读不出来、没有 pcLog 都是 unknown */
  clientOf(tool: Tool, id: string, cwd: string): PcClient {
    if (!this.pcLog) return "unknown";
    try {
      return this.pcLog.client(tool, id, cwd);
    } catch (e) {
      console.error("认电脑上的会话出错：", errText(e));
      return "unknown";
    }
  }

  /** 电脑上原会话最后一条 assistant 消息用的模型（跳过 <synthetic>）；读不出来返回 undefined */
  lastModelOf(tool: Tool, id: string, cwd: string): string | undefined {
    if (!this.pcLog?.lastModel) return undefined;
    try {
      return this.pcLog.lastModel(tool, id, cwd);
    } catch (e) {
      console.error("读电脑上会话的模型出错：", errText(e));
      return undefined;
    }
  }

  /**
   * 电脑上关掉遥控：每个有进程或在跑的会话都收尾——记一句 reason、丢掉队列、撤待批准、
   * running 的工具调用改成 error、关进程、发 running:false。正在 start 的以 failed 结束。
   * 会话和聊天记录留着，打开后接着聊
   */
  shutdown(reason: string | (() => string)): void {
    const text = () => (typeof reason === "string" ? reason : reason());
    for (const st of [...this.starting]) st.fail(new ChatError("failed", text()));
    for (const c of this.convs.values()) {
      if (!c.handle && !this.isRunning(c)) continue;
      // 记下的那句按发起这个对话的手机的语言写
      this.inLang(c.rec.deviceId, () => this.crash(c, text()));
    }
  }

  /** 小助手退出：关掉所有进程。"在跑"的标记故意不清，下次启动据此补"这一轮没跑完" */
  stop(): void {
    for (const st of [...this.starting]) st.fail(new ChatError("failed", tr("小助手退出了", "The Helper quit")));
    for (const c of this.convs.values()) {
      this.clearIdle(c);
      this.clearAnchorTimer(c);
      c.gen = ++this.genSeq;
      const h = c.handle;
      c.handle = undefined;
      c.inFlight = false;
      this.approvals.withdrawSession(c.rec.key, "withdrawn");
      this.closeHandle(h);
      // 还在吐的回复按已有文字收尾；运行中的工具把当前的输出也记下来，下次启动时改成 error
      this.settleStreams(c, false);
      for (const i of c.items) if (i.role === "activity" && i.status === "running" && c.outBuf.has(i.n)) this.persist(c, i);
      this.cancelPushes(c);
    }
  }

  // ───────── 内部 ─────────

  private doStart(opts: StartOpts): Promise<ManagedSession> {
    const driver = this.drivers[opts.tool];
    const adopt = opts.adopt;
    // 接原会话（没分出新的）用原 key；分出来的、新发起的用驱动给的 id
    const fixedKey = adopt && !adopt.fork ? `${opts.tool}:${adopt.id}` : undefined;
    if (fixedKey && this.has(fixedKey)) throw new ChatError("failed", tr("这个会话已经在手机上接着聊了", "This session is already continued on your phone"));
    const pick: AgentModel = { ...(opts.model ? { model: opts.model } : {}), ...(opts.effort ? { effort: opts.effort } : {}) };
    // 电脑上用的模型：接管（含 fork）从原会话文件读，新对话取最近 7 天电脑会话的模型；只在手机没指定模型时拿来比较
    const pcModel = adopt
      ? adopt.pcModel ?? this.lastModelOf(opts.tool, adopt.id, opts.project.path)
      : opts.pcModel ?? this.recentPcModel?.(opts.tool);
    // 进程开的时候就用的模式，和模型一起记在 applied 里，之后换模式时按它比
    const applied: AgentModel = { ...pick, mode: opts.mode };
    if (!driver) throw new ChatError("badRequest", notInstalled(opts.tool));
    if (!opts.text.trim()) throw new ChatError("badRequest", tr("消息不能是空的", "Message can’t be empty"));
    this.makeRoom();

    return new Promise<ManagedSession>((resolve, reject) => {
      let handle: AgentHandle | undefined;
      let conv: Conv | undefined;
      let gen0 = 0; // 这个进程对应的 gen，进程关掉后它的事件和批准都不算数
      let settled = false;
      // open 返回之前驱动同步发来的事件先攒着，拿到句柄再处理
      const early: AgentEvent[] = [];
      const buffered: AgentEvent[] = [];
      const asks: { a: AskInput; resolve: (o: ApprovalOutcome) => void }[] = [];

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        this.starting.delete(st);
        this.clearTimer(timer);
        this.closeHandle(handle);
        for (const x of asks) x.resolve(WITHDRAWN);
        reject(err);
      };
      const st: Starting = { fail };

      const register = (id: string) => {
        const key = fixedKey ?? `${opts.tool}:${id}`;
        if (this.convs.has(key) || (!fixedKey && this.alias.has(key))) return fail(new ChatError("failed", tr("驱动给的会话 id 和已有的重复了", "The session id clashes with an existing one")));
        // 分出来的会话不能还是原来那个 id：那样手机上聊的就写进了原会话
        if (adopt?.fork && id === adopt.id) return fail(new ChatError("failed", tr("没能分出一份新会话", "Couldn’t start a copy of this session")));
        settled = true;
        this.starting.delete(st);
        this.clearTimer(timer);
        const t = this.now();
        const iso = new Date(t).toISOString();
        const c: Conv = {
          rec: {
            key,
            tool: opts.tool,
            resumeId: id,
            ids: [id],
            cwd: opts.project.path,
            project: opts.project.name,
            mode: opts.mode,
            deviceId: opts.deviceId,
            // 接过来的用电脑上那个会话的标题（第一条用户消息），手机上认得出是哪个
            title: titleOf(adopt?.title || opts.text),
            createdAt: iso,
            updatedAt: iso,
            running: false,
            queued: 0,
            ...(pick.model ? { model: pick.model } : {}),
            ...(pick.effort ? { effort: pick.effort } : {}),
            origin: adopt ? "pc" : "phone",
            ...(adopt?.fork ? { forked: true } : {}),
            ...(adopt && !adopt.fork && adopt.client ? { client: adopt.client } : {}),
            ...(adopt?.earlierBefore ? { earlier: { key: `${opts.tool}:${adopt.id}`, before: adopt.earlierBefore } } : {}),
            ...(pcModel ? { pcModel } : {}),
          },
          items: [],
          nextN: 1,
          recentIds: [],
          handle,
          gen: ++this.genSeq,
          inFlight: true, // 第一句已经交给驱动了
          queue: [],
          actN: new Map(),
          textN: new Map(),
          outBuf: new Map(),
          actStart: new Map(),
          activeAt: t,
          applied: { ...applied },
        };
        conv = c;
        gen0 = c.gen;
        this.convs.set(key, c);
        this.addAlias(c, id);
        if (fixedKey) this.addAlias(c, adopt!.id);
        // 电脑上的上文放在开头，后面一条分隔线，再是手机上说的第一句
        if (adopt) {
          for (const p of adopt.preface.slice(-PREFACE_MAX)) {
            if (!p || typeof p.text !== "string" || !p.text) continue;
            this.addItem(c, { role: p.role, text: p.text, ...(p.kind ? { kind: p.kind } : {}), ...(p.status ? { status: p.status } : {}) });
          }
          this.addItem(c, { role: "system", text: pcDivider() });
        }
        const first = this.addItem(c, { role: "user", text: opts.text, ...(opts.clientMsgId ? { clientMsgId: opts.clientMsgId } : {}) });
        c.current = { text: opts.text, clientMsgId: opts.clientMsgId, model: { ...applied }, n: first.n };
        this.remember(c, opts.clientMsgId);
        this.syncState(c);
        this.saveTable();
        for (const x of asks.splice(0)) x.resolve(this.ask(c, gen0, x.a));
        for (const e of buffered.splice(0)) this.onEvent(c, gen0, e);
        resolve(this.view(c));
      };

      const feed = (e: AgentEvent) => {
        if (conv) return this.onEvent(conv, gen0, e);
        if (settled) return;
        if (e.k === "session") register(e.id);
        else if (e.k === "fatal") fail(new ChatError(e.locked ? "locked" : "failed", e.reason));
        else buffered.push(e);
      };

      const timer = this.setTimer(
        () => fail(new ChatError("failed", tr(`${toolName(opts.tool)} 30 秒没有响应，对话没能开始`, `${toolName(opts.tool)} didn’t respond in 30 seconds, so the chat didn’t start`))),
        START_TIMEOUT_MS,
      );
      this.starting.add(st);

      try {
        handle = driver.open({
          cwd: opts.project.path,
          mode: opts.mode,
          ...(adopt ? { resumeId: adopt.id, fork: adopt.fork } : {}),
          ...pick,
          onEvent: (e) => this.inLang(opts.deviceId, () => (handle ? feed(e) : early.push(e))),
          ask: (a) => {
            if (conv) return this.ask(conv, gen0, a);
            if (settled) return Promise.resolve(WITHDRAWN);
            return new Promise<ApprovalOutcome>((r) => asks.push({ a, resolve: r }));
          },
        });
        handle.send(opts.text);
      } catch (err) {
        return fail(new ChatError("failed", tr(`${toolName(opts.tool)} 没能启动：${errText(err)}`, `${toolName(opts.tool)} couldn’t start: ${errText(err)}`)));
      }
      for (const e of early.splice(0)) feed(e);
    });
  }

  /** 在这台手机的语言下跑（驱动的事件、后来补的说明都不是直接回请求的） */
  private inLang<T>(deviceId: string | undefined, fn: () => T): T {
    return this.langOf && deviceId ? withLang(this.langOf(deviceId), fn) : fn();
  }

  private get(key: string): Conv {
    const c = this.convs.get(key);
    if (!c) throw new ChatError("notFound", tr("找不到这个对话", "Chat not found"));
    return c;
  }

  /** 在跑 = 有一轮在驱动手里，或者队列里还有没发的 */
  private isRunning(c: Conv): boolean {
    return c.inFlight || c.queue.length > 0;
  }

  private view(c: Conv): ManagedSession {
    const { key, tool, project, title, mode, updatedAt, model, effort, origin, forked, client, earlier, activeModel, modelMismatch } = c.rec;
    return {
      key,
      tool,
      project,
      title,
      mode,
      running: this.isRunning(c),
      updatedAt,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(origin ? { origin } : {}),
      ...(forked ? { forked: true } : {}),
      // 接原会话的才带：手机对话页顶部按它说怎么在电脑上重新打开
      ...(origin === "pc" && !forked && client ? { client, clientName: clientName(tool, client) } : {}),
      ...(earlier ? { earlier: { ...earlier } } : {}),
      ...activeModelOf(activeModel),
      ...(modelMismatch ? { modelMismatch: cloneMismatch(modelMismatch) } : {}),
    };
  }

  /** 进程数到上限时关掉最久没动的空闲进程；都在跑就报 busy */
  private makeRoom(): void {
    for (;;) {
      const open = [...this.convs.values()].filter((c) => c.handle);
      if (open.length + this.starting.size < MAX_RUNNING) return;
      const idle = open.filter((c) => !this.isRunning(c)).sort((a, b) => a.activeAt - b.activeAt);
      if (!idle.length) throw new ChatError("busy", tr(`电脑上已经有 ${MAX_RUNNING} 个对话在跑`, `${MAX_RUNNING} chats are already running on your computer`));
      this.dropProcess(idle[0]!);
    }
  }

  private openProcess(c: Conv): void {
    const driver = this.drivers[c.rec.tool];
    if (!driver) throw new ChatError("badRequest", notInstalled(c.rec.tool));
    const gen = ++this.genSeq;
    c.gen = gen;
    c.actN.clear();
    c.textN.clear();
    // 重新起进程：接着用会话现在的 id（分出来的会话已经是新 id，不再分）和当前选的模型、模式
    const m = modelOf(c.rec);
    // 进程里的回调继承这个语言（驱动自己生成的报错按发起对话的手机的语言）
    const h = this.inLang(c.rec.deviceId, () => driver.open({
      cwd: c.rec.cwd,
      mode: c.rec.mode,
      resumeId: c.rec.resumeId,
      ...(m.model ? { model: m.model } : {}),
      ...(m.effort ? { effort: m.effort } : {}),
      onEvent: (e) => this.inLang(c.rec.deviceId, () => this.onEvent(c, gen, e)),
      ask: (a) => this.inLang(c.rec.deviceId, () => this.ask(c, gen, a)),
    }));
    // open 里同步发了 fatal 的话，这个进程已经作废
    if (c.gen !== gen) {
      this.closeHandle(h);
      throw new ChatError("failed", tr(`${toolName(c.rec.tool)} 没能启动`, `${toolName(c.rec.tool)} couldn’t start`));
    }
    c.handle = h;
    c.applied = { ...m };
  }

  /** 没有在驱动手里的一轮时，把队首交给驱动。驱动的 send 抛错按 fatal 收尾，这一条也算没发出 */
  private pump(c: Conv): void {
    if (!c.handle || c.inFlight || !c.queue.length) return;
    const m = c.queue.shift()!;
    c.inFlight = true;
    c.current = m;
    try {
      // 这一条选的模型 / 强度 / 批准模式和进程现在用的不一样：先换
      const diff: AgentModel = {};
      if (m.model.model && m.model.model !== c.applied?.model) diff.model = m.model.model;
      if (m.model.effort && m.model.effort !== c.applied?.effort) diff.effort = m.model.effort;
      if (m.model.mode && m.model.mode !== c.applied?.mode) diff.mode = m.model.mode;
      if (diff.model || diff.effort || diff.mode) {
        c.handle.configure?.(diff);
        c.applied = { ...c.applied, ...diff };
      }
      c.handle.send(m.text);
    } catch (e) {
      c.inFlight = false;
      c.current = undefined;
      this.crash(c, tr(`消息没能交给 ${toolName(c.rec.tool)}：${errText(e)}`, `Couldn’t pass the message to ${toolName(c.rec.tool)}: ${errText(e)}`), [m]);
    }
  }

  /**
   * 排着队的全部丢掉，丢了的话记一句；extra 是另外算进去的（比如交给驱动时就出错的那条）。
   * 这些用户消息标成 failed（第四版），clientMsgId 不再算重复，手机可以用同一个 id 重发
   */
  private dropQueue(c: Conv, extra: Queued[] = []): void {
    const lost = [...extra, ...c.queue];
    c.queue = [];
    this.failMessages(c, lost);
    if (lost.length > 0) this.addItem(c, { role: "system", text: unsent(lost.length) });
  }

  /** 这几条用户消息没发出去：聊天记录里那条标 failed（locked 时带原因）、clientMsgId 不再算重复 */
  private failMessages(c: Conv, msgs: Queued[], reason?: "locked"): void {
    this.forgetIds(c, msgs.map((m) => m.clientMsgId));
    for (const m of msgs) {
      const it = m.n === undefined ? undefined : c.items.find((i) => i.n === m.n && i.role === "user");
      if (!it) continue;
      it.status = "failed";
      if (reason) it.failReason = reason;
      else delete it.failReason;
      this.persist(c, it);
      this.pushNow(c, it);
    }
  }

  private forgetIds(c: Conv, ids: string[]): void {
    const drop = new Set(ids.filter(Boolean));
    if (drop.size) c.recentIds = c.recentIds.filter((x) => !drop.has(x));
  }

  private addAlias(c: Conv, id: string): void {
    if (!id) return;
    if (!c.rec.ids.includes(id)) c.rec.ids.push(id);
    this.alias.set(`${c.rec.tool}:${id}`, c.rec.key);
  }

  /** 进程没法继续：记一句人话（抹掉路径）、丢掉队列、关进程。不自动重起，等下次 send */
  private crash(c: Conv, reason: string, extra: Queued[] = []): void {
    this.addItem(c, { role: "system", text: scrubPaths(reason) });
    this.dropQueue(c, extra);
    this.touch(c);
    this.dropProcess(c);
    // 进程半路没了：它写到一半的记录不能当成电脑上后来聊的
    this.settleAnchor(c);
    this.saveTable();
  }

  /**
   * 对话中途重新 resume 时撞上 Codex 的写锁（电脑上有人开着这个对话）：这一轮那条和排着队的都没发出去，
   * 标 failed + locked，说一句先在电脑上退出再重发，关进程，等下次 send 再 resume
   */
  private lockedOut(c: Conv): void {
    const lost = [...(c.current ? [c.current] : []), ...c.queue];
    c.current = undefined;
    c.queue = [];
    this.failMessages(c, lost, "locked");
    const name = clientName(c.rec.tool, c.rec.client);
    this.addItem(c, { role: "system", text: tr(`${openOnPc(name)}，先在电脑上退出它，再重新发`, `${openOnPc(name)}. Quit it on your computer, then send again.`) });
    this.touch(c);
    this.dropProcess(c);
    this.saveTable();
  }

  /** 关进程、撤掉它名下的待批准、还在 running 的工具调用改成 error；会话留着。
   *  调用前队列已经空了（空闲、腾位置时本来就空，crash 先丢过） */
  private dropProcess(c: Conv): void {
    this.clearIdle(c);
    c.gen = ++this.genSeq;
    const h = c.handle;
    c.handle = undefined;
    c.inFlight = false;
    c.current = undefined;
    this.approvals.withdrawSession(c.rec.key, "withdrawn");
    this.closeHandle(h);
    this.settleStreams(c, true);
    this.finishActivities(c, true);
    this.syncState(c);
  }

  private closeHandle(h: AgentHandle | undefined): void {
    try {
      h?.close();
    } catch (e) {
      console.error("关闭对话进程出错：", e);
    }
  }

  /** 还停在 running 的工具调用全部改成 error，用原来的 n 追加一版到记录里；emit 为真时重新发给手机 */
  private finishActivities(c: Conv, emit: boolean): boolean {
    const changed: ChatItem[] = [];
    for (const i of c.items) {
      if (i.role === "activity" && i.status === "running") {
        i.status = "error";
        i.text = settledActivity(i.text);
        c.outBuf.delete(i.n);
        c.actStart.delete(i.n);
        changed.push(i);
      }
    }
    if (!changed.length) return false;
    for (const i of changed) {
      this.persist(c, i);
      if (emit) this.pushNow(c, i);
      else this.cancelPush(c, i.n);
    }
    return true;
  }

  /** 还在 streaming 的回复按已有文字收尾：去掉 streaming、落盘；emit 为真时把最终版发给手机 */
  private settleStreams(c: Conv, emit: boolean): void {
    for (const n of c.textN.values()) {
      const it = c.items.find((i) => i.n === n);
      if (!it || !it.streaming) continue;
      delete it.streaming;
      this.persist(c, it);
      if (emit) this.pushNow(c, it);
      else this.cancelPush(c, n);
    }
    c.textN.clear();
  }

  private live(c: Conv, gen: number): boolean {
    return c.gen === gen && this.convs.get(c.rec.key) === c;
  }

  private ask(c: Conv, gen: number, a: AskInput): Promise<ApprovalOutcome> {
    if (!this.live(c, gen)) return Promise.resolve(WITHDRAWN);
    try {
      return this.approvals.add({ ...a, sessionKey: c.rec.key, source: "managed", project: c.rec.project }).done;
    } catch (e) {
      console.error("登记待批准出错：", e);
      return Promise.resolve(WITHDRAWN);
    }
  }

  private onEvent(c: Conv, gen: number, e: AgentEvent): void {
    if (!this.live(c, gen)) return;
    switch (e.k) {
      case "session":
        if (e.id && e.id !== c.rec.resumeId) {
          c.rec.resumeId = e.id;
          this.addAlias(c, e.id);
          this.saveTable();
        }
        return;
      case "model": {
        if (!e.model) return;
        const modelChanged = e.model !== c.rec.activeModel;
        if (modelChanged) c.rec.activeModel = e.model;
        const mismatchChanged = this.reconcileModelMismatch(c, gen);
        if (modelChanged || mismatchChanged) {
          this.saveTable();
          this.emitState(c);
        }
        return;
      }
      case "textDelta": {
        if (typeof e.text !== "string" || !e.text) return;
        const n = c.textN.get(e.id);
        if (n === undefined) {
          // 这一段第一次出现：马上建一条（不落盘），之后的增量节流合并
          const it = this.addItem(c, { role: "assistant", text: e.text, streaming: true }, false);
          c.textN.set(e.id, it.n);
          this.touch(c);
          return;
        }
        const it = c.items.find((i) => i.n === n);
        if (!it) {
          c.textN.delete(e.id); // 已经被挤出记录了
          return;
        }
        it.text += e.text;
        this.pushLater(c, it, TEXT_PUSH_MS);
        return;
      }
      case "text": {
        const n = e.id !== undefined ? c.textN.get(e.id) : undefined;
        if (n !== undefined) {
          c.textN.delete(e.id!);
          const it = c.items.find((i) => i.n === n);
          if (it) {
            // 整段消息的全文为准；它是空的就留已经攒到的
            if (e.text) it.text = e.text;
            delete it.streaming;
            this.persist(c, it);
            this.pushNow(c, it);
          }
        } else if (e.text) this.addItem(c, { role: "assistant", text: e.text });
        else return;
        this.touch(c);
        this.saveTable();
        return;
      }
      case "activity": {
        const text = activityText(e.kind, e.summary, e.status);
        const done = e.status !== "running";
        const n = c.actN.get(e.id);
        if (n === undefined) {
          const it = this.addItem(c, { role: "activity", text, kind: e.kind, status: e.status, ...this.detailOf(c, e, done) });
          c.actN.set(e.id, it.n);
          if (!done) c.actStart.set(it.n, this.now());
          return;
        }
        const it = c.items.find((i) => i.n === n);
        if (!it) return; // 已经被挤出记录了
        const wasRunning = it.status === "running";
        it.text = text;
        it.kind = e.kind;
        it.status = e.status;
        // 驱动没给全文（或给的是空的）而运行中攒过输出：留着攒到的
        const buffered = c.outBuf.has(n) && !e.detail;
        if (!buffered) Object.assign(it, this.detailOf(c, e, done));
        if (done) {
          if (e.exitCode !== undefined) it.exitCode = e.exitCode;
          const start = c.actStart.get(n);
          if (e.durationMs !== undefined) it.durationMs = e.durationMs;
          else if (start !== undefined && e.status !== "denied") it.durationMs = Math.max(0, this.now() - start);
          c.outBuf.delete(n);
          c.actStart.delete(n);
          // 定下来了：追加一版到记录（读的时候同一个 n 后写的为准），不整个重写
          this.persist(c, it);
          this.pushNow(c, it);
        } else if (wasRunning) this.pushLater(c, it, OUTPUT_PUSH_MS);
        else this.pushNow(c, it);
        return;
      }
      case "toolOutput": {
        if (typeof e.text !== "string" || !e.text) return;
        const n = c.actN.get(e.id);
        const it = n === undefined ? undefined : c.items.find((i) => i.n === n);
        if (!it || it.status !== "running") return;
        const buf = c.outBuf.get(it.n) ?? { raw: "", cut: false };
        buf.raw += e.text;
        if (buf.raw.length > OUTPUT_BUF) {
          buf.raw = buf.raw.slice(buf.raw.length - OUTPUT_BUF);
          buf.cut = true;
        }
        c.outBuf.set(it.n, buf);
        const { detail, truncated } = clipDetail(relPaths(buf.raw, c.rec.cwd, this.home), "output", DETAIL_MAX.output);
        it.detail = detail;
        it.detailKind = "output";
        if (truncated || buf.cut) it.detailTruncated = true;
        else delete it.detailTruncated;
        this.pushLater(c, it, OUTPUT_PUSH_MS);
        return;
      }
      case "turnEnd": {
        // 没等到整段消息的回复（比如停了）按已有文字收尾
        this.settleStreams(c, true);
        if (e.outcome === "aborted") this.addItem(c, { role: "system", text: tr("已停止", "Stopped") });
        else if (e.outcome === "failed") this.addItem(c, { role: "system", text: scrubPaths(tr(`出错了：${e.reason || "未知错误"}`, `Error: ${e.reason || "unknown error"}`)) });
        if (e.outcome !== "done") this.finishActivities(c, true);
        // 驱动的 ask 取消不了，这一轮还挂着的批准一律撤掉
        this.approvals.withdrawSession(c.rec.key, "withdrawn");
        c.inFlight = false;
        c.current = undefined;
        // 用户点了停：排着队的也不发了
        if (e.outcome === "aborted") this.dropQueue(c);
        this.touch(c);
        this.pump(c);
        this.syncState(c);
        this.settleAnchor(c);
        this.saveTable();
        if (c.handle && !this.isRunning(c)) {
          // 接原会话的 Codex：队列空了马上松开写锁，电脑上才能 codex resume（第四版第 4 节）。
          // thread/unsubscribe 实测（0.169.0）不会马上放锁，只能关进程，下次发消息再 resume
          if (this.holdsLock(c)) this.dropProcess(c);
          else this.armIdle(c);
        }
        return;
      }
      case "fatal":
        if (e.locked && this.tracked(c)) this.lockedOut(c);
        else this.crash(c, e.reason);
        return;
    }
  }

  /** 接着聊电脑上的原会话、没分出新的：要对账 */
  private tracked(c: Conv): boolean {
    return c.rec.origin === "pc" && !c.rec.forked;
  }

  /** 占着电脑上原会话写锁的：接原会话的 Codex */
  private holdsLock(c: Conv): boolean {
    return c.rec.tool === "codex" && this.tracked(c);
  }

  /** 我们这边刚写过原会话（一轮结束、进程半路没了）：过一会儿再记锚点，这期间不对账 */
  private settleAnchor(c: Conv): void {
    if (!this.pcLog || !this.tracked(c)) return;
    this.clearAnchorTimer(c);
    c.anchorStale = true;
    const t = this.setTimer(() => {
      c.anchorTimer = undefined;
      if (this.convs.get(c.rec.key) === c && !this.isRunning(c)) this.refreshAnchor(c);
    }, ANCHOR_SETTLE_MS);
    (t as { unref?: () => void } | undefined)?.unref?.();
    c.anchorTimer = t;
  }

  private clearAnchorTimer(c: Conv): void {
    if (c.anchorTimer !== undefined) this.clearTimer(c.anchorTimer);
    c.anchorTimer = undefined;
  }

  /** 把锚点挪到原会话文件现在的最后一条；读不出来就清掉（下次发消息时只记锚点、不对账） */
  private refreshAnchor(c: Conv): void {
    this.clearAnchorTimer(c);
    c.anchorStale = false;
    try {
      const a = this.pcLog!.anchor(c.rec.tool, c.rec.resumeId, c.rec.cwd);
      if (a) c.rec.anchor = a;
      else delete c.rec.anchor;
    } catch (e) {
      console.error("记原会话的锚点出错：", errText(e));
      delete c.rec.anchor;
    }
    this.saveTable();
  }

  /**
   * 发消息前对账（第四版第 3 节）：锚点之后电脑上又有新的对话，就插到手机这边（前面一条分隔线），
   * 进程还在就关掉，下面重新 resume 让 AI 也看到。读出错、找不到锚点都只记日志，照常发，绝不丢消息
   */
  private reconcile(c: Conv): void {
    if (!this.pcLog || !this.tracked(c)) return;
    if (c.anchorStale || !c.rec.anchor) {
      // 刚跑完一轮还没记锚点（记录可能还没写完），或者还不知道锚点：只记锚点
      this.refreshAnchor(c);
      return;
    }
    let r;
    try {
      r = this.pcLog.since(c.rec.tool, c.rec.resumeId, c.rec.cwd, c.rec.anchor);
    } catch (e) {
      console.error("对账时读原会话出错，照常发：", errText(e));
      return;
    }
    if (!r) {
      console.error("对账时在原会话里找不到锚点（文件可能被改写过），照常发");
      this.refreshAnchor(c);
      return;
    }
    c.rec.anchor = r.anchor;
    const items = (r.items ?? []).filter((p) => p && typeof p.text === "string" && p.text).slice(-PC_SINCE_MAX);
    if (items.length) {
      this.addItem(c, { role: "system", text: pcSinceDivider() });
      for (const p of items) this.addItem(c, { role: p.role, text: p.text, ...(p.kind ? { kind: p.kind } : {}), ...(p.status ? { status: p.status } : {}) });
      if (c.handle) this.dropProcess(c);
    }
    this.saveTable();
  }

  private armIdle(c: Conv): void {
    this.clearIdle(c);
    const t = this.setTimer(() => {
      c.idle = undefined;
      if (c.handle && !this.isRunning(c) && this.convs.get(c.rec.key) === c) this.dropProcess(c);
    }, IDLE_CLOSE_MS);
    (t as { unref?: () => void } | undefined)?.unref?.();
    c.idle = t;
  }

  private clearIdle(c: Conv): void {
    if (c.idle !== undefined) this.clearTimer(c.idle);
    c.idle = undefined;
  }

  private touch(c: Conv): void {
    const t = this.now();
    c.activeAt = t;
    c.rec.updatedAt = new Date(t).toISOString();
  }

  private remember(c: Conv, id: string): void {
    if (!id) return;
    c.recentIds.push(id);
    if (c.recentIds.length > RECENT_IDS) c.recentIds.splice(0, c.recentIds.length - RECENT_IDS);
  }

  /** "在跑"变了就落盘并发 chatState；返回有没有发事件 */
  private syncState(c: Conv): boolean {
    c.rec.queued = c.queue.length;
    const r = this.isRunning(c);
    if (r === c.rec.running) return false;
    c.rec.running = r;
    this.saveTable();
    this.emitState(c);
    return true;
  }

  /** 把会话的当前状态（在跑、标题、模式、实际模型、模型不一致提醒）发给手机 */
  private emitState(c: Conv): void {
    this.emit({
      type: "chatState",
      key: c.rec.key,
      running: this.isRunning(c),
      title: c.rec.title,
      mode: c.rec.mode,
      ...activeModelOf(c.rec.activeModel),
      modelMismatch: c.rec.modelMismatch ? cloneMismatch(c.rec.modelMismatch) : null,
    });
  }

  /**
   * 比较实际模型和电脑端模型：只在手机没指定模型（跟电脑上一样）时判断。
   * 规范化后不相等就写 modelMismatch，一致或手机选过模型就清掉；返回有没有变化
   */
  private reconcileModelMismatch(c: Conv, gen: number): boolean {
    const { model, activeModel, pcModel, tool } = c.rec;
    if (model || !activeModel || !pcModel || normalizeModelId(activeModel) === normalizeModelId(pcModel)) {
      if (!c.rec.modelMismatch) return false;
      delete c.rec.modelMismatch;
      return true;
    }
    const pcModelName = modelLabel(pcModel);
    const cached = this.models?.cached(tool);
    const pickId = cached ? findPickId(cached.models, pcModel, pcModelName) : undefined;
    let oldBin: { version: string; newer: string } | undefined;
    try {
      oldBin = this.oldBin?.(tool);
    } catch {
      oldBin = undefined;
    }
    const next: ModelMismatch = {
      pcModel,
      ...(pcModelName ? { pcModelName } : {}),
      ...(pickId ? { pickId } : {}),
      ...(oldBin ? { oldBin: { ...oldBin } } : {}),
    };
    const changed = JSON.stringify(c.rec.modelMismatch) !== JSON.stringify(next);
    if (changed) c.rec.modelMismatch = next;
    // 缓存冷的时候后台拉一次模型清单，拉到对应 pickId 就补发 chatState
    if (!pickId && !cached && this.models?.get) {
      void this.fillPickId(c, gen, pcModel, pcModelName);
    }
    return changed;
  }

  private async fillPickId(c: Conv, gen: number, pcModel: string, pcModelName?: string): Promise<void> {
    try {
      const list = await this.models!.get(c.rec.tool);
      if (!this.live(c, gen) || c.rec.model || c.rec.modelMismatch?.pcModel !== pcModel || c.rec.modelMismatch.pickId) return;
      const pickId = findPickId(list.models, pcModel, pcModelName);
      if (!pickId) return;
      c.rec.modelMismatch.pickId = pickId;
      this.saveTable();
      this.emitState(c);
    } catch {
      // 拿不到清单就保持无 pickId，不影响现有提醒
    }
  }

  private emit(e: ChatEmit): void {
    try {
      this.emitFn(e);
    } catch (err) {
      console.error("对话事件通知出错：", err);
    }
  }

  /**
   * 新增一条并通知；persist 为假（还在 streaming 的回复）时只放在内存里。
   * 攒到 TRIM_AT 条时剪回 MAX_ITEMS，丢最早的，n 不重排
   */
  private addItem(c: Conv, partial: Omit<ChatItem, "n" | "at">, persist = true): ChatItem {
    const item: ChatItem = { n: c.nextN++, at: new Date(this.now()).toISOString(), ...partial };
    c.items.push(item);
    if (c.items.length > TRIM_AT) {
      const dropped = c.items.splice(0, c.items.length - MAX_ITEMS);
      for (const d of dropped) this.cancelPush(c, d.n);
      this.rewriteChat(c);
    } else if (persist) this.persist(c, item);
    this.pushNow(c, item);
    return item;
  }

  /** 把一条的当前版本追加到聊天记录；同一个 n 可能写好几行，读的时候后写的为准 */
  private persist(c: Conv, item: ChatItem): void {
    try {
      this.ensureChatDir();
      appendFileSync(this.chatPath(c.rec.key), JSON.stringify(item) + "\n", { mode: 0o600 });
    } catch (e) {
      console.error("写聊天记录出错：", e);
    }
  }

  /** 驱动给的工具详情 → 记录里的字段：路径替换、按上限截断。只有结束后才带退出码和耗时 */
  private detailOf(c: Conv, d: ToolDetail, done: boolean): Partial<ChatItem> {
    return finishDetail(d, c.rec.cwd, this.home, done);
  }

  private pushKey(c: Conv, n: number): string {
    return `${c.rec.key}#${n}`;
  }

  /** 马上把这一条的当前版本发给手机，攒着的那次作废 */
  private pushNow(c: Conv, it: ChatItem): void {
    const k = this.pushKey(c, it.n);
    const p = this.pushes.get(k);
    if (p?.timer !== undefined) this.clearTimer(p.timer);
    this.pushes.set(k, { last: this.now() });
    this.emit({ type: "chat", key: c.rec.key, item: { ...it } });
  }

  /** 节流合并：离上次推不到 gap 毫秒就约一个定时器，到时推最新版；已经约好了就什么都不做 */
  private pushLater(c: Conv, it: ChatItem, gap: number): void {
    const k = this.pushKey(c, it.n);
    const p = this.pushes.get(k) ?? { last: -Infinity };
    if (p.timer !== undefined) return;
    const wait = p.last + gap - this.now();
    if (wait <= 0) return this.pushNow(c, it);
    p.timer = this.setTimer(() => {
      p.timer = undefined;
      if (this.convs.get(c.rec.key) !== c || !c.items.includes(it)) return;
      this.pushNow(c, it);
    }, wait);
    (p.timer as { unref?: () => void } | undefined)?.unref?.();
    this.pushes.set(k, p);
  }

  private cancelPush(c: Conv, n: number): void {
    const k = this.pushKey(c, n);
    const p = this.pushes.get(k);
    if (p?.timer !== undefined) this.clearTimer(p.timer);
    this.pushes.delete(k);
  }

  private cancelPushes(c: Conv): void {
    for (const [k, p] of [...this.pushes]) {
      if (!k.startsWith(`${c.rec.key}#`)) continue;
      if (p.timer !== undefined) this.clearTimer(p.timer);
      this.pushes.delete(k);
    }
  }

  private chatPath(key: string): string {
    return join(this.chatDir, `${key.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`);
  }

  private ensureChatDir(): void {
    mkdirSync(this.chatDir, { recursive: true, mode: 0o700 });
  }

  private rewriteChat(c: Conv): void {
    try {
      this.ensureChatDir();
      const body = c.items.map((i) => JSON.stringify(i) + "\n").join("");
      atomicWrite(this.chatPath(c.rec.key), body);
    } catch (e) {
      console.error("改写聊天记录出错：", e);
    }
  }

  private saveTable(): void {
    try {
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      const recs = [...this.convs.values()].map((c) => c.rec);
      atomicWrite(this.tablePath, JSON.stringify(recs, null, 2));
    } catch (e) {
      console.error("写会话表出错：", e);
    }
  }

  /** 坏的会话表改名留存，免得下次写表时把它盖掉 */
  private keepBadTable(why: unknown): void {
    const bad = `${this.tablePath}.bad-${this.now()}`;
    console.error(`会话表读不出来（${errText(why)}），改名为 ${basename(bad)}，按空表继续`);
    try {
      renameSync(this.tablePath, bad);
    } catch (e) {
      console.error("会话表改名出错：", e);
    }
  }

  /** 启动时读会话表和聊天记录；表里的会话都没有进程，标着在跑的补一句"这一轮没跑完" */
  private load(): void {
    if (!existsSync(this.tablePath)) return;
    let recs: unknown;
    try {
      recs = JSON.parse(readFileSync(this.tablePath, "utf8"));
    } catch (e) {
      return this.keepBadTable(e);
    }
    if (!Array.isArray(recs)) return this.keepBadTable("不是数组"); // i18n-ok 只进日志
    let dirty = false;
    for (const raw of recs) {
      const r = this.normalizeRec(raw);
      if (!r || this.convs.has(r.key)) continue;
      const { items, dirty: messy } = this.readChat(r.key);
      const c: Conv = {
        rec: r,
        items,
        nextN: items.length ? items[items.length - 1]!.n + 1 : 1,
        recentIds: [],
        gen: ++this.genSeq,
        inFlight: false,
        queue: [],
        actN: new Map(),
        textN: new Map(),
        outBuf: new Map(),
        actStart: new Map(),
        activeAt: Date.parse(r.updatedAt) || 0,
      };
      // 重启前还排着的那几条（最后 queued 条用户消息）没发出去，它们的 clientMsgId 不算重复
      const users = items.filter((i) => i.role === "user");
      const sent = r.queued > 0 ? users.slice(0, Math.max(0, users.length - r.queued)) : users;
      for (const i of sent) if (i.clientMsgId) this.remember(c, i.clientMsgId);
      this.convs.set(r.key, c);
      for (const id of r.ids) this.addAlias(c, id);
      if (r.running || r.queued) {
        this.finishActivities(c, false);
        // 没发出去的那几条标 failed（第四版）
        if (r.queued > 0) for (const i of users.slice(-r.queued)) i.status = "failed";
        // 那一轮半路断了：它写到原会话里的记录不能当成电脑上后来聊的
        if (this.pcLog && this.tracked(c)) {
          try {
            const a = this.pcLog.anchor(r.tool, r.resumeId, r.cwd);
            if (a) r.anchor = a;
            else delete r.anchor;
          } catch (e) {
            console.error("记原会话的锚点出错：", errText(e));
            delete r.anchor;
          }
        }
        // 直接加在内存里再整个改写，不发给手机（这时还没人连着）
        const at = new Date(this.now()).toISOString();
        // 按发起这个对话的手机的语言写
        this.inLang(r.deviceId, () => {
          items.push({ n: c.nextN++, at, role: "system", text: RESTART_NOTE() });
          if (r.queued > 0) items.push({ n: c.nextN++, at, role: "system", text: unsent(r.queued) });
        });
        this.rewriteChat(c);
        r.running = false;
        r.queued = 0;
        dirty = true;
      } else if (messy) this.rewriteChat(c); // 同一个 n 写过好几版、或有没收尾的回复：整理一遍
    }
    if (dirty) this.saveTable();
  }

  /** 字段不全、key 前缀和 tool 对不上的跳过；缺的次要字段补默认值 */
  private normalizeRec(raw: unknown): Rec | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const { key, tool, cwd, mode } = r;
    if (typeof key !== "string" || (!(TOOLS as readonly unknown[]).includes(tool))) return null;
    if (typeof cwd !== "string" || !cwd || !(CHAT_MODES as readonly unknown[]).includes(mode)) return null;
    const prefix = `${tool}:`;
    if (!key.startsWith(prefix) || key.length === prefix.length) return null;
    const str = (v: unknown, d: string) => (typeof v === "string" ? v : d);
    const iso = new Date(this.now()).toISOString();
    const resumeId = str(r.resumeId, "") || key.slice(prefix.length);
    const ids = new Set([key.slice(prefix.length), resumeId]);
    if (Array.isArray(r.ids)) for (const x of r.ids) if (typeof x === "string" && x) ids.add(x);
    return {
      key,
      tool: tool as Tool,
      resumeId,
      ids: [...ids],
      cwd,
      project: str(r.project, "") || basename(cwd),
      mode: mode as ChatMode,
      deviceId: str(r.deviceId, ""),
      title: str(r.title, ""),
      createdAt: str(r.createdAt, iso),
      updatedAt: str(r.updatedAt, iso),
      running: r.running === true,
      // 旧表里的 queue 字段直接忽略
      queued: typeof r.queued === "number" && r.queued > 0 ? Math.floor(r.queued) : 0,
      ...(typeof r.model === "string" && r.model ? { model: r.model } : {}),
      ...(typeof r.effort === "string" && r.effort ? { effort: r.effort } : {}),
      ...(r.origin === "phone" || r.origin === "pc" ? { origin: r.origin } : {}),
      ...(r.forked === true ? { forked: true } : {}),
      ...(r.client === "terminal" || r.client === "desktop" || r.client === "ide" || r.client === "unknown" ? { client: r.client } : {}),
      ...(typeof r.anchor === "string" && r.anchor ? { anchor: r.anchor } : {}),
      ...(typeof r.activeModel === "string" && r.activeModel ? { activeModel: r.activeModel } : {}),
      ...(typeof r.pcModel === "string" && r.pcModel ? { pcModel: r.pcModel } : {}),
      ...(normalizeModelMismatch(r.modelMismatch) ? { modelMismatch: normalizeModelMismatch(r.modelMismatch) } : {}),
      ...(r.earlier && typeof r.earlier.key === "string" && Number.isInteger(r.earlier.before) && r.earlier.before > 0 ? { earlier: { key: r.earlier.key, before: r.earlier.before } } : {}),
    };
  }

  /**
   * 读聊天记录：同一个 n 后写的为准；还标着 streaming 的（重启前没吐完）按已有文字收尾。
   * dirty 为真表示文件需要整理（有重复的 n 或没收尾的）
   */
  private readChat(key: string): { items: ChatItem[]; dirty: boolean } {
    let raw: string;
    try {
      raw = readFileSync(this.chatPath(key), "utf8");
    } catch {
      return { items: [], dirty: false };
    }
    const byN = new Map<number, ChatItem>();
    let dirty = false;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const it = JSON.parse(line) as ChatItem;
        if (!it || typeof it.n !== "number" || typeof it.role !== "string" || typeof it.text !== "string") continue;
        if (byN.has(it.n)) dirty = true;
        if (it.streaming) {
          delete it.streaming;
          dirty = true;
        }
        byN.set(it.n, it);
      } catch {
        // 写到一半的行直接跳过
      }
    }
    const out = [...byN.values()].sort((a, b) => a.n - b.n);
    return { items: out.length > MAX_ITEMS ? out.slice(out.length - MAX_ITEMS) : out, dirty };
  }
}

/** 先写临时文件再改名，权限 0600 */
function atomicWrite(path: string, body: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  renameSync(tmp, path);
}

/** 会话当前选的模型、强度和批准模式 */
function modelOf(r: Rec): AgentModel {
  return { ...(r.model ? { model: r.model } : {}), ...(r.effort ? { effort: r.effort } : {}), mode: r.mode };
}

/** 实际模型的两个字段（原样 id + 给人看的名字）；没有就是空对象 */
function activeModelOf(id: string | undefined): { activeModel?: string; activeModelName?: string } {
  if (!id) return {};
  const name = modelLabel(id);
  return { activeModel: id, ...(name ? { activeModelName: name } : {}) };
}

/**
 * 模型 id → 给人看的名字：claude-opus-5-5 → Opus 5.5、claude-sonnet-4-5-20250929 → Sonnet 4.5、
 * claude-opus-5-5[1m] → Opus 5.5 (1M)。认不出来就是 undefined（手机显示原样 id）
 */
export function modelLabel(id: string): string | undefined {
  const m = id.trim().match(/^(?:claude-)?([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/i);
  if (!m) return undefined;
  const family = m[1]!.charAt(0).toUpperCase() + m[1]!.slice(1).toLowerCase();
  return `${family} ${m[2]}${m[3] ? `.${m[3]}` : ""}${m[4] ? " (1M)" : ""}`;
}

/** 比较实际模型和电脑端模型时规范化：去掉 claude- 前缀、日期后缀 -20250929、[1m] 后缀 */
export function normalizeModelId(id: string): string {
  return id
    .trim()
    .toLowerCase()
    .replace(/^claude-/, "")
    .replace(/\[1m\]$/i, "")
    .replace(/-\d{8}$/, "");
}

/** 在模型清单里按 id 或 displayName（等于 pcModelName）找可切换的 id；找不到返回 undefined */
export function findPickId(models: readonly ModelEntry[], pcModel: string, pcModelName?: string): string | undefined {
  const exact = models.find((m) => m.id === pcModel);
  if (exact) return exact.id;
  if (pcModelName) {
    const want = pcModelName.trim().toLowerCase();
    const byName = models.find((m) => m.id !== "default" && m.name.trim().toLowerCase() === want);
    if (byName) return byName.id;
    const bare = want.replace(/\s*\(1m\)$/, "");
    if (bare !== want) {
      const byBare = models.find((m) => m.id !== "default" && m.name.trim().toLowerCase() === bare);
      if (byBare) return byBare.id;
    }
  }
  const norm = normalizeModelId(pcModel);
  const byNorm = models.find((m) => m.id !== "default" && normalizeModelId(m.id) === norm);
  return byNorm?.id;
}

function cloneMismatch(m: ModelMismatch): ModelMismatch {
  return {
    pcModel: m.pcModel,
    ...(m.pcModelName ? { pcModelName: m.pcModelName } : {}),
    ...(m.pickId ? { pickId: m.pickId } : {}),
    ...(m.oldBin ? { oldBin: { version: m.oldBin.version, newer: m.oldBin.newer } } : {}),
  };
}

function normalizeModelMismatch(raw: unknown): ModelMismatch | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const m = raw as Record<string, unknown>;
  if (typeof m.pcModel !== "string" || !m.pcModel) return undefined;
  const out: ModelMismatch = { pcModel: m.pcModel };
  if (typeof m.pcModelName === "string" && m.pcModelName) out.pcModelName = m.pcModelName;
  if (typeof m.pickId === "string" && m.pickId) out.pickId = m.pickId;
  if (m.oldBin && typeof m.oldBin === "object") {
    const ob = m.oldBin as Record<string, unknown>;
    if (typeof ob.version === "string" && ob.version && typeof ob.newer === "string" && ob.newer) {
      out.oldBin = { version: ob.version, newer: ob.newer };
    }
  }
  return out;
}

function titleOf(text: string): string {
  return [...text.replace(/\s+/g, " ").trim()].slice(0, TITLE_MAX).join("");
}

// i18n-ok 中文动词，英文见 VERB_EN
const VERB: Partial<Record<ActionKind, string>> = { read: "读", edit: "改", shell: "跑", search: "搜", web: "查" };
/** 英文：[进行时, 过去式] */
const VERB_EN: Partial<Record<ActionKind, [string, string]>> = {
  read: ["Reading", "Read"],
  edit: ["Editing", "Edited"],
  shell: ["Running", "Ran"],
  search: ["Searching", "Searched"],
  web: ["Looking up", "Looked up"],
};
const KIND_NAME = (): Record<ActionKind, string> => ({
  read: tr("读文件", "file read"),
  edit: tr("改文件", "file edit"),
  shell: tr("运行命令", "a command"),
  search: tr("搜索", "search"),
  web: tr("查网页", "web lookup"),
  agent: tr("子任务", "a subtask"),
  other: tr("操作", "a tool"),
});

/** 还在跑的那一行改成“做过了”：“正在读 X”→“读了 X”，“Reading X”→“Read X” */
export function settledActivity(text: string): string {
  const zh = text.replace(/^正在(读|改|跑|搜|查|用)/, "$1了"); // i18n-ok 改的是已经写下的中文
  if (zh !== text) return zh;
  for (const [ing, ed] of [...Object.values(VERB_EN), ["Using", "Used"]] as [string, string][]) {
    if (text.startsWith(ing + " ")) return ed + text.slice(ing.length);
  }
  return text;
}

/** 排着队没发出去的几条 */
const unsent = (n: number) => tr(`还有 ${n} 条消息没有发出`, n === 1 ? "1 message wasn’t sent" : `${n} messages weren’t sent`);
const notInstalled = (t: Tool) => tr(`电脑上没装 ${toolName(t)}，装好后再试`, `${toolName(t)} isn’t installed on your computer. Install it and try again.`);
const PICK_KEYS = ["file_path", "path", "command", "pattern", "query", "url"] as const;
const PATH_KEYS = new Set(["file_path", "path"]);

/** 路径只留最后两段 */
function shortPath(p: string): string {
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join("/") : p;
}

function looksLikePath(s: string): boolean {
  return /^(~|\.{0,2})[\\/]|^[A-Za-z]:[\\/]/.test(s) && !/\s/.test(s);
}

/** 聊天记录里那一行工具调用："读了 X" / "正在读 X" / "用了 <工具名>" */
export function activityText(kind: ActionKind, summary: string, status: ChatItem["status"]): string {
  const running = status === "running";
  let target = "";
  let parsedJson = false;
  const s = (summary ?? "").trim();
  if (s.startsWith("{")) {
    try {
      const obj = JSON.parse(s);
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        parsedJson = true;
        for (const k of PICK_KEYS) {
          const v = (obj as Record<string, unknown>)[k];
          if (typeof v === "string" && v.trim()) {
            target = PATH_KEYS.has(k) ? shortPath(v.trim()) : v.trim();
            break;
          }
        }
      }
    } catch {
      // 不是 JSON，按普通文字处理
    }
  }
  if (!parsedJson && s) {
    target = s
      .split(", ")
      .map((x) => (looksLikePath(x) ? shortPath(x) : x))
      .join(", ");
  }
  const en = currentLang() === "en";
  const verb = VERB[kind];
  const names = KIND_NAME();
  let line: string;
  // 被拒绝的：写清楚是拒绝了什么，免得"跑了 rm x"读起来像执行了
  if (status === "denied") line = tr(`拒绝了：${target || names[kind] || "操作"}`, `Denied: ${target || names[kind] || "a tool"}`);
  else if (verb && target) {
    const ve = VERB_EN[kind]!;
    line = en ? `${running ? ve[0] : ve[1]} ${target}` : running ? `正在${verb} ${target}` : `${verb}了 ${target}`; // i18n-ok 英文在前半句
  } else {
    // 没有动词的类别，普通文字的 summary 就是工具名（比如 Codex 的 server.tool）
    const name = !verb && target && !parsedJson ? target : names[kind] ?? tr("操作", "a tool");
    line = running ? tr(`正在用 ${name}`, `Using ${name}`) : tr(`用了 ${name}`, `Used ${name}`);
  }
  return redact(line, ACTIVITY_MAX);
}
