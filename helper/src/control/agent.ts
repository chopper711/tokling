// Claude Code 和 Codex 两家驱动共用的接口（设计文档第 16.2 节）。
// 驱动只管把各家的 SDK / 子进程翻译成下面这几种事件；会话表、聊天记录、并发上限在 chats.ts。
// 对话第二版加了逐字增量和工具详情（.superpowers/sdd/2026-11-26-chat-v2/contract.md），
// 第三版加了模型、强度和接着聊电脑上的会话（contract-2.md）。
import type { ActionKind, Approval, ApprovalOutcome, ChatMode, DetailKind, Tool } from "../types";

/** 工具调用的完整内容。detail 是原文（路径没替换、没截断），chats.ts 统一处理；detailMax 是这类工具的上限 */
export interface ToolDetail {
  detail?: string;
  detailKind?: DetailKind;
  detailMax?: number;
  exitCode?: number;
  durationMs?: number;
}

export type AgentEvent =
  | { k: "session"; id: string } // 拿到了会话 id（Claude 的 session_id / Codex 的 threadId）
  /** AI 的一段回复。id 和之前的 textDelta 对上时就是那一段的最终版（以这里的全文为准）；没有 id 是一整段直接给 */
  | { k: "text"; text: string; id?: string }
  /** 逐字增量：往 id 那一段后面接 text。段落以同 id 的 text 结束；一轮结束还没等到的，按已有文字收尾 */
  | { k: "textDelta"; id: string; text: string }
  | ({ k: "activity"; kind: ActionKind; summary: string; status: "running" | "ok" | "error" | "denied"; id: string } & ToolDetail)
  /** 运行中工具的输出增量（stdout、stderr 按到达顺序），往同 id 的 activity 的 detail 后面接 */
  | { k: "toolOutput"; id: string; text: string }
  | { k: "turnEnd"; outcome: "done" | "aborted" | "failed"; reason?: string }
  /** 进程没了、没登录等，会话不能继续。locked：电脑上正开着这个对话，Codex 的写锁被别人占着（对话第四版） */
  | { k: "fatal"; reason: string; locked?: boolean }
  /** AI 实际在用的模型（1.1.2，Claude 的 system/init 里的 model）；手机按它显示“跟电脑上一样（Opus 5.5）” */
  | { k: "model"; model: string };

/** 模型和推理强度；不带的字段就不往 SDK / turn/start 里传，跟电脑上平时一样。
 *  mode 是批准模式（1.1.2 起可以中途换），configure 里带了就换 */
export interface AgentModel {
  model?: string;
  effort?: string;
  mode?: ChatMode;
}

export interface AgentHandle {
  send(text: string): void;
  /** 换模型、强度、批准模式，下一条消息起生效（对话第三版；mode 是 1.1.2 加的）；驱动不支持就不实现 */
  configure?(m: AgentModel): void;
  interrupt(): Promise<void>;
  close(): void;
}

export interface AgentDriver {
  tool: Tool;
  /** resumeId 有值就接着聊；fork 为真时从 resumeId 分出一份新会话接着聊，原会话不动。ask 回调用来要批准，返回结局 */
  open(opts: {
    cwd: string;
    mode: ChatMode;
    resumeId?: string;
    fork?: boolean;
    model?: string;
    effort?: string;
    onEvent: (e: AgentEvent) => void;
    ask: (a: Omit<Approval, "id" | "createdAt" | "expiresAt" | "sessionKey" | "source">) => Promise<ApprovalOutcome>;
  }): AgentHandle;
}
