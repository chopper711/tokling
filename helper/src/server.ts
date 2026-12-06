import { relevantStatus, StatusChecker } from "./status";
import { acpCaps } from "./control/tool-list";
import { cursorTokenEncrypted, resetCursorKeychain } from "./providers/cursor-auth";
import { REGISTRY } from "./control/registry";
import { DEFAULT_UPDATE_URL, UpdateChecker } from "./update";
import { VERSION } from "./version";
import { loadPricing } from "./pricing";
import { DEFAULT_RELAY_URL, RELAY_IP, RelayAgent } from "./relay";
// 局域网服务：Bonjour 广播 + HTTP 接口 + 配对
import { Bonjour } from "bonjour-service";
import { registerWinService } from "./mdns-win";
import type { Server } from "bun";
import { timingSafeEqual } from "node:crypto";
import { join } from "node:path";
import { askToControl, askToPair, type Decision } from "./confirm";
import { deviceLang, recentLang, staleDuplicates, upsertPairedDevice } from "./devices";
import { currentLang, detached, parseLang, relabel, resolveDeep, resolveText, setChosenLang, setFallbackLang, systemLang, tr, withLang } from "./i18n";
import { platformTag } from "./hostinfo";
import { augmentedPath, CONTENT_LEVELS, normalizeLayout, DATA_DIR, newDeviceId, newDeviceToken, portFor, REFRESH_CHOICES, saveConfig, type Config, type PairedDevice } from "./config";
import type { AgentDriver } from "./control/agent";
import { binInfo, newerBin, type BinInfo } from "./control/bins";
import { Chats } from "./control/chats";
import { makeClaudeDriver } from "./control/claude-driver";
import { codexCall, makeCodexDriver } from "./control/codex-driver";
import { makePcLog } from "./control/pc-log";
import { acpConfig, connectAcp } from "./control/acp";
import { makeAcpDriver } from "./control/acp-driver";
import { acpLister, acpReader, acpTranscriber, acpVersioner, claudeLister, claudeReader, claudeTranscriber, claudeVersioner, codexLister, codexReader, codexTranscriber, codexVersioner, History } from "./control/history";
import { acpFetcher, claudeFetcher, codexFetcher, Models } from "./control/models";
import { Control, type ControlDeps } from "./control/index";
import { projectsFor, RECENT_DAYS_MS, RecentDirs } from "./control/projects";
import { HookManager } from "./control/hook-manager";
import { idleMs } from "./control/presence";
import { SessionTracker } from "./sessions/tracker";
import { buildSnapshot, cachedSnapshot, localizeSnapshot, MANUAL_PLANS, missingNow, PROVIDER_IDS, providerStatus, usageRecs } from "./snapshot";
import { buildInsights, INSIGHT_DAYS, topProjectsToday } from "./insights";
import { quotaHistory } from "./quotahistory";
import { localOnly, panelRoute, type PanelHost } from "./panel";
import { SERVICE_INFO } from "./services";
import type { QuotaHistory, Snapshot, Tool } from "./types";

const PAIR_TTL_MS = 10 * 60 * 1000;

const json = (o: any, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json; charset=utf-8" } });
/** 配对码过期、错太多次时告诉手机去哪重新拿 */
const newCodeTip = () => tr("在电脑的 Tokling 小助手面板里点「用配对码连接」重新拿一个", "Get a new one from the Tokling Helper panel on your computer (Connect with pairing code)");

/**
 * 两家驱动。每次开进程时才找可执行文件，装上 / 换了位置不用重启小助手。
 * 从菜单栏应用启动时 PATH 只有系统目录：npm 装的 codex（#!/usr/bin/env node）起不来，
 * AI 跑的命令也找不到 brew / bun / npm，所以和 providers/codex.ts 一样补全 PATH。
 * inject 只给测试换掉 SDK 的 query 和起子进程
 */
export function makeDrivers(
  bins: (tool: Tool) => BinInfo,
  inject: { query?: Parameters<typeof makeClaudeDriver>[0]["query"]; spawn?: Parameters<typeof makeCodexDriver>[0]["spawn"] } = {},
): Partial<Record<Tool, AgentDriver>> {
  const env = { ...process.env, PATH: augmentedPath() };
  // 手机发起的 Codex 对话里也会跑用户装的终端钩子：带上这个，钩子就不表态，批准只走 app-server 那条路（实测钩子进程继承这个环境）
  const codexEnv = { ...env, TOKENPET_MANAGED: "1" };
  return {
    claude: makeClaudeDriver({ bin: () => bins("claude").path ?? null, env, ...(inject.query ? { query: inject.query } : {}) }),
    codex: makeCodexDriver({ bin: () => bins("codex").path ?? null, env: codexEnv, ...(inject.spawn ? { spawn: inject.spawn } : {}) }),
    // 登记表里的 ACP 工具（Antigravity 等）都用通用 ACP 驱动
    ...Object.fromEntries(REGISTRY.filter((d) => d.kind === "acp").map((d) => [d.id, makeAcpDriver(acpConfig(d, () => bins(d.id).path ?? null, env))])),
  };
}

/** 终端会话钩子的管理（三家一个开关）。Codex 的信任要起一个临时的 codex app-server */
export function makeHookManager(bins: (tool: Tool) => BinInfo = (tool) => binInfo(tool)): HookManager {
  const env = { ...process.env, PATH: augmentedPath(), TOKENPET_MANAGED: "1" };
  return new HookManager({ bins, codexRpc: (bin) => (calls) => codexCall(bin, env, calls, { timeoutMs: 30_000 }) });
}

/**
 * 两家的历史会话和模型清单（对话第三版）。和驱动一样每次用时才找可执行文件；
 * 找不到 claude 时也不读 ~/.claude（测试里假驱动没有路径，就不会碰真实目录）
 */
export function makeCatalog(bins: (tool: Tool) => BinInfo): { history: History; models: Models } {
  const env = { ...process.env, PATH: augmentedPath() };
  const bin = (t: Tool) => () => bins(t).path ?? null;
  const claudeList = claudeLister();
  const claudeRead = claudeReader();
  const claudeAll = claudeTranscriber();
  const codex = { bin: bin("codex"), env };
  // 登记表里的 ACP 工具：历史会话和模型清单都走 ACP（session/list 看到的 id → updatedAt 给版本号用）
  const acps = REGISTRY.filter((d) => d.kind === "acp").map((d) => ({ id: d.id, cfg: acpConfig(d, bin(d.id), env), seen: new Map<string, number>() }));
  const each = <T,>(f: (a: (typeof acps)[number]) => T) => Object.fromEntries(acps.map((a) => [a.id, f(a)])) as Record<string, T>;
  return {
    history: new History({
      list: {
        claude: async () => (bin("claude")() ? claudeList() : []),
        codex: codexLister(codex),
        ...each((a) => acpLister(a.cfg, a.seen)),
      },
      read: {
        claude: async (id, cwd) => (bin("claude")() ? claudeRead(id, cwd) : []),
        codex: codexReader(codex),
        ...each((a) => acpReader(a.cfg)),
      },
      transcript: {
        claude: async (id, cwd) => (bin("claude")() ? claudeAll(id, cwd) : []),
        codex: codexTranscriber(codex),
        ...each((a) => acpTranscriber(a.cfg)),
      },
      version: { claude: claudeVersioner(), codex: codexVersioner(), ...each((a) => acpVersioner(a.seen)) },
    }),
    models: new Models({ fetch: { claude: claudeFetcher({ bin: bin("claude"), env }), codex: codexFetcher(codex), ...each((a) => acpFetcher(a.cfg)) } }),
  };
}

export class Helper {
  private snapshot: Snapshot | null = null;
  private refreshing: Promise<Snapshot> | null = null;
  private pairCode = "";
  private pairExpires = 0;
  private pairFails = 0;
  /** 手机发起的“点一下确认”请求：同一时间只弹一个框 */
  private requests = new Map<string, { status: "pending" | "allow" | "deny" | "timeout"; token?: string; at: number }>();
  private asking = false;
  private deniedUntil = new Map<string, number>(); // 被拒绝的手机（按 IP）冷却一会儿，免得被人刷弹窗
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastRefreshAt = 0;
  private lastBusyAt = 0;
  private pricingAt = 0;
  private liveInsightsAt = 0;
  readonly status = new StatusChecker();
  readonly updates = new UpdateChecker(() => process.env.TOKENPET_UPDATE_URL ?? this.cfg.updateUrl ?? DEFAULT_UPDATE_URL);
  readonly sessions: SessionTracker;
  /** 手机遥控批准电脑上的 AI 操作 */
  readonly control: Control;
  /** 终端会话的钩子（Claude Code、Codex） */
  private readonly hooks: HookManager;
  /** 正在连着的 SSE：退出前给它们发一条 bye */
  private sse = new Set<(chunk: string) => void>();

  private stopFn: (() => void) | null = null;
  /** 连中转的那条长连接；“在外网也能连”关着时是 null */
  private relayAgent: RelayAgent | null = null;

  /** 本机控制面板（Mac 菜单栏 / Windows 托盘）用的接口 */
  readonly panel: PanelHost = {
    hostName: "",
    port: 0,
    devices: () => this.cfg.devices,
    removeDevice: (id) => {
      const gone = this.cfg.devices.find((d) => d.id === id);
      if (!gone) return;
      this.cfg.devices = this.cfg.devices.filter((d) => d.id !== id);
      console.log(`已断开：${gone.name}`);
      saveConfig(this.cfg);
      this.control.forget(id); // 它的遥控事件连接也断掉
    },
    snapshot: () => cachedSnapshot(this.cfg) ?? this.snapshot,
    providerStatus,
    sessions: () => this.sessions.state(),
    topProjectsToday: () => {
      const now = Date.now();
      // 最多每 30 秒增量扫一次日志，避免面板 3 秒轮询反复扫盘
      const fresh = now - this.liveInsightsAt > 30_000;
      if (fresh) this.liveInsightsAt = now;
      return topProjectsToday(usageRecs(this.cfg, fresh), this.cfg.contentLevel, now);
    },
    recentEvents: (limit = 15) => this.sessions.recentEvents(limit),
    lastRefreshAt: () => this.lastRefreshAt,
    refreshMinutes: () => this.cfg.refreshMinutes,
    activeRefreshMinutes: () => this.activeRefreshMinutes(),
    setRefreshMinutes: (m) => {
      this.cfg.refreshMinutes = m;
      saveConfig(this.cfg);
      this.schedule();
    },
    refreshNow: () => this.refresh(),
    newPairCode: () => this.newPairCode(),
    pairCodeLeftSec: () => Math.max(0, Math.round((this.pairExpires - Date.now()) / 1000)),
    currentPairCode: () => (this.pairCode && Date.now() < this.pairExpires ? this.pairCode : ""),
    quit: () => (this.stopFn ? this.stopFn() : process.exit(0)),
    setEnabled: (id, on) => {
      if (on) delete this.cfg.enabled[id];
      else this.cfg.enabled[id] = false;
      saveConfig(this.cfg);
      console.log(`${on ? "▶️ " : "⏸  "}${id} ${on ? "重新开始取数" : "停用，不再取数"}（控制面板）`);
    },
    setKey: (id, key) => {
      const k = SERVICE_INFO[id]?.keyName;
      if (!k) return;
      if (key) this.cfg.apiKeys[k] = key;
      else delete this.cfg.apiKeys[k];
      saveConfig(this.cfg);
      console.log(`🔑 ${id} 的 Key 已${key ? "更新" : "清除"}（控制面板）`);
    },
    isEnabled: (id) => this.cfg.enabled[id] !== false,
    cursorKeychain: () => this.cfg.cursorKeychain === true,
    setCursorKeychain: (on) => {
      this.cfg.cursorKeychain = on;
      resetCursorKeychain();
      saveConfig(this.cfg);
      console.log(`🔑 读取钥匙串里的 Cursor 登录：${on ? "打开" : "关闭"}（控制面板）`);
    },
    cursorEncrypted: () => cursorTokenEncrypted(),
    update: () => this.updates.available,
    updateEnabled: () => this.updates.enabled,
    checkUpdate: () => this.updates.check(),
    hasManualKey: (id) => {
      const k = SERVICE_INFO[id]?.keyName;
      return !!(k && this.cfg.apiKeys[k]);
    },
    control: () => this.control.panelState(),
    relay: () => ({ enabled: this.cfg.relay.enabled, state: this.relayAgent?.state ?? "off", detail: this.relayAgent?.detail ?? null, url: this.relayUrl() }),
    setRelay: (on) => {
      this.cfg.relay.enabled = on;
      saveConfig(this.cfg);
      if (on) this.startRelay();
      else this.stopRelay();
      console.log(on ? "🌐 打开了“在外网也能连”（控制面板）" : "🌐 关掉了“在外网也能连”（控制面板）");
    },
    dedupeDevices: () => {
      const ids = staleDuplicates(this.cfg.devices);
      for (const id of ids) this.panel.removeDevice(id);
      return ids.length;
    },
    layout: () => normalizeLayout(this.cfg.panelLayout),
    setLayout: (l) => {
      this.cfg.panelLayout = normalizeLayout(l);
      saveConfig(this.cfg);
    },
    lang: () => this.cfg.lang ?? "auto",
    setLang: (l) => {
      this.cfg.lang = l === "auto" ? undefined : l;
      setChosenLang(this.cfg.lang ?? null);
      saveConfig(this.cfg);
    },
    theme: () => this.cfg.theme ?? "auto",
    setTheme: (t) => {
      this.cfg.theme = t === "auto" ? undefined : t;
      saveConfig(this.cfg);
    },
    autostartHintDismissed: () => this.cfg.autostartHintDismissed === true,
    dismissAutostartHint: () => {
      this.cfg.autostartHintDismissed = true;
      saveConfig(this.cfg);
    },
  };
  /** 手机发起配对时弹的确认框，测试时换掉 */
  private confirmPair: (deviceName: string, hostName: string) => Promise<Decision>;

  /** opts 只给测试用：confirmControl / confirmPair 换掉遥控申请、手机配对的确认框，drivers 换掉两家驱动，bins 换掉找 claude / codex */
  constructor(
    private cfg: Config,
    opts: {
      confirmControl?: ControlDeps["confirm"];
      confirmPair?: (deviceName: string, hostName: string) => Promise<Decision>;
      drivers?: Partial<Record<Tool, AgentDriver>>;
      bins?: (tool: Tool) => BinInfo;
      history?: History;
      models?: Models;
    } = {},
  ) {
    this.confirmPair = opts.confirmPair ?? ((name, host) => askToPair(name, host));
    // 不是直接回请求的文字（后台刷新、广播的事件）：用最近在用的手机的语言，没有就用系统语言
    setFallbackLang(() => recentLang(this.cfg.devices) ?? systemLang());
    setChosenLang(cfg.lang ?? null);
    this.panel.hostName = cfg.hostName;
    this.panel.port = portFor(cfg);
    this.sessions = new SessionTracker({ level: () => this.cfg.contentLevel, persistSeq: true, persistPermStats: true });
    const bins = opts.bins ?? ((tool: Tool) => binInfo(tool));
    this.hooks = makeHookManager(bins);
    const recentDirs = new RecentDirs(join(DATA_DIR, "control-recent-projects.json"));
    const drivers = opts.drivers ?? makeDrivers(bins);
    const catalog = opts.history && opts.models ? { history: opts.history, models: opts.models } : makeCatalog(bins);
    const history = opts.history ?? catalog.history;
    const models = opts.models ?? catalog.models;
    this.control = new Control({
      cfg,
      save: () => saveConfig(this.cfg),
      hostName: cfg.hostName,
      idleMs,
      confirm: opts.confirmControl ?? askToControl,
      onSessionEvent: (fn) => this.sessions.subscribe(fn),
      hook: this.hooks,
      chats: ({ approvals, emit }) =>
        new Chats({
          drivers,
          approvals,
          dir: DATA_DIR,
          emit,
          // 对话里后来补的说明、报错按发起这个对话的手机的语言出
          langOf: (id) => deviceLang(this.cfg.devices, id),
          // 只读电脑上的原会话文件（第四版）；工具没装就不读，测试里假驱动没有路径也就不碰真实目录
          pcLog: makePcLog({ codexPath: (id) => history.find("codex", id)?.path, enabled: (t) => !!bins(t).path }),
          models,
          oldBin: (t) => newerBin(t, bins(t), { rescan: !opts.bins }),
          recentPcModel: (t) => this.sessions.recentModel(t, 7 * 24 * 3600e3),
        }),
      projects: () =>
        projectsFor({
          enabled: this.cfg.control.enabled,
          store: recentDirs,
          current: this.sessions.recentDirs(RECENT_DAYS_MS),
          // 各家的全部历史：缓存 60 秒，过期了后台重扫，这里只拿缓存，不等
          history: history.sessions().map((h) => ({ cwd: h.cwd, at: new Date(h.updatedAt).toISOString(), tool: h.tool })),
          extra: this.cfg.control.extraProjects,
          hidden: this.cfg.control.hiddenProjects,
        }),
      bins,
      // ACP 工具能不能列历史会话：后台探测一次、缓存 10 分钟
      capsOf: (t) => acpCaps(t),
      history,
      models,
      tracker: {
        cwdOf: (key) => this.sessions.cwdOf(key),
        isOpen: (key) => this.sessions.isOpen(key),
        modelOf: (key) => this.sessions.modelOf(key),
        recentModel: (tool, withinMs) => this.sessions.recentModel(tool, withinMs),
      },
    });
    // 手机接管着的会话只在对话那一路出现，会话列表、详情、事件里不再重复
    this.sessions.hideKeys((key) => !!this.control.chats?.has(key));
  }

  newPairCode() {
    this.pairCode = String(Math.floor(100000 + Math.random() * 900000));
    this.pairExpires = Date.now() + PAIR_TTL_MS;
    this.pairFails = 0;
    return this.pairCode;
  }

  /** 电脑上有 AI 在干活（或 5 分钟内干过）时额度刷得勤一些，闲着就按设置的间隔 */
  static readonly BUSY_MINUTES = 2;

  activeRefreshMinutes(now = Date.now()) {
    const busy = this.sessions.state(now).sessions.some((s) => s.state === "working" || s.state === "needsAction");
    if (busy) this.lastBusyAt = now;
    return now - this.lastBusyAt < 5 * 60_000 ? Math.min(Helper.BUSY_MINUTES, this.cfg.refreshMinutes) : this.cfg.refreshMinutes;
  }

  /** 每 30 秒看一眼该不该刷新；改间隔后立刻按新间隔算 */
  private schedule() {
    if (this.timer) clearInterval(this.timer);
    // 可能是面板请求里调的：定时器不能一直沿用那次请求的语言
    this.timer = detached(() => setInterval(() => {
      const now = Date.now();
      if (now - this.lastRefreshAt >= this.activeRefreshMinutes(now) * 60_000) this.refresh().catch(() => {});
    }, 30_000));
  }

  /** 手机上会显示的服务（关掉的不算），服务状态只发这几家的 */
  private shownIds(s: Snapshot | null): string[] | null {
    return s ? s.providers.filter((p) => p.status !== "disabled").map((p) => p.id) : null;
  }

  /** 快照里附上服务状态和当前实际的刷新间隔 */
  private decorate<T extends Snapshot>(s: T): T {
    const update = this.updates.available;
    return { ...localizeSnapshot(s), serviceStatus: relevantStatus(this.status.cached, this.shownIds(s)), activeRefreshMinutes: this.activeRefreshMinutes(), helperVersion: VERSION, ...(update ? { helperUpdate: update } : {}) };
  }

  /** 记下一台已配对的手机，发令牌 */
  private addDevice(name: string, installId?: unknown, lang?: "zh" | "en" | null) {
    const token = newDeviceToken();
    const r = upsertPairedDevice(this.cfg.devices, { name, installId: typeof installId === "string" ? installId : undefined, token, newId: newDeviceId });
    this.cfg.devices = r.devices;
    if (lang) r.device.lang = lang;
    saveConfig(this.cfg);
    for (const id of r.removed) this.control.forget(id);
    console.log(r.removed.length ? `✅ 已重新配对：${name}（并掉了 ${r.removed.length} 条旧记录）` : `✅ 已配对：${name}`);
    return token;
  }

  /** 后台完整刷新（等所有服务）。快照是大家共用的，不跟某次请求的语言走 */
  refresh(): Promise<Snapshot> {
    return detached(() => this.doRefresh());
  }

  private doRefresh(): Promise<Snapshot> {
    if (!this.refreshing) {
      const t0 = Date.now();
      this.lastRefreshAt = t0;
      // 开关开着时顺带看一眼：后来才装的工具补上钩子（只看文件，文件里已经有了就不起 codex）
      if (this.cfg.control.enabled && this.cfg.control.hook) void this.hooks.ensure(true).catch(() => {});
      this.refreshing = buildSnapshot(this.cfg)
        .then((s) => {
          this.snapshot = s;
          // 第一次启动：电脑上没有的工具关掉（只做一次），要用时用户在面板上自己打开
          if (!this.cfg.toolsDetected) {
            const off = missingNow(this.cfg);
            for (const id of off) this.cfg.enabled[id] = false;
            this.cfg.toolsDetected = true;
            saveConfig(this.cfg);
            if (off.length) console.log(`⏸  电脑上没检测到，先关掉：${off.join("、")}（要用时在面板上打开）`);
          }
          const ok = s.providers.filter((p) => p.status === "ok").map((p) => resolveText(p.name));
          console.log(`[${new Date().toLocaleTimeString()}] 刷新完成 ${((Date.now() - t0) / 1000).toFixed(1)}s：${ok.join("、") || "没有可用数据"}`);
          return s;
        })
        .finally(() => (this.refreshing = null));
    }
    return this.refreshing;
  }

  /** 按令牌认出是哪台手机；没带或不对返回 null */
  private deviceFor(req: Request): PairedDevice | null {
    const h = req.headers.get("authorization") ?? "";
    const tok = h.startsWith("Bearer ") ? h.slice(7) : "";
    if (!tok) return null;
    const d = this.cfg.devices.find((d) => d.token.length === tok.length && timingSafeEqual(Buffer.from(d.token), Buffer.from(tok))) ?? null;
    if (d) {
      // 记下最近在用的时间；写盘最多十分钟一次
      const now = Date.now();
      const last = Date.parse(d.lastSeenAt ?? "") || 0;
      // 记下这台手机的语言，换了就马上写盘（之后的事件流、推送按它出）
      const lang = parseLang(req.headers.get("accept-language"));
      const langChanged = !!lang && d.lang !== lang;
      if (langChanged) d.lang = lang;
      if (now - last > 60_000) {
        d.lastSeenAt = new Date(now).toISOString();
        if (now - last > 10 * 60_000 && !langChanged) saveConfig(this.cfg);
      }
      if (langChanged) saveConfig(this.cfg);
    }
    return d;
  }

  /** SSE：先补发 since 之后漏掉的，再实时推；15 秒一个心跳。序号不在事件环里就发一条 resync */
  private sseResponse(sinceRaw: string | null, signal: AbortSignal) {
    const enc = new TextEncoder();
    let cleanup = () => {};
    const stream = new ReadableStream({
      start: (ctrl) => {
        let closed = false;
        const send = (chunk: string) => {
          if (closed) return;
          try {
            ctrl.enqueue(enc.encode(chunk));
          } catch {
            cleanup();
          }
        };
        // 事件里的文字是双语写的，按这条连接的语言挑；回调在别的上下文里跑，所以先记下语言
        const lang = currentLang();
        const ev = (e: { seq?: number }) => send(`${e.seq ? `id: ${e.seq}\n` : ""}data: ${JSON.stringify(withLang(lang, () => resolveDeep(e)))}\n\n`);
        send(`retry: 3000\n\n`);
        if (sinceRaw !== null) {
          const backlog = this.sessions.eventsSince(Number(sinceRaw));
          if (backlog === null) ev({ type: "resync", seq: this.sessions.seq } as any);
          else backlog.forEach(ev);
        }
        const off = this.sessions.subscribe((e) => {
          if (this.sessions.shown(e.key)) ev(e);
        });
        const hb = setInterval(() => send(`data: ${JSON.stringify({ type: "ping", now: new Date().toISOString(), seq: this.sessions.seq })}\n\n`), 15_000);
        this.sse.add(send);
        cleanup = () => {
          if (closed) return;
          closed = true;
          off();
          clearInterval(hb);
          this.sse.delete(send);
          try {
            ctrl.close();
          } catch {}
        };
        signal.addEventListener("abort", () => cleanup());
      },
      cancel: () => cleanup(),
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive", "x-accel-buffering": "no" },
    });
  }

  /**
   * 回复里的文字按请求的语言出：带了 Accept-Language 就用它，没带当中文（老版本 App）；
   * 钩子转来的批准请求不是手机发的，没带时不定语言，落到最近在用的手机的语言
   */
  fetch(req: Request, srv: Server<unknown>): Promise<Response> {
    const lang = parseLang(req.headers.get("accept-language"));
    if (lang) return withLang(lang, () => this.handle(req, srv));
    if (new URL(req.url).pathname === "/local/hook/permission") return detached(() => this.handle(req, srv));
    return withLang("zh", () => this.handle(req, srv));
  }

  private async handle(req: Request, srv: Server<unknown>): Promise<Response> {
        const url = new URL(req.url);
        // platform：mac / win / other，手机据此说确认框上点“允许”还是“是”
        if (url.pathname === "/v1/hello") return json({ id: this.cfg.hostId, name: this.cfg.hostName, version: 1, appVersion: VERSION, platform: platformTag(), caps: ["sessions", "events", "sessionDetail", "status", "insights", "quotaHistory", "control", "chatStream", "chatPicker", "chatAdopt", "chatHistory", "adoptChoice", "toolList", "bypassMode", ...(this.relayUrl() ? ["relay"] : [])] });

        const ip = srv.requestIP(req)?.address ?? "";
        // 钩子和遥控开关：同样只接受本机访问，门和面板是同一道
        if (url.pathname === "/local/hook/permission" || url.pathname.startsWith("/local/control/")) {
          const denied = localOnly(req, ip, this.panel.port);
          if (denied) return denied;
          // 钩子最多等手机 10 分钟，不能被 60 秒的空闲超时掐断
          if (url.pathname === "/local/hook/permission") srv.timeout(req, 0);
          const r = await this.control.handleLocal(req, url);
          if (r) return r;
        }

        // 本机控制面板和 tokenpet pair 命令（/ui、/local/*），只接受本机访问
        const local = await panelRoute(this.panel, req, url, ip);
        if (local) return local;

        if (url.pathname === "/v1/pair" && req.method === "POST") {
          const body: any = await req.json().catch(() => ({}));
          if (!this.pairCode || Date.now() > this.pairExpires) return json({ error: tr(`配对码过期了，${newCodeTip()}`, `Pairing code expired. ${newCodeTip()}`) }, 410);
          if (this.pairFails >= 5) return json({ error: tr(`配对码错了太多次，${newCodeTip()}`, `Too many wrong tries. ${newCodeTip()}`) }, 429);
          if (String(body.code ?? "") !== this.pairCode) {
            this.pairFails++;
            return json({ error: tr("配对码不对", "Wrong pairing code") }, 403);
          }
          const token = this.addDevice(String(body.deviceName ?? "iPhone").slice(0, 60), body.installId, parseLang(req.headers.get("accept-language")));
          this.pairCode = "";
          return json({ token, host: { id: this.cfg.hostId, name: this.cfg.hostName } });
        }

        // 点一下确认：手机发起请求，电脑弹框，用户点“允许”后手机轮询拿到令牌
        if (url.pathname === "/v1/pair/request" && req.method === "POST") {
          const ip = srv.requestIP(req)?.address ?? "";
          if ((this.deniedUntil.get(ip) ?? 0) > Date.now()) return json({ error: tr("刚被电脑拒绝过，过一会儿再试", "The computer just denied this. Try again in a bit.") }, 429);
          if (this.asking) return json({ error: tr("电脑上已经有一个确认框，先处理那个", "There’s already a prompt open on the computer. Handle that one first.") }, 409);
          const body: any = await req.json().catch(() => ({}));
          const name = String(body.deviceName ?? "iPhone").slice(0, 60);
          const installId = body.installId;
          const reqLang = parseLang(req.headers.get("accept-language"));
          const id = newDeviceToken().slice(0, 16);
          this.requests.set(id, { status: "pending", at: Date.now() });
          this.asking = true;
          console.log(`📱 ${name} 请求连接，等你在电脑上确认…`);
          this.confirmPair(name, this.cfg.hostName)
            .then((d) => {
              const r = this.requests.get(id);
              if (!r) return;
              r.status = d;
              if (d === "allow") r.token = this.addDevice(name, installId, reqLang);
              else {
                if (d === "deny") this.deniedUntil.set(ip, Date.now() + 30_000);
                console.log(d === "deny" ? `🚫 拒绝了 ${name}` : `⌛ ${name} 的请求没人确认，已作废`);
              }
            })
            .finally(() => (this.asking = false));
          // 带上平台：Windows 的确认框按钮是“是 / 否”，手机提示语要跟着变
          return json({ id, timeoutSec: 60, platform: platformTag() });
        }
        if (url.pathname.startsWith("/v1/pair/request/") && req.method === "GET") {
          const id = url.pathname.split("/").pop() ?? "";
          const r = this.requests.get(id);
          if (!r) return json({ status: "unknown" }, 404);
          if (r.status !== "pending") {
            this.requests.delete(id); // 令牌只给一次
            if (r.status === "allow") return json({ status: "allow", token: r.token, host: { id: this.cfg.hostId, name: this.cfg.hostName }, platform: platformTag() });
          }
          return json({ status: r.status, platform: platformTag() });
        }

        const device = this.deviceFor(req);
        if (!device) {
          // 遥控接口的错误都带机器可读的 code，手机靠它分辨该重新配对还是重新申请
          const isControl = url.pathname === "/v1/control" || url.pathname.startsWith("/v1/control/");
          const error = tr("未配对", "Not paired");
          return json(isControl ? { error, code: "unpaired" } : { error }, 401);
        }

        // 中转地址：手机在局域网里连上时记下来，出门后连不上就改走中转。没打开时回 enabled: false，手机把记下的忘掉
        if (url.pathname === "/v1/relay" && req.method === "GET") {
          return json(this.cfg.relay.enabled && this.relayUrl() ? { enabled: true, url: this.relayUrl(), id: this.cfg.relay.id } : { enabled: false });
        }

        // ───── 遥控 ─────
        if (url.pathname === "/v1/control/events" || url.pathname === "/v1/control/events/poll") srv.timeout(req, 0);
        const ctl = await this.control.handle(req, url, device);
        if (ctl) return ctl;

        if (url.pathname === "/v1/snapshot" && req.method === "GET") {
          // 有哪家刷新完了就用最新的拼，不必等整轮结束
          const s = cachedSnapshot(this.cfg) ?? this.snapshot ?? (await this.refresh());
          return json(this.decorate(s));
        }
        if (url.pathname === "/v1/refresh" && req.method === "POST") {
          // 手机上点刷新：最多等 15 秒。没拉到新额度的沿用旧的，回复里告诉手机是哪几家
          const t0 = Date.now() - 1000;
          this.refresh().catch(() => {});
          const s = await buildSnapshot(this.cfg, 15000);
          const fresh: string[] = [];
          const stale: string[] = [];
          for (const p of s.providers) {
            if (p.status === "notConfigured") continue;
            const at = p.quotaUpdatedAt ? Date.parse(p.quotaUpdatedAt) : 0;
            (at >= t0 ? fresh : stale).push(p.name);
          }
          await this.status.get().catch(() => {});
          return json(this.decorate({ ...s, refresh: { fresh, stale } }));
        }
        if (url.pathname === "/v1/settings" && req.method === "POST") {
          const body: any = await req.json().catch(() => ({}));
          const hasM = body.refreshMinutes !== undefined;
          const hasL = body.contentLevel !== undefined;
          const hasE = body.enabled !== undefined;
          const hasP = body.plans !== undefined;
          if (!hasM && !hasL && !hasE && !hasP) return json({ error: tr("没有要改的设置（refreshMinutes / contentLevel / enabled / plans）", "Nothing to change (refreshMinutes / contentLevel / enabled / plans)") }, 400);
          if (hasP) {
            const p = body.plans;
            if (typeof p !== "object" || p === null || Object.entries(p).some(([k, v]) => !MANUAL_PLANS[k] || (v !== null && !MANUAL_PLANS[k][v as string])))
              return json({ error: tr(`plans 要写成 {服务: 档位}，比如 {"antigravity": "pro"}，档位：${Object.keys(MANUAL_PLANS.antigravity).join(" / ")}`, `plans must be {service: plan}, e.g. {"antigravity": "pro"}. Plans: ${Object.keys(MANUAL_PLANS.antigravity).join(" / ")}`) }, 400);
          }
          if (hasE) {
            const e = body.enabled;
            if (typeof e !== "object" || e === null || Object.entries(e).some(([k, v]) => !PROVIDER_IDS.includes(k) || typeof v !== "boolean"))
              return json({ error: tr(`enabled 要写成 {服务: true/false}，服务只能是 ${PROVIDER_IDS.join(" / ")}`, `enabled must be {service: true/false}. Services: ${PROVIDER_IDS.join(" / ")}`) }, 400);
          }
          const m = Number(body.refreshMinutes);
          if (hasM && !REFRESH_CHOICES.includes(m)) return json({ error: tr(`只能是 ${REFRESH_CHOICES.join(" / ")} 分钟`, `Must be ${REFRESH_CHOICES.join(" / ")} minutes`) }, 400);
          if (hasL && !(CONTENT_LEVELS as readonly string[]).includes(body.contentLevel)) return json({ error: tr(`contentLevel 只能是 ${CONTENT_LEVELS.join(" / ")}`, `contentLevel must be ${CONTENT_LEVELS.join(" / ")}`) }, 400);
          if (hasM) {
            this.cfg.refreshMinutes = m;
            this.schedule();
            console.log(`⏱  自动刷新改成每 ${m} 分钟一次`);
          }
          if (hasL) {
            this.cfg.contentLevel = body.contentLevel;
            console.log(`🔒 会话内容档位改成 ${body.contentLevel}`);
          }
          if (hasE) {
            for (const [k, v] of Object.entries(body.enabled as Record<string, boolean>)) {
              // 默认就是开着，打开时删掉这一项，配置文件保持干净
              if (v) delete this.cfg.enabled[k];
              else this.cfg.enabled[k] = false;
              console.log(`${v ? "▶️ " : "⏸  "}${k} ${v ? "重新开始取数" : "停用，不再取数"}`);
            }
          }
          if (hasP) {
            for (const [k, v] of Object.entries(body.plans as Record<string, string | null>)) {
              if (v) this.cfg.plans[k] = v;
              else delete this.cfg.plans[k];
              console.log(`💳 ${k} 订阅档位改成 ${v ? MANUAL_PLANS[k][v].name : "未设置"}`);
            }
          }
          saveConfig(this.cfg);
          return json({ refreshMinutes: this.cfg.refreshMinutes, contentLevel: this.cfg.contentLevel, enabled: this.cfg.enabled, plans: this.cfg.plans });
        }

        // ───── 按项目统计花费 ─────
        if (url.pathname === "/v1/insights" && req.method === "GET") {
          const raw = url.searchParams.get("days");
          const days = raw === null || raw === "" ? 1 : Number(raw);
          if (!INSIGHT_DAYS.includes(days)) return json({ error: tr(`days 只能是 ${INSIGHT_DAYS.join(" / ")}`, `days must be ${INSIGHT_DAYS.join(" / ")}`) }, 400);
          if (Date.now() - this.pricingAt > 6 * 3600e3) {
            await loadPricing().catch(() => {});
            this.pricingAt = Date.now();
          }
          return json(buildInsights(usageRecs(this.cfg, true), { days, level: this.cfg.contentLevel }));
        }

        // ───── 额度历史 ─────
        if (url.pathname === "/v1/history/quota" && req.method === "GET") {
          const pid = url.searchParams.get("provider") ?? "";
          const wid = url.searchParams.get("window") ?? "";
          const snap = cachedSnapshot(this.cfg) ?? this.snapshot;
          const prov = snap?.providers.find((p) => p.id === pid);
          if (!prov) return json({ error: tr("没有这个服务", "No such service") }, 404);
          const w = prov.windows.find((x) => x.id === wid);
          if (!w) return json({ error: tr("这个服务没有这个额度窗口", "This service has no such quota window") }, 404);
          const out: QuotaHistory = {
            provider: pid,
            window: {
              id: w.id,
              label: relabel(w.label),
              ...(w.windowMinutes != null ? { windowMinutes: w.windowMinutes } : {}),
              ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
              usedPercent: w.usedPercent,
            },
            samples: quotaHistory().query(pid, wid),
          };
          return json(out);
        }

        // ───── 各家服务的官方状态 ─────
        if (url.pathname === "/v1/status" && req.method === "GET") {
          const services = relevantStatus(await this.status.get(url.searchParams.get("refresh") === "1"), this.shownIds(cachedSnapshot(this.cfg) ?? this.snapshot));
          return json({ checkedAt: new Date().toISOString(), services });
        }

        // ───── AI 会话状态 ─────
        if (url.pathname === "/v1/sessions" && req.method === "GET") return json(this.sessions.state());

        if (url.pathname === "/v1/events" && req.method === "GET") {
          srv.timeout(req, 0); // 长连接：关掉这条连接的空闲超时
          // 浏览器 EventSource 断线重连会带 Last-Event-ID
          return this.sseResponse(url.searchParams.get("since") ?? req.headers.get("last-event-id"), req.signal);
        }

        if (url.pathname === "/v1/events/poll" && req.method === "GET") {
          const since = Number(url.searchParams.get("since"));
          const wait = Math.min(Math.max(Number(url.searchParams.get("wait") ?? 25) || 0, 0), 50);
          if (url.searchParams.get("since") === null) return json({ seq: this.sessions.seq, events: [] });
          const evs = await this.sessions.waitEvents(since, wait * 1000);
          if (evs === null) return json({ type: "resync", seq: this.sessions.seq });
          return json({ seq: this.sessions.seq, events: resolveDeep(evs) });
        }

        // 会话详情：本轮工具调用流水 + 最后一条回复开头（按内容档位裁剪）。key 里的冒号可以编码也可以不编码
        const detailM = url.pathname.match(/^\/v1\/sessions\/([^/]+)$/);
        if (detailM && req.method === "GET") {
          let key: string;
          try {
            key = decodeURIComponent(detailM[1]);
          } catch {
            return json({ error: tr("会话 key 不对", "Invalid session key") }, 400);
          }
          const d = this.sessions.detail(key);
          return d ? json(d) : json({ error: tr("没有这个会话", "No such session") }, 404);
        }

        const ackM = url.pathname.match(/^\/v1\/sessions\/(.+)\/ack$/);
        if (ackM && req.method === "POST") {
          const r = this.sessions.ack(decodeURIComponent(ackM[1]));
          if (r === "notFound") return json({ error: tr("没有这个会话", "No such session") }, 404);
          return json({ ok: r === "ok", acked: r === "ok" });
        }
        return json({ error: "not found" }, 404);
  }

  private relayUrl(): string {
    return process.env.TOKENPET_RELAY_URL ?? this.cfg.relay.url ?? DEFAULT_RELAY_URL;
  }

  /** 连上中转。转进来的请求和局域网里的走同一套处理，只是来源 IP 记为 relay：本机专用的接口一律进不来 */
  private startRelay() {
    if (this.relayAgent || !this.relayUrl()) return; // 这个版本没配中转服务器
    const fakeSrv = { requestIP: () => ({ address: RELAY_IP, family: "IPv4", port: 0 }), timeout: () => {} } as unknown as Server<unknown>;
    this.relayAgent = new RelayAgent({
      url: this.relayUrl(),
      id: this.cfg.relay.id,
      secret: this.cfg.relay.secret,
      handle: (req) => this.fetch(req, fakeSrv),
    });
    this.relayAgent.start();
  }

  private stopRelay() {
    this.relayAgent?.stop();
    this.relayAgent = null;
  }

  start() {
    const server = Bun.serve({
      port: portFor(this.cfg),
      hostname: "0.0.0.0",
      idleTimeout: 60,
      fetch: (req, srv) => this.fetch(req, srv),
    });

    // 本机接口的 Host 白名单要用实际监听的端口
    if (server.port) this.panel.port = server.port;

    // 让手机在局域网里找到这台电脑。Windows 上交给系统自带的服务发现（见 mdns-win.ts），用不了再自己广播
    const ad = { name: `Tokling ${this.cfg.hostName}`, type: "tokenpet", port: portFor(this.cfg), txt: { id: this.cfg.hostId, name: this.cfg.hostName, v: "1" } };
    const winAd = process.platform === "win32" ? registerWinService(ad) : null;
    if (winAd) console.log("📡 用 Windows 自带的服务发现广播这台电脑");
    const bonjour = winAd ? null : new Bonjour();
    bonjour?.publish({ ...ad, protocol: "tcp" });

    quotaHistory(); // 读额度历史，顺手裁掉 35 天前的
    this.refresh().catch((e) => console.error("首次刷新失败：", e));
    this.schedule();
    this.status.get().catch(() => {});
    setInterval(() => this.status.get().catch(() => {}), 5 * 60_000);
    this.updates.start();
    // 价格表先加载好再重建会话，否则重建出来的那一轮费用是 0
    loadPricing().catch(() => {}).finally(() => this.sessions.start());
    // 开关开着时补装：老用户只装过 Claude 的，把 Codex 补上；后来才装的工具也补上；
    // 小助手换了位置（升级、挪了目录）钩子里还是旧路径的，重新装一次；Codex 那条没信任的再信任一次。
    // 总开关关着就不碰用户的配置
    if (this.cfg.control.enabled && this.cfg.control.hook) void this.hooks.ensure().catch(() => {});
    if (this.cfg.relay.enabled) this.startRelay();

    const stop = () => {
      this.sessions.stop();
      this.stopRelay();
      this.control.stop(); // 断开遥控事件流，等着的钩子都得到"不表态"，关掉所有对话进程（chats.stop）
      // 小助手正常退出：告诉手机一声，手机显示"小助手已退出"而不是"找不到电脑"。等一下让这条发出去
      for (const send of this.sse) send(`data: ${JSON.stringify({ type: "bye" })}\n\n`);
      setTimeout(() => {
        const exit = () => {
          server.stop();
          process.exit(0);
        };
        winAd?.();
        if (!bonjour) return exit();
        bonjour.unpublishAll(() => {
          bonjour.destroy();
          exit();
        });
      }, this.sse.size ? 300 : 0);
      setTimeout(() => process.exit(0), 1800);
    };
    this.stopFn = stop;
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    return server;
  }
}
