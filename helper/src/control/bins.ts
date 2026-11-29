// 找本机的 claude / codex / agy 可执行文件并查版本，结果按工具分开缓存 10 分钟
import { which } from "../config";
import type { Tool } from "../types";

export interface BinInfo {
  installed: boolean;
  path?: string;
  version?: string;
}

const TTL_MS = 10 * 60_000;
const VERSION_TIMEOUT_MS = 5_000;

/** 各工具在电脑上的命令名 */
export const COMMAND: Record<Tool, string> = { claude: "claude", codex: "codex", antigravity: "agy" };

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
  const r = Bun.spawnSync({ cmd, stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: VERSION_TIMEOUT_MS });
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

  let info: BinInfo;
  const path = find(COMMAND[tool]);
  if (!path) {
    info = { installed: false };
  } else {
    info = { installed: true, path };
    try {
      const version = parseVersion(run(path));
      if (version) info.version = version;
    } catch {
      // 查不到版本不影响“已安装”
    }
  }
  cache.set(tool, { at: t, info });
  return info;
}
