// Claude Code 会话日志（~/.claude/projects/*/*.jsonl）→ 统一内部事件
import { basename } from "node:path";
import { priceFor, tierFor } from "../pricing";
import { endsWithQuestion, kindOf, type Ev, type Parsed, type ToolStatus } from "./events";

/** 来源统一成短标签：desktop / cli / ide / sdk，其余原样 */
export function entryOf(e: string | undefined) {
  if (!e) return undefined;
  if (e === "claude-desktop") return "desktop";
  if (e === "cli") return "cli";
  if (/vscode|jetbrains|ide/i.test(e)) return "ide";
  if (/^sdk/.test(e)) return "sdk";
  return e;
}

const NOT_A_PROMPT = /^\s*<(command-name|command-message|local-command|bash-input|bash-stdout|bash-stderr)/;
const END_REASONS = new Set(["end_turn", "stop_sequence", "max_tokens", "refusal"]);

function textOf(content: any): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((b) => b?.type === "text").map((b) => b.text ?? "").join("\n");
  return "";
}

/** 权限历史按"工具名"记，Bash 再细到命令的第一个词 */
export function permKeyOf(name: string, input: any) {
  if (name === "Bash" && typeof input?.command === "string") {
    const first = input.command.trim().split(/\s+/)[0] ?? "";
    return `Bash:${basename(first)}`;
  }
  return name;
}

/** 当前动作的一句话摘要（只在"详细"档发出去，发之前还会截断、遮密钥） */
function summaryOf(name: string, input: any): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  if (typeof input.command === "string") return input.command;
  if (typeof input.file_path === "string") return basename(input.file_path);
  if (typeof input.notebook_path === "string") return basename(input.notebook_path);
  if (typeof input.pattern === "string") return input.pattern;
  if (typeof input.query === "string") return input.query;
  if (typeof input.url === "string") {
    try {
      return new URL(input.url).host;
    } catch {}
  }
  if (typeof input.description === "string") return input.description;
  return undefined;
}

function cost(model: string, u: any) {
  const p = priceFor("anthropic", model);
  const cc = u.cache_creation ?? {};
  const cw1 = cc.ephemeral_1h_input_tokens ?? 0;
  const cwAll = u.cache_creation_input_tokens ?? 0;
  const cw = cc.ephemeral_5m_input_tokens ?? Math.max(0, cwAll - cw1);
  const i = u.input_tokens ?? 0;
  const o = u.output_tokens ?? 0;
  const cr = u.cache_read_input_tokens ?? 0;
  const tokens = i + o + cr + cw + cw1;
  if (!p) return { tokens, costUSD: 0 };
  const t = tierFor(p, i + cr + cwAll);
  return { tokens, costUSD: (i * t.input + o * t.output + cr * t.cacheRead + cw * t.cacheWrite + cw1 * t.input * 2) / 1e6 };
}

/**
 * 上下文窗口（token）。Claude Code 里同一个模型有两种窗口：
 * - 选了 1M 版本时，assistant 行的 requestedModel 带 "[1m]" 后缀（如 claude-opus-5-5[1m]），窗口 100 万；
 * - 不带后缀时，当前这代模型（Opus 4.6 起、Sonnet 4.6 起、Fable、Haiku 5.5）在 Claude Code 里按 50 万算：
 *   本机日志里这几个模型自动压缩前的上下文都停在 46.7 万～47.3 万（compact_boundary 的 preTokens），和 50 万减预留对得上；
 * - 更早的模型（Opus/Sonnet 4.5 及以前、Haiku 4.5）是 20 万。
 * 算出来超过窗口说明猜小了（老版本日志没有 requestedModel），升一档。
 */
export function contextWindowOf(model: string, requested?: string): number {
  if (requested && /\[1m\]$/i.test(requested)) return 1_000_000;
  const m = (requested ?? model).toLowerCase().replace(/\[.*\]$/, "");
  if (/fable|mythos/.test(m)) return 500_000;
  const v = m.match(/(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/);
  if (v) {
    if (Number(v[2]) > 100) return 200_000; // claude-3-5-sonnet-20241022 这类老名字
    const ver = Number(v[2]) + (v[3] ? Number(v[3]) / 10 : 0);
    if (v[1] === "haiku") return ver >= 5.5 ? 500_000 : 200_000;
    return ver >= 4.6 ? 500_000 : 200_000;
  }
  return 200_000;
}

export function contextPercentOf(u: any, model: string, requested?: string): number | undefined {
  const used = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
  if (!used) return undefined;
  let win = contextWindowOf(model, requested);
  if (used > win) win = used > 500_000 ? 1_000_000 : 500_000;
  return Math.min(100, Math.round((used / win) * 1000) / 10);
}

/** 工具结果的结局：被拒绝 / 报错 / 成功 */
function toolStatusOf(r: any): ToolStatus {
  const text = typeof r.content === "string" ? r.content : Array.isArray(r.content) ? r.content.map((b: any) => b?.text ?? "").join("") : "";
  if (/^The user doesn't want to proceed with this tool use|^Permission to use .* (has been )?denied/.test(text)) return "denied";
  return r.is_error === true ? "error" : "ok";
}

/** 解析一行。state 是这个文件跨行要记的东西（目前没用到，留着和 Codex 对齐） */
export function parseClaudeLine(line: string, _state: any = {}): Parsed | null {
  if (!line || line[0] !== "{") return null;
  let d: any;
  try {
    d = JSON.parse(line);
  } catch {
    return null;
  }
  const t = d.timestamp ? Date.parse(d.timestamp) : NaN;
  const has = Number.isFinite(t);
  const evs: Ev[] = [];
  const out: Parsed = { sid: d.sessionId, side: d.isSidechain === true, agentId: d.agentId, evs };

  // 会话信息：每条对话行都带 cwd、分支、来源
  if (d.cwd || d.gitBranch || d.entrypoint || d.permissionMode) {
    evs.push({ k: "meta", t: has ? t : undefined, cwd: d.cwd, branch: d.gitBranch && d.gitBranch !== "HEAD" ? d.gitBranch : undefined, entry: entryOf(d.entrypoint), permissionMode: d.permissionMode });
  }

  switch (d.type) {
    case "custom-title":
      if (d.customTitle) evs.push({ k: "meta", title: String(d.customTitle), titleRank: 2 });
      return out;
    case "ai-title":
      if (d.aiTitle) evs.push({ k: "meta", title: String(d.aiTitle), titleRank: 1 });
      return out;
    case "permission-mode":
      if (d.permissionMode) evs.push({ k: "meta", permissionMode: d.permissionMode });
      return out;
    case "relocated":
      if (d.relocatedCwd) evs.push({ k: "meta", cwd: d.relocatedCwd });
      return out;
    case "queue-operation":
      // 注意：enqueue 的 content 是用户原话，这里只拿操作类型
      if (has) evs.push({ k: "queue", t, op: String(d.operation ?? "") });
      return out;
  }
  if (!has) return out;

  if (d.type === "user") {
    const c = d.message?.content;
    const results = Array.isArray(c) ? c.filter((b: any) => b?.type === "tool_result") : [];
    if (results.length) {
      for (const r of results) evs.push({ k: "toolResult", t, id: String(r.tool_use_id ?? ""), decision: d.permissionDecision ?? undefined, status: toolStatusOf(r) });
      return out;
    }
    const text = textOf(c);
    if (text.startsWith("[Request interrupted by user")) evs.push({ k: "aborted", t, reason: "interrupted" });
    else if (d.isMeta || d.isCompactSummary || NOT_A_PROMPT.test(text)) evs.push({ k: "activity", t });
    else evs.push({ k: "prompt", t });
    return out;
  }

  if (d.type === "assistant") {
    const m = d.message ?? {};
    const msgId = m.id ?? d.requestId ?? d.uuid;
    if (m.model && m.model !== "<synthetic>") evs.push({ k: "meta", t, model: m.model });
    if (d.isApiErrorMessage || m.model === "<synthetic>") {
      if (d.error === "rate_limit" || d.apiErrorStatus === 429) evs.push({ k: "fatal", t, reason: "quota" });
      else if (d.error || d.isApiErrorMessage) evs.push({ k: "fatal", t, reason: "apiError" });
      else evs.push({ k: "activity", t });
      return out;
    }
    // 子代理的上下文和主会话无关，不算
    if (m.usage) evs.push({ k: "usage", t, id: String(msgId), ...cost(m.model ?? "", m.usage), contextPercent: d.isSidechain ? undefined : contextPercentOf(m.usage, m.model ?? "", d.requestedModel) });
    const ended = END_REASONS.has(m.stop_reason);
    let lastText = "";
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b?.type === "thinking" || b?.type === "redacted_thinking") evs.push({ k: "thinking", t, msgId });
      else if (b?.type === "text") {
        lastText = b.text ?? "";
        if (lastText.trim()) evs.push({ k: "reply", t, text: lastText.slice(0, 400) });
        if (!ended) evs.push({ k: "writing", t, msgId });
      } else if (b?.type === "tool_use" || b?.type === "server_tool_use") {
        const name = String(b.name ?? "tool");
        evs.push({ k: "toolUse", t, msgId, id: String(b.id ?? ""), name, kind: kindOf(name), summary: summaryOf(name, b.input), permKey: permKeyOf(name, b.input) });
      }
    }
    if (ended) evs.push({ k: "endTurn", t, msgId, question: lastText ? endsWithQuestion(lastText) : false });
    return out;
  }

  if (d.type === "system") {
    switch (d.subtype) {
      case "api_error":
        evs.push({ k: "apiError", t, attempt: Number(d.retryAttempt ?? 1), max: Number(d.maxRetries ?? 10), retryInMs: Number(d.retryInMs ?? 0) });
        break;
      case "compact_boundary":
        evs.push({ k: "compact", t });
        break;
      case "turn_duration":
        // 一轮彻底结束才写；stop_hook_summary 之后 stop hook 还可能让它接着干，不能当确认
        evs.push({ k: "turnEndConfirm", t });
        break;
      default:
        evs.push({ k: "activity", t });
    }
    return out;
  }

  evs.push({ k: "activity", t });
  return out;
}
