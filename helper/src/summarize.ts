// 把 token 记录按天、按模型汇总，并按 API 标价算钱
import { priceFor, tierFor, vendorOf } from "./pricing";
import type { Rec } from "./logscan";
import { emptyTotals, type TokenTotals, type UsageSummary } from "./types";

export function localDate(ms: number) {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const round = (n: number) => Math.round(n * 10000) / 10000;

/** auto：按模型名判断是哪家（Antigravity 里混着好几家的模型） */
export type Vendor = "openai" | "anthropic" | "google" | "auto";

/** 一条记录的 token 总数 */
export const recTokens = (r: Rec) => r.i + r.o + r.cr + r.cw + r.cw1;

/** 一条记录按 API 标价算的钱；价格表里找不到模型返回 null */
export function recCost(r: Rec, vendor: Vendor): number | null {
  if (r.usd != null) return r.usd;
  const v = vendor === "auto" ? vendorOf(r.m) : vendor;
  const p = v ? priceFor(v, r.m) : null;
  if (!p) return null;
  const t = tierFor(p, r.ctx);
  // 1 小时缓存写入按输入价的 2 倍（Anthropic 的规则），5 分钟的用表里的 cache_write
  return (r.i * t.input + r.o * t.output + r.cr * t.cacheRead + r.cw * t.cacheWrite + r.cw1 * t.input * 2) / 1e6;
}

export function summarize(recs: Rec[], vendor: Vendor): UsageSummary {
  const now = Date.now();
  const today = localDate(now);
  const days: string[] = [];
  for (let i = 29; i >= 0; i--) days.push(localDate(now - i * 86400e3));
  const first = days[0];

  const tot = emptyTotals();
  const tod = emptyTotals();
  const byDay = new Map<string, { tokens: number; costUSD: number }>(days.map((d) => [d, { tokens: 0, costUSD: 0 }]));
  const byModel = new Map<string, { tokens: number; costUSD: number }>();
  const unpriced = new Set<string>();

  for (const r of recs) {
    const d = localDate(r.t);
    if (d < first) continue;
    const c = recCost(r, vendor);
    if (c == null && r.m) unpriced.add(r.m);
    const cost = c ?? 0;
    const tokens = recTokens(r);
    const add = (x: TokenTotals) => {
      x.tokens += tokens;
      x.inputTokens += r.i;
      x.outputTokens += r.o;
      x.cacheReadTokens += r.cr;
      x.cacheWriteTokens += r.cw + r.cw1;
      x.costUSD += cost;
    };
    add(tot);
    if (d === today) add(tod);
    const day = byDay.get(d);
    if (day) {
      day.tokens += tokens;
      day.costUSD += cost;
    }
    const mm = byModel.get(r.m || "unknown") ?? { tokens: 0, costUSD: 0 };
    mm.tokens += tokens;
    mm.costUSD += cost;
    byModel.set(r.m || "unknown", mm);
  }
  tot.costUSD = round(tot.costUSD);
  tod.costUSD = round(tod.costUSD);
  return {
    today: tod,
    last30d: tot,
    daily: days.map((d) => ({ date: d, tokens: byDay.get(d)!.tokens, costUSD: round(byDay.get(d)!.costUSD) })),
    topModels: [...byModel.entries()]
      .map(([model, v]) => ({ model, tokens: v.tokens, costUSD: round(v.costUSD) }))
      .sort((a, b) => b.costUSD - a.costUSD || b.tokens - a.tokens)
      .slice(0, 5),
    unpricedModels: [...unpriced],
  };
}
