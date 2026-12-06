// 手机发起对话的接口（设计文档 16.3）：参数校验、限流、调 Chats、记遥控日志。
// 信封的拆封和回复、授权范围、总开关都在 Control 里统一处理；这里只返回明文结果，
// Control 把成功的封进 res 信封，出错的照设计 15.3 明文回 { error, code }。
// 手机只能传项目 id，换不出路径就是 404；回给手机的东西里不能有路径
import { toolDef } from "./registry";
import type { PairedDevice } from "../config";
import { CHAT_MODES, TOOL_NAME, TOOLS, type ChatMode, type ControlErrorCode, type Tool } from "../types";
import type { Audit } from "./audit";
import { ChatError, type Chats } from "./chats";
import { ITEMS_PAGE, ITEMS_PAGE_MAX, type History } from "./history";
import type { Models } from "./models";
import { clientName, openOnPc } from "./pc-log";
import { canonDir, projectOfDir, projectsOfTool, resolveProject, type Project } from "./projects";
import { scrubPaths } from "../sessions/privacy";
import { tr } from "../i18n";

/** 每台设备 60 秒内最多发起几个会话、发几条消息 */
export const START_LIMIT = 5;
export const MESSAGE_LIMIT = 30;
const WINDOW_MS = 60_000;
const TEXT_MAX = 20_000;
const MSG_ID_MAX = 64;
const PAGE_MAX = 200;
/** 某个项目下最多列几个电脑上的会话 */
const HISTORY_MAX = 20;
const HISTORY_TITLE_MAX = 40;
/** 列某个项目的历史时，第一次还没扫完最多等这么久 */
const HISTORY_WAIT_MS = 3_000;
/** 手机新开对话对比电脑上平时用的模型时，回看最近几天内电脑上的会话 */
const RECENT_PC_MODEL_MS = 7 * 24 * 3600e3;
/** 会话 id 只认这些字符：UUID、Codex 的线程 id 都在里面 */
const SESSION_ID = /^[A-Za-z0-9._-]{1,128}$/;
const MODES: readonly ChatMode[] = CHAT_MODES;

const SESSION_PATH = /^\/v1\/control\/sessions\/([^/]+)(?:\/(messages|interrupt))?$/;
const ADOPT_PATH = "/v1/control/sessions/adopt";
/** 接管前先问一下这个会话在电脑上是用什么开的（第四版） */
const ADOPT_INFO_PATH = "/v1/control/adopt/info";
/** 电脑会话最近的对话（只读）：/v1/control/history/{key}/items */
const HISTORY_ITEMS_PATH = /^\/v1\/control\/history\/([^/]+)\/items$/;

/** 回给手机的明文和状态码；出错时是 { error, code }，不加密 */
export interface RouteResult {
  status: number;
  body: unknown;
}

export interface ChatRouteDeps {
  chats: Chats;
  projects: () => Project[];
  /** 电脑上隐藏了的项目目录（配置里的 hiddenProjects）；隐藏项目名下的旧会话不能再接着聊 */
  hidden?: () => string[];
  audit: Audit;
  now: () => number;
  /** 两家的模型清单（第三版）；没有就没有模型接口，也不接受 model / effort */
  models?: Models;
  /** 两家的历史会话（第三版）；没有就不能接着聊电脑上的会话 */
  history?: History;
  /** 会话追踪器那边：这个会话的工作目录、窗口还开着没有、会话模型（只读） */
  tracker?: {
    cwdOf(key: string): string | undefined;
    isOpen(key: string): boolean;
    modelOf?(key: string): string | undefined;
    recentModel?(tool: Tool, withinMs: number): string | undefined;
  };
}

const ok = (body: unknown = { ok: true }): RouteResult => ({ status: 200, body });
const err = (code: ControlErrorCode, error: string, status: number): RouteResult => ({ status, body: { error, code } });
const bad = (error: string) => err("badRequest", error, 400);

// 回给手机的固定文案：按当前请求的语言出，所以写成函数
const AGENT_FAILED = () => tr("电脑上的 AI 没能启动", "The AI on your computer couldn’t start");
const NO_PROJECT = () => tr("电脑上没有这个项目", "This project isn’t on your computer");
const NO_SESSION = () => tr("电脑上找不到这个会话", "Couldn’t find this session on your computer");
/** Codex 撞上写锁时回给手机的话：name 是"终端里的 Codex"这类 */
const sessionOpen = (name: string) =>
  tr(
    `${openOnPc(name)}，Codex 同一时间只让一个地方写。先在电脑上退出它，再点重试；或者另开一份接着聊。`,
    `${openOnPc(name)}, and Codex only lets one place write at a time. Quit it on your computer and tap Retry, or start a copy instead.`,
  );
const HIDDEN = () => tr("这个项目在电脑上被隐藏了，不能再接着聊", "This project is hidden on your computer, so you can’t continue this chat");
/** “a、b 或 c” / “a, b or c” */
const orList = (xs: readonly string[], sep: string, or: string) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(sep)}${or}${xs.at(-1)}`);
const TOOL_ONLY = () => tr(`tool 只能是 ${orList(TOOLS, "、", " 或 ")}`, `tool must be ${orList(TOOLS, ", ", " or ")}`);
const MODE_ONLY = () => tr(`mode 只能是 ${orList(MODES, "、", " 或 ")}`, `mode must be ${orList(MODES, ", ", " or ")}`);
const BAD_TEXT = () => tr(`消息不能是空的，也不能超过 ${TEXT_MAX} 字`, `Message can’t be empty or longer than ${TEXT_MAX} characters`);
const BAD_MSG_ID = () => tr("clientMsgId 不对", "Invalid clientMsgId");
const BAD_KEY = () => tr("会话 key 不对", "Invalid session key");
const START_TOO_FAST = () => tr("发起对话太频繁了，过一会儿再试", "Starting chats too often. Try again in a bit.");
/**
 * Chats 抛出来的错误换成回复，回给手机的文字里不能有电脑上的路径。
 * ChatError failed（没登录、拿不到会话 id 这类）保留原话但抹掉路径；别的异常只给固定文案，原文写进小助手的日志
 */
function fromError(e: unknown): RouteResult {
  if (e instanceof ChatError) {
    const code = e.code as string;
    if (code === "notFound") return err("notFound", e.message, 404);
    if (code === "busy") return err("busy", e.message, 429);
    if (code === "badRequest") return err("badRequest", e.message, 400);
    if (code === "failed") return err("agentFailed", scrubPaths(e.message) || AGENT_FAILED(), 502);
    if (code === "locked") return err("sessionOpen", sessionOpen(clientName("codex", undefined)), 409);
  }
  console.error("对话接口出错：", e);
  return err("agentFailed", AGENT_FAILED(), 502);
}

/** 去掉首尾空白后不为空、不超过上限的文字；不合格返回 null */
function textOf(x: unknown): string | null {
  if (typeof x !== "string") return null;
  const t = x.trim();
  return t && t.length <= TEXT_MAX ? t : null;
}

/** 查询参数：缺省给 dflt；有就必须是非负整数的十进制写法，否则 null */
function uintParam(url: URL, name: string, dflt: number): number | null {
  const v = url.searchParams.get(name);
  if (v === null) return dflt;
  return /^\d{1,15}$/.test(v) ? Number(v) : null;
}

/** 历史会话的标题：一行、抹掉路径、最多 40 字 */
function titleOf(s: string): string {
  return [...scrubPaths(s.replace(/\s+/g, " ").trim())].slice(0, HISTORY_TITLE_MAX).join("");
}

function msgIdOf(x: unknown): string | null {
  return typeof x === "string" && x.length >= 1 && x.length <= MSG_ID_MAX ? x : null;
}

export class ChatRoutes {
  /** `动作\n设备 id` → 窗口内每次的时间 */
  private hits = new Map<string, number[]>();

  constructor(private readonly deps: ChatRouteDeps) {}

  /** 这个方法 + 路径是不是对话接口 */
  matches(method: string, path: string): boolean {
    if (path === "/v1/control/projects") return method === "GET";
    if (path === "/v1/control/models" || path === "/v1/control/history") return method === "GET";
    if (path === ADOPT_PATH) return method === "POST";
    if (path === ADOPT_INFO_PATH) return method === "GET";
    if (HISTORY_ITEMS_PATH.test(path)) return method === "GET";
    if (path === "/v1/control/sessions") return method === "GET" || method === "POST";
    const m = path.match(SESSION_PATH);
    if (!m) return false;
    if (!m[2]) return method === "DELETE";
    if (m[2] === "messages") return method === "GET" || method === "POST";
    return method === "POST";
  }

  /** 调用前 Control 已经验过信封、授权范围和总开关 */
  async handle(method: string, url: URL, body: any, dev: PairedDevice): Promise<RouteResult> {
    try {
      return await this.route(method, url, body ?? {}, dev);
    } catch (e) {
      return fromError(e);
    }
  }

  /** 设备被取消配对：忘掉它的限流记录 */
  forget(deviceId: string): void {
    for (const k of [...this.hits.keys()]) if (k.endsWith(`\n${deviceId}`)) this.hits.delete(k);
  }

  private async route(method: string, url: URL, body: any, dev: PairedDevice): Promise<RouteResult> {
    const { chats } = this.deps;
    const p = url.pathname;
    if (p === "/v1/control/projects") {
      // 带 tool 只列这个工具用过的 + 手动加的；不带照旧全部（旧手机）
      const tool = url.searchParams.get("tool");
      if (tool !== null && !(TOOLS as readonly string[]).includes(tool as string)) return bad(TOOL_ONLY());
      const all = this.deps.projects();
      const list = tool === null ? all : projectsOfTool(all, tool as Tool);
      // 只给 id、名字、最近使用时间、用过的工具，路径留在电脑上
      const projects = list.map((x) => ({
        id: x.id,
        name: x.name,
        ...(x.lastUsedAt ? { lastUsedAt: x.lastUsedAt } : {}),
        tools: [...(x.tools ?? [])],
        ...(x.manual ? { manual: true } : {}),
      }));
      return ok({ projects });
    }
    if (p === "/v1/control/models") {
      const tool = url.searchParams.get("tool");
      if (!(TOOLS as readonly string[]).includes(tool as string)) return bad(TOOL_ONLY());
      if (!this.deps.models) return ok({ models: [], default: null, error: tr("这台电脑上的小助手不支持选模型", "The Helper on this computer can’t pick models") });
      const r = await this.deps.models.get(tool as Tool);
      return ok({ models: r.models, default: r.default, ...(r.error ? { error: r.error } : {}) });
    }
    if (p === "/v1/control/history") return this.historyOf(url);
    const hm = p.match(HISTORY_ITEMS_PATH);
    if (hm) return this.historyItems(hm[1]!, url);
    if (p === ADOPT_PATH) return this.adopt(body, dev);
    if (p === ADOPT_INFO_PATH) return this.adoptInfo(url);
    if (p === "/v1/control/sessions") {
      if (method === "GET") return ok({ sessions: chats.list() });
      return this.start(body, dev);
    }

    const m = p.match(SESSION_PATH)!;
    let key: string;
    try {
      key = decodeURIComponent(m[1]!);
    } catch {
      return bad(BAD_KEY());
    }
    const tool = key.split(":")[0];
    const log = (action: "message" | "interrupt" | "delete") => this.deps.audit.write({ action, device: dev.id, deviceName: dev.name, session: key, tool });

    if (!m[2]) {
      chats.remove(key);
      log("delete");
      return ok();
    }
    if (m[2] === "interrupt") {
      await chats.interrupt(key);
      log("interrupt");
      return ok();
    }
    if (method === "GET") {
      const after = uintParam(url, "after", 0);
      if (after === null) return bad(tr("after 要是不小于 0 的整数", "after must be an integer ≥ 0"));
      const limit = uintParam(url, "limit", PAGE_MAX);
      if (limit === null) return bad(tr("limit 要是不小于 0 的整数", "limit must be an integer ≥ 0"));
      return ok(chats.items(key, after, limit));
    }
    const text = textOf(body.text);
    if (text === null) return bad(BAD_TEXT());
    const clientMsgId = msgIdOf(body.clientMsgId);
    if (clientMsgId === null) return bad(BAD_MSG_ID());
    const r = await this.sendTo(key, text, clientMsgId, body, dev);
    return r ?? ok();
  }

  /**
   * 往已有的托管会话发一条消息：隐藏项目检查、模型白名单、限流、去重（同一个 clientMsgId 不重发）、审计。
   * 成功返回 null，不成返回要回给手机的错误。发消息接口和"已被接管的 adopt"共用
   */
  private async sendTo(key: string, text: string, clientMsgId: string, body: any, dev: PairedDevice): Promise<RouteResult | null> {
    const { chats } = this.deps;
    // 只拦被隐藏的；只是不在清单里（30 天没用）的项目照常接着聊
    if (this.isHidden(chats.cwdOf(key))) return err("notFound", HIDDEN(), 404);
    // 重发的（手机没收到回复又发了一次）：不占额度、不重复记日志，send 本身也不会重发
    if (chats.seen(key, clientMsgId)) return null;
    const cur = chats.find(key);
    let mode: ChatMode | undefined;
    if (body.mode !== undefined) {
      if (!MODES.includes(body.mode)) return bad(MODE_ONLY());
      mode = body.mode;
    }
    const pick = await this.pickModel(key.split(":")[0] as Tool, body, cur?.model);
    if (typeof pick === "string") return bad(pick);
    if (!this.hit("message", dev.id, MESSAGE_LIMIT)) return err("rateLimited", tr("消息发得太快了，过一会儿再发", "Sending too fast. Wait a moment and try again."), 429);
    const opts = { ...pick, ...(mode ? { mode } : {}) };
    chats.send(key, text, clientMsgId, opts);
    const tool = key.split(":")[0];
    if (mode && cur && mode !== cur.mode) this.deps.audit.write({ action: "mode", device: dev.id, deviceName: dev.name, session: key, tool });
    this.deps.audit.write({ action: "message", device: dev.id, deviceName: dev.name, session: key, tool });
    return null;
  }

  private async start(body: any, dev: PairedDevice): Promise<RouteResult> {
    if (!(TOOLS as readonly string[]).includes(body.tool)) return bad(TOOL_ONLY());
    if (!MODES.includes(body.mode)) return bad(MODE_ONLY());
    const text = textOf(body.text);
    if (text === null) return bad(BAD_TEXT());
    const clientMsgId = msgIdOf(body.clientMsgId);
    if (clientMsgId === null) return bad(BAD_MSG_ID());
    if (typeof body.projectId !== "string") return bad(tr("projectId 不对", "Invalid projectId"));
    const project = resolveProject(body.projectId, this.deps.projects());
    if (!project) return err("notFound", NO_PROJECT(), 404);
    const pick = await this.pickModel(body.tool, body);
    if (typeof pick === "string") return bad(pick);
    // 重发同一个 clientMsgId（手机没收到回复又发了一次）拿的是同一个会话，不占额度、不重复记日志
    const dup = this.deps.chats.startDuplicate(clientMsgId);
    if (!dup && !this.hit("start", dev.id, START_LIMIT)) return err("rateLimited", START_TOO_FAST(), 429);
    // 手机没指定模型时，查最近 7 天同工具电脑上（非手机托管）最新会话用的模型；拿不到就不提醒
    const pcModel = dup || pick.model ? undefined : this.recentPcModel(body.tool);
    const session = await this.deps.chats.start({
      tool: body.tool,
      project,
      mode: body.mode,
      text,
      clientMsgId,
      deviceId: dev.id,
      ...pick,
      ...(pcModel ? { pcModel } : {}),
    });
    if (!dup) this.deps.audit.write({ action: "start", device: dev.id, deviceName: dev.name, session: session.key, tool: body.tool });
    return ok({ session });
  }

  /** 同一个工具最近 7 天里电脑上（不是手机托管的）最新那个会话用的模型 */
  private recentPcModel(tool: Tool): string | undefined {
    try {
      const fromTracker = this.deps.tracker?.recentModel?.(tool, RECENT_PC_MODEL_MS);
      if (fromTracker) return fromTracker;
    } catch {}
    const h = this.deps.history;
    if (!h) return undefined;
    const cutoff = this.deps.now() - RECENT_PC_MODEL_MS;
    const latest = h
      .sessions(tool)
      .filter((s) => s.updatedAt >= cutoff && !this.deps.chats.has(`${s.tool}:${s.id}`))
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    return latest ? this.deps.chats.lastModelOf(latest.tool, latest.id, latest.cwd) : undefined;
  }

  /**
   * 手机传来的 model / effort：都不传给 {}（跟电脑上平时一样）；传了就必须在模型清单里（白名单），
   * 否则返回给人看的原因。current 是会话当前的模型，只传 effort 时按它校验
   */
  private async pickModel(tool: Tool, body: any, current?: string): Promise<{ model?: string; effort?: string } | string> {
    const { model, effort } = body;
    if (model === undefined && effort === undefined) return {};
    if (!this.deps.models) return tr("这个模型电脑上用不了", "This model isn’t available on your computer");
    const why = await this.deps.models.check(tool, model, effort, current);
    if (why) return why;
    return { ...(model !== undefined ? { model } : {}), ...(effort !== undefined ? { effort } : {}) };
  }

  /** 会话所在的项目：清单里没有（隐藏了、目录没了、30 天没用）就是 null */
  private projectOf(cwd: string | undefined): Project | null {
    if (!cwd || this.isHidden(cwd)) return null;
    return projectOfDir(cwd, this.deps.projects());
  }

  /** 某个项目下电脑上最近的会话（手机接管着的不列，它们在手机自己的会话列表里） */
  private async historyOf(url: URL): Promise<RouteResult> {
    const tool = url.searchParams.get("tool");
    if (!(TOOLS as readonly string[]).includes(tool as string)) return bad(TOOL_ONLY());
    const project = resolveProject(url.searchParams.get("projectId") ?? "", this.deps.projects());
    if (!project) return err("notFound", NO_PROJECT(), 404);
    const h = this.deps.history;
    if (!h) return ok({ sessions: [] });
    await h.ensure(tool as Tool, HISTORY_WAIT_MS);
    const canon = new Map<string, string>();
    const dirOf = (cwd: string) => {
      let c = canon.get(cwd);
      if (c === undefined) canon.set(cwd, (c = canonDir(cwd)));
      return c;
    };
    const sessions = h
      .sessions(tool as Tool)
      .filter((s) => dirOf(s.cwd) === project.path && !this.deps.chats.has(`${s.tool}:${s.id}`))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, HISTORY_MAX)
      .map((s) => {
        const key = `${s.tool}:${s.id}`;
        return { key, title: titleOf(s.title), updatedAt: new Date(s.updatedAt).toISOString(), open: this.isOpen(key) };
      });
    return ok({ sessions });
  }

  /** `claude:<id>` / `codex:<id>` / `antigravity:<id>` → 工具和 id；不对返回 null */
  private parseKey(raw: unknown): { tool: Tool; id: string } | null {
    if (typeof raw !== "string") return null;
    const i = raw.indexOf(":");
    const tool = raw.slice(0, i) as Tool;
    const id = raw.slice(i + 1);
    return i > 0 && (TOOLS as readonly string[]).includes(tool) && SESSION_ID.test(id) ? { tool, id } : null;
  }

  /** 电脑会话所在的目录：追踪器里有就用它的，没有就查历史（第一次还没扫完就等一会儿） */
  private async cwdOfPc(tool: Tool, id: string): Promise<string | undefined> {
    const cwd = this.deps.tracker?.cwdOf(`${tool}:${id}`);
    if (cwd) return cwd;
    const h = this.deps.history;
    if (!h) return undefined;
    let found = h.find(tool, id);
    if (!found) {
      await h.ensure(tool, HISTORY_WAIT_MS);
      found = h.find(tool, id);
    }
    return found?.cwd;
  }

  /**
   * 电脑会话最近的对话（只读，不接管）：?limit=（默认 40，最多 100）&before=（只要这个 n 之前的，往前翻用）。
   * 校验同 adopt：会话找不到、所在项目被隐藏或不在清单里都是 404
   */
  private async historyItems(rawKey: string, url: URL): Promise<RouteResult> {
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawKey);
    } catch {
      return bad(BAD_KEY());
    }
    const k = this.parseKey(decoded);
    if (!k) return bad(BAD_KEY());
    const limit = uintParam(url, "limit", ITEMS_PAGE);
    if (limit === null || limit < 1) return bad(tr("limit 要是正整数", "limit must be a positive integer"));
    const before = url.searchParams.has("before") ? uintParam(url, "before", 0) : undefined;
    if (before === null) return bad(tr("before 要是不小于 0 的整数", "before must be an integer ≥ 0"));
    const h = this.deps.history;
    if (!h || !h.canTranscribe(k.tool)) return err("notFound", NO_SESSION(), 404);
    const cwd = await this.cwdOfPc(k.tool, k.id);
    if (!this.projectOf(cwd)) return err("notFound", NO_SESSION(), 404);
    let page;
    try {
      page = await h.items(k.tool, k.id, cwd!, { limit: Math.min(limit, ITEMS_PAGE_MAX), ...(before !== undefined ? { before } : {}) });
    } catch (e) {
      console.error("读电脑上的会话内容出错：", e instanceof Error ? e.message : e);
      return err("agentFailed", tr("没能读出这个会话的内容", "Couldn’t read this session"), 502);
    }
    return ok(page);
  }

  /**
   * 接管前先问一下：这个会话在电脑上是用什么开的。校验同 adopt（key 不对 400，找不到、项目被隐藏 404）。
   * 只回工具和客户端，路径留在电脑上
   */
  private async adoptInfo(url: URL): Promise<RouteResult> {
    const k = this.parseKey(url.searchParams.get("key"));
    if (!k) return bad(tr("key 不对", "Invalid key"));
    if (!this.deps.history) return err("notFound", NO_SESSION(), 404);
    const cwd = await this.cwdOfPc(k.tool, k.id);
    if (!this.projectOf(cwd)) return err("notFound", NO_SESSION(), 404);
    const client = this.deps.chats.clientOf(k.tool, k.id, cwd!);
    return ok({ tool: k.tool, client, clientName: clientName(k.tool, client) });
  }

  private isOpen(key: string): boolean {
    try {
      return this.deps.tracker?.isOpen(key) ?? false;
    } catch {
      // 判断不了就当开着：宁可多问一句要不要另开一份，也不能写进别人正开着的会话
      return true;
    }
  }

  /** 接着聊电脑上的会话 */
  private async adopt(body: any, dev: PairedDevice): Promise<RouteResult> {
    const { chats } = this.deps;
    const k = this.parseKey(body.key);
    if (!k) return bad(tr("key 不对", "Invalid key"));
    const { tool, id } = k;
    const key = `${tool}:${id}`;
    if (!MODES.includes(body.mode)) return bad(MODE_ONLY());
    const text = textOf(body.text);
    if (text === null) return bad(BAD_TEXT());
    const clientMsgId = msgIdOf(body.clientMsgId);
    if (clientMsgId === null) return bad(BAD_MSG_ID());
    if (body.fork !== undefined && typeof body.fork !== "boolean") return bad(tr("fork 只能是 true 或 false", "fork must be true or false"));
    const fork = body.fork === true;
    if (fork && toolDef(tool)?.kind === "acp" && !toolDef(tool)?.canFork) return bad(tr(`${TOOL_NAME[tool]} 不支持另开一份，可以直接接着聊`, `${TOOL_NAME[tool]} can’t start a copy. Continue in the same chat instead.`));
    const h = this.deps.history;
    if (!h) return err("notFound", NO_SESSION(), 404);

    // 已经被手机接管着：不重复建，这次的话当成一条普通消息发进那个会话（fork 也一样），再回那个会话。
    // 重发同一个 clientMsgId 不会再发一遍（send 按 clientMsgId 去重）
    const existing = chats.find(key);
    if (existing) {
      const r = await this.sendTo(existing.key, text, clientMsgId, body, dev);
      return r ?? ok({ session: chats.find(existing.key) ?? existing });
    }
    // 重发同一个 clientMsgId 拿的是同一个会话
    const dup = chats.startDuplicate(clientMsgId);

    // 会话在哪个目录：追踪器里有就用它的，没有就查历史（第一次还没扫完就等一会儿）
    let cwd = this.deps.tracker?.cwdOf(key);
    let found = cwd ? undefined : h.find(tool, id);
    if (!cwd && !found) {
      await h.ensure(tool, HISTORY_WAIT_MS);
      found = h.find(tool, id);
    }
    cwd ??= found?.cwd;
    const project = this.projectOf(cwd);
    if (!project) return err("notFound", NO_SESSION(), 404);
    // 第四版起不再猜窗口开没开：Claude 由手机让用户选（fork 与否），Codex 靠它自己的写锁，撞上了回 409

    const pick = await this.pickModel(tool, body);
    if (typeof pick === "string") return bad(pick);
    if (!dup && !this.hit("start", dev.id, START_LIMIT)) return err("rateLimited", START_TOO_FAST(), 429);
    const preface = dup ? [] : await h.preface(tool, id, cwd!);
    // 接手前电脑上这个会话已经聊了多少条：手机对话页按它从会话记录里拉接手前的（读不出来就不带，手机只显示上文那几条）
    let earlierBefore: number | undefined;
    if (!dup && h.canTranscribe(tool)) {
      try {
        const total = (await h.items(tool, id, cwd!, { limit: 1 })).total;
        if (total > 0) earlierBefore = total + 1;
      } catch {}
    }
    const title = found?.title ?? h.find(tool, id)?.title;
    // 接原会话才要知道是用什么开的（手机对话页顶部、撞锁时的提示用）
    const client = fork ? undefined : chats.clientOf(tool, id, cwd!);
    // 接管（含 fork）时读一次原会话最后一条 assistant 用过的模型
    const pcModel = dup ? undefined : (chats.lastModelOf(tool, id, cwd!) ?? this.deps.tracker?.modelOf?.(key));
    let session;
    try {
      session = await chats.start({
        tool,
        project,
        mode: body.mode,
        text,
        clientMsgId,
        deviceId: dev.id,
        ...pick,
        adopt: { id, fork, preface, ...(title ? { title } : {}), ...(client ? { client } : {}), ...(earlierBefore ? { earlierBefore } : {}), ...(pcModel ? { pcModel } : {}) },
      });
    } catch (e) {
      // 电脑上正开着（Codex 的写锁）：不建会话、不写聊天记录、不记审计，手机那句话由手机留着
      if (e instanceof ChatError && e.code === "locked") return err("sessionOpen", sessionOpen(clientName(tool, client)), 409);
      throw e;
    }
    if (!dup) this.deps.audit.write({ action: "adopt", device: dev.id, deviceName: dev.name, session: session.key, tool });
    return ok({ session });
  }

  private isHidden(cwd: string): boolean {
    const hidden = this.deps.hidden?.() ?? [];
    if (!hidden.length) return false;
    const dir = canonDir(cwd);
    return hidden.some((h) => h && canonDir(h) === dir);
  }

  /** 滑动窗口计数：没超就记一次并返回 true */
  private hit(action: "start" | "message", deviceId: string, limit: number): boolean {
    const k = `${action}\n${deviceId}`;
    const now = this.deps.now();
    const recent = (this.hits.get(k) ?? []).filter((t) => now - t < WINDOW_MS);
    const allowed = recent.length < limit;
    if (allowed) recent.push(now);
    this.hits.set(k, recent);
    return allowed;
  }
}
