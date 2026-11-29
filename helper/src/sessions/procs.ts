// 进程检查：只看 claude / codex 进程在不在、下面有没有新起的子进程。不读别的进程的内存和环境变量。
// Mac / Linux 用 ps；Windows 用 PowerShell 的 Get-CimInstance Win32_Process（带 ParentProcessId 和创建时间），
// PowerShell 用不了时退回 tasklist（只能看进程在不在，看不了子进程）。
// 会话和进程按 cwd 对不上号（同项目多会话、桌面版一个会话一个进程但 cwd 都一样），所以只按"工具"粗看。
import { basename } from "node:path";
import type { Tool } from "../types";

interface Proc {
  pid: number;
  ppid: number;
  start: number; // 估算的启动时间 ms（ps 的 etime 精度 1 秒）
  name: string;
}

export interface ProcSnap {
  /** 这个平台查得了进程 */
  ok: boolean;
  /** 子进程查得了（Windows 退回 tasklist 时查不了） */
  children: boolean;
  at: number;
  pids: Record<Tool, Set<number>>;
  procs: Proc[];
}

function etimeSec(s: string) {
  // [[dd-]hh:]mm:ss
  let days = 0;
  let rest = s;
  const dash = s.indexOf("-");
  if (dash > 0) {
    days = Number(s.slice(0, dash));
    rest = s.slice(dash + 1);
  }
  const parts = rest.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
}

function run(cmd: string[]): string | null {
  try {
    const r = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "ignore" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  } catch {
    return null;
  }
}

/** 进程名（可能带路径、.exe）→ 哪个工具。node 跑的要看启动参数 */
export function toolOf(name: string, args?: string): Tool | null {
  const b = name.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
  if (b === "claude") return "claude";
  if (b === "codex") return "codex";
  if (b === "node" && args) {
    if (/claude-code|[\\/]bin[\\/]claude\b/.test(args)) return "claude";
    if (/@openai[\\/]codex|[\\/]bin[\\/]codex\b/.test(args)) return "codex";
  }
  return null;
}

function emptySnap(now: number): ProcSnap {
  return { ok: false, children: false, at: now, pids: { claude: new Set(), codex: new Set(), antigravity: new Set() }, procs: [] };
}

// 只取 node.exe 的命令行（认 npm 装的 Claude Code / Codex），别的进程的命令行不读
export const WIN_PS_SCRIPT =
  "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p = $_.ProcessId; pp = $_.ParentProcessId; n = $_.Name; " +
  "s = $(if ($_.CreationDate) { ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() } else { 0 }); " +
  "c = $(if ($_.Name -eq 'node.exe') { $_.CommandLine } else { $null }) } } | ConvertTo-Json -Compress";

/** 解析 WIN_PS_SCRIPT 的输出（一个进程时 ConvertTo-Json 给的是对象不是数组） */
export function parseWinProcs(out: string, now = Date.now()): ProcSnap {
  const snap = emptySnap(now);
  let rows: any;
  try {
    rows = JSON.parse(out.replace(/^\uFEFF/, "").trim());
  } catch {
    return snap;
  }
  if (!Array.isArray(rows)) rows = rows ? [rows] : [];
  snap.ok = true;
  snap.children = true;
  for (const r of rows) {
    const pid = Number(r?.p);
    if (!Number.isFinite(pid)) continue;
    const p: Proc = { pid, ppid: Number(r.pp) || 0, start: Number(r.s) || 0, name: String(r.n ?? "") };
    snap.procs.push(p);
    const tool = toolOf(p.name, typeof r.c === "string" ? r.c : undefined);
    if (tool) snap.pids[tool].add(pid);
  }
  return snap;
}

/** 解析 tasklist /fo csv /nh：只知道进程在不在 */
export function parseTasklist(out: string, now = Date.now()): ProcSnap {
  const snap = emptySnap(now);
  snap.ok = true;
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^"([^"]+)","(\d+)"/);
    if (!m) continue;
    const tool = toolOf(m[1]);
    if (tool) snap.pids[tool].add(Number(m[2]));
  }
  return snap;
}

function readWinProcs(now: number): ProcSnap {
  const ps = run(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", WIN_PS_SCRIPT]);
  if (ps != null) {
    const snap = parseWinProcs(ps, now);
    if (snap.ok) return snap;
  }
  const out = run(["tasklist", "/fo", "csv", "/nh"]);
  return out == null ? emptySnap(now) : parseTasklist(out, now);
}

export function readProcs(): ProcSnap {
  const now = Date.now();
  const snap = emptySnap(now);
  if (process.platform === "win32") return readWinProcs(now);
  const out = run(["ps", "-axo", "pid=,ppid=,etime=,comm="]);
  if (out == null) return snap;
  snap.ok = true;
  snap.children = true;
  const nodes: number[] = [];
  for (const line of out.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/);
    if (!m) continue;
    const p: Proc = { pid: Number(m[1]), ppid: Number(m[2]), start: now - etimeSec(m[3]) * 1000, name: m[4].trim() };
    snap.procs.push(p);
    const tool = toolOf(p.name);
    if (tool) snap.pids[tool].add(p.pid);
    else if (basename(p.name) === "node") nodes.push(p.pid);
  }
  // npm 装的 Claude Code / Codex 跑在 node 里，进程名是 node，要看一眼启动参数才认得出
  if (nodes.length) {
    const args = run(["ps", "-o", "pid=,args=", "-p", nodes.join(",")]);
    for (const line of args?.split("\n") ?? []) {
      const m = line.match(/^\s*(\d+)\s+(.+)$/);
      const tool = m && toolOf("node", m[2]);
      if (m && tool) snap.pids[tool].add(Number(m[1]));
    }
  }
  return snap;
}

/** 某个工具的进程下面（含孙进程，Codex 的命令可能挂在 code-mode-host 下），有没有在 since 之后新起的进程。查不了返回 null */
export function newChildSince(snap: ProcSnap, tool: Tool, since: number): boolean | null {
  if (!snap.ok || !snap.children) return null;
  const roots = snap.pids[tool];
  if (!roots.size) return false;
  const parent = new Map(snap.procs.map((p) => [p.pid, p.ppid]));
  for (const p of snap.procs) {
    if (roots.has(p.pid) || p.start < since - 1500) continue;
    let cur = p.ppid;
    for (let depth = 0; depth < 6 && cur > 1; depth++) {
      if (roots.has(cur)) return true;
      cur = parent.get(cur) ?? 0;
    }
  }
  return false;
}

/** 这个工具有没有任何进程在跑。查不了返回 null */
export function hasProcess(snap: ProcSnap, tool: Tool): boolean | null {
  if (!snap.ok) return null;
  return snap.pids[tool].size > 0;
}

/** 带缓存：最多每 3 秒真的跑一次 ps（Windows 起 PowerShell 要几百毫秒，10 秒一次） */
export class Procs {
  private snap: ProcSnap | null = null;
  constructor(private ttl = process.platform === "win32" ? 10_000 : 3000) {}
  get(): ProcSnap {
    if (!this.snap || Date.now() - this.snap.at > this.ttl) this.snap = readProcs();
    return this.snap;
  }
}
