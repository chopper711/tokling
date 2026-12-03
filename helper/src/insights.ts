// 按项目、按时间、按模型汇总花费：给手机的"花在哪了"页和"现场"页用
import type { Rec } from "./logscan";
import { recCost, recTokens, round, type Vendor } from "./summarize";
import type { ContentLevel, Insights, InsightsProject, ProjectBrief, UsageTool } from "./types";
import { tr } from "./i18n";

// 内部当标记用的中文名，出给人看时由 anonymize 换成当前语言
export const UNKNOWN_PROJECT = "未知项目"; // i18n-ok
export const OTHER_PROJECT = "其他"; // i18n-ok
const MAX_PROJECTS = 20;
const MAX_MODELS = 8;

/** 按工具定计价厂商；没列的按模型名自动认 */
const VENDOR: Partial<Record<UsageTool, Vendor>> = { claude: "anthropic", codex: "openai" };

export type RecsByTool = Partial<Record<UsageTool, Rec[]>>;
export type CostFn = (r: Rec, vendor: Vendor) => number | null;

/** 统计范围的起点：days=1 是今天 0 点，7/30 是往前数到第 days 天的 0 点（本机时区） */
export function rangeStart(days: number, now: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1)).getTime();
}

/** 分桶的起点列表（升序）。按日历走，夏令时那天的"一天"不是 24 小时也没关系 */
export function bucketStarts(days: number, now: number): number[] {
  const d = new Date(now);
  const out: number[] = [];
  if (days === 1) {
    for (let h = 0; ; h++) {
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime();
      if (t > now || h > 25) break;
      out.push(t);
    }
  } else {
    for (let i = days - 1; i >= 0; i--) out.push(new Date(d.getFullYear(), d.getMonth(), d.getDate() - i).getTime());
  }
  return out;
}

/** 二分找 t 落在哪个桶 */
function bucketIndex(starts: number[], t: number) {
  let lo = 0,
    hi = starts.length - 1;
  if (t < starts[0]) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** "项目 A" "项目 B" … 超过 26 个用 AA、AB */
export function aliasName(i: number): string {
  let s = "";
  i++;
  while (i > 0) {
    const r = (i - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    i = Math.floor((i - 1) / 26);
  }
  return tr(`项目 ${s}`, `Project ${s}`);
}

/**
 * 只显示工具档：真实项目名换成代号（"未知项目""其他"本来就不泄露信息，保持原样）。
 * "未知项目""其他"顺带换成当前语言
 */
function anonymize<T extends { name: string }>(list: T[], level: ContentLevel): T[] {
  let n = 0;
  return list.map((p) => {
    if (p.name === UNKNOWN_PROJECT) return { ...p, name: tr(UNKNOWN_PROJECT, "Unknown project") };
    if (p.name === OTHER_PROJECT) return { ...p, name: tr(OTHER_PROJECT, "Other") };
    return level === "tool" ? { ...p, name: aliasName(n++) } : p;
  });
}

interface ProjAcc {
  name: string;
  tokens: number;
  cost: number;
  lastAt: number;
  tools: Map<UsageTool, { tokens: number; cost: number }>;
}

function finishProject(a: ProjAcc): InsightsProject {
  return {
    name: a.name,
    tokens: a.tokens,
    costUSD: round(a.cost),
    tools: [...a.tools.entries()]
      .map(([tool, v]) => ({ tool, tokens: v.tokens, costUSD: round(v.cost) }))
      .sort((x, y) => y.costUSD - x.costUSD || y.tokens - x.tokens),
    lastAt: new Date(a.lastAt).toISOString(),
  };
}

export function buildInsights(
  recs: RecsByTool,
  opts: { days: number; level: ContentLevel; now?: number; cost?: CostFn },
): Insights {
  const now = opts.now ?? Date.now();
  const days = opts.days;
  const costOf = opts.cost ?? recCost;
  const start = rangeStart(days, now);
  const starts = bucketStarts(days, now);
  const buckets = starts.map(() => ({ tokens: 0, cost: 0 }));
  const projects = new Map<string, ProjAcc>();
  const models = new Map<string, { tokens: number; cost: number }>();
  let totTokens = 0,
    totCost = 0;

  for (const tool of Object.keys(recs) as UsageTool[]) {
    for (const r of recs[tool] ?? []) {
      if (!(r.t >= start && r.t <= now)) continue;
      const tokens = recTokens(r);
      const cost = costOf(r, VENDOR[tool] ?? "auto") ?? 0;
      totTokens += tokens;
      totCost += cost;

      const bi = bucketIndex(starts, r.t);
      if (bi >= 0) {
        buckets[bi].tokens += tokens;
        buckets[bi].cost += cost;
      }

      const name = r.p || UNKNOWN_PROJECT;
      let p = projects.get(name);
      if (!p) projects.set(name, (p = { name, tokens: 0, cost: 0, lastAt: 0, tools: new Map() }));
      p.tokens += tokens;
      p.cost += cost;
      if (r.t > p.lastAt) p.lastAt = r.t;
      const pt = p.tools.get(tool) ?? { tokens: 0, cost: 0 };
      pt.tokens += tokens;
      pt.cost += cost;
      p.tools.set(tool, pt);

      const mk = r.m || "unknown";
      const m = models.get(mk) ?? { tokens: 0, cost: 0 };
      m.tokens += tokens;
      m.cost += cost;
      models.set(mk, m);
    }
  }

  const sorted = [...projects.values()].sort((a, b) => b.cost - a.cost || b.tokens - a.tokens || a.name.localeCompare(b.name));
  let list: ProjAcc[] = sorted;
  if (sorted.length > MAX_PROJECTS) {
    // 前 19 个照列，其余合并成"其他"，整张表最多 20 条
    list = sorted.slice(0, MAX_PROJECTS - 1);
    const other: ProjAcc = { name: OTHER_PROJECT, tokens: 0, cost: 0, lastAt: 0, tools: new Map() };
    for (const p of sorted.slice(MAX_PROJECTS - 1)) {
      other.tokens += p.tokens;
      other.cost += p.cost;
      other.lastAt = Math.max(other.lastAt, p.lastAt);
      for (const [tool, v] of p.tools) {
        const t = other.tools.get(tool) ?? { tokens: 0, cost: 0 };
        t.tokens += v.tokens;
        t.cost += v.cost;
        other.tools.set(tool, t);
      }
    }
    list.push(other);
  }

  return {
    days,
    generatedAt: new Date(now).toISOString(),
    totals: { tokens: totTokens, costUSD: round(totCost) },
    projects: anonymize(list.map(finishProject), opts.level),
    buckets: starts.map((t, i) => ({ at: new Date(t).toISOString(), tokens: buckets[i].tokens, costUSD: round(buckets[i].cost) })),
    models: [...models.entries()]
      .map(([model, v]) => ({ model, tokens: v.tokens, costUSD: round(v.cost) }))
      .sort((a, b) => b.costUSD - a.costUSD || b.tokens - a.tokens)
      .slice(0, MAX_MODELS),
  };
}

/** 快照里的"今天前 3 个项目" */
export function topProjectsToday(recs: RecsByTool, level: ContentLevel, now?: number, cost?: CostFn): ProjectBrief[] {
  return buildInsights(recs, { days: 1, level, now, cost })
    .projects.slice(0, 3)
    .map(({ name, tokens, costUSD }) => ({ name, tokens, costUSD }));
}

export const INSIGHT_DAYS = [1, 7, 30];
