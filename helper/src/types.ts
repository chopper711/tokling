// 小助手发给手机的快照格式。iOS 端 Models.swift 与这里一一对应，改字段要两边一起改。

export type ProviderKind = "subscription" | "balance";
export type ProviderStatus = "ok" | "error" | "notConfigured" | "disabled"; // disabled：用户在手机上关掉了，不取数

/** 一个额度窗口，比如 5 小时、每周 */
export interface QuotaWindow {
  id: string;
  label: string; // 给人看的名字："5 小时" "本周" "Gemini 本周"
  usedPercent: number; // 0~100
  resetsAt: string | null; // ISO 时间
  windowMinutes: number | null;
}

export interface TokenTotals {
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUSD: number; // 按 API 标价估算
}

export interface DailyUsage {
  date: string; // YYYY-MM-DD，本地时区
  tokens: number;
  costUSD: number;
}

export interface UsageSummary {
  today: TokenTotals;
  last30d: TokenTotals;
  daily: DailyUsage[]; // 最近 30 天，按日期升序，没用的日子也有一条 0
  topModels: { model: string; tokens: number; costUSD: number }[];
  unpricedModels: string[]; // 价格表里找不到的模型，费用里没算
}

export interface Balance {
  amount: number;
  currency: string; // CNY / USD
  detail?: string; // 比如 "充值 80 + 赠送 20"
  /** 小助手每次查余额都记一笔，余额减少的部分加起来就是花掉的（充值造成的增加不算） */
  spentToday?: number;
  spent30d?: number;
  /** 从第一次记到余额算起的天数，不满 30 天时 spent30d 只是这几天的 */
  trackedDays?: number;
}

export interface ProviderSnapshot {
  id: string; // codex / claude / antigravity / deepseek / kimi / kimi-code
  name: string;
  kind: ProviderKind;
  status: ProviderStatus;
  error?: string;
  /** 额度不是刚取的（比如接口限流时沿用上一次的），给手机显示一行说明 */
  note?: string;
  plan?: string; // "Plus" "Max 5x"
  monthlyPriceUSD?: number; // 订阅月费
  windows: QuotaWindow[];
  balance?: Balance;
  usage?: UsageSummary;
  updatedAt: string;
  /** 额度（进度条）最后一次真正拉到的时间。这次没拉到时沿用旧数据，这个时间就不变 */
  quotaUpdatedAt?: string;
  /** 数据是怎么来的，比如 "DeepSeek 官方余额接口 · Key 来自 DeepSeek Harness" */
  source?: string;
}

export interface Snapshot {
  version: 1;
  generatedAt: string;
  host: { id: string; name: string };
  providers: ProviderSnapshot[];
  /** 电脑多久自动拉一次（分钟） */
  refreshMinutes?: number;
  /** 现在实际的刷新间隔：电脑上有 AI 在干活时会比 refreshMinutes 短 */
  activeRefreshMinutes?: number;
  /** 各家官方状态页的检测结果（小助手每 5 分钟查一次） */
  serviceStatus?: import("./status").ServiceStatus[];
  /** 小助手自己的版本号，比如 "0.2.0"。旧版小助手没有这个字段 */
  helperVersion?: string;
  /** 小助手有新版本时才有 */
  helperUpdate?: import("./update").HelperUpdate;
  /** 只在手动刷新的回复里有：哪些拉到了新数据，哪些还在用旧的 */
  refresh?: { fresh: string[]; stale: string[] };
  /** 今天花得最多的 3 个项目（按 costUSD 降序），遵守内容档位：tool 档换成"项目 A/B/C" */
  topProjectsToday?: ProjectBrief[];
  totals: {
    last30dCostUSD: number; // 有本地日志的订阅服务，按 API 标价估算的合计
    subscriptionUSD: number; // 这些服务的月费合计
    savedUSD: number; // 两者之差，负数表示还没回本
    todayTokens: number;
    todayCostUSD: number;
  };
}

export interface ProjectBrief {
  name: string;
  tokens: number;
  costUSD: number;
}

// ───────── 按项目统计花费：GET /v1/insights?days=1|7|30 ─────────
// iOS 端照这个格式解码，字段名不要改。

export interface InsightsProject extends ProjectBrief {
  name: string; // 项目文件夹名；日志里没有 cwd 的记成"未知项目"，排在 20 名以后的合并成"其他"
  tools: { tool: UsageTool; tokens: number; costUSD: number }[];
  lastAt: string; // 最后一次用到的时间
}

export interface Insights {
  days: number;
  generatedAt: string;
  totals: { tokens: number; costUSD: number };
  projects: InsightsProject[]; // 按 costUSD 降序，最多 20 条
  /** days=1：今天 0 点到现在每小时一格；7/30：每天一格。at 是这一格开始的时间 */
  buckets: { at: string; tokens: number; costUSD: number }[];
  models: { model: string; tokens: number; costUSD: number }[]; // 按费用降序，最多 8 个
}

// ───────── 额度历史：GET /v1/history/quota?provider=&window= ─────────

export interface QuotaHistory {
  provider: string;
  window: { id: string; label: string; windowMinutes?: number; resetsAt?: string; usedPercent: number }; // 当前值，取自最新快照
  samples: { at: string; usedPercent: number; resetsAt?: string }[]; // 最近 35 天，时间升序
}

export function emptyTotals(): TokenTotals {
  return { tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUSD: 0 };
}

// ───────── AI 会话状态（设计文档 2026-11-25-session-state-design.md 第 10.3 节）─────────
// iOS 端照这个格式解码，字段名不要改。

/** 工具 id，合法的都在登记表里（control/registry.ts） */
export type Tool = string;
/** 登记表里的全部工具，顺序即手机上的顺序 */
export const TOOLS: readonly Tool[] = TOOL_IDS;
/** 给人看的工具名 */
export const TOOL_NAME: Record<Tool, string> = TOOL_NAMES;
/** 统计用量的工具：和遥控的工具是同一批 */
export type UsageTool = Tool;
export type State = "working" | "needsAction" | "failed" | "stalled" | "idle" | "gone";
export type Phase = "thinking" | "tool" | "writing" | "compacting" | "retrying" | "subagent";
export type Need = "permission" | "choice" | "reply";
export type Outcome = "done" | "aborted" | "failed";
export type Confidence = "high" | "guess"; // guess 的界面上要写"可能"
export type ContentLevel = "tool" | "project" | "detail";

export interface Session {
  key: string; // "claude:<sessionId>"
  tool: Tool;
  entry?: string; // 来源：终端 / 桌面版 / IDE
  project?: string; // 文件夹名；"只显示工具"档不发
  title?: string; // 仅"详细"档
  branch?: string;
  model?: string;
  state: State;
  phase?: Phase;
  need?: Need;
  confidence: Confidence;
  source: "log" | "infer"; // log 是日志里明写的，infer 是推断的
  action?: {
    kind: "read" | "edit" | "shell" | "search" | "web" | "agent" | "other";
    name: string; // 工具名
    summary?: string; // 命令摘要，仅"详细"档，已遮密钥
    startedAt: string;
  };
  turn?: {
    startedAt: string;
    tokens: number;
    costUSD: number;
    toolCalls: number;
    subagents: number;
    queued: number; // 排队中的后续指令
  };
  last?: {
    outcome: Outcome;
    endedAt: string;
    durationSec: number;
    tokens: number;
    reason?: string; // "interrupted" / "额度用完" …
  };
  contextPercent?: number; // 上下文占用
  updatedAt: string;
  acked?: boolean;
}

export type SessionEventType =
  | "started" | "progress" | "needsAction" | "resolved" | "done"
  | "aborted" | "failed" | "stalled" | "resumed" | "ended";

export interface SessionEvent {
  seq: number;
  at: string;
  key: string;
  type: SessionEventType;
  replayed?: boolean; // 重建出来的，不提醒
  quiet?: boolean; // 短任务，只给眼睛小反应
  session: Session; // 事件发生后的会话全貌
}

export interface SessionsState {
  version: 1;
  now: string; // 小助手的当前时间，手机拿来对表
  seq: number;
  contentLevel: ContentLevel;
  sessions: Session[];
  today: {
    turnsDone: number;
    turnsAborted: number;
    workSec: number; // AI 累计干活时长
    longestTurnSec: number;
  };
}

/** 会话详情里的一条工具调用（本轮，最多最近 50 条） */
export interface TimelineItem {
  at: string; // 工具调用发出的时间
  kind: "read" | "edit" | "shell" | "search" | "web" | "agent" | "other";
  name: string; // 工具名
  summary?: string; // 命令摘要 / 文件名，仅"详细"档，已遮密钥
  durationSec?: number; // 有结果了才有
  status: "running" | "ok" | "error" | "denied";
}

/** GET /v1/sessions/:key 的回复 */
export interface SessionDetail {
  session: Session;
  timeline: TimelineItem[];
  lastReply?: string; // 最后一条回复的开头 80 字，仅"详细"档
}

/** 一条待批准的工具调用，推给手机（iOS 照这个解码） */
export interface Approval {
  id: string;
  sessionKey: string;
  source: "managed" | "hook";
  tool: string;
  kind: NonNullable<Session["action"]>["kind"];
  title: string;
  detail: string;
  choices?: { question: string; options: string[] }[];
  canAllowForSession: boolean;
  project?: string;
  createdAt: string;
  expiresAt?: string;
  quiet?: boolean;
}
export type ApprovalDecision = "allow" | "deny" | "allowSession";
/** 一条待批准的结局。none = 不表态（超时、撤销、别处处理了） */
export type ApprovalOutcome =
  | { decision: ApprovalDecision; by: string /* 设备 id */ }
  | { decision: "none"; reason: "timeout" | "withdrawn" | "elsewhere" | "offline" };
/** /v1/control/* 错误回复里机器可读的 code；中文 error 只给人看 */
export type ControlErrorCode =
  | "unpaired" // 401：没带令牌或令牌不对；403：令牌对、但配置里已经没有这台手机。都要重新配对
  | "notGranted" // 403：还没获准遥控（或被收回了），要重新申请
  | "notEnabled" // 409：电脑上没打开遥控总开关
  | "badEnvelope" // 401：信封格式不对、解不开
  | "expired" // 401：信封时间和电脑差太多
  | "replay" // 401：同一个信封发了两次
  | "busy" // 429：电脑上已经有一个申请在等确认；或者电脑上已经有 3 个对话在跑
  | "cooldown" // 429：刚被拒绝或超时，过一会儿再申请
  | "notFound" // 404
  | "badRequest" // 400
  | "scopeTooLow" // 403：这台手机只获准批准操作，要用对话得在电脑上再确认一次（申请 full）
  | "rateLimited" // 429：发起会话或发消息太频繁
  | "agentFailed" // 502：电脑上的 AI 没起来（驱动报错、没登录、超时拿不到会话 id）
  | "sessionOpen"; // 409：电脑上正开着这个会话（第四版起只在 Codex 撞上写锁时回），可以重试或带 fork: true 另开一份
export type ControlEvent =
  | { seq: number; type: "approval"; op: "add"; approval: Approval }
  | {
      seq: number;
      type: "approval";
      op: "remove";
      id: string;
      reason: "allowed" | "denied" | "timeout" | "withdrawn" | "elsewhere" | "offline";
    }
  | { seq: number; type: "control"; enabled: boolean; granted: boolean }
  // 下面两种只发给授权范围是 full 的设备
  | { seq: number; type: "chat"; key: string; item: ChatItem }
  // mode、activeModel、activeModelName、modelMismatch 是 1.1.2 加的，可选，旧手机忽略；modelMismatch 为 null 表示清掉
  | { seq: number; type: "chatState"; key: string; running: boolean; title?: string; mode?: ChatMode; activeModel?: string; activeModelName?: string; modelMismatch?: ModelMismatch | null };

// ───────── 手机发起的对话（设计文档 2026-11-26-remote-control-design.md 第 16 节）─────────

/** 手机获准的范围：approve 只能批准操作；full 还能发起对话、看到 AI 的全部回复 */
export type ControlScope = "approve" | "full";
/** 工具调用的类别，定义在会话追踪那边，这里转出去给对话相关的类型用 */
import { TOOL_IDS, TOOL_NAMES } from "./control/registry";
import type { ActionKind } from "./sessions/events";
export type { ActionKind };
/** 每一步都问我 / 改文件不用问 / 全部放行（1.1.2 起，等同 Claude Code 的 Bypass Permissions，手机看 caps 里的 bypassMode 才显示） */
export type ChatMode = "ask" | "edits" | "bypass";
export const CHAT_MODES: readonly ChatMode[] = ["ask", "edits", "bypass"];

/** 托管会话的一条聊天记录 */
export interface ChatItem {
  n: number; // 会话内从 1 递增
  at: string;
  role: "user" | "assistant" | "activity" | "system";
  text: string; // activity 是"读了 / 改了 / 跑了 …"的那一行；system 是"已停止""出错了：…"
  kind?: ActionKind; // 仅 activity
  status?: "running" | "ok" | "error" | "denied" | "failed"; // activity：同一个工具调用状态变化时发同一个 n 的新版本；user 只会是 failed（没发出去）
  clientMsgId?: string; // 仅 user
  // ── 对话第二版（.superpowers/sdd/2026-11-26-chat-v2/contract.md），全部可选，旧手机忽略 ──
  streaming?: boolean; // 仅 assistant：这段回复还在往外吐，text 是目前为止的全文；结束的那一版不带
  detail?: string; // 仅 activity：工具的完整内容（命令输出 / diff / 读到的内容）
  detailKind?: DetailKind;
  detailTruncated?: boolean; // detail 被截过
  exitCode?: number; // 仅命令类 activity，结束后有
  durationMs?: number; // 仅 activity，结束后有
  // ── 对话第四版（.superpowers/sdd/2026-11-26-chat-v2/contract-3.md）──
  failReason?: "locked"; // 仅 status 为 failed 的 user：电脑上正开着这个对话（Codex 的写锁）
}

/** 电脑上的会话是用什么开的（对话第四版）：终端、桌面端、编辑器里的插件，认不出就是 unknown */
export type PcClient = "terminal" | "desktop" | "ide" | "unknown";

/** output=命令输出（等宽、终端样式）；diff=统一 diff；text=读到的文件内容 / 搜索结果 / 网页摘要 */
export type DetailKind = "output" | "diff" | "text";

/** 电脑上某个 AI 命令行装没装、什么版本；路径留在电脑上，不给手机 */
export interface ToolStatus {
  installed: boolean;
  version?: string;
}

/** 下发给手机的工具名单里的一项（设计 2026-12-02-tool-list-grok-cursor 4.2），iOS AgentToolInfo 照这个解码 */
export interface ToolListItem {
  id: string;
  name: string;
  shortName?: string;
  color: string;
  installed: boolean;
  version?: string;
  listWhenMissing: boolean;
  canFork: boolean;
  hasHistory: boolean;
  hasModels: boolean;
  hasEffort: boolean;
  /** 改文件前会不会先问；只在不会时发 false（Cursor），没有这个字段按会问 */
  asksBeforeEdits?: boolean;
  /** {id} 换成会话编号 */
  resumeCommand?: string;
  resumeHints?: Partial<Record<"terminal" | "desktop" | "ide" | "default", string>>;
  install: { before: string; command?: string; after: string };
}

/** GET /v1/control 的回复（明文，只要配对令牌） */
export interface ControlStatus {
  enabled: boolean; // 电脑上的遥控总开关
  granted: boolean; // 这台手机获准遥控了没有
  scope: ControlScope | null; // 获准的范围；没获准是 null
  hook: boolean; // 终端会话的钩子装没装
  /** 老字段，等于 tools.claude，留给只认它的旧版手机 */
  claude: ToolStatus;
  tools: Record<Tool, ToolStatus>;
  /** 有序工具名单，新版手机照这个显示；老手机只认 tools */
  toolList: ToolListItem[];
}

/** 实际模型和电脑上不一致时的提醒信息（1.1.2，老手机忽略） */
export interface ModelMismatch {
  /** 电脑上用的原样模型 id，如 claude-opus-5-5 */
  pcModel: string;
  /** 给人看的电脑端模型名，如 Opus 5.5 */
  pcModelName?: string;
  /** 模型清单里对应的 id（如 "opus"）；找不到就不带 */
  pickId?: string;
  /** 小助手用的命令行不是本机最新那个版本时 */
  oldBin?: { version: string; newer: string };
}

/** 托管会话列表里的一项（GET /v1/control/sessions） */
export interface ManagedSession {
  key: string;
  tool: Tool;
  project: string;
  title: string;
  mode: ChatMode;
  running: boolean;
  updatedAt: string;
  // ── 对话第三版（.superpowers/sdd/2026-11-26-chat-v2/contract-2.md），全部可选 ──
  model?: string; // 手机选的模型；没选过（跟电脑上一样）就不带
  effort?: string; // 手机选的推理强度
  origin?: "phone" | "pc"; // 手机发起的 / 接着聊电脑上的会话
  forked?: boolean; // 接过来时分出了一份新会话，原会话没动
  // ── 对话第四版，只有 origin 为 pc 的才带 ──
  client?: PcClient; // 电脑上这个会话是用什么开的
  clientName?: string; // 给人看的名字，比如"终端里的 Claude Code"
  // ── 1.1：接过来的会话，接手前电脑上聊的在哪（原会话 key、n 小于 before 的那些），手机用 /v1/control/history/{key}/items 拉 ──
  earlier?: { key: string; before: number };
  // ── 1.1.2：AI 实际在用的模型（目前只有 Claude 报：SDK 的 system/init 里的 model），手机在“跟电脑上一样”后面括号里显示 ──
  activeModel?: string; // 原样的模型 id，比如 claude-opus-5-5
  activeModelName?: string; // 给人看的名字，比如 Opus 5.5
  // ── 1.1.2：跟电脑上一样时，实际模型和电脑上不一致的提醒（老手机忽略） ──
  modelMismatch?: ModelMismatch;
}
