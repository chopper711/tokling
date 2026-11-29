// 解析器产出的统一内部事件：Claude、Codex 两家日志翻译成这一套，交给同一个状态机
import type { Session } from "../types";

export type ActionKind = NonNullable<Session["action"]>["kind"];

export type Ev =
  | {
      k: "meta";
      t?: number;
      cwd?: string;
      branch?: string;
      entry?: string;
      model?: string;
      permissionMode?: string;
      /** Codex：approval_policy 是 never，永远不会停下来等批准 */
      approvalNever?: boolean;
      title?: string;
      titleRank?: number; // 2 = 用户/工具明写的标题，1 = AI 自动起的
    }
  | { k: "prompt"; t: number } // 新的一轮（用户发话 / task_started）
  | { k: "thinking"; t: number; msgId?: string }
  | { k: "writing"; t: number; msgId?: string }
  | { k: "toolUse"; t: number; msgId?: string; id: string; name: string; kind: ActionKind; summary?: string; permKey: string }
  | { k: "toolResult"; t: number; id: string; decision?: { decision?: string; source?: string }; status?: ToolStatus }
  | { k: "endTurn"; t: number; msgId?: string; question: boolean } // Claude end_turn，等 3 秒再确认完成
  | { k: "turnEndConfirm"; t: number } // stop_hook_summary / turn_duration：一轮确实结束了
  | { k: "complete"; t: number } // Codex task_complete
  | { k: "aborted"; t: number; reason: string }
  | { k: "apiError"; t: number; attempt: number; max: number; retryInMs: number }
  | { k: "fatal"; t: number; reason: "quota" | "apiError" }
  | { k: "compact"; t: number }
  | { k: "queue"; t: number; op: string }
  | { k: "usage"; t: number; id: string; tokens: number; costUSD: number; contextPercent?: number }
  | { k: "reply"; t: number; text: string } // 一段回复正文：只在内存里留开头，"详细"档才发出去
  | { k: "activity"; t: number };

/** 工具调用的结局：ok 成功、error 报错、denied 被拒绝（人工或规则） */
export type ToolStatus = "ok" | "error" | "denied";

/** 一行日志解析出来的东西 */
export interface Parsed {
  sid?: string; // 会话 id
  side?: boolean; // 子代理（isSidechain）
  agentId?: string;
  evs: Ev[];
}

const READ = new Set(["Read", "NotebookRead", "ImageView", "view_image", "BashOutput", "TaskOutput"]);
const EDIT = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "apply_patch"]);
const SHELL = new Set(["Bash", "KillShell", "exec_command", "shell", "local_shell", "write_stdin"]);
const SEARCH = new Set(["Grep", "Glob", "LS", "ToolSearch"]);
const WEB = new Set(["WebSearch", "WebFetch", "web.search", "web_search"]);
const AGENT = new Set(["Agent", "Task"]);

export function kindOf(name: string): ActionKind {
  if (READ.has(name)) return "read";
  if (EDIT.has(name)) return "edit";
  if (SHELL.has(name)) return "shell";
  if (SEARCH.has(name)) return "search";
  if (WEB.has(name) || /chrome|browser/i.test(name)) return "web";
  if (AGENT.has(name)) return "agent";
  return "other";
}

/** 等你选择的工具：发出去没结果就是在等人 */
export const CHOICE_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);

/** 只读、不需要批准的工具（规则 5）：超过 8 秒没结果也判"在跑" */
export const NO_PERMISSION_TOOLS = new Set([
  ...READ, ...SEARCH, "WebSearch", "TodoWrite", "TaskCreate", "TaskUpdate", "TaskList", "TaskGet", "TaskStop",
  "Skill", "SendMessage", "Monitor", "EnterPlanMode",
]);

export function endsWithQuestion(text: string) {
  return /[?？]\s*$/.test(text.trim());
}
