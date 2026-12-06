// 通用 ACP 驱动（设计文档 docs/superpowers/specs/2026-11-27-antigravity-acp-design.md 第 4.3 节）：
// 每条消息起一个 ACP 进程（`agy acp`），session/resume 接上会话、跑完这一轮就关掉，
// 这样电脑上同一个会话里后来聊的，手机下一条消息一定接得上。新对话 open 时建会话的那个连接留给第一条消息用。
// 这个对话里已经跑完过几轮时改用 session/load：它会重放历史，借此核对前面几轮还在不在；
// agy 偶尔没把某一轮存下来（建库时 database is locked），丢了的几轮拼成前情提要放在这条消息前面。
// 协议细节和翻译在 acp.ts，这里只管一轮的流程、排队、停止和批准。
import { redact } from "../sessions/privacy";
import { CHAT_MODES, TOOL_NAME, type ApprovalOutcome, type ChatMode } from "../types";
import { acpChoices } from "./models";
import {
  type AcpConnect,
  type AcpHandlers,
  type AcpLink,
  type AcpToolConfig,
  acpDetail,
  acpErrorText,
  acpKind,
  acpStatus,
  AcpExitError,
  connectAcp,
  exitLooksLikeLogin,
  stopOutcome,
} from "./acp";
import type { AgentDriver, AgentEvent, AgentHandle, ToolDetail } from "./agent";
import { tr } from "../i18n";

const SUMMARY_MAX = 120;
const DETAIL_MAX = 2000;
/** 点了停之后最多等多久这一轮自己收尾；等不到就关掉这一轮的连接，按已停止收尾 */
const INTERRUPT_WAIT_MS = 5_000;
/** 起进程、initialize、resume、设模式和模型（发 prompt 之前的准备）最多等多久；超时按失败收尾 */
const PREP_TIMEOUT_MS = 30_000;
const CANCELLED = { outcome: { outcome: "cancelled" } } as const;

/** 进程在一轮中途没了 */
class Exited extends Error {}

/** 一个工具调用到目前为止的样子（tool_call 和后来的 tool_call_update 合起来） */
type Call = { kind?: string; title?: string; content?: unknown[]; status?: string; command?: string };

/** 一轮的状态。conn 用来认出更新是不是这一轮的连接发来的 */
interface Turn {
  n: number;
  conn: object;
  link: AcpLink | null;
  gone: string | null; // 进程退出的原因，没退出为 null
  cancelled: boolean;
  prompting: boolean;
  seg: number;
  curText: string | null; // 正在接的那段回复的 id；遇到工具调用就断开
  texts: Map<string, string>;
  calls: Map<string, Call>;
  /** 拒绝过的工具：之后收到 failed 时标 denied */
  denied: Set<string>;
  /** 还在等手机表态的权限请求：停止时直接按取消回 */
  waiting: Set<(r: unknown) => void>;
  /** 准备阶段的时限，发出 prompt 或收尾时清掉 */
  prepTimer: ReturnType<typeof setTimeout> | null;
  /** 正在 session/load：重放的历史只收下用户消息拿来核对，不转给手机 */
  loading: boolean;
  /** session/load 重放出来的用户消息（全文拼在一起） */
  replayed: string;
  /** 用户这一轮发的原话（不含补上的前情提要） */
  user?: string;
}

/** 补给 agent 的旧对话：每条回复、总长各截多少 */
const RECAP_REPLY_MAX = 2000;
const RECAP_TOTAL_MAX = 8000;

/** 比对用：去掉空白差异 */
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * 这个对话里跑过、但 agent 那边没存下来的几轮，拼成一段前情提要放在这条消息前面。
 * agy 建新会话时偶尔写库失败（database is locked），那一轮就丢了，下一条消息 resume 时它不记得
 */
export function recapPrefix(lost: { user: string; reply: string }[]): string {
  if (!lost.length) return "";
  const parts: string[] = [];
  let total = 0;
  // 从最近的往前收，超长就丢掉更早的
  for (let i = lost.length - 1; i >= 0; i--) {
    const { user, reply } = lost[i]!;
    const r = reply.length > RECAP_REPLY_MAX ? reply.slice(0, RECAP_REPLY_MAX) + "…" : reply;
    const p = tr(`用户：${user}\n你：${r || "（没有回复）"}`, `User: ${user}\nYou: ${r || "(no reply)"}`);
    if (total + p.length > RECAP_TOTAL_MAX && parts.length) break;
    parts.unshift(p);
    total += p.length;
  }
  return tr(
    `（这个会话前面的对话没有存下来，下面是之前聊过的内容，接着这些往下聊，不用提起这段说明）\n${parts.join("\n\n")}\n（以上是之前的对话）\n\n`,
    `(The earlier part of this conversation wasn’t saved. Here is what was discussed before; continue from it without mentioning this note.)\n${parts.join("\n\n")}\n(End of the earlier conversation)\n\n`,
  );
}

/** initialize 声明的能力；没有 initialize 结果（测试里的假连接）按都能，保持老行为 */
function sessionCaps(link: AcpLink): { load: boolean; resume: boolean } {
  const a = link.init?.agentCapabilities;
  if (!a) return { load: true, resume: true };
  return { load: !!a.loadSession, resume: !!a.sessionCapabilities?.resume };
}

/** ACP 规定的“要先登录”错误码 */
const AUTH_REQUIRED = -32000;

/**
 * 需要登录时（-32000）先 authenticate 再重试一次（T3 Code AcpSessionRuntime.ts:1091-1104、2409-2455）。
 * 只用不需要用户在别处操作的登录方式（type 为空或 "agent"，比如 Grok 的 grok-login 复用命令行已有的登录）
 */
/** authenticate 最多等多久：真 Cursor 没登录时它一直不回（它要用已有的 agent login，2026-12-02 实测） */
const AUTH_TIMEOUT_MS = 15_000;

async function authed<T>(link: AcpLink, fn: () => Promise<T>, ms = AUTH_TIMEOUT_MS): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    const code = e?.code ?? e?.data?.code;
    const methods: any[] = Array.isArray(link.init?.authMethods) ? link.init.authMethods : [];
    const m = methods.find((x) => typeof x?.id === "string" && (x.type == null || x.type === "agent"));
    if (code !== AUTH_REQUIRED || !m) throw e;
    // 登录不了（失败或一直不回）：报原来那个“没登录”，手机上提示去电脑上登录
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        link.request("authenticate", { methodId: m.id }),
        new Promise((_, rej) => {
          timer = setTimeout(() => rej(e), ms);
          (timer as any).unref?.();
        }),
      ]);
    } catch {
      throw e;
    } finally {
      clearTimeout(timer);
    }
    return fn();
  }
}

/** 手机上的三种权限模式 → category 为 mode 的配置项里的值：登记表给的值在里面就用它，否则按名字猜 */
export function pickMode(opt: any, mode: ChatMode, modes: { ask: string; edits: string; bypass?: string }): string {
  const choices = acpChoices(opt);
  const want = modes[mode];
  if (want && choices.some((c) => c.value === want)) return want;
  const re = mode === "ask" ? /default|ask|approv|manual/i : mode === "bypass" ? /bypass|yolo|auto|full|dangerous/i : /accept|edit|auto/i;
  return choices.find((c) => re.test(c.value) || re.test(c.name))?.value ?? want ?? modes.edits;
}

export function makeAcpDriver(
  cfg: AcpToolConfig,
  deps: { connect?: AcpConnect; interruptWaitMs?: number; prepTimeoutMs?: number; authTimeoutMs?: number } = {},
): AgentDriver {
  const connect = deps.connect ?? connectAcp;
  const interruptWaitMs = deps.interruptWaitMs ?? INTERRUPT_WAIT_MS;
  const prepTimeoutMs = deps.prepTimeoutMs ?? Math.max(PREP_TIMEOUT_MS, cfg.startupMs ?? 0);
  const name = TOOL_NAME[cfg.tool];
  return {
    tool: cfg.tool,
    open(opts) {
      let closed = false;
      let dead = false; // 出了 fatal 或关掉了：不再接消息
      let sessionId: string | null = null;
      /** 会话的 configOptions（session/new、resume、load 的返回里有就更新）：按 category 认模式、模型、强度 */
      let configOptions: any[] = [];
      const keepConfig = (res: any) => {
        if (Array.isArray(res?.configOptions)) configOptions = res.configOptions;
      };
      /** 新对话 open 时建会话的连接，留给第一条消息 */
      let firstLink: { link: AcpLink; conn: object; gone: () => string | null } | null = null;
      /** 新对话已经连上、session/new 还没返回的连接：这期间 close / fatal 也要关掉它 */
      let pendingLink: AcpLink | null = null;
      let turn: Turn | null = null;
      let turnSeq = 0;
      const queue: string[] = [];
      /** 这个对话里正常跑完的几轮：下一条消息时核对 agent 那边还记不记得 */
      const ran: { user: string; reply: string }[] = [];
      let stopWaiters: (() => void)[] = [];
      const model: { model?: string; effort?: string } = {
        ...(opts.model ? { model: opts.model } : {}),
        ...(opts.effort ? { effort: opts.effort } : {}),
      };
      /** 当前权限模式，configure 换过后下一轮生效，onPermission 也按它判断 */
      let curMode: ChatMode = opts.mode;

      const emit = (e: AgentEvent) => {
        if (closed) return;
        try {
          opts.onEvent(e);
        } catch {}
      };
      const releaseStop = () => {
        const ws = stopWaiters;
        stopWaiters = [];
        ws.forEach((w) => w());
      };
      const closeLink = (l: AcpLink | null | undefined) => {
        try {
          l?.close();
        } catch {}
      };
      const fatal = (reason: string) => {
        if (dead) return;
        dead = true;
        queue.length = 0;
        closeLink(firstLink?.link);
        firstLink = null;
        closeLink(pendingLink);
        pendingLink = null;
        if (turn) {
          if (turn.prepTimer) clearTimeout(turn.prepTimer);
          cancelWaiting(turn);
          closeLink(turn.link);
        }
        releaseStop();
        emit({ k: "fatal", reason });
      };
      const cancelWaiting = (t: Turn) => {
        const ws = [...t.waiting];
        t.waiting.clear();
        ws.forEach((w) => w(CANCELLED));
      };

      // ───── 收 ACP 的更新和权限请求 ─────

      /** 这个连接对应的处理函数；不是当前这一轮的连接发来的一律不管 */
      const handlersFor = (conn: object): AcpHandlers => ({
        onUpdate: (u) => {
          const t = turn;
          if (closed || !t || t.conn !== conn) return;
          onUpdate(t, u);
        },
        onPermission: async (p) => {
          const t = turn;
          if (closed || !t || t.conn !== conn || t.cancelled) return CANCELLED;
          return onPermission(t, p);
        },
      });

      const mergeCall = (t: Turn, u: any): [string, Call] => {
        const id = typeof u?.toolCallId === "string" ? u.toolCallId : "";
        let c = t.calls.get(id);
        if (!c) {
          c = {};
          t.calls.set(id, c);
        }
        if (typeof u?.kind === "string") c.kind = u.kind;
        if (typeof u?.title === "string") c.title = u.title;
        if (typeof u?.status === "string") c.status = u.status;
        if (Array.isArray(u?.content)) c.content = u.content;
        // 命令原文（Cursor 只在 tool_call 的 rawInput 里给，标题是加了反引号的版本）
        const cmd = u?.rawInput?.command;
        if (typeof cmd === "string" && cmd.trim()) c.command = cmd;
        else if (Array.isArray(cmd) && cmd.every((x: unknown) => typeof x === "string") && cmd.length) c.command = cmd.join(" ");
        return [id, c];
      };

      /**
       * ACP 只保证 toolCallId 在会话内唯一，我们每条消息重新起进程，跨轮可能重复；
       * chats.ts 按 activity id 合并，所以发出去的 id 带上轮次。驱动内部（合并、拒绝记录）仍用原 id
       */
      const activity = (t: Turn, id: string, c: Call, status: "running" | "ok" | "error" | "denied"): AgentEvent => {
        const d: ToolDetail = acpDetail(c, opts.cwd);
        return { k: "activity", kind: acpKind(c.kind), summary: redact(c.title ?? "", SUMMARY_MAX), status, id: `${t.n}:${id}`, ...d };
      };

      const onUpdate = (t: Turn, u: any) => {
        const kind = u?.sessionUpdate;
        // 带回放标记的是 session/load 重放的旧内容（Grok），不是这一轮的回复
        if (!t.loading && u?._meta?.isReplay === true) return;
        if (t.loading) {
          if (kind === "user_message_chunk" && u?.content?.type === "text" && typeof u.content.text === "string") t.replayed += " " + u.content.text;
          return;
        }
        if (kind === "agent_message_chunk") {
          const text = u?.content?.type === "text" && typeof u.content.text === "string" ? u.content.text : "";
          if (!text) return;
          if (!t.curText) {
            t.curText = `t${t.n}-${++t.seg}`;
            t.texts.set(t.curText, "");
          }
          t.texts.set(t.curText, t.texts.get(t.curText)! + text);
          emit({ k: "textDelta", id: t.curText, text });
        } else if (kind === "tool_call" || kind === "tool_call_update") {
          t.curText = null;
          const [id, c] = mergeCall(t, u);
          if (!id) return;
          let status: "running" | "ok" | "error" | "denied" = acpStatus(c.status);
          // 手机拒绝过的：有的工具（Cursor）之后报 completed，也按拒绝显示
          if ((status === "error" || status === "ok") && t.denied.has(id)) status = "denied";
          emit(activity(t, id, c, status));
        }
        // 思考过程、用量、会话标题、命令列表等不转
      };

      const onPermission = async (t: Turn, p: any): Promise<unknown> => {
        const options: any[] = Array.isArray(p?.options) ? p.options : [];
        // 命令的权限请求里，content 是请求自己的说明（Cursor 放的是“Not in allowlist: touch”这种理由），
        // 不并进工具调用，免得之后被当成命令输出；改文件的 diff 照旧并进去
        const req = p?.toolCall ?? {};
        const shell = acpKind(req.kind ?? t.calls.get(req.toolCallId)?.kind) === "shell";
        const [id, c] = mergeCall(t, shell ? { ...req, content: undefined } : req);
        const title = c.title ?? "";
        const own = acpDetail(c, opts.cwd).detail;
        const detail = (acpKind(c.kind) === "shell" && c.command) || own || acpDetail(req, opts.cwd).detail || title;
        // 手机选了“全部放行”：工具如果没有真正的全部放行模式（或高危操作仍要问），小助手直接选 allow_once（绝不选 allow_always，免得写进长期规则）
        if (curMode === "bypass") {
          const once = options.find((x) => x?.kind === "allow_once");
          if (once && typeof once.optionId === "string") return { outcome: { outcome: "selected", optionId: once.optionId } };
        }
        // 手机选了“改文件不用问”、工具又没有这种模式：改文件的直接同意，不打扰手机
        if (curMode === "edits" && cfg.autoApproveEdits && acpKind(c.kind) === "edit") {
          const once = options.find((x) => x?.kind === "allow_once") ?? options.find((x) => x?.kind === "allow_always");
          if (once) return { outcome: { outcome: "selected", optionId: once.optionId } };
        }
        let resolveCancel!: (r: unknown) => void;
        const cancel = new Promise<unknown>((r) => (resolveCancel = r));
        t.waiting.add(resolveCancel);
        const asked = (async () => {
          try {
            return await opts.ask({
              tool: cfg.tool,
              kind: acpKind(c.kind),
              title: redact(title, SUMMARY_MAX),
              detail: redact(detail, DETAIL_MAX, { keepNewlines: true, keepUuid: true }),
              canAllowForSession: !cfg.allowAlwaysPersistent && options.some((x) => x?.kind === "allow_always"),
            });
          } catch {
            return { decision: "none", reason: "withdrawn" } as ApprovalOutcome;
          }
        })();
        const r = await Promise.race([asked, cancel]);
        t.waiting.delete(resolveCancel);
        if (r === CANCELLED || t.cancelled || closed) return CANCELLED;
        const o = r as ApprovalOutcome;
        const allow = o.decision === "allow" || o.decision === "allowSession";
        const pick =
          (o.decision === "allowSession" && !cfg.allowAlwaysPersistent ? options.find((x) => x?.kind === "allow_always") : null) ??
          (allow ? options.find((x) => x?.kind === "allow_once") : null) ??
          (allow ? null : options.find((x) => x?.kind === "reject_once") ?? options.find((x) => x?.kind === "reject_always"));
        if (!allow && id) t.denied.add(id);
        if (!pick || typeof pick.optionId !== "string") return CANCELLED;
        return { outcome: { outcome: "selected", optionId: pick.optionId } };
      };

      // ───── 一轮 ─────

      /** 等请求返回；进程先没了就抛 Exited */
      const req = (t: Turn, method: string, params: unknown) => {
        const link = t.link!;
        return Promise.race([
          link.request(method, params),
          link.exited.then((r) => {
            throw new Exited(r);
          }),
        ]);
      };

      /** 一轮收尾：每段回复用全文收尾、关掉连接、发 turnEnd，再看队列 */
      const finish = (t: Turn, end: { outcome: "done" | "aborted" | "failed"; reason?: string }) => {
        if (turn !== t) return;
        if (t.prepTimer) clearTimeout(t.prepTimer);
        t.prepTimer = null;
        for (const [id, text] of t.texts) emit({ k: "text", id, text });
        if (end.outcome === "done" && t.user !== undefined) ran.push({ user: t.user, reply: [...t.texts.values()].join("\n").trim() });
        closeLink(t.link);
        cancelWaiting(t);
        turn = null;
        emit(end.reason ? { k: "turnEnd", outcome: end.outcome, reason: end.reason } : { k: "turnEnd", outcome: end.outcome });
        releaseStop();
        pump();
      };

      const run = async (t: Turn, text: string) => {
        t.user = text;
        try {
          if (firstLink) {
            t.link = firstLink.link;
            t.conn = firstLink.conn;
            t.gone = firstLink.gone();
            firstLink = null;
            void t.link.exited.then((r) => {
              t.gone = r;
            });
            if (t.gone !== null) throw new Exited(t.gone);
          } else {
            const conn = {};
            t.conn = conn;
            const link = await connect(cfg, opts.cwd, handlersFor(conn));
            if (closed || turn !== t) return closeLink(link);
            t.link = link;
            void link.exited.then((r) => {
              t.gone = r;
            });
            if (t.cancelled) return finish(t, { outcome: "aborted" });
            const caps = sessionCaps(link);
            if (ran.length && caps.load) {
              // 这个对话里已经聊过：用 load 让它把历史重放一遍，核对前面几轮它还记不记得
              let loaded = false;
              t.loading = true;
              try {
                keepConfig(await authed(link, () => req(t, "session/load", { sessionId, cwd: opts.cwd, mcpServers: [] }), deps.authTimeoutMs));
                loaded = true;
              } catch (e) {
                if (e instanceof Exited) throw e;
              } finally {
                t.loading = false;
              }
              if (closed || turn !== t) return;
              if (loaded) {
                const seen = squash(t.replayed);
                const lost = ran.filter((r) => !seen.includes(squash(r.user)));
                if (lost.length) text = recapPrefix(lost) + text;
              } else {
                keepConfig(await authed(link, () => req(t, "session/resume", { sessionId, cwd: opts.cwd, mcpServers: [] }), deps.authTimeoutMs));
              }
            } else if (caps.resume || !caps.load) {
              keepConfig(await authed(link, () => req(t, "session/resume", { sessionId, cwd: opts.cwd, mcpServers: [] }), deps.authTimeoutMs));
            } else {
              // 只能 load（没有 resume 能力）：load 一次接上，重放的内容不转给手机
              t.loading = true;
              try {
                keepConfig(await authed(link, () => req(t, "session/load", { sessionId, cwd: opts.cwd, mcpServers: [] }), deps.authTimeoutMs));
              } finally {
                t.loading = false;
              }
            }
          }
          if (t.cancelled) return finish(t, { outcome: "aborted" });
          const modeOpt = configOptions.find((o) => o?.category === "mode");
          if (modeOpt && typeof modeOpt.id === "string") await req(t, "session/set_config_option", { sessionId, configId: modeOpt.id, value: pickMode(modeOpt, curMode, cfg.modes) });
          // 工具不认这个模式就算了：照默认模式跑，批准照样问手机（bypass 档在 onPermission 里自动 allow_once），不让这一轮失败
          else await req(t, "session/set_mode", { sessionId, modeId: cfg.modes[curMode] ?? cfg.modes.edits }).catch(() => {});
          const idOf = (cat: string, dflt: string) => configOptions.find((o) => o?.category === cat && typeof o.id === "string")?.id ?? dflt;
          if (model.model) await req(t, "session/set_config_option", { sessionId, configId: idOf("model", cfg.modelConfigId ?? "model"), value: model.model });
          if (model.effort) await req(t, "session/set_config_option", { sessionId, configId: idOf("thought_level", cfg.effortConfigId ?? "thought_level"), value: model.effort });
          if (closed || turn !== t) return;
          if (t.cancelled) return finish(t, { outcome: "aborted" });
          t.prompting = true;
          if (t.prepTimer) clearTimeout(t.prepTimer);
          t.prepTimer = null;
          const res: any = await req(t, "session/prompt", { sessionId, prompt: [{ type: "text", text }] });
          // 有的工具（Grok）总结比 prompt 的返回晚到：等一会儿再收尾
          if (cfg.finalizeDelayMs) await new Promise((r) => setTimeout(r, cfg.finalizeDelayMs));
          if (closed || turn !== t) return;
          finish(t, stopOutcome(typeof res?.stopReason === "string" ? res.stopReason : ""));
        } catch (e) {
          if (closed || turn !== t) return;
          // 进程没了（请求因为连接关掉而失败时，退出原因已经先记下了）
          if (e instanceof Exited || t.gone !== null) {
            const why = e instanceof Exited ? e.message : (t.gone ?? "");
            // 还没发 prompt 就退了、stderr 里明确说没登录：按没登录处理
            if (!t.prompting && exitLooksLikeLogin(why)) return fatal(acpErrorText(cfg.tool, new AcpExitError(name, why)).text);
            for (const [id, c] of t.calls) if (acpStatus(c.status) === "running") emit(activity(t, id, c, "error"));
            return finish(t, { outcome: "failed", reason: tr(`${name} 中途退出了`, `${name} quit midway`) });
          }
          const { text, detail, login } = acpErrorText(cfg.tool, e);
          if (login) return fatal(text);
          if (t.cancelled) return finish(t, { outcome: "aborted" });
          // chats.ts 会加“出错了：”，这里只给原因
          finish(t, { outcome: "failed", reason: detail });
        }
      };

      const pump = () => {
        if (dead || closed || turn || !sessionId || !queue.length) return;
        const text = queue.shift()!;
        const t: Turn = {
          n: ++turnSeq,
          conn: {},
          link: null,
          gone: null,
          cancelled: false,
          prompting: false,
          seg: 0,
          curText: null,
          texts: new Map(),
          calls: new Map(),
          denied: new Set(),
          waiting: new Set(),
          prepTimer: null,
          loading: false,
          replayed: "",
        };
        turn = t;
        // 准备阶段（起进程到发出 prompt）卡住：关掉连接，按失败收尾，后面的消息才能接着发
        t.prepTimer = setTimeout(() => {
          t.prepTimer = null;
          if (turn !== t || t.prompting) return;
          finish(t, { outcome: "failed", reason: tr(`${name} 没有及时回应`, `${name} didn’t respond in time`) });
        }, prepTimeoutMs);
        (t.prepTimer as any).unref?.();
        void run(t, text);
      };

      // ───── 打开 ─────

      const start = async () => {
        if (!(CHAT_MODES as readonly unknown[]).includes(opts.mode)) return fatal(tr("不支持的权限模式", "Unsupported permission mode"));
        if (opts.fork) return fatal(tr(`${name} 不支持另开一份，可以直接接着聊`, `${name} can’t start a copy. Continue in the same chat instead.`));
        if (opts.resumeId) {
          // 接着聊：先不起进程，发消息时再 resume
          sessionId = opts.resumeId;
          emit({ k: "session", id: opts.resumeId });
          return pump();
        }
        // 新对话：建好会话，连接留给第一条消息
        const conn = {};
        let link: AcpLink;
        try {
          link = await connect(cfg, opts.cwd, handlersFor(conn));
        } catch (e) {
          return fatal(acpErrorText(cfg.tool, e).text);
        }
        if (closed) return closeLink(link);
        pendingLink = link;
        let gone: string | null = null;
        void link.exited.then((r) => {
          gone = r;
        });
        try {
          const res: any = await Promise.race([
            authed(link, () => link.request("session/new", { cwd: opts.cwd, mcpServers: [] }), deps.authTimeoutMs),
            link.exited.then((r) => {
              throw new AcpExitError(tr(`${name} 退出了`, `${name} exited`), r);
            }),
          ]);
          pendingLink = null;
          const id = res?.sessionId;
          if (typeof id !== "string" || !id) throw new Error(tr("没拿到会话 id", "Didn’t get a session id"));
          keepConfig(res);
          if (closed) return closeLink(link);
          sessionId = id;
          firstLink = { link, conn, gone: () => gone };
          emit({ k: "session", id });
          pump();
        } catch (e) {
          pendingLink = null;
          closeLink(link);
          if (closed) return;
          fatal(acpErrorText(cfg.tool, e).text);
        }
      };
      // 和 Codex 一样：open 先返回，事件稍后再发
      queueMicrotask(() => void start());

      const handle: AgentHandle = {
        configure(m) {
          // 空字符串表示回到电脑上的默认：之后不再设
          if (m.model !== undefined) {
            if (m.model) model.model = m.model;
            else delete model.model;
          }
          if (m.effort !== undefined) {
            if (m.effort) model.effort = m.effort;
            else delete model.effort;
          }
          if (m.mode !== undefined && (CHAT_MODES as readonly unknown[]).includes(m.mode)) {
            curMode = m.mode;
          }
        },
        send(text) {
          if (dead || closed) return;
          queue.push(text);
          pump();
        },
        interrupt() {
          const t = turn;
          if (dead || closed) return Promise.resolve();
          if (!t) {
            // 新对话还在建会话，消息排着没开始：丢掉，每条按已停止收尾，之后也不再起这一轮
            const n = queue.length;
            queue.length = 0;
            for (let i = 0; i < n; i++) emit({ k: "turnEnd", outcome: "aborted" });
            return Promise.resolve();
          }
          // 用户点了停：排着队的也不发了（和 chats.ts 收到 aborted 时丢队列一致）
          queue.length = 0;
          const wait = new Promise<void>((resolve) => {
            // 等满时限这一轮还没收尾（agent 不理 cancel、接上时卡住）：关掉这一轮的连接，按已停止收尾
            const timer = setTimeout(() => {
              if (turn === t) finish(t, { outcome: "aborted" });
              resolve();
            }, interruptWaitMs);
            (timer as any).unref?.();
            stopWaiters.push(() => {
              clearTimeout(timer);
              resolve();
            });
          });
          if (!t.cancelled) {
            t.cancelled = true;
            // 还在等手机表态的批准：按 ACP 的规矩先回 cancelled，agent 才会结束这一轮
            cancelWaiting(t);
            // 已经发出 prompt 才需要通知 agent；还在接上的，接上后自己收尾
            if (t.prompting && t.link) t.link.notify("session/cancel", { sessionId }).catch(() => {});
          }
          return wait;
        },
        close() {
          if (closed) return;
          closed = true;
          dead = true;
          queue.length = 0;
          closeLink(firstLink?.link);
          firstLink = null;
          closeLink(pendingLink);
          pendingLink = null;
          const t = turn;
          turn = null;
          if (t) {
            if (t.prepTimer) clearTimeout(t.prepTimer);
            cancelWaiting(t);
            closeLink(t.link);
          }
          releaseStop();
        },
      };
      return handle;
    },
  };
}
