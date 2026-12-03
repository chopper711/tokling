// 找本机的 claude / codex / agy 可执行文件并查版本，结果按工具分开缓存 10 分钟
import { existsSync } from "node:fs";
import { which } from "../config";
import type { Tool } from "../types";
import { toolDef } from "./registry";

export interface BinInfo {
  installed: boolean;
  path?: string;
  version?: string;
}

const TTL_MS = 10 * 60_000;
const VERSION_TIMEOUT_MS = 5_000;

/** 各工具在电脑上的主命令名（提示文案里用）；找可执行文件按登记表的 commands 依次试 */
export const COMMAND: Record<Tool, string> = new Proxy({} as Record<Tool, string>, {
  get: (_t, k) => (typeof k === "string" ? toolDef(k)?.commands[0] ?? k : undefined),
});

const cache = new Map<Tool, { at: number; info: BinInfo }>();

/** 只给测试用：清掉缓存 */
export function _resetBinCache(): void {
  cache.clear();
}

/** 从 `--version` 的输出里取版本号：“2.1.332 (Claude Code)” → “2.1.332”，“codex-cli 0.169.0” → “0.169.0” */
export function parseVersion(out: string): string | undefined {
  return out.match(/\d+\.\d+\.\d+(?:[-+][\w.]+)?/)?.[0];
}

/** 同步跑 `<bin> --version`，超时、退出码非 0 都按抛错处理 */
function runVersion(bin: string): string {
  // Windows 上 .cmd / .bat 要经 cmd 才能跑
  const cmd = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin) ? ["cmd", "/c", bin, "--version"] : [bin, "--version"];
  const r = Bun.spawnSync({ cmd, stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: VERSION_TIMEOUT_MS, windowsHide: true });
  if (r.exitedDueToTimeout) throw new Error(`${bin} --version 超时`); // i18n-ok 只进日志
  if (r.exitCode !== 0) throw new Error(`${bin} --version 退出码 ${r.exitCode}`); // i18n-ok 只进日志
  return r.stdout.toString();
}

/** 找本机的 claude / codex / agy 并查版本（跑一次 `<bin> --version`，结果缓存 10 分钟）。find 和 run 可注入 */
export function binInfo(
  tool: Tool,
  deps: { find?: (cmd: string) => string | null; run?: (bin: string) => string; now?: () => number } = {},
): BinInfo {
  const { find = which, run = runVersion, now = Date.now } = deps;
  const t = now();
  const hit = cache.get(tool);
  if (hit && t - hit.at < TTL_MS) return hit.info;

  let info: BinInfo = { installed: false };
  const def = toolDef(tool);
  const cands: (() => string | null)[] = [...(def?.commands ?? [tool]).map((cmd) => () => find(cmd)), ...(def?.paths?.() ?? []).map((p) => () => (existsSync(p) ? p : null))];
  for (const pick of cands) {
    const path = pick();
    if (!path) continue;
    let out: string | null = null;
    try {
      out = run(path);
    } catch {
      // 查不到版本不影响“已安装”
    }
    // 同名的别家命令（比如 Grok 也装一个 agent）：认不出来就跳过；查不到版本时没法认，也跳过
    if (def?.accepts && (out == null || !def.accepts(out))) continue;
    info = { installed: true, path };
    const version = out == null ? undefined : parseVersion(out);
    if (version) info.version = version;
    break;
  }
  cache.set(tool, { at: t, info });
  return info;
}
