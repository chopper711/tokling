// 手机能选的项目清单：最近用过的目录 + 手动加的，去掉隐藏的和已不存在的。手机只拿 id，不拿路径
import { toolDef } from "./registry";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { TOOLS, type Tool } from "../types";

export interface Project {
  id: string;
  name: string;
  path: string;
  lastUsedAt?: string;
  /** 这个项目用过哪些工具（对话第三版）；手动加的且两边都没用过的是 [] */
  tools: Tool[];
  /** 电脑面板里手动加的 */
  manual?: true;
}

const TOOL_ORDER: Tool[] = [...TOOLS];

/** 比较目录用：能 realpath 就用真实路径（经符号链接的和真实路径算一个），目录没了退回 resolve */
export function canonDir(p: string): string {
  const r = resolve(p);
  try {
    return realpathSync(r);
  } catch {
    return r;
  }
}

/** id 是路径 SHA-256 的前 16 位十六进制 */
export function projectId(path: string): string {
  return createHash("sha256").update(path).digest("hex").slice(0, 16);
}

function isDir(p: string): boolean {
  try {
    return existsSync(p) && statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * recent 是用过的目录（各家历史、落盘记录、会话追踪器；tool 不知道的可以不带）。
 * 合并 extra、去掉 hidden、去掉不存在的目录、按最近使用排序、同一路径只留一条
 */
export function listProjects(opts: {
  recent: { cwd: string; at: string; tool?: Tool }[];
  extra: string[];
  hidden: string[];
  exists?: (p: string) => boolean;
}): Project[] {
  const exists = opts.exists ?? isDir;
  // 隐藏项和候选路径都按真实路径比较；同一个真实目录的不同写法合成一条，清单里给真实路径
  const hidden = new Set(opts.hidden.filter(Boolean).map(canonDir));

  // 路径 → 最近一次使用时间；Map 保留插入顺序，extra 没用过的按原顺序排在后面。
  // 时间解析不了的当作缺失：目录照样列出，只是不带 lastUsedAt
  const used = new Map<string, string | undefined>();
  const tools = new Map<string, Set<Tool>>();
  // 同一个写法只 realpath 一次：历史会话成百上千条，目录就那么几个
  const canonOf = new Map<string, string>();
  const canon = (x: string) => {
    let c = canonOf.get(x);
    if (c === undefined) canonOf.set(x, (c = canonDir(x)));
    return c;
  };
  for (const r of opts.recent) {
    if (!r.cwd) continue;
    const p = canon(r.cwd);
    const at = Number.isFinite(Date.parse(r.at)) ? r.at : undefined;
    const prev = used.get(p);
    if (!used.has(p) || (at && (!prev || Date.parse(at) > Date.parse(prev)))) used.set(p, at ?? prev);
    if (r.tool && TOOLS.includes(r.tool)) {
      let set = tools.get(p);
      if (!set) tools.set(p, (set = new Set()));
      set.add(r.tool);
    }
  }
  const unused: string[] = [];
  const manual = new Set<string>();
  for (const e of opts.extra) {
    if (!e) continue;
    const p = canon(e);
    manual.add(p);
    if (!used.has(p) && !unused.includes(p)) unused.push(p);
  }

  const ordered = [...used.entries()]
    .sort((a, b) => (Date.parse(b[1] ?? "") || 0) - (Date.parse(a[1] ?? "") || 0))
    .map(([path, at]) => ({ path, at }))
    .concat(unused.map((path) => ({ path, at: undefined })))
    .filter(({ path }) => !hidden.has(path) && exists(path));

  // 最后一段同名的，各自带上一级目录名
  const count = new Map<string, number>();
  for (const { path } of ordered) count.set(basename(path), (count.get(basename(path)) ?? 0) + 1);

  return ordered.map(({ path, at }) => {
    const base = basename(path) || path;
    const name = (count.get(basename(path)) ?? 0) > 1 ? `${basename(dirname(path))}/${base}` : base;
    const used = tools.get(path);
    const p: Project = { id: projectId(path), name, path, tools: TOOL_ORDER.filter((t) => used?.has(t)) };
    if (at) p.lastUsedAt = at;
    if (manual.has(path)) p.manual = true;
    return p;
  });
}

export function resolveProject(id: string, projects: Project[]): Project | null {
  return projects.find((p) => p.id === id) ?? null;
}

/**
 * 按工具过滤：这个工具用过的 + 手动加的（两边都列）。
 * 读不到用过哪些项目的 ACP 工具（一个项目都没记着它，Antigravity 以外的新工具多半这样）列出全部项目，免得列表是空的
 */
export function projectsOfTool(projects: Project[], tool: Tool): Project[] {
  if (tool !== "antigravity" && toolDef(tool)?.kind === "acp" && !projects.some((p) => p.tools.includes(tool))) return projects;
  return projects.filter((p) => p.tools.includes(tool) || p.manual);
}

/** 目录落在哪个项目上（按真实路径比较）；不在清单里（隐藏了、30 天没用、目录没了）返回 null */
export function projectOfDir(cwd: string, projects: Project[]): Project | null {
  if (!cwd) return null;
  const dir = canonDir(cwd);
  return projects.find((p) => p.path === dir) ?? null;
}

/** 项目清单只列这么久之内用过的目录 */
export const RECENT_DAYS_MS = 30 * 24 * 3600e3;
const RECENT_MAX = 200;

export interface DirUse {
  cwd: string;
  at: string;
  /** 用的哪个工具；老文件里的没有 */
  tool?: Tool;
}

/**
 * 见过的工作目录落盘（DATA_DIR/control-recent-projects.json）。会话追踪器只留几个小时，
 * 记下来才能列出最近 30 天用过的项目。同一路径留最新的时间，最多 200 条，有变化才写
 */
export class RecentDirs {
  private items: DirUse[];

  constructor(
    private readonly path: string,
    private readonly now: () => number = Date.now,
  ) {
    this.items = this.prune(this.read());
  }

  list(): DirUse[] {
    return this.items.map((x) => ({ ...x }));
  }

  note(dirs: DirUse[]): void {
    // 按 目录 + 工具 分开记（同一个目录 Claude、Codex 都用过就是两条）；不知道工具的单独一条
    const k = (cwd: string, tool?: Tool) => `${tool ?? ""}\n${cwd}`;
    const m = new Map(this.items.map((x) => [k(x.cwd, x.tool), x]));
    for (const d of dirs) {
      if (!d?.cwd || !Number.isFinite(Date.parse(d.at))) continue;
      // 同一个目录的不同写法（结尾斜杠、..）算一个
      const cwd = resolve(d.cwd);
      const tool = d.tool && TOOLS.includes(d.tool) ? d.tool : undefined;
      const prev = m.get(k(cwd, tool));
      if (!prev || Date.parse(d.at) > Date.parse(prev.at)) m.set(k(cwd, tool), { cwd, at: d.at, ...(tool ? { tool } : {}) });
    }
    const next = this.prune([...m.values()]);
    if (JSON.stringify(next) === JSON.stringify(this.items)) return;
    this.items = next;
    this.write();
  }

  /** 去掉 30 天以前的，按时间从新到旧，最多留 200 条 */
  private prune(xs: DirUse[]): DirUse[] {
    const cut = this.now() - RECENT_DAYS_MS;
    return xs
      .filter((x) => Date.parse(x.at) >= cut)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || (a.cwd < b.cwd ? -1 : 1))
      .slice(0, RECENT_MAX);
  }

  /** 读不到、不是数组、坏的条目一律跳过 */
  private read(): DirUse[] {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, "utf8"));
    } catch {
      return [];
    }
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((x) => x && typeof x.cwd === "string" && x.cwd && typeof x.at === "string" && Number.isFinite(Date.parse(x.at)))
      .map((x) => ({ cwd: x.cwd, at: x.at, ...(x.tool && TOOLS.includes(x.tool) ? { tool: x.tool as Tool } : {}) }));
  }

  /** 先写临时文件再改名，权限 0600 */
  private write(): void {
    const tmp = `${this.path}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(this.items), { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.path);
    } catch (e) {
      console.error("记最近用过的项目出错：", (e as Error).message);
    }
  }
}

/**
 * 算项目清单：current 是会话追踪器当前看得到的目录，history 是各家历史会话里的目录（第三版）。
 * 遥控总开关开着才把 current 记进 store（没开遥控的用户不多一个记目录的文件）；
 * 清单用 store 里的加上 current 和 history（history 只算 30 天内的）
 */
export function projectsFor(opts: {
  enabled: boolean;
  store: RecentDirs;
  current: DirUse[];
  history?: DirUse[];
  extra: string[];
  hidden: string[];
  exists?: (p: string) => boolean;
  now?: number;
}): Project[] {
  if (opts.enabled) opts.store.note(opts.current);
  const cut = (opts.now ?? Date.now()) - RECENT_DAYS_MS;
  const history = (opts.history ?? []).filter((h) => Date.parse(h.at) >= cut);
  return listProjects({ recent: [...opts.store.list(), ...opts.current, ...history], extra: opts.extra, hidden: opts.hidden, exists: opts.exists });
}
