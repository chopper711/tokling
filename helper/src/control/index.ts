// 遥控核心：申请授权、信封鉴权、钩子决策、本机开关；事件流在 events.ts。
// 守一条底线：任何异常（解析失败、超时、断线、内部报错）都只能得到"不表态"，绝不会变成同意。
// 手机只能申请；装钩子只能走 /local/*。总开关关着时手机也能申请，电脑上点了允许才顺带打开（手机自己打不开）。
import { buildToolList, type AcpCaps } from "./tool-list";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { which, type Config, type PairedDevice } from "../config";
import { askToControl } from "../confirm";
import { CHOICE_TOOLS } from "../sessions/events";
import type { ApprovalDecision, ApprovalOutcome, ControlErrorCode, ControlEvent, ControlScope, ControlStatus, SessionEvent, Tool } from "../types";
import { TOOLS } from "../types";
import { Approvals, type ApprovalChange } from "./approvals";
import { Audit, type AuditLine } from "./audit";
import { COMMAND, type BinInfo } from "./bins";
import { ChatRoutes } from "./chat-routes";
import type { ChatEmit, Chats } from "./chats";
import type { History } from "./history";
import type { Models } from "./models";
import { EventHub, type NoSeq } from "./events";
import { approvalFromHook, hookState, installHook, parseHookInput, uninstallHook, type HookReply, type HookState, type HookTool } from "./hook";
import { idleMs as presenceIdleMs } from "./presence";
import type { Project } from "./projects";
import { derive, newKeyPair, NonceCache, open, seal, SecureError, type Envelope } from "./secure";
import { watchToolResolved } from "./transcript";
import { tr } from "../i18n";

/** 钩子最多等手机 10 分钟 */
export const HOOK_WAIT_MS = 600_000;
/** 30 秒内动过键盘鼠标就算人在电脑前，手机只显示不震 */
export const PRESENT_MS = 30_000;
const ENROLL_TTL_MS = 600_000;
const DENY_COOLDOWN_MS = 60_000;
/**
 * 会话出了这些事件，说明这一轮已经结束，名下还在等的都可以撤了。
 * 不含 resolved：它可能是上一条刚处理完，同一会话里刚登记的下一条还在等；单条的撤销交给日志监视按 tool_use 精确处理
 */
const SESSION_SETTLED = new Set<SessionEvent["type"]>(["done", "aborted", "failed", "ended"]);
const DECISIONS: ApprovalDecision[] = ["allow", "deny", "allowSession"];
const SCOPES: ControlScope[] = ["approve", "full"];
// 回给手机的固定文案按请求的语言出，所以写成函数
const NOT_ENABLED = () => tr("电脑上还没打开遥控，在 Tokling 面板里打开", "Remote Control is off on your computer. Turn it on in the Tokling panel.");
const NOT_GRANTED = () => tr("这台手机还没获准遥控", "This phone isn’t approved for Remote Control yet");
const SCOPE_TOO_LOW = () => tr("这台手机只获准批准操作，要发起对话得在电脑上再确认一次", "This phone can only approve actions. To start chats, confirm again on your computer.");
const MANAGED_SCOPE_TOO_LOW = () => tr("这是手机发起的对话里的操作，只有获准发起对话的手机能处理", "This action is from a chat started on a phone. Only phones allowed to chat can handle it.");
const NONE: HookReply = { decision: "none" };

type ConfirmResult = "allow" | "deny" | "timeout";

export interface ControlDeps {
  cfg: Config;
  save: () => void;
  hostName: string;
  now?: () => number;
  idleMs?: () => number;
  /**
   * 电脑上的确认框；scope 是 full 时要多写两行，告诉人这台手机还能发起对话；
   * enables 为真表示总开关现在关着，点允许会顺带打开，框里要写明
   */
  confirm?: (deviceName: string, hostName: string, code: string, scope: ControlScope, enables: boolean) => Promise<ConfirmResult>;
  /** 订阅会话事件，返回取消订阅的函数（SessionTracker.subscribe 就是这个形状） */
  onSessionEvent?: (fn: (e: SessionEvent) => void) => () => void;
  audit?: Audit;
  /** 终端会话的钩子（三家一个开关，见 hook-manager.ts）；install / uninstall 返回 null 表示成功，否则是给人看的原因 */
  hook?: {
    state: () => HookState;
    install: () => string | null | Promise<string | null>;
    uninstall: () => string | null | Promise<string | null>;
  };
  /** 盯会话日志，测试时换成假的 */
  watchTool?: typeof watchToolResolved;
  /**
   * 手机发起的对话。Chats 要用这里的待批准表、往这里的事件流推消息，所以一般传工厂函数，
   * Control 建好待批准表后调用它；直接传实例时它的待批准表得是 control.approvals
   */
  chats?: Chats | ((ctx: { approvals: Approvals; emit: (e: ChatEmit) => void }) => Chats);
  /** 可以发起对话的项目（带路径，只给电脑这边用） */
  projects?: () => Project[];
  /** 本机的 claude / codex / agy 装没装、什么版本；不传只看装没装，不跑 --version */
  bins?: (tool: Tool) => BinInfo;
  /** ACP 工具的能力（有没有历史会话）；不给时真实探测 */
  capsOf?: (tool: Tool) => AcpCaps | null;
  /** 两家的模型清单（对话第三版） */
  models?: Models;
  /** 两家的历史会话（对话第三版） */
  history?: History;
  /** 会话追踪器：会话的工作目录、窗口还开着没有、会话模型（只读） */
  tracker?: {
    cwdOf(key: string): string | undefined;
    isOpen(key: string): boolean;
    modelOf?(key: string): string | undefined;
    recentModel?(tool: Tool, withinMs: number): string | undefined;
  };
}

interface Enrollment {
  deviceId: string;
  status: "pending" | ConfirmResult;
  phonePub: string;
  /** 申请的授权范围，获准后原样写进配置 */
  scope: ControlScope;
  /** 派生出的密钥，没获准就清空 */
  key: string;
  /** 发起时总开关是关的：点允许要顺带打开 */
  enables: boolean;
  timer: ReturnType<typeof setTimeout>;
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
/** 错误回复：中文 error 给人看，code 给手机分辨 */
const fail = (code: ControlErrorCode, error: string, status: number) => json({ error, code }, status);

/** 键排好序的 JSON，用来判断两个 tool_input 是不是同一个 */
function canonical(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(canonical).join(",")}]`;
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(x) ?? "null";
}

/** 同一个工具调用的几个钩子请求共用的一条待批准 */
interface SharedHook {
  id: string;
  done: Promise<ApprovalOutcome>;
  /** 还在等结局的钩子请求数；都走了才撤 */
  refs: number;
}

async function readJson(req: Request): Promise<any> {
  try {
    return await req.json();
  } catch {
    return null;
  }
}

export class Control {
  readonly approvals: Approvals;
  private readonly cfg: Config;
  private readonly save: () => void;
  private readonly hostName: string;
  private readonly now: () => number;
  private readonly idleMs: () => number;
  private readonly confirm: NonNullable<ControlDeps["confirm"]>;
  private readonly audit: Audit;
  private readonly hook: NonNullable<ControlDeps["hook"]>;
  private readonly watchTool: typeof watchToolResolved;
  private readonly offSession: () => void;
  private readonly projects: () => Project[];
  private readonly bins: (tool: Tool) => BinInfo;
  private readonly capsOf: (tool: Tool) => AcpCaps | null;
  /** 手机发起的对话；没配就没有对话接口 */
  readonly chats?: Chats;
  private readonly chatRoutes?: ChatRoutes;

  private readonly events: EventHub;
  private enrollments = new Map<string, Enrollment>();
  private confirming = false;
  private deniedAt = new Map<string, number>();
  /** 按设备密钥分开记随机数，记下属于哪台设备，取消配对时好清 */
  private nonces = new Map<string, { deviceId: string; cache: NonceCache }>();
  /** 会话 + 工具 + 参数 → 正在等的那条，重复的钩子请求（比如装了两条钩子）共用它 */
  private sharedHooks = new Map<string, SharedHook>();
  private stopped = false;

  constructor(deps: ControlDeps) {
    this.cfg = deps.cfg;
    this.save = deps.save;
    this.hostName = deps.hostName;
    this.now = deps.now ?? Date.now;
    this.idleMs = deps.idleMs ?? presenceIdleMs;
    this.confirm = deps.confirm ?? askToControl;
    this.audit = deps.audit ?? new Audit();
    this.hook = deps.hook ?? { state: () => hookState(), install: () => installHook(), uninstall: () => uninstallHook() };
    this.watchTool = deps.watchTool ?? watchToolResolved;
    this.events = new EventHub({
      now: this.now,
      keyOf: (id) => this.cfg.devices.find((d) => d.id === id)?.control?.key,
      scopeOf: (id) => this.cfg.devices.find((d) => d.id === id)?.control?.scope,
      seal: (key, path, e) => seal(key, "evt", "GET", path, e, this.now()),
      onDisconnect: () => this.releaseIfNobodyOnline(),
      grantedAt: (id) => {
        const t = Date.parse(this.cfg.devices.find((d) => d.id === id)?.control?.grantedAt ?? "");
        return Number.isFinite(t) ? t : undefined;
      },
    });
    this.approvals = new Approvals({ now: this.now, onChange: (c) => this.onApproval(c) });
    this.projects = deps.projects ?? (() => []);
    this.bins = deps.bins ?? ((tool) => ({ installed: !!which(COMMAND[tool]) }));
    // 能力探测要起真进程：只有注入了（server.ts）才探测，测试里默认不探测
    this.capsOf = deps.capsOf ?? (() => null);
    if (deps.chats) {
      this.chats = typeof deps.chats === "function" ? deps.chats({ approvals: this.approvals, emit: (e) => this.chatEvent(e) }) : deps.chats;
      this.chatRoutes = new ChatRoutes({
        chats: this.chats,
        projects: this.projects,
        hidden: () => this.cfg.control.hiddenProjects,
        audit: this.audit,
        now: this.now,
        ...(deps.models ? { models: deps.models } : {}),
        ...(deps.history ? { history: deps.history } : {}),
        ...(deps.tracker ? { tracker: deps.tracker } : {}),
      });
    }
    this.offSession =
      deps.onSessionEvent?.((e) => {
        // 托管会话的待批准只由 Chats 管：追踪器从日志推断的结束不作数
        if (SESSION_SETTLED.has(e.type) && !this.chats?.has(e.key)) this.approvals.withdrawSession(e.key);
      }) ?? (() => {});
  }

  // ───────── 手机接口 ─────────

  async handle(req: Request, url: URL, device: PairedDevice): Promise<Response | null> {
    const p = url.pathname;
    if (p !== "/v1/control" && !p.startsWith("/v1/control/")) return null;
    const get = req.method === "GET";
    const post = req.method === "POST";
    // 调用方可能给的是副本，一律以配置里的为准（收回授权改的是配置里那份）；配置里没有了就不认
    const dev = this.cfg.devices.find((d) => d.id === device.id);
    if (!dev) return fail("unpaired", tr("这台手机已经不在配对列表里", "This phone is no longer paired"), 403);

    if (p === "/v1/control" && get) {
      const tools = this.toolsInfo();
      const status: ControlStatus = {
        enabled: this.cfg.control.enabled,
        granted: !!dev.control,
        scope: dev.control?.scope ?? null,
        hook: this.hook.state().installed,
        claude: tools.claude,
        tools,
        toolList: buildToolList(tools, (t) => this.capsOf(t)),
      };
      return json(status);
    }
    if (p === "/v1/control/enroll" && post) return this.enroll(req, dev);
    const enrollM = p.match(/^\/v1\/control\/enroll\/([^/]+)$/);
    if (enrollM && get) {
      const e = this.enrollments.get(enrollM[1]!);
      if (!e || e.deviceId !== dev.id) return fail("notFound", tr("没有这个申请", "No such request"), 404);
      return json({ status: e.status });
    }

    const decideM = p.match(/^\/v1\/control\/approvals\/([^/]+)$/);
    const chatRoute = !!this.chatRoutes?.matches(req.method, p);
    const known =
      (get && (p === "/v1/control/approvals" || p === "/v1/control/events" || p === "/v1/control/events/poll")) || (post && decideM) || chatRoute;
    if (!known) return fail("notFound", "not found", 404);

    const auth = await this.unwrap(req, url, dev);
    if (auth instanceof Response) return auth;
    const { key, body } = auth;
    const reply = (plain: unknown) => json(seal(key, "res", req.method, p, plain, this.now()));

    if (chatRoute) {
      if (dev.control?.scope !== "full") return fail("scopeTooLow", SCOPE_TOO_LOW(), 403);
      if (!this.cfg.control.enabled) return fail("notEnabled", NOT_ENABLED(), 409);
      // 成功的回复封进 res 信封；出错的和别的接口一样明文回 { error, code }（设计 15.3）
      const r = await this.chatRoutes!.handle(req.method, url, body, dev);
      return r.status === 200 ? reply(r.body) : json(r.body, r.status);
    }
    // 手机发起的对话里的待批准只属于 full 的设备：approve 的看不到，也不能处理
    const full = dev.control?.scope === "full";
    if (p === "/v1/control/approvals" && get) return reply({ approvals: this.approvals.list().filter((a) => full || a.source !== "managed") });
    if (decideM) {
      const target = this.approvals.list().find((a) => a.id === decideM[1]);
      if (target?.source === "managed" && !full) return fail("scopeTooLow", MANAGED_SCOPE_TOO_LOW(), 403);
      return reply(this.decide(decideM[1]!, body?.decision, dev));
    }
    // 总开关关着不让连事件，免得关了之后手机立刻又连回来
    if (!this.cfg.control.enabled) return fail("notEnabled", NOT_ENABLED(), 409);
    if (p === "/v1/control/events") return this.events.sse(req, url, dev.id, key);
    const out = await this.events.poll(url, dev.id, key, req.signal);
    // 等的时候可能被收回了授权
    return out === null ? fail("notGranted", NOT_GRANTED(), 403) : reply(out);
  }

  /** 校验信封：没获准 403，信封不对、过期、重放 401 */
  private async unwrap(req: Request, url: URL, dev: PairedDevice): Promise<{ key: string; body: any } | Response> {
    const key = dev.control?.key;
    if (!key) return fail("notGranted", NOT_GRANTED(), 403);
    let env: Envelope;
    try {
      if (req.method === "GET") {
        const h = req.headers.get("x-tp-env");
        if (!h) throw new Error();
        env = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
      } else {
        env = await req.json();
      }
    } catch {
      return fail("badEnvelope", tr("信封格式不对", "Malformed envelope"), 401);
    }
    const now = this.now();
    let body: any;
    try {
      body = open(key, "req", req.method, url.pathname, env, now);
    } catch (e) {
      if (e instanceof SecureError) return fail(e.code, e.message, 401);
      return fail("badEnvelope", tr("信封解不开", "Couldn’t open the envelope"), 401);
    }
    let nc = this.nonces.get(key);
    if (!nc) this.nonces.set(key, (nc = { deviceId: dev.id, cache: new NonceCache() }));
    if (!nc.cache.check(env.n, now)) return fail("replay", tr("这个请求已经用过了", "This request was already used"), 401);
    return { key, body };
  }

  private decide(id: string, decision: unknown, dev: PairedDevice): { ok: boolean; error?: string } {
    if (!DECISIONS.includes(decision as ApprovalDecision)) return { ok: false, error: tr("决定不对", "Invalid decision") };
    const a = this.approvals.list().find((x) => x.id === id);
    if (!a || !this.approvals.decide(id, decision as ApprovalDecision, dev.id)) return { ok: false, error: tr("已经处理过了", "Already handled") };
    this.audit.write({ action: decision === "deny" ? "deny" : "allow", device: dev.id, deviceName: dev.name, session: a.sessionKey, tool: a.tool });
    return { ok: true };
  }

  // ───────── 申请授权 ─────────

  private async enroll(req: Request, dev: PairedDevice): Promise<Response> {
    const body = await readJson(req);
    const pub = body?.pub;
    if (typeof pub !== "string" || Buffer.from(pub, "base64url").length !== 32) return fail("badRequest", tr("公钥不对", "Invalid public key"), 400);
    // 不带就是 approve；带了只认这两个值
    const scope: unknown = body.scope === undefined ? "approve" : body.scope;
    if (!SCOPES.includes(scope as ControlScope)) return fail("badRequest", tr("授权范围不对", "Invalid scope"), 400);
    if (this.confirming) return fail("busy", tr("电脑上已经有一个申请在等确认，稍后再试", "Another request is waiting for confirmation on your computer. Try again later."), 429);
    const denied = this.deniedAt.get(dev.id);
    if (denied !== undefined && this.now() - denied < DENY_COOLDOWN_MS) return fail("cooldown", tr("刚被拒绝过，过一分钟再试", "Just denied. Try again in a minute."), 429);

    const kp = newKeyPair();
    let d: { key: string; code: string };
    try {
      d = derive(kp.priv, pub, pub, kp.pub);
    } catch {
      return fail("badRequest", tr("公钥不对", "Invalid public key"), 400);
    }
    const id = randomUUID();
    const e: Enrollment = {
      deviceId: dev.id,
      status: "pending",
      phonePub: pub,
      scope: scope as ControlScope,
      key: d.key,
      enables: !this.cfg.control.enabled,
      timer: setTimeout(() => this.enrollments.delete(id), ENROLL_TTL_MS),
    };
    this.enrollments.set(id, e);
    this.confirming = true;
    void this.runConfirm(id, e, dev.name, d.code);
    return json({ id, pub: kp.pub });
  }

  private async runConfirm(id: string, e: Enrollment, name: string, code: string): Promise<void> {
    let r: ConfirmResult;
    try {
      r = await this.confirm(name, this.hostName, code, e.scope, e.enables);
    } catch {
      r = "timeout";
    }
    this.confirming = false;
    if (this.stopped || this.enrollments.get(id) !== e) return;
    if (r !== "allow" && r !== "deny") r = "timeout";
    const dev = this.cfg.devices.find((x) => x.id === e.deviceId);
    // 等确认期间设备被取消配对就不授权；发起时开着、等确认期间被关了，也不授权。
    // 发起时就关着的，框里写明了点允许会打开总开关，下面照面板开关的做法打开
    if (r === "allow" && (!dev || (!e.enables && !this.cfg.control.enabled))) r = "timeout";
    const old = dev?.control;
    let turnedOn = false;
    try {
      if (r === "allow" && dev) {
        if (!this.cfg.control.enabled) {
          turnedOn = true;
          await this.setEnabled(true);
        }
        const oldKey = old?.key;
        // 已获准的设备换范围（approve ↔ full）也走这里：换新密钥，旧连接作废
        dev.control = { pub: e.phonePub, key: e.key, grantedAt: new Date(this.now()).toISOString(), scope: e.scope };
        this.save();
        this.audit.write({ action: "enroll", device: dev.id, deviceName: dev.name });
        this.events.closeDevice(dev.id); // 重新申请的，旧密钥的连接作废
        if (oldKey && oldKey !== e.key) this.nonces.delete(oldKey);
        this.pushControl(dev.id);
      }
    } catch (err) {
      console.error("保存遥控授权出错：", err);
      // 恢复原来的授权：重新申请失败不能连旧授权一起丢
      if (dev) {
        if (old) dev.control = old;
        else delete dev.control;
      }
      // 这次顺带打开的总开关也关回去：没授权成，就当什么都没发生
      if (turnedOn && this.cfg.control.enabled) {
        try {
          await this.setEnabled(false);
        } catch {
          this.cfg.control.enabled = false;
        }
      }
      r = "timeout";
    }
    // 拒绝和超时都冷却 60 秒，免得一台没获准的手机反复让电脑弹框
    if (r !== "allow") {
      this.deniedAt.set(e.deviceId, this.now());
      e.key = "";
    }
    e.status = r;
  }

  // ───────── 事件 ─────────

  private onApproval(c: ApprovalChange): void {
    if (c.op === "add") this.push({ type: "approval", op: "add", approval: c.approval });
    else this.push({ type: "approval", op: "remove", id: c.id, reason: c.reason as Extract<ControlEvent, { op: "remove" }>["reason"] });
  }

  private push(e: NoSeq<ControlEvent>, to?: string): void {
    this.events.push(e, to);
  }

  /** Chats 推对话消息和对话状态的通路；EventHub 只发给授权范围是 full 的设备 */
  chatEvent(e: ChatEmit): void {
    this.push(e);
  }

  /** 告诉某台设备它现在的状态 */
  private pushControl(deviceId: string): void {
    const dev = this.cfg.devices.find((d) => d.id === deviceId);
    this.push({ type: "control", enabled: this.cfg.control.enabled, granted: !!dev?.control }, deviceId);
  }

  private anyOnline(): boolean {
    return this.cfg.devices.some((d) => d.control && this.events.online(d.id));
  }

  /** 最后一台在线的获准手机走了，钩子不能白等 */
  private releaseIfNobodyOnline(): void {
    if (!this.anyOnline()) this.approvals.releaseHooks();
  }

  /** 设备被取消配对时调用：断开它的连接，清掉它的随机数记录和轮询记录 */
  forget(deviceId: string): void {
    this.events.forget(deviceId);
    this.chatRoutes?.forget(deviceId);
    for (const [k, v] of this.nonces) if (v.deviceId === deviceId) this.nonces.delete(k);
    this.releaseIfNobodyOnline();
  }

  // ───────── 本机接口 ─────────

  async handleLocal(req: Request, url: URL): Promise<Response | null> {
    const p = url.pathname;
    if (p !== "/local/hook/permission" && !p.startsWith("/local/control/")) return null;
    if (req.method !== "POST") return json({ error: "not found" }, 404);
    if (p === "/local/hook/permission") {
      let r: HookReply;
      try {
        // 钩子命令末尾带 codex 的是 Codex 来的，不带的是 Claude Code（老钩子就是这样）
        r = await this.hookPermission(req, url.searchParams.get("tool") === "codex" ? "codex" : "claude");
      } catch (e) {
        console.error("处理钩子出错：", e);
        r = NONE;
      }
      return json(r);
    }
    const body = await readJson(req);
    if (p === "/local/control/enable") {
      if (typeof body?.on !== "boolean") return json({ error: tr("参数不对", "Invalid parameters") }, 400);
      return json(await this.setEnabled(body.on));
    }
    if (p === "/local/control/hook") {
      if (typeof body?.on !== "boolean") return json({ error: tr("参数不对", "Invalid parameters") }, 400);
      if (body.on && !this.cfg.control.enabled) return json({ error: tr("先打开上面的遥控开关", "Turn on Remote Control above first") }, 400);
      let err: string | null;
      try {
        err = await (body.on ? this.hook.install() : this.hook.uninstall());
      } catch (e) {
        err = e instanceof Error ? e.message : String(e);
      }
      if (err) return json({ error: err }, 500);
      this.cfg.control.hook = body.on;
      this.save();
      this.audit.write({ action: body.on ? "hookInstall" : "hookUninstall" });
      return json(this.panelState());
    }
    if (p === "/local/control/projects") {
      const e = this.editProjects(body);
      if (e) return json({ error: e }, 400);
      return json(this.panelState());
    }
    if (p === "/local/control/revoke") {
      const dev = typeof body?.id === "string" ? this.cfg.devices.find((d) => d.id === body.id) : undefined;
      if (!dev) return json({ error: tr("没有这台设备", "No such device") }, 404);
      const old = dev.control;
      if (old) {
        // 先趁旧密钥还有效告诉它被收回了，再删；删了之后发给它的东西都会被拦下
        this.push({ type: "control", enabled: this.cfg.control.enabled, granted: false }, dev.id);
        delete dev.control;
        this.save();
        this.audit.write({ action: "revoke", device: dev.id, deviceName: dev.name });
        this.nonces.delete(old.key);
      }
      this.events.closeDevice(dev.id);
      this.releaseIfNobodyOnline();
      return json(this.panelState());
    }
    return json({ error: "not found" }, 404);
  }

  private async hookPermission(req: Request, tool: HookTool): Promise<HookReply> {
    let raw: unknown;
    try {
      raw = JSON.parse(await req.text());
    } catch {
      return NONE;
    }
    const h = parseHookInput(raw);
    if (!h) return NONE;
    // 托管会话的批准走 Chats 自己那条路（canUseTool / Codex 的请求），钩子这边再登记一条就重复了
    if (this.chats?.has(`${tool}:${h.session_id}`)) return NONE;
    // 提问、确认计划要人在终端里选；钩子回同意会让问题被当成答了空、计划确认的选项被换成默认值
    if (CHOICE_TOOLS.has(h.tool_name)) return NONE;
    if (!this.cfg.control.enabled || !this.anyOnline()) return NONE;
    // Codex 要等钩子回了才在终端里弹批准（实测），钩子等手机时终端里什么都点不了：人在电脑前就别拦着，让他直接在终端里批
    if (tool === "codex" && this.present()) return NONE;
    const o = await this.shareHook(h, req, tool);
    if (o.decision === "allow" || o.decision === "allowSession") return { decision: "allow" };
    if (o.decision === "deny") return { decision: "deny", message: tr("用户在手机上拒绝了", "The user denied this on their phone") };
    return NONE;
  }

  /**
   * 同一个工具调用（会话 + 工具名 + 参数）已经有一条在等，就共用它的结局，不另外登记、不另发 add；
   * 否则登记一条新的。这个请求走了（钩子进程被杀）只减引用，最后一个也走了才撤。
   */
  private shareHook(h: NonNullable<ReturnType<typeof parseHookInput>>, req: Request, tool: HookTool): Promise<ApprovalOutcome> {
    const dedupe = `${tool}:${h.session_id}\n${h.tool_name}\n${canonical(h.tool_input ?? {})}`;
    let s = this.sharedHooks.get(dedupe);
    // 只认还没处理的：已经有结局的不能让新来的请求沿用（比如上一条刚被同意）
    if (s && !this.approvals.list().some((a) => a.id === s!.id)) s = undefined;
    if (!s) s = this.registerHook(h, dedupe, tool);
    const mine = s;
    mine.refs++;
    let left = false;
    const leave = () => {
      if (left) return;
      left = true;
      if (--mine.refs === 0) this.approvals.withdraw(mine.id, "elsewhere");
    };
    if (req.signal.aborted) leave();
    else req.signal.addEventListener("abort", leave, { once: true });
    return mine.done.finally(() => req.signal.removeEventListener("abort", leave));
  }

  /** 30 秒内动过键盘鼠标；查不了就当不在 */
  private present(): boolean {
    try {
      return this.idleMs() < PRESENT_MS;
    } catch {
      return false;
    }
  }

  private registerHook(h: NonNullable<ReturnType<typeof parseHookInput>>, dedupe: string, tool: HookTool): SharedHook {
    const quiet = this.present();
    const { approval, done } = this.approvals.add({ ...approvalFromHook(h, tool), ...(quiet ? { quiet: true } : {}) }, HOOK_WAIT_MS);
    const s: SharedHook = { id: approval.id, done, refs: 0 };
    this.sharedHooks.set(dedupe, s);
    // 终端里先点了，Claude Code 不会杀钩子进程，只会往会话日志里写 tool_result：盯着日志，看到了就撤。
    // Codex 的会话日志格式不一样，而且它要等钩子回了才在终端里问，用不着盯
    let stopWatch = () => {};
    if (h.transcript_path && tool === "claude") {
      try {
        stopWatch = this.watchTool({
          transcriptPath: h.transcript_path,
          toolName: h.tool_name,
          toolInput: h.tool_input ?? {},
          onResolved: () => this.approvals.withdraw(approval.id, "elsewhere"),
        });
      } catch {
        // 盯不了就算了，照常等手机或超时，只是撤得没那么快
      }
    }
    void done.then(() => {
      if (this.sharedHooks.get(dedupe) === s) this.sharedHooks.delete(dedupe);
      try {
        stopWatch();
      } catch {}
    });
    return s;
  }

  private async setEnabled(on: boolean): Promise<ReturnType<Control["panelState"]> & { error?: string }> {
    const was = this.cfg.control.enabled;
    let error: string | null = null;
    if (on) {
      if (!was) {
        this.cfg.control.enabled = true;
        this.save();
        this.audit.write({ action: "enable" });
      }
    } else {
      try {
        error = await this.hook.uninstall();
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      if (!error && this.cfg.control.hook) {
        this.cfg.control.hook = false;
        this.audit.write({ action: "hookUninstall" });
      }
      this.cfg.control.enabled = false;
      this.save();
      if (was) this.audit.write({ action: "disable" });
      this.approvals.releaseHooks();
      // 关掉所有对话进程并收尾（丢队列、撤批准、不再显示在跑），会话和聊天记录留着，打开后接着聊。
      // stop() 只给小助手退出用：它故意留着"在跑"，下次启动补"这一轮没跑完"
      this.chats?.shutdown(() => tr("电脑上关掉了遥控", "Remote Control was turned off on your computer"));
    }
    if (on !== was) for (const d of this.cfg.devices) if (d.control) this.pushControl(d.id);
    if (!on) this.events.closeAll();
    return { ...this.panelState(), ...(error ? { error } : {}) };
  }

  /**
   * 面板改项目清单：add 加一个文件夹（~ 展开，必须是存在的目录；加回隐藏的等于恢复），hide 隐藏，unhide 恢复。
   * 出错返回中文原因
   */
  private editProjects(body: any): string | null {
    const str = (x: unknown) => typeof x === "string" && x.trim() !== "";
    if (!str(body?.add) && !str(body?.hide) && !str(body?.unhide)) return tr("参数不对", "Invalid parameters");
    const c = this.cfg.control;
    const norm = (x: string) => {
      const t = x.trim();
      return resolve(t === "~" ? homedir() : t.startsWith("~/") || t.startsWith("~\\") ? join(homedir(), t.slice(2)) : t);
    };
    // 隐藏、恢复按真实路径比较（经符号链接的和真实路径算一个）；目录已经不在了就退回 resolve
    const canon = (x: string) => {
      const r = resolve(x);
      try {
        return realpathSync(r);
      } catch {
        return r;
      }
    };
    if (str(body.add)) {
      const t = body.add.trim();
      const home = t === "~" || t.startsWith("~/") || t.startsWith("~\\");
      if (!home && !isAbsolute(t)) return tr("请填完整路径，比如 /Users/me/code/app 或 ~/code/app", "Enter a full path, like /Users/me/code/app or ~/code/app");
      let dir = norm(t);
      let isDir: boolean;
      try {
        isDir = statSync(dir).isDirectory();
        // 经符号链接和真实路径加同一个目录只算一个
        dir = realpathSync(dir);
      } catch {
        return tr(`这个文件夹不存在：${dir}`, `This folder doesn’t exist: ${dir}`);
      }
      if (!isDir) return tr(`这不是文件夹：${dir}`, `Not a folder: ${dir}`);
      if (!c.extraProjects.includes(dir)) c.extraProjects.push(dir);
      c.hiddenProjects = c.hiddenProjects.filter((x) => canon(x) !== dir);
    }
    if (str(body.hide)) {
      const dir = canon(norm(body.hide));
      if (!c.hiddenProjects.some((x) => canon(x) === dir)) c.hiddenProjects.push(dir);
    }
    if (str(body.unhide)) {
      const dir = canon(norm(body.unhide));
      c.hiddenProjects = c.hiddenProjects.filter((x) => canon(x) !== dir);
    }
    this.save();
    return null;
  }

  /** 本机的 claude / codex / agy 装没装、什么版本。路径里有用户名，不给手机 */
  private toolsInfo(): Record<Tool, { installed: boolean; version?: string }> {
    const tool = (t: Tool) => {
      try {
        const { installed, version } = this.bins(t);
        return version ? { installed, version } : { installed };
      } catch {
        return { installed: false };
      }
    };
    return Object.fromEntries(TOOLS.map((t) => [t, tool(t)]));
  }

  /** 给本机面板用的工具信息：如果同时存在多个版本且改用了新版，带上被跳过的旧版路径和版本给用户看 */
  private panelToolsInfo(): Record<Tool, Omit<BinInfo, "path">> {
    const tool = (t: Tool) => {
      try {
        const { path: _path, ...rest } = this.bins(t);
        return rest;
      } catch {
        return { installed: false };
      }
    };
    return Object.fromEntries(TOOLS.map((t) => [t, tool(t)]));
  }

  /** 给面板用的状态（本机看，项目带路径） */
  panelState(): {
    enabled: boolean;
    /** 正在等电脑确认的那台手机的名字，没有就是 null */
    enrolling: string | null;
    /** 本机的 Claude Code / Codex 装没装、什么版本，面板据此提示先装哪个 */
    tools: Record<Tool, Omit<BinInfo, "path">>;
    /** 钩子：installed 是有没有哪家装上了，tools 是各家的情况（hook-manager.ts） */
    hook: HookState & { on: boolean };
    devices: { id: string; name: string; granted: boolean; online: boolean; scope: ControlScope | null }[];
    log: AuditLine[];
    projects: Project[];
    hiddenProjects: string[];
  } {
    let projects: Project[] = [];
    try {
      projects = this.projects();
    } catch (e) {
      console.error("列项目出错：", e);
    }
    let enrolling: string | null = null;
    for (const e of this.enrollments.values()) {
      if (e.status !== "pending") continue;
      enrolling = this.cfg.devices.find((d) => d.id === e.deviceId)?.name ?? tr("一台手机", "A phone");
      break;
    }
    return {
      enabled: this.cfg.control.enabled,
      enrolling,
      tools: this.panelToolsInfo(),
      hook: { ...this.hook.state(), on: this.cfg.control.hook },
      devices: this.cfg.devices.map((d) => ({
        id: d.id,
        name: d.name,
        granted: !!d.control,
        online: !!d.control && this.events.online(d.id),
        scope: d.control?.scope ?? null,
      })),
      log: this.audit.recent(100),
      projects,
      hiddenProjects: [...this.cfg.control.hiddenProjects],
    };
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.offSession();
    this.chats?.stop();
    this.events.stop();
    for (const a of this.approvals.list()) this.approvals.withdraw(a.id, "offline");
    for (const e of this.enrollments.values()) clearTimeout(e.timer);
    this.enrollments.clear();
  }
}
