// 面板上的一个开关管三家：打开 = 给电脑上装了的每一家装钩子，关掉 = 都卸。
// 某一家装不了（没装、版本太旧、配置读不懂）只记一句原因，不影响别的家。
// Antigravity（agy 1.5.18）的钩子只有 PreToolUse 这类"每个工具运行前都触发"的事件，没有"要问人了"的事件，
// 分不出哪些操作本来就要批准，所以先不装（实测结论见设计文档）。
import { TOOL_IDS, TOOL_NAMES } from "./registry";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "../config";
import type { Tool } from "../types";
import type { BinInfo } from "./bins";
import {
  CLAUDE_TARGET,
  claudeSettingsPath,
  CODEX_TARGET,
  hookCommand,
  hookState,
  installHook,
  uninstallHook,
  type HookState,
} from "./hook";
import { codexHooksPath, trustCodexHook, untrustCodexHook, type CodexRpc } from "./hook-codex";
import { tr } from "../i18n";

/** 某一家的钩子现在怎样 */
export interface ToolHookState {
  installed: boolean;
  /** 写在哪个文件里（面板「看看加了什么」用） */
  file?: string;
  command?: string;
  /** 装了但路径和现在的不一样 */
  stale?: boolean;
  /** 没装上的原因：没装这个工具、版本太旧、配置读不懂、暂时不支持…… */
  reason?: string;
}

export interface HooksState extends HookState {
  tools: Record<Tool, ToolHookState>;
}

export const AGY_UNSUPPORTED = "暂时不支持，它的钩子只能在每一步操作前触发，分不出哪些操作本来要你批准"; // i18n-ok 英文见 agyUnsupported
const agyUnsupported = () => tr(AGY_UNSUPPORTED, "Not supported yet: its hooks fire before every step, so we can’t tell which ones would have needed your approval");

/** 原因前面面板会带上工具名，这里不再重复 */
const NOT_INSTALLED = () => tr("电脑上没装", "Not installed on this computer");
const noHooks = () => tr("暂时不支持，它的会话只能在电脑上批准", "Not supported yet; its sessions can only be approved on the computer");

const LABEL: Record<Tool, string> = TOOL_NAMES;

export interface HookManagerDeps {
  bins: (tool: Tool) => BinInfo;
  /** 跑 codex app-server 请求；没有 codex 时不会调用 */
  codexRpc: (bin: string) => CodexRpc;
  claudePath?: string;
  codexPath?: string;
  claudeCommand?: string;
  codexCommand?: string;
  backupDir?: string;
}

export class HookManager {
  private readonly d: Required<Omit<HookManagerDeps, "bins" | "codexRpc">> & Pick<HookManagerDeps, "bins" | "codexRpc">;
  /** 上次装卸时每家的报错；state() 拿它补充"为什么没装上" */
  private lastError: Partial<Record<Tool, string>> = {};
  /** 这次运行里确认过 Codex 信任了我们那条：只有起 app-server 才知道，没确认过时 ensure 会去确认 */
  private codexTrusted: boolean | undefined;
  /** 装卸串行，免得面板连点和启动时补装撞在一起 */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(deps: HookManagerDeps) {
    this.d = {
      bins: deps.bins,
      codexRpc: deps.codexRpc,
      claudePath: deps.claudePath ?? claudeSettingsPath(),
      codexPath: deps.codexPath ?? codexHooksPath(),
      claudeCommand: deps.claudeCommand ?? hookCommand("claude"),
      codexCommand: deps.codexCommand ?? hookCommand("codex"),
      backupDir: deps.backupDir ?? join(DATA_DIR, "backup"),
    };
  }

  private installed(tool: Tool): BinInfo {
    try {
      return this.d.bins(tool);
    } catch {
      return { installed: false };
    }
  }

  state(): HooksState {
    const claude = this.toolState("claude", hookState(this.d.claudePath, this.d.claudeCommand), this.d.claudePath);
    // 信任没成功的那次已经把钩子从 hooks.json 撤回去了，所以文件里有就是信任过的（启动时 ensure 会再确认一遍）
    const codex = this.toolState("codex", hookState(this.d.codexPath, this.d.codexCommand), this.d.codexPath);
    // 只有 Claude、Codex 能装终端钩子；其余工具统一给原因（Antigravity 有自己的说法）
    const tools: Record<Tool, ToolHookState> = { claude, codex };
    for (const id of TOOL_IDS) {
      if (id === "claude" || id === "codex") continue;
      tools[id] = { installed: false, reason: !this.installed(id).installed ? NOT_INSTALLED() : id === "antigravity" ? agyUnsupported() : noHooks() };
    }
    const any = claude.installed || codex.installed;
    // 老字段：command / stale 跟着 Claude 那条（老面板、老测试只认它）
    return {
      installed: any,
      ...(claude.command ? { command: claude.command } : {}),
      ...(claude.stale || codex.stale ? { stale: true } : {}),
      tools,
    };
  }

  private toolState(tool: Tool, s: HookState, file: string): ToolHookState {
    const out: ToolHookState = { installed: s.installed };
    if (s.installed) {
      out.file = file;
      if (s.command) out.command = s.command;
      if (s.stale) out.stale = true;
    } else if (this.lastError[tool]) {
      out.reason = this.lastError[tool];
    } else if (!this.installed(tool).installed) {
      out.reason = NOT_INSTALLED();
    }
    return out;
  }

  /**
   * 给装了的每一家装上（已装且是当前路径的不动）。返回 null 表示至少装上了一家；
   * 一家都没装上时返回给人看的原因（各家的原因用分号连起来）
   */
  install(): Promise<string | null> {
    return this.serial(async () => {
      const errs: string[] = [];
      let ok = 0;
      for (const tool of ["claude", "codex"] as const) {
        const err = await this.installOne(tool);
        if (err === undefined) continue; // 没装这个工具
        if (err) {
          this.lastError[tool] = err;
          errs.push(`${LABEL[tool]}${tr("：", ": ")}${err}`);
        } else {
          delete this.lastError[tool];
          ok++;
        }
      }
      if (ok > 0) return null;
      if (errs.length === 0) return tr("电脑上没找到 Claude Code 或 Codex，装好后再打开", "Couldn’t find Claude Code or Codex on this computer. Install one, then turn this on again.");
      return errs.join(tr("；", "; "));
    });
  }

  /** 卸掉三家里我们的那条。返回 null 表示都卸干净了，否则是给人看的原因 */
  uninstall(): Promise<string | null> {
    return this.serial(async () => {
      const errs: string[] = [];
      const claude = uninstallHook(this.d.claudePath, this.d.backupDir, this.d.claudeCommand);
      if (claude) errs.push(`Claude Code：${claude}`);
      const codex = await this.uninstallCodex();
      if (codex) errs.push(`Codex：${codex}`);
      this.lastError = {};
      return errs.length ? errs.join("；") : null;
    });
  }

  /** undefined 表示这个工具没装，跳过；null 成功；字符串是原因 */
  private async installOne(tool: "claude" | "codex"): Promise<string | null | undefined> {
    const bin = this.installed(tool);
    if (tool === "claude") {
      // 没装 claude、也没有配置目录：当这家不存在，不算失败（有配置目录就照老规矩装上）
      if (!bin.installed && !existsSync(dirname(this.d.claudePath))) return undefined;
      return installHook(this.d.claudePath, this.d.claudeCommand, this.d.backupDir, CLAUDE_TARGET);
    }
    if (!bin.installed || !bin.path) {
      this.codexTrusted = undefined;
      return undefined;
    }
    const err = installHook(this.d.codexPath, this.d.codexCommand, this.d.backupDir, CODEX_TARGET);
    if (err) return err;
    const r = await trustCodexHook({ rpc: this.d.codexRpc(bin.path), hooksPath: this.d.codexPath, command: this.d.codexCommand, backupDir: this.d.backupDir });
    if (r.ok) {
      this.codexTrusted = true;
      return null;
    }
    // 没信任上的钩子 Codex 不会跑，留在 hooks.json 里只会让 Codex 提示"有钩子要审核"：撤回去
    this.codexTrusted = undefined;
    uninstallHook(this.d.codexPath, this.d.backupDir, this.d.codexCommand);
    return r.error;
  }

  private async uninstallCodex(): Promise<string | null> {
    const bin = this.installed("codex");
    let trustErr: string | null = null;
    if (bin.installed && bin.path) {
      trustErr = await untrustCodexHook({ rpc: this.d.codexRpc(bin.path), hooksPath: this.d.codexPath, command: this.d.codexCommand, backupDir: this.d.backupDir });
    }
    this.codexTrusted = undefined;
    const fileErr = uninstallHook(this.d.codexPath, this.d.backupDir, this.d.codexCommand);
    // 信任记录没删掉不算卸载失败：钩子本身已经没了，Codex 不会跑任何东西；只在日志里提一句
    if (trustErr) console.log(`⚠️  ${trustErr}`);
    return fileErr;
  }

  /**
   * 开关开着时补装：新装了某家工具、钩子路径过时、Codex 那条没信任。cheap 为真时只看文件（不起 codex），
   * 文件里已经有我们那条且路径对的就跳过、上次装失败的也跳过，给定时刷新用
   */
  async ensure(cheap = false): Promise<void> {
    const s = this.state();
    const need = (["claude", "codex"] as const).some((t) => {
      if (!this.installed(t).installed) return false;
      // 上次装失败的，定时检查时不反复试（Codex 每试一次都要起进程），等下次启动或用户重新打开开关
      if (cheap && this.lastError[t]) return false;
      const x = s.tools[t];
      if (!x.installed || x.stale) return true;
      return t === "codex" && !cheap && this.codexTrusted !== true;
    });
    if (!need) return;
    const err = await this.install();
    if (err) console.log(`⚠️  补装终端会话的钩子没成：${err}`);
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => {});
    return run;
  }
}
