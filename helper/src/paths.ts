// Claude Code / Codex 的数据目录。Mac、Linux、Windows 都走这里，测试时可以换 env / home / 平台。
//
// - Claude Code：默认 ~/.claude（Windows 是 %USERPROFILE%\.claude），设了 CLAUDE_CONFIG_DIR 就用它；
//   会话日志在 <配置目录>/projects/<项目>/<会话>.jsonl。老版本在 Linux 上用过 ~/.config/claude，一并看。
// - Codex：默认 ~/.codex（Windows 是 %USERPROFILE%\.codex），设了 CODEX_HOME 就用它；会话日志在 <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl。
import { posix, win32 } from "node:path";
import { HOME } from "./config";

export interface PathEnv {
  env?: Record<string, string | undefined>;
  home?: string;
  platform?: NodeJS.Platform;
}

function ctx(o: PathEnv = {}) {
  const platform = o.platform ?? process.platform;
  const p = platform === "win32" ? win32 : posix;
  const env = o.env ?? process.env;
  // Windows 上 os.homedir() 就是 %USERPROFILE%；测试时可以只给 env
  const home = o.home ?? (o.env ? env.USERPROFILE ?? env.HOME ?? HOME : HOME);
  return { p, env, home };
}

/** 环境变量里的目录：去引号、展开开头的 ~，相对路径按家目录算不了就原样 */
function envDir(raw: string, home: string, p: typeof posix) {
  let d = raw.trim().replace(/^["']|["']$/g, "");
  if (d === "~") return home;
  if (/^~[\\/]/.test(d)) d = p.join(home, d.slice(2));
  return p.normalize(d);
}

/** Claude Code 的配置目录（按优先级，去重） */
export function claudeConfigDirs(o?: PathEnv): string[] {
  const { p, env, home } = ctx(o);
  const out: string[] = [];
  // CLAUDE_CONFIG_DIR 正常只有一个目录；有人用逗号写多个（多账号），也认
  for (const d of (env.CLAUDE_CONFIG_DIR ?? "").split(",")) if (d.trim()) out.push(envDir(d, home, p));
  out.push(p.join(home, ".claude"), p.join(home, ".config", "claude"));
  return [...new Set(out)];
}

export function claudeProjectRoots(o?: PathEnv): string[] {
  const { p } = ctx(o);
  return claudeConfigDirs(o).map((d) => p.join(d, "projects"));
}

export function codexHome(o?: PathEnv): string {
  const { p, env, home } = ctx(o);
  return env.CODEX_HOME?.trim() ? envDir(env.CODEX_HOME, home, p) : p.join(home, ".codex");
}

export function codexSessionRoots(o?: PathEnv): { sessions: string; archived: string } {
  const { p } = ctx(o);
  const h = codexHome(o);
  return { sessions: p.join(h, "sessions"), archived: p.join(h, "archived_sessions") };
}
