// Claude Code 驱动（设计文档第 16.2 节）：用 @anthropic-ai/claude-agent-sdk 的 query 驱动本机 claude，
// 把 SDK 的消息翻译成 AgentEvent，把 canUseTool 转成手机上的待批准。
// 任何异常都只能变成拒绝，绝不能变成同意。
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { CanUseTool, Options, PermissionResult, PermissionUpdate, Query, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { type ActionKind, CHOICE_TOOLS } from "../sessions/events";
import type { ApprovalOutcome, ChatMode } from "../types";
import type { AgentDriver, AgentEvent, AgentHandle, ToolDetail } from "./agent";
import { describeTool, looksLikeLoginError } from "./describe";
import { DETAIL_MAX, relTo, unifiedDiff } from "./detail";
import { tr } from "../i18n";

const SUMMARY_MAX = 200;
/** 回给 Claude 的：提问工具在手机上没法选，让它用文字问 */
const CHOICE_DENY = () => tr("用户在手机上，看不到选项。请直接用文字把问题和选项写出来，等用户回复。", "The user is on their phone and can’t see the options. Write the question and options as plain text, then wait for their reply.");

/** 手机上的三档 → Claude Code 的权限模式 */
const PERMISSION_MODE: Record<ChatMode, "default" | "acceptEdits" | "bypassPermissions"> = { ask: "default", edits: "acceptEdits", bypass: "bypassPermissions" };

/** 往 SDK 里喂用户消息的异步队列；end 之后再 push 直接丢掉 */
function inbox() {
  const items: SDKUserMessage[] = [];
  let wake: (() => void) | null = null;
  let done = false;
  const poke = () => {
    const w = wake;
    wake = null;
    w?.();
  };
  return {
    push(m: SDKUserMessage) {
      if (done) return;
      items.push(m);
      poke();
    },
    end() {
      done = true;
      poke();
    },
    async *[Symbol.asyncIterator](): AsyncGenerator<SDKUserMessage> {
      while (true) {
        if (items.length) {
          yield items.shift()!;
          continue;
        }
        if (done) return;
        await new Promise<void>((r) => (wake = r));
      }
    },
  };
}

/** 把 Claude Code 的报错翻成人话：迭代时的异常和 is_error 的 result 都用它 */
function humanize(msg: string): string {
  if (looksLikeLoginError(msg)) return tr("Claude Code 没登录，在电脑的终端里运行 claude 登录", "Claude Code isn’t signed in. Run claude in a terminal on your computer to sign in.");
  return tr(`Claude Code 出错了：${msg.slice(0, SUMMARY_MAX)}`, `Claude Code error: ${msg.slice(0, SUMMARY_MAX)}`);
}

export function fatalReason(e: unknown): string {
  return humanize(e instanceof Error ? e.message : String(e));
}

/**
 * "这次会话都同意"只能落成本会话里的放行规则：SDK 给的建议里可能有 setMode（比如切到全部跳过）、
 * 加目录、写进用户设置的规则，这些都超出手机上点的那一下，一律丢掉
 */
function sessionRules(suggestions: PermissionUpdate[] | undefined): PermissionUpdate[] {
  const out: PermissionUpdate[] = [];
  for (const u of suggestions ?? []) {
    if (u.type === "addRules" && u.behavior === "allow") out.push({ ...u, destination: "session" });
  }
  return out;
}

function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim().slice(0, SUMMARY_MAX);
}

type Block = { type?: string; [k: string]: unknown };

function blocks(m: unknown): Block[] {
  const content = (m as { message?: { content?: unknown } })?.message?.content;
  return Array.isArray(content) ? (content as Block[]) : [];
}

export function makeClaudeDriver(deps: {
  bin: () => string | null;
  query?: typeof sdkQuery;
  env?: Record<string, string | undefined>;
}): AgentDriver {
  const runQuery = deps.query ?? sdkQuery;

  return {
    tool: "claude",
    open({ cwd, mode, resumeId, fork, model, effort, onEvent, ask }): AgentHandle {
      let closed = false;
      const emit = (e: AgentEvent) => {
        if (closed) return;
        try {
          onEvent(e);
        } catch {}
      };

      const dead = (reason: string): AgentHandle => {
        // 等调用方拿到句柄再通知
        queueMicrotask(() => emit({ k: "fatal", reason }));
        return {
          send() {},
          async interrupt() {},
          close() {
            closed = true;
          },
        };
      };

      // mode 不认识时 permissionMode 会是 undefined，SDK 就不传 --permission-mode，claude 改用用户设置里的 defaultMode，可能是全部跳过
      if (typeof mode !== "string" || !Object.hasOwn(PERMISSION_MODE, mode)) return dead(tr("不支持的权限模式", "Unsupported permission mode"));
      const bin = deps.bin();
      if (!bin) return dead(tr("电脑上没找到 Claude Code", "Couldn’t find Claude Code on your computer"));

      const input = inbox();
      let curMode: ChatMode = mode;
      const project = cwd.split(/[\\/]/).filter(Boolean).pop();
      /** tool_use 的 id → 种类、摘要、工具名和参数，tool_result 回来时用 */
      const tools = new Map<string, { kind: ActionKind; summary: string; name: string; input: Record<string, unknown> }>();
      /** 逐字增量：当前这条消息的 id、各块下标 → 段落 id；还没等到整段消息的段落按顺序排着 */
      let msgId = "";
      let msgSeq = 0;
      const openBlocks = new Map<number, string>();
      let segs: string[] = [];
      /** 被拒绝的调用：SDK 随后会回一个 is_error 的 tool_result，不能把 denied 改成 error */
      const denied = new Set<string>();
      let interrupted = false;
      /** 已发出、还没等到 result 的轮数；大于 0 才算有一轮在跑 */
      let pending = 0;

      /** 拒绝后把主线程上的那条活动标成 denied；子代理里的调用手机上没有对应的活动，不发 */
      const markDenied = (id: string, agentID: string | undefined, kind: ActionKind, summary: string) => {
        if (agentID) return;
        denied.add(id);
        const t = tools.get(id);
        emit({ k: "activity", kind: t?.kind ?? kind, summary: t?.summary ?? summary, status: "denied", id });
      };

      const canUseTool: CanUseTool = async (tool, toolInput, opts): Promise<PermissionResult> => {
        const { kind, title, detail, target } = describeTool(tool, toolInput);
        if (CHOICE_TOOLS.has(tool)) {
          markDenied(opts.toolUseID, opts.agentID, kind, oneLine(target));
          return { behavior: "deny", message: CHOICE_DENY() };
        }
        // 全部放行下 SDK 仍可能调 canUseTool（比如某些工具或刚切模式）：提问工具上面已拒，别的直接放行
        if (curMode === "bypass") return { behavior: "allow", updatedInput: toolInput };
        let outcome: ApprovalOutcome;
        try {
          outcome = await ask({ tool, kind, title, detail, canAllowForSession: true, ...(project ? { project } : {}) });
        } catch {
          outcome = { decision: "none", reason: "offline" };
        }
        if (outcome.decision === "allow") return { behavior: "allow", updatedInput: toolInput };
        if (outcome.decision === "allowSession") {
          const rules = sessionRules(opts.suggestions);
          return { behavior: "allow", updatedInput: toolInput, ...(rules.length ? { updatedPermissions: rules } : {}) };
        }
        markDenied(opts.toolUseID, opts.agentID, kind, oneLine(target));
        return { behavior: "deny", message: outcome.decision === "deny" ? tr("用户在手机上拒绝了", "The user denied this on their phone") : tr("没有人处理这次请求", "Nobody handled this request") };
      };

      const env: Record<string, string | undefined> = { ...(deps.env ?? process.env) };
      // 从 Claude Code 会话里再起 claude 时带着它，子会话就不存日志
      delete env.CLAUDE_CODE_CHILD_SESSION;
      // 终端钩子看到它就不表态，免得和 canUseTool 重复问
      env.TOKENPET_MANAGED = "1";

      const options: Options = {
        cwd,
        pathToClaudeCodeExecutable: bin,
        // 不指定的话 SDK 用的是极简提示词，里面没有当前目录，AI 会把文件写到用户目录去
        systemPrompt: { type: "preset", preset: "claude_code" },
        settingSources: ["user", "project", "local"],
        permissionMode: PERMISSION_MODE[mode],
        // 打开后才允许使用 bypassPermissions（包括中途通过 setPermissionMode 切过去；ask/edits 下不会自动跳过）
        allowDangerouslySkipPermissions: true,
        ...(resumeId ? { resume: resumeId } : {}),
        // 分出一份新会话：原会话文件不动，新的 id 从 init 消息里拿
        ...(resumeId && fork ? { forkSession: true } : {}),
        // 模型、强度：调用方已经按白名单校验过；不带就跟电脑上平时一样
        ...(model ? { model } : {}),
        ...(effort ? { effort: effort as Options["effort"] } : {}),
        // 逐字回复要靠流式事件
        includePartialMessages: true,
        env,
        canUseTool,
      };

      let q: Query | null = null;
      try {
        q = runQuery({ prompt: input, options });
      } catch (e) {
        queueMicrotask(() => emit({ k: "fatal", reason: fatalReason(e) }));
      }

      /** 主线程的流式事件：只要文字增量，思考和工具参数的增量不要 */
      const onStream = (ev: any) => {
        if (!ev || typeof ev !== "object") return;
        if (ev.type === "message_start") {
          const id = ev.message?.id;
          msgId = typeof id === "string" && id ? id : `msg-${++msgSeq}`;
          openBlocks.clear();
        } else if (ev.type === "content_block_start") {
          const b = ev.content_block;
          if (b?.type !== "text" || typeof ev.index !== "number") return;
          const sid = `${msgId || `msg-${++msgSeq}`}#${ev.index}`;
          openBlocks.set(ev.index, sid);
          segs.push(sid);
          if (typeof b.text === "string" && b.text) emit({ k: "textDelta", id: sid, text: b.text });
        } else if (ev.type === "content_block_delta") {
          const sid = openBlocks.get(ev.index);
          const d = ev.delta;
          if (sid && d?.type === "text_delta" && typeof d.text === "string" && d.text) emit({ k: "textDelta", id: sid, text: d.text });
        } else if (ev.type === "content_block_stop") {
          openBlocks.delete(ev.index);
        }
      };

      /** 整段 assistant 消息里的文字块对上流式的段落：同一条消息里按顺序取最早那一段 */
      const takeSeg = (messageId: unknown): string | undefined => {
        if (typeof messageId !== "string" || !messageId) return undefined;
        const i = segs.findIndex((s) => s.startsWith(`${messageId}#`));
        if (i < 0) return undefined;
        return segs.splice(i, 1)[0];
      };

      const handle = (m: any) => {
        if (!m || typeof m !== "object") return;
        if (m.type === "system" && m.subtype === "init" && typeof m.session_id === "string") {
          if (typeof m.model === "string" && m.model) {
            console.log(`Claude 会话 ${m.session_id} 实际模型：${m.model}`);
            emit({ k: "model", model: m.model });
          }
          emit({ k: "session", id: m.session_id });
          return;
        }
        if (m.type === "result") {
          pending = typeof m.queued_turn_count === "number" ? m.queued_turn_count : Math.max(0, pending - 1);
          if (m.subtype === "success" && m.is_error) {
            emit({ k: "turnEnd", outcome: "failed", reason: humanize(typeof m.result === "string" && m.result ? m.result : tr("未知错误", "unknown error")) });
          } else if (m.subtype === "success") emit({ k: "turnEnd", outcome: "done" });
          else if (interrupted) emit({ k: "turnEnd", outcome: "aborted" });
          else {
            const errors = Array.isArray(m.errors) ? m.errors.filter((x: unknown) => typeof x === "string" && x) : [];
            emit({ k: "turnEnd", outcome: "failed", reason: errors.length ? errors.join("；") : String(m.subtype) });
          }
          interrupted = false;
          // 没等到整段消息的段落由 chats.ts 在 turnEnd 时按已有文字收尾
          segs = [];
          openBlocks.clear();
          return;
        }
        // 子代理内部的消息不当成 AI 的回复
        if (m.parent_tool_use_id) return;
        if (m.type === "stream_event") return onStream(m.event);
        if (m.type === "assistant") {
          for (const b of blocks(m)) {
            if (b.type === "text" && typeof b.text === "string") {
              const sid = takeSeg(m.message?.id);
              if (sid) emit({ k: "text", text: b.text, id: sid });
              else if (b.text) emit({ k: "text", text: b.text });
            } else if (b.type === "tool_use" && typeof b.id === "string" && typeof b.name === "string") {
              const inp = b.input && typeof b.input === "object" ? (b.input as Record<string, unknown>) : {};
              // 摘要只要路径 / 命令，不带 Write / Edit 的正文
              const { kind, target } = describeTool(b.name, inp);
              const summary = oneLine(target);
              tools.set(b.id, { kind, summary, name: b.name, input: inp });
              emit({ k: "activity", kind, summary, status: "running", id: b.id });
            }
          }
          return;
        }
        if (m.type === "user") {
          for (const b of blocks(m)) {
            if (b.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
            const id = b.tool_use_id;
            const t = tools.get(id);
            tools.delete(id);
            if (denied.delete(id) || !t) continue;
            const isError = b.is_error === true;
            emit({ k: "activity", kind: t.kind, summary: t.summary, status: isError ? "error" : "ok", id, ...safeDetail(() => toolDetail(t.name, t.input, b.content, isError, cwd)) });
          }
        }
      };

      if (q) {
        const it = q;
        (async () => {
          try {
            for await (const m of it) handle(m);
            if (!closed) emit({ k: "fatal", reason: tr("Claude Code 意外退出了", "Claude Code quit unexpectedly") });
          } catch (e) {
            if (!closed) emit({ k: "fatal", reason: fatalReason(e) });
          }
        })();
      }

      return {
        configure(m) {
          if (closed || !q) return;
          const it = q;
          // 中途换模型用 setModel；强度用 applyFlagSettings 的 effortLevel（只改这个会话，不写设置文件）；
          // 换权限模式用 setPermissionMode。出错只记日志，这一轮照旧用原来的
          if (m.model !== undefined) it.setModel(m.model || undefined).catch((e) => console.error("换模型出错：", fatalReason(e)));
          if (m.effort !== undefined) {
            it.applyFlagSettings({ effortLevel: (m.effort || null) as any }).catch((e) => console.error("换推理强度出错：", fatalReason(e)));
          }
          if (m.mode !== undefined && Object.hasOwn(PERMISSION_MODE, m.mode)) {
            curMode = m.mode;
            it.setPermissionMode(PERMISSION_MODE[m.mode]).catch((e) => console.error("换权限模式出错：", fatalReason(e)));
          }
        },
        send(text: string) {
          if (closed) return;
          pending++;
          // 手机上打的字就是人的输入
          input.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "", origin: { kind: "human" } });
        },
        async interrupt() {
          if (closed || !q) return;
          // 空闲时打断不算数，免得下一轮的失败被归成"已停止"
          if (pending > 0) interrupted = true;
          try {
            await q.interrupt();
          } catch {}
        },
        close() {
          if (closed) return;
          closed = true;
          input.end();
          try {
            q?.close();
          } catch {}
        },
      };
    },
  };
}

/** 详情只是锦上添花：算出错就不带，不能连累状态更新和整个会话 */
function safeDetail(f: () => ToolDetail): ToolDetail {
  try {
    return f();
  } catch {
    return {};
  }
}

/** tool_result 的 content：字符串，或文字 / 图片块的数组 */
export function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const b of content as Block[]) {
    if (b?.type === "text" && typeof b.text === "string") parts.push(b.text);
    else if (b?.type === "image") parts.push(tr("[图片]", "[image]"));
  }
  return parts.join("\n");
}

const SHELL_TOOLS = new Set(["Bash", "BashOutput"]);
const SEARCH_TOOLS = new Set(["Grep", "Glob", "LS"]);
const WEB_TOOLS = new Set(["WebFetch", "WebSearch"]);

const s = (v: unknown) => (typeof v === "string" ? v : "");

/** Edit / MultiEdit / Write 的 diff：从调用参数里的旧文字、新文字自己算 */
export function editDiff(name: string, input: Record<string, unknown>, cwd: string): string | null {
  const path = s(input.file_path) || s(input.path);
  if (!path) return null;
  const rel = relTo(cwd, path);
  if (name === "Write") return unifiedDiff(rel, "", s(input.content), "add");
  if (name === "Edit") return unifiedDiff(rel, s(input.old_string), s(input.new_string));
  if (name === "MultiEdit" && Array.isArray(input.edits)) {
    const parts = (input.edits as Record<string, unknown>[]).map((e) => unifiedDiff(rel, s(e?.old_string), s(e?.new_string)));
    // 只留第一个文件头，后面的块接着往下排
    return [parts[0], ...parts.slice(1).map((p) => p.split("\n").slice(2).join("\n"))].filter(Boolean).join("\n");
  }
  return null;
}

/** 工具结果 → detail。出错的一律当输出给报错原文；命令的退出码从 "Exit code N" 那行取 */
export function toolDetail(name: string, input: Record<string, unknown>, content: unknown, isError: boolean, cwd: string): ToolDetail {
  let text = resultText(content).replace(/<\/?tool_use_error>/g, "");
  if (SHELL_TOOLS.has(name)) {
    let exitCode: number | undefined = isError ? undefined : 0;
    const m = /^Exit code (\d+)\r?\n?/.exec(text);
    if (m) {
      exitCode = Number(m[1]);
      text = text.slice(m[0].length);
    }
    return { detail: text, detailKind: "output", detailMax: DETAIL_MAX.output, ...(exitCode !== undefined ? { exitCode } : {}) };
  }
  if (isError) return text ? { detail: text, detailKind: "output", detailMax: DETAIL_MAX.output } : {};
  const diff = editDiff(name, input, cwd);
  if (diff !== null) return { detail: diff, detailKind: "diff", detailMax: DETAIL_MAX.diff };
  if (!text) return {};
  const max = name === "Read" ? DETAIL_MAX.read : SEARCH_TOOLS.has(name) ? DETAIL_MAX.search : WEB_TOOLS.has(name) ? DETAIL_MAX.web : DETAIL_MAX.other;
  return { detail: text, detailKind: "text", detailMax: max };
}
