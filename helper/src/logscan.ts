// 增量扫描 JSONL 日志：按文件记住读到哪了，追加的内容只读新增部分
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR, HOME } from "./config";

/** 一次模型调用的 token 记录（费用在汇总时按最新价格算） */
export interface Rec {
  k: string; // 去重键
  t: number; // 时间戳 ms
  m: string; // 模型
  i: number; // 未命中缓存的输入
  o: number; // 输出（含推理）
  cr: number; // 缓存读取
  cw: number; // 5 分钟缓存写入
  cw1: number; // 1 小时缓存写入
  ctx: number; // 这次请求的上下文长度，用来选价格档
  p?: string; // 项目文件夹名（只取最后一级，不存完整路径）；日志里没有 cwd 就没有
  /** 服务端已经按标价算好的钱（美元），有就直接用，不再查价格表（Cursor 用量明细的 totalCents） */
  usd?: number;
}

/**
 * 工作目录 → 项目名（只取一级文件夹名，不存完整路径）。
 * Claude Code 每行的 cwd 是当时 shell 所在的目录，cd 进子目录后会变成 build、lib 这种名字，
 * 所以先往上找 git 仓库根（有 .git 的那层），找到就用仓库名；找不到（目录删了、不是仓库）才用最后一级。
 * worktree（<仓库>/.claude/worktrees/<名>）记到仓库名上，免得一个项目拆成好多条。
 */
const nameCache = new Map<string, string | undefined>();
export function projectName(cwd: unknown): string | undefined {
  if (typeof cwd !== "string") return undefined;
  const hit = nameCache.get(cwd);
  if (hit !== undefined || nameCache.has(cwd)) return hit;
  let d = cwd.trim().replace(/[\\/]+$/, "");
  const wt = d.match(/^(.*?)[\\/]\.(?:claude|codex)[\\/]worktrees[\\/]/);
  if (wt) d = wt[1];
  const root = gitRoot(d);
  const name = (root ?? d).split(/[\\/]/).pop() || undefined;
  if (nameCache.size > 5000) nameCache.clear();
  nameCache.set(cwd, name);
  return name;
}

function gitRoot(dir: string): string | null {
  const home = HOME.replace(/[\\/]+$/, "");
  const parts = dir.split(/[\\/]/);
  for (let n = parts.length; n > 1; n--) {
    const d = parts.slice(0, n).join(dir.includes("\\") && !dir.includes("/") ? "\\" : "/");
    if (!d || d === home) break; // 家目录本身是仓库（dotfiles）不算
    try {
      if (existsSync(join(d, ".git"))) return d;
    } catch {}
  }
  return null;
}

interface FileState {
  size: number;
  mtimeMs: number;
  offset: number;
  state: any; // 解析器跨行需要记住的东西（比如 Codex 当前模型）
  recs: Rec[];
}

export type LineParser = (line: string, state: any, push: (r: Rec) => void) => void;

const KEEP_DAYS = 35;
const CHUNK = 1 << 20;

/** 小助手（和 CodexBar）为了读 Claude 额度跑 claude /usage 时用的专门目录：不是用户的会话，统计时跳过 */
export const isProbeDir = (name: string) => name.includes("tokenpet-claude-probe") || name.includes("CodexBar-ClaudeProbe");

/** 递归列出目录下的 .jsonl，只要最近 KEEP_DAYS 天改过的 */
export function listJsonl(root: string, out: string[] = [], since = Date.now() - KEEP_DAYS * 86400e3): string[] {
  if (!existsSync(root)) return out;
  let entries: import("node:fs").Dirent[];
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(root, e.name);
    if (e.isDirectory()) {
      if (isProbeDir(e.name)) continue;
      listJsonl(p, out, since);
    }
    else if (e.name.endsWith(".jsonl")) {
      try {
        if (statSync(p).mtimeMs >= since) out.push(p);
      } catch {}
    }
  }
  return out;
}

export function readLines(path: string, from: number, to: number, onLine: (l: string) => void): number {
  const fd = openSync(path, "r");
  const buf = Buffer.allocUnsafe(CHUNK);
  let pos = from;
  let carry = Buffer.alloc(0);
  let consumed = from;
  try {
    while (pos < to) {
      const n = readSync(fd, buf, 0, Math.min(CHUNK, to - pos), pos);
      if (n <= 0) break;
      pos += n;
      let data = carry.length ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
      let start = 0;
      let nl: number;
      while ((nl = data.indexOf(10, start)) !== -1) {
        // Windows 上写的日志可能是 \r\n 换行
        onLine(data.toString("utf8", start, nl > start && data[nl - 1] === 13 ? nl - 1 : nl));
        consumed += nl - start + 1;
        start = nl + 1;
      }
      carry = Buffer.from(data.subarray(start)); // 最后半行等下次写完再读
    }
  } finally {
    closeSync(fd);
  }
  return consumed;
}

export class LogScanner {
  private cachePath: string;
  private files: Record<string, FileState> = {};

  constructor(name: string, private parser: LineParser, private version = 1) {
    this.cachePath = join(CACHE_DIR, `scan-${name}.json`);
    try {
      const raw = JSON.parse(readFileSync(this.cachePath, "utf8"));
      if (raw.version === this.version) this.files = raw.files ?? {};
    } catch {}
  }

  /** 扫一遍，返回最近 KEEP_DAYS 天的全部记录（已按 k 去重） */
  scan(paths: string[]): Rec[] {
    const cutoff = Date.now() - KEEP_DAYS * 86400e3;
    const next: Record<string, FileState> = {};
    for (const p of paths) {
      let st;
      try {
        st = statSync(p);
      } catch {
        continue;
      }
      let fs = this.files[p];
      if (fs && fs.size === st.size && fs.mtimeMs === st.mtimeMs) {
        next[p] = fs;
        continue;
      }
      // 文件变短了说明被重写，从头读
      if (!fs || st.size < fs.offset) fs = { size: 0, mtimeMs: 0, offset: 0, state: {}, recs: [] };
      const recs = fs.recs;
      const state = fs.state ?? {};
      const offset = readLines(p, fs.offset, st.size, (line) => {
        if (!line) return;
        try {
          this.parser(line, state, (r) => recs.push(r));
        } catch {}
      });
      next[p] = { size: st.size, mtimeMs: st.mtimeMs, offset, state, recs: recs.filter((r) => r.t >= cutoff) };
    }
    this.files = next;
    try {
      writeFileSync(this.cachePath, JSON.stringify({ version: this.version, files: this.files }));
    } catch {}
    const seen = new Set<string>();
    const all: Rec[] = [];
    for (const f of Object.values(this.files))
      for (const r of f.recs) {
        if (r.t < cutoff || seen.has(r.k)) continue;
        seen.add(r.k);
        all.push(r);
      }
    return all;
  }
}
