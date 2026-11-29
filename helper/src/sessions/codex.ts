// Codex 会话日志（~/.codex/sessions/**/rollout-*.jsonl）→ 统一内部事件
// 只有 session_meta 那行带会话 id，后面的行靠 state.sid 认会话
import { basename } from "node:path";
import { priceFor, tierFor } from "../pricing";
import { kindOf, type Ev, type Parsed, type ToolStatus } from "./events";

const ENTRY: Record<string, string> = { "Codex Desktop": "desktop", "codex-tui": "cli", codex_exec: "exec", "Claude Code": "claude-plugin" };

function strArg(src: string, key: string): string | undefined {
  // JS 调用里的 key:"..." / key:`...` / key:'...'
  const m = src.match(new RegExp(`${key}\\s*:\\s*(["'\`])((?:\\\\.|(?!\\1)[\\s\\S])*)\\1`));
  if (!m) return undefined;
  return m[2].replace(/\\n/g, "\n").replace(/\\(["'`\\])/g, "$1");
}

/** custom_tool_call 的 input 是一段 JS，里面才是真正调的工具 */
export function describeExec(input: string): { name: string; summary?: string; runningSummary?: string } {
  const runningSummary = /update_running_summary/.test(input) ? strArg(input.slice(input.indexOf("update_running_summary")), "summary") : undefined;
  if (/\bexec_command\s*\(/.test(input)) return { name: "exec_command", summary: strArg(input.slice(input.search(/\bexec_command\s*\(/)), "cmd"), runningSummary };
  if (/apply_patch/.test(input)) {
    const f = input.match(/\*\*\* (?:Update|Add|Delete) File: ([^\n\\]+)/);
    return { name: "apply_patch", summary: f ? basename(f[1].trim()) : undefined, runningSummary };
  }
  if (/web[._]search|search_query/.test(input)) return { name: "web.search", summary: strArg(input, "q") ?? strArg(input, "query"), runningSummary };
  const t = input.match(/tools\.([A-Za-z0-9_]+)\s*\(/g)?.map((x) => x.slice(6, -1).trim()).filter((n) => n !== "update_running_summary");
  return { name: t?.[0] ?? (runningSummary ? "update_running_summary" : "exec"), runningSummary };
}

function cost(model: string, u: any) {
  const input = u.input_tokens ?? 0;
  const cached = u.cached_input_tokens ?? 0;
  const cw = u.cache_write_input_tokens ?? 0;
  const o = u.output_tokens ?? 0;
  const tokens = input + o;
  const p = priceFor("openai", model);
  if (!p) return { tokens, costUSD: 0 };
  const t = tierFor(p, input);
  return { tokens, costUSD: (Math.max(0, input - cached - cw) * t.input + o * t.output + cached * t.cacheRead + cw * t.cacheWrite) / 1e6 };
}

/**
 * Codex 的出错信息（openai/codex 的 codex-rs/protocol/src/protocol.rs）：
 * - ErrorEvent { message, codex_error_info }，codex_error_info 按 snake_case 序列化，
 *   不带参数的是字符串（"usage_limit_exceeded"），带参数的是单键对象（{"http_connection_failed":{...}}）。
 * - 现在的 rollout 不落盘 event_msg/error 和 event_msg/stream_error（codex-rs/rollout/src/policy.rs 把它们列为"临时事件"），
 *   出错只体现在 task_complete / turn_aborted 的 error 字段上。老版本的 rollout 里可能还有独立的 error / stream_error 行，一并认。
 * - thread_rollback_failed、active_turn_not_steerable 不影响本轮结局（ErrorEvent::affects_turn_status）。
 */
const NOT_FATAL = new Set(["thread_rollback_failed", "active_turn_not_steerable"]);
const QUOTA = new Set(["usage_limit_exceeded", "api_key_spend_limit_exceeded", "project_spend_limit_exceeded", "organization_spend_limit_exceeded", "rate_limit_exceeded", "session_budget_exceeded"]);

export function errorKindOf(info: any): string | undefined {
  if (typeof info === "string") return info;
  if (info && typeof info === "object") return Object.keys(info)[0];
  return undefined;
}

/** 这个 ErrorEvent 让本轮算出错了吗；算的话是额度用完还是接口报错 */
export function fatalOf(err: any): "quota" | "apiError" | null {
  if (!err || typeof err !== "object") return null;
  const kind = errorKindOf(err.codex_error_info);
  if (kind && NOT_FATAL.has(kind)) return null;
  return kind && QUOTA.has(kind) ? "quota" : "apiError";
}

/** 工具输出 → 结局。exec 的输出开头是 "Script completed" / "Script failed"，跑命令的结果里带 exit_code */
export function codexToolStatus(output: any): ToolStatus {
  const text = typeof output === "string" ? output : Array.isArray(output) ? output.map((b: any) => b?.text ?? "").join("\n") : JSON.stringify(output ?? "");
  const head = text.slice(0, 2000);
  if (/rejected by (the )?user|denied by (the )?user|user (rejected|denied)|approval (was )?denied/i.test(head)) return "denied";
  if (/^\s*(Script failed|unsupported custom tool call)/.test(head)) return "error";
  const code = head.match(/\\?"exit_code\\?"\s*:\s*(-?\d+)|Process exited with code (-?\d+)|Exit code:? (-?\d+)/);
  if (code && Number(code[1] ?? code[2] ?? code[3]) !== 0) return "error";
  return "ok";
}

function replyText(content: any): string {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content.filter((b: any) => b?.type === "output_text" || b?.type === "Text" || b?.type === "text").map((b: any) => b.text ?? "").join("\n");
}

export function parseCodexLine(line: string, state: any = {}): Parsed | null {
  if (!line || line[0] !== "{") return null;
  let d: any;
  try {
    d = JSON.parse(line);
  } catch {
    return null;
  }
  const t = d.timestamp ? Date.parse(d.timestamp) : NaN;
  if (!Number.isFinite(t)) return null;
  const p = d.payload ?? {};
  const evs: Ev[] = [];

  if (d.type === "session_meta") {
    // 子代理的文件：session_id 是父会话的，id 是自己的线程；开头还会再抄一行父会话的 session_meta，所以第一次认定后就不改
    if (state.sid === undefined) {
      state.sid = p.session_id ?? p.id;
      if (p.thread_source === "subagent" || p.source?.subagent) state.agent = p.id ?? "subagent";
    }
    if (state.agent) return { sid: state.sid, side: true, agentId: state.agent, evs: [{ k: "activity", t }] };
    evs.push({ k: "meta", t, cwd: p.cwd, entry: ENTRY[p.originator] ?? (p.originator ? String(p.originator).toLowerCase() : undefined), branch: p.git?.branch });
    return { sid: state.sid, evs };
  }
  const out: Parsed = state.agent ? { sid: state.sid, side: true, agentId: state.agent, evs } : { sid: state.sid, evs };

  if (d.type === "turn_context") {
    state.model = p.model ?? state.model;
    evs.push({ k: "meta", t, cwd: p.cwd, model: p.model, approvalNever: p.approval_policy === "never" });
    return out;
  }

  if (d.type === "event_msg") {
    switch (p.type) {
      case "task_started":
        if (p.model_context_window) state.ctxWindow = p.model_context_window;
        evs.push({ k: "prompt", t });
        break;
      case "task_complete":
      case "turn_complete": {
        if (typeof p.last_agent_message === "string" && p.last_agent_message.trim()) evs.push({ k: "reply", t, text: p.last_agent_message.slice(0, 400) });
        const fatal = fatalOf(p.error);
        evs.push(fatal ? { k: "fatal", t, reason: fatal } : { k: "complete", t });
        break;
      }
      case "turn_aborted": {
        // 用户中断的照旧算终止；带着错误被打断的（不是用户按的）算出错
        const fatal = p.reason !== "interrupted" ? fatalOf(p.error) : null;
        evs.push(fatal ? { k: "fatal", t, reason: fatal } : { k: "aborted", t, reason: String(p.reason ?? "aborted") });
        break;
      }
      case "error": {
        const fatal = fatalOf(p);
        evs.push(fatal ? { k: "fatal", t, reason: fatal } : { k: "activity", t });
        break;
      }
      case "stream_error":
        // 流断了、正在退避重试
        evs.push({ k: "apiError", t, attempt: 1, max: 1, retryInMs: 0 });
        break;
      case "token_count": {
        const info = p.info;
        const u = info?.last_token_usage;
        const total = info?.total_token_usage?.total_tokens;
        if (!u || total === undefined || total === state.lastTotal) {
          evs.push({ k: "activity", t });
          break;
        }
        state.lastTotal = total;
        const win = info.model_context_window ?? state.ctxWindow;
        evs.push({ k: "usage", t, id: `${d.timestamp}|${total}`, ...cost(state.model ?? "", u), contextPercent: win ? Math.min(100, Math.round(((u.input_tokens ?? 0) / win) * 1000) / 10) : undefined });
        break;
      }
      case "item_completed": {
        const it = p.item ?? {};
        if (it.type === "AgentMessage") {
          evs.push({ k: "writing", t });
          const text = replyText(it.content);
          if (text.trim()) evs.push({ k: "reply", t, text: text.slice(0, 400) });
        }
        else if (it.type === "Reasoning") evs.push({ k: "thinking", t });
        else if (it.type === "McpToolCall" && it.tool === "update_running_summary" && it.arguments?.summary) evs.push({ k: "meta", t, title: String(it.arguments.summary), titleRank: 2 });
        else evs.push({ k: "activity", t });
        break;
      }
      default:
        evs.push({ k: "activity", t });
    }
    return out;
  }

  if (d.type === "response_item") {
    switch (p.type) {
      case "reasoning":
        evs.push({ k: "thinking", t });
        break;
      case "message":
        if (p.role === "assistant") {
          evs.push({ k: "writing", t });
          const text = replyText(p.content);
          if (text.trim()) evs.push({ k: "reply", t, text: text.slice(0, 400) });
        } else evs.push({ k: "activity", t });
        break;
      case "custom_tool_call":
      case "function_call": {
        const input = typeof p.input === "string" ? p.input : typeof p.arguments === "string" ? p.arguments : "";
        let name = String(p.name ?? "tool");
        let summary: string | undefined;
        if (p.type === "custom_tool_call" && name === "exec") {
          const x = describeExec(input);
          name = x.name;
          summary = x.summary;
          if (x.runningSummary) evs.push({ k: "meta", t, title: x.runningSummary, titleRank: 2 });
        } else {
          if (p.namespace) name = `${p.namespace}__${name}`;
          try {
            const a = JSON.parse(input);
            summary = a.title ?? a.cmd ?? a.command ?? a.query;
            if (Array.isArray(summary)) summary = summary.join(" ");
          } catch {}
        }
        evs.push({ k: "toolUse", t, id: String(p.call_id ?? p.id ?? ""), name, kind: kindOf(name), summary: typeof summary === "string" ? summary : undefined, permKey: name });
        break;
      }
      case "custom_tool_call_output":
      case "function_call_output":
        evs.push({ k: "toolResult", t, id: String(p.call_id ?? ""), status: codexToolStatus(p.output) });
        break;
      default:
        evs.push({ k: "activity", t });
    }
    return out;
  }

  evs.push({ k: "activity", t });
  return out;
}
