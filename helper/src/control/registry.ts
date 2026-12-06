// 工具登记表：手机能遥控的电脑端 AI 工具都登记在这里（设计 docs/superpowers/specs/2026-12-02-tool-list-grok-cursor-design.md 4.1）。
// 名字、命令、颜色、能不能另开一份、安装引导都从这里取，别的地方不再按工具写死。
// 数组顺序就是手机上的顺序。这个文件不能 import types.ts 的值（types.ts 反过来从这里取 TOOLS）。
import { homedir } from "node:os";
import { join } from "node:path";
import { tr } from "../i18n";

export type ToolKind = "claude" | "codex" | "acp";

export interface AcpSpec {
  args: string[];
  env?: Record<string, string>;
  /** 手机上的“每一步都问我”“改文件不用问”“全部放行”对应的模式 id */
  modes: { ask: string; edits: string; bypass?: string };
  /** configOptions 里模型、思考强度那两项的 id，不给就按 "model"、"thought_level" */
  modelConfigId?: string;
  effortConfigId?: string;
  /** 这一轮的 prompt 返回后再等多久收尾（有的工具总结来得晚），毫秒，默认 0 */
  finalizeDelayMs?: number;
  /**
   * 这个工具的 allow_always 会长期生效（写进规则、跨会话），不只管本会话：手机上就不给“本会话都允许”。
   * T3 Code 的通用做法是把“本会话都允许”对到 allow_always，只有确认会长期生效的（如 Kiro）才例外
   */
  allowAlwaysPersistent?: boolean;
  /**
   * 没有“改文件不用问”的模式（Grok 只有 default/plan/ask/agent）：手机选这一档时，改文件的批准由小助手自己同意，
   * 跑命令等别的照样问手机
   */
  autoApproveEdits?: boolean;
  /** 改文件从不先问（Cursor 没有改文件的批准，T3 Code 也标了 supportsFileChangeApproval:false）：手机新对话页照实说 */
  editsNeverAsk?: boolean;
  /** 起进程到建好会话要多久（毫秒）：慢的工具（Cursor 实测 19 秒）读模型清单、准备对话的时限按它放宽 */
  startupMs?: number;
}

/** 回电脑接着聊的提示，按会话是在哪儿开的 */
export type ResumeClient = "terminal" | "desktop" | "ide" | "default";

export interface ToolDef {
  id: string;
  /** 产品名，不翻译 */
  name: string;
  shortName?: string;
  /** "#RRGGBB" */
  color: string;
  /** 没装时手机上也列出来（带安装引导） */
  listWhenMissing: boolean;
  kind: ToolKind;
  /** 按顺序找的可执行文件名 */
  commands: string[];
  /** PATH 里找不到时再看的绝对路径（不在 PATH 里的安装位置） */
  paths?: () => string[];
  /** 找到的命令是不是这个工具的（参数是 --version 的输出）；不给就都算 */
  accepts?: (versionOutput: string) => boolean;
  acp?: AcpSpec;
  canFork: boolean;
  /** 回电脑接着聊的命令，{id} 换成会话编号 */
  resumeCommand?: string;
  install: () => { before: string; command?: string; after: string };
  /** 没登录时让用户做什么 */
  loginHint: () => string;
  /** 面板“帮我打开终端登录”要跑的命令 */
  loginCommand?: string;
  /** 电脑面板上没装时也建议用户装（列进“还没装”） */
  suggestInstall?: boolean;
  resumeHints?: () => Partial<Record<ResumeClient, string>>;
}

const runInTerminal = () => tr("在终端里运行", "In Terminal, run");

let registry: ToolDef[] = [
  {
    id: "claude",
    name: "Claude Code",
    shortName: "Claude",
    color: "#FF8A3D",
    listWhenMissing: true,
    kind: "claude",
    commands: ["claude"],
    canFork: true,
    resumeCommand: "claude --resume {id}",
    loginCommand: "claude",
    suggestInstall: true,
    install: () => ({ before: runInTerminal(), command: "npm install -g @anthropic-ai/claude-code", after: tr("装完运行 claude 按提示登录", "then run claude and follow the prompts to sign in") }),
    loginHint: () => tr("在电脑的终端里运行 claude 登录", "Run claude in a terminal on your computer to sign in."),
  },
  {
    id: "codex",
    name: "Codex",
    color: "#2EE6C9",
    listWhenMissing: true,
    kind: "codex",
    commands: ["codex"],
    canFork: false,
    resumeCommand: "codex resume {id}",
    loginCommand: "codex login",
    suggestInstall: true,
    install: () => ({ before: runInTerminal(), command: "npm install -g @openai/codex", after: tr("装完运行 codex login", "then run codex login") }),
    loginHint: () => tr("在电脑的终端里运行 codex login", "Run codex login in a terminal on your computer."),
  },
  {
    id: "antigravity",
    name: "Antigravity",
    shortName: "AG",
    color: "#8B7CFF",
    listWhenMissing: false,
    kind: "acp",
    commands: ["agy"],
    // 强制文件存储（T3 Code 的做法，实测和不加列出的是同一批会话）、不自动更新；不设 GEMINI_HOME，共用用户自己的登录和历史
    // 2026-12-06 实测 agy acp：availableModes 只有 default/accept-edits/auto/plan，auto 仍会问不可逆操作，bypass 档由 acp-driver 兜底放行 allow_once
    acp: { args: ["acp"], env: { AGY_ACP_FORCE_FILE_STORAGE: "1", AGY_CLI_DISABLE_AUTO_UPDATE: "1" }, modes: { ask: "default", edits: "accept-edits", bypass: "auto" }, allowAlwaysPersistent: true },
    canFork: false,
    resumeCommand: "agy --conversation {id}",
    loginCommand: "agy",
    suggestInstall: true,
    install: () => ({
      before: tr("在电脑上装 Antigravity（antigravity.google），打开后「设置」→「安装命令行工具」", "Install Antigravity (antigravity.google), then open Settings → Install command line tool"),
      after: tr("再在终端运行一次 agy 登录", "then run agy once in Terminal to sign in"),
    }),
    loginHint: () => tr("Antigravity 没登录，在电脑的终端里运行 agy 登录", "Antigravity isn’t signed in. Run agy in a terminal on your computer to sign in."),
  },
  {
    // Grok 命令行（xAI）。对话走 grok agent stdio（ACP）；参照 T3 Code 的 Grok 处理和 CodexBar 的找法
    id: "grok",
    name: "Grok",
    color: "#E8E8E8",
    listWhenMissing: false,
    kind: "acp",
    commands: ["grok"],
    paths: () => {
      const home = process.env.GROK_HOME || join(homedir(), ".grok");
      const exe = process.platform === "win32" ? "grok.exe" : "grok";
      return [process.env.GROK_CLI_PATH ?? "", join(home, "bin", exe), join(homedir(), ".local", "bin", exe), ...(process.platform === "win32" ? [] : ["/usr/local/bin/grok", "/opt/homebrew/bin/grok"])].filter(Boolean);
    },
    // 真 Grok（2026-12-02 实测）只认 default/plan/ask/agent 四种模式，没有“改文件不用问”和“全部放行”：
    // 都用 default，edits 档改文件由小助手同意，bypass 档所有请求由 acp-driver 选 allow_once。Grok 的总结常比 prompt 返回晚两秒多，收尾等 3 秒（T3 Code adapter.ts:173-174）
    acp: { args: ["agent", "stdio"], modes: { ask: "default", edits: "default", bypass: "default" }, autoApproveEdits: true, finalizeDelayMs: 3000 },
    canFork: false,
    install: () => ({
      before: tr("在电脑上装 Grok 命令行（docs.grok.com 里的 Grok Build）", "Install the Grok CLI on your computer (Grok Build at docs.grok.com)"),
      after: tr("装完在终端运行 grok login 登录", "then run grok login in Terminal to sign in"),
    }),
    loginHint: () => tr("Grok 没登录，在电脑的终端里运行 grok login", "Grok isn’t signed in. Run grok login in a terminal on your computer."),
    loginCommand: "grok login",
  },
  {
    // Cursor 命令行（Cursor Agent CLI）。对话走 agent acp；新版命令叫 agent，老版叫 cursor-agent。
    // Grok Build 也装一个叫 agent 的命令（--version 输出 “grok 1.0.98 (...)”），认出来跳过
    id: "cursor",
    name: "Cursor",
    color: "#4C8DFF",
    listWhenMissing: false,
    kind: "acp",
    commands: ["cursor-agent", "agent"],
    accepts: (out) => !/grok/i.test(out),
    paths: () => {
      const exe = process.platform === "win32" ? "agent.exe" : "agent";
      return [join(homedir(), ".local", "bin", exe), join(homedir(), ".local", "bin", process.platform === "win32" ? "cursor-agent.exe" : "cursor-agent")];
    },
    // Cursor 的 ask 模式是“只回答不改文件”，和手机上“每一步都问我”不是一回事：三档都用 agent，批准走权限请求（bypass 档由 acp-driver 选 allow_once）
    // 真 Cursor（2026-12-02 实测）：改文件从不先问，跑命令会问；Always allow 会写进 ~/.cursor/cli-config.json 的永久白名单
    acp: { args: ["acp"], modes: { ask: "agent", edits: "agent", bypass: "agent" }, allowAlwaysPersistent: true, editsNeverAsk: true, startupMs: 45_000 },
    canFork: false,
    install: () => ({
      before: runInTerminal(),
      command: "curl https://cursor.com/install -fsS | bash",
      after: tr("装完运行 agent login 登录", "then run agent login to sign in"),
    }),
    loginHint: () => tr("Cursor 命令行没登录，在电脑的终端里运行 agent login", "The Cursor CLI isn’t signed in. Run agent login in a terminal on your computer."),
    loginCommand: "agent login",
  },
];

/** 顺序即手机上的顺序 */
export let REGISTRY: readonly ToolDef[] = registry;
/** 全部工具 id（同一个数组对象，换登记表时就地更新，别处 import 进去的引用跟着变） */
export const TOOL_IDS: string[] = [];
/** id → 名字（同上，就地更新） */
export const TOOL_NAMES: Record<string, string> = {};
function sync() {
  TOOL_IDS.splice(0, TOOL_IDS.length, ...registry.map((d) => d.id));
  for (const k of Object.keys(TOOL_NAMES)) delete TOOL_NAMES[k];
  for (const d of registry) TOOL_NAMES[d.id] = d.name;
}
sync();

export function toolDef(id: string): ToolDef | undefined {
  return REGISTRY.find((d) => d.id === id);
}

export function isTool(id: string): boolean {
  return !!toolDef(id);
}

/** 给人看的工具名；不认识的返回 id */
export function toolName(id: string): string {
  return toolDef(id)?.name ?? id;
}

/** 只给测试用：换一份登记表，返回恢复原样的函数 */
export function _setRegistryForTest(defs: ToolDef[]): () => void {
  const saved = registry;
  registry = defs;
  REGISTRY = defs;
  sync();
  return () => {
    registry = saved;
    REGISTRY = saved;
    sync();
  };
}
