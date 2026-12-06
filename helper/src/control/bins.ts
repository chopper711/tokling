// 找本机的 claude / codex / agy 可执行文件并查版本，结果按工具分开缓存 10 分钟
import { existsSync, realpathSync } from "node:fs";
import { whichAll } from "../config";
import type { Tool } from "../types";
import { compareVersions } from "../version";
import { toolDef } from "./registry";

export interface BinInfo {
  installed: boolean;
  path?: string;
  version?: string;
  /** 同时存在多个版本且选中的不是 PATH 里第一个时，记下被跳过的那个（只给本机面板提示用，不发给手机） */
  skipped?: { path: string; version?: string };
  /** 本机其它候选里高于当前所选的最高版本（如果有；用于模型不一致时提示升级） */
  newer?: string;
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

function resolveReal(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

type ScanDeps = {
  find?: (cmd: string) => string | null;
  findAll?: (cmd: string) => string[];
  run?: (bin: string) => string;
  real?: (path: string) => string;
  exists?: (path: string) => boolean;
};

interface BinCandidate {
  path: string;
  version?: string;
  fromPath: boolean;
  index: number;
}

/** 扫描本机该工具的全部可用候选（解析软链接去重），按版本号降序排列 */
function scanCandidates(tool: Tool, deps: ScanDeps = {}): { valid: BinCandidate[]; ranked: BinCandidate[] } {
  const { run = runVersion, real = resolveReal, exists = existsSync } = deps;
  const findAll = deps.findAll ?? (deps.find ? (cmd: string) => { const p = deps.find!(cmd); return p ? [p] : []; } : whichAll);
  const def = toolDef(tool);
  const rawCands: { path: string; fromPath: boolean }[] = [];
  for (const cmd of def?.commands ?? [tool]) {
    for (const p of findAll(cmd)) {
      if (p) rawCands.push({ path: p, fromPath: true });
    }
  }
  for (const p of def?.paths?.() ?? []) {
    if (p && exists(p)) rawCands.push({ path: p, fromPath: false });
  }

  const seenRaw = new Set<string>();
  const seenReal = new Set<string>();
  const valid: BinCandidate[] = [];
  for (const cand of rawCands) {
    if (seenRaw.has(cand.path)) continue;
    seenRaw.add(cand.path);
    const rp = real(cand.path);
    if (seenReal.has(rp)) continue;
    seenReal.add(rp);
    let out: string | null = null;
    try {
      out = run(cand.path);
    } catch {
      // 查不到版本不影响“已安装”
    }
    // 同名的别家命令（比如 Grok 也装一个 agent）：认不出来就跳过；查不到版本时没法认，也跳过
    if (def?.accepts && (out == null || !def.accepts(out))) continue;
    const version = out == null ? undefined : parseVersion(out);
    valid.push({ path: cand.path, ...(version ? { version } : {}), fromPath: cand.fromPath, index: valid.length });
  }
  const ranked = [...valid].sort((a, b) => {
    if (a.version && b.version) {
      const cmp = compareVersions(b.version, a.version);
      if (cmp !== 0) return cmp;
    } else if (a.version) return -1;
    else if (b.version) return 1;
    return a.index - b.index;
  });
  return { valid, ranked };
}

/**
 * 找本机的 claude / codex / agy 并查版本（跑 `<bin> --version`，结果缓存 10 分钟）。
 * 会检查所有候选（PATH 全部命中 + 登记表 paths，解析软链接去重），选版本号最高的；
 * 查不到版本的排后面，版本相同保持先后顺序。find / findAll / run / real / exists 可注入
 */
export function binInfo(
  tool: Tool,
  deps: ScanDeps & { now?: () => number } = {},
): BinInfo {
  const { now = Date.now } = deps;
  const t = now();
  const hit = cache.get(tool);
  if (hit && t - hit.at < TTL_MS) return hit.info;

  const { valid, ranked } = scanCandidates(tool, deps);
  let info: BinInfo = { installed: false };
  if (valid.length) {
    const best = ranked[0]!;
    info = { installed: true, path: best.path, ...(best.version ? { version: best.version } : {}) };
    const firstPath = valid.find((x) => x.fromPath);
    if (firstPath && firstPath !== best) {
      info.skipped = { path: firstPath.path, ...(firstPath.version ? { version: firstPath.version } : {}) };
    }
  }
  cache.set(tool, { at: t, info });
  return info;
}

/**
 * 判断小助手当前用的这个工具版本是不是落后于本机其它候选里最高版本。
 * 先看 used 自带的 newer / skipped；rescan 为真时绕过缓存重新扫一遍本机候选（比如缓存期间刚升级过）
 */
export function newerBin(
  tool: Tool,
  used: BinInfo,
  deps: ScanDeps & { rescan?: boolean } = {},
): { version: string; newer: string } | undefined {
  if (!used.version) return undefined;
  const better = (cand: string | undefined) => (cand && compareVersions(cand, used.version!) > 0 ? cand : undefined);
  let best = better(used.newer) ?? better(used.skipped?.version);
  if (deps.rescan) {
    const { ranked } = scanCandidates(tool, deps);
    const top = better(ranked[0]?.version);
    if (top && (!best || compareVersions(top, best) > 0)) best = top;
  }
  return best ? { version: used.version, newer: best } : undefined;
}
