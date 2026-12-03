// Cursor 额度：照 CodexBar 的做法（Sources/CodexBarCore/Providers/Cursor/，设计 2026-12-02-tool-list-grok-cursor）。
// 登录用 Cursor 应用自己存的令牌（cursor-auth.ts），拼成 cursor.com 的会话 Cookie，调网页后台的接口：
// - GET  /api/usage-summary：本周期用量（总、Auto、API）、按需花费、账单周期、套餐（必需）
// - POST /api/dashboard/get-sand-usage-status：Grok Bot 每周额度；isUnified 表示 X 订阅的统一账号共享每周额度（可选）
// - GET  /api/dashboard/v2/usage-status?scope=user：统一账号的按需花费（可选，只有统一账号才问）
// - GET  /api/usage?user=<id>：老的按请求计费套餐的请求数（可选，统一账号不问）
// - POST /api/dashboard/get-filtered-usage-events：用量明细（token 数、模型、标价），增量拉，留 30 天
// 401/403 算没登录：不带报错文字给手机。令牌和 Cookie 不进日志。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CACHE_DIR, type Config } from "../config";
import { tr, windowLabel } from "../i18n";
import type { Rec } from "../logscan";
import { summarize } from "../summarize";
import type { ProviderSnapshot, QuotaWindow } from "../types";
import { cookieFor, readCursorToken, unlockCursorKeychain, type CursorToken } from "./cursor-auth";

const BASE = "https://cursor.com";
const MAIN_MS = 15_000;
const OPTIONAL_MS = 5_000;
const KEEP_DAYS = 30;
const PAGE_SIZE = 1000;
const MAX_PAGES = 30;

const PLAN_NAME: Record<string, string> = {
  enterprise: "Enterprise",
  express: "Start",
  free: "Free",
  free_trial: "Pro Trial",
  hobby: "Hobby",
  pro: "Pro",
  pro_student: "Pro",
  pro_plus: "Pro+",
  // 2026-12 起的新套餐
  plus: "Plus",
  premium: "Premium",
  super: "Super",
  team: "Team",
  ultra: "Ultra",
};
/** 个人套餐月费（美元，cursor.com/pricing）；团队按人头、企业议价、统一账号走 X 订阅，都不填 */
const PLAN_PRICE: Record<string, number> = { hobby: 0, free: 0, free_trial: 0, pro: 20, pro_plus: 60, ultra: 200 };

/** membershipType → 套餐名；unified_ 开头的（X 订阅的统一账号）去掉前缀再认 */
export function cursorPlanName(membershipType?: string): string | undefined {
  if (!membershipType) return undefined;
  const t = membershipType.toLowerCase().replace(/^unified_/, "");
  return PLAN_NAME[t] ?? membershipType;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : undefined;
};
const clamp = (n: number) => Math.min(100, Math.max(0, n));
const round2 = (n: number) => Math.round(n * 100) / 100;
const iso = (s: unknown): string | null => {
  const t = typeof s === "string" ? Date.parse(s) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

function cycleLabel(mins: number | null): string {
  if (mins === 10080) return windowLabel.weekly();
  if (mins && mins >= 27 * 1440 && mins <= 32 * 1440) return windowLabel.monthly();
  if (mins && mins >= 1440) return windowLabel.days(Math.round(mins / 1440));
  return windowLabel.monthly();
}

export interface CursorSummary {
  windows: QuotaWindow[];
  plan?: string;
  membershipType?: string;
  /** 统一账号（membershipType unified_*、limitType user） */
  unified: boolean;
  cycle?: { start: string; end: string };
  /** 按需花费（美元）；limitUSD 为 0 表示没设上限 */
  onDemand?: { usedUSD: number; limitUSD: number };
  /** 老的按请求计费 */
  requests?: { used: number; limit: number };
}

/** /api/usage-summary（+ 可选的 /api/usage）→ 进度条（CursorStatusProbe+UsageSummary.swift、toUsageSnapshot） */
export function parseUsageSummary(j: any, usage?: any): CursorSummary {
  const iu = j?.individualUsage ?? {};
  const plan = iu.plan ?? {};
  const start = iso(j?.billingCycleStart);
  const end = iso(j?.billingCycleEnd);
  const mins = start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60000) || null : null;
  const win = (id: string, label: string, pct: number): QuotaWindow => ({ id, label, usedPercent: clamp(pct), resetsAt: end, windowMinutes: mins });

  // 接口给的百分比本来就是百分数（0.36 是 0.36%）
  const auto = num(plan.autoPercentUsed);
  const api = num(plan.apiPercentUsed);
  const ratio = (u: any, l: any) => (num(l) ? ((num(u) ?? 0) / num(l)!) * 100 : undefined);
  const total =
    num(plan.totalPercentUsed) ??
    (auto != null && api != null ? (auto + api) / 2 : (api ?? auto)) ??
    ratio(plan.used, plan.limit) ??
    ratio(iu.overall?.used, iu.overall?.limit) ??
    ratio(j?.teamUsage?.pooled?.used, j?.teamUsage?.pooled?.limit) ??
    0;

  const g = usage?.["gpt-4"];
  const reqLimit = num(g?.maxRequestUsage);
  const reqUsed = num(g?.numRequestsTotal) ?? num(g?.numRequests);
  const requests = reqLimit && reqLimit > 0 && reqUsed != null ? { used: reqUsed, limit: reqLimit } : undefined;

  const label = cycleLabel(mins);
  const windows: QuotaWindow[] = requests
    ? [win("cursor-plan", label, (requests.used / requests.limit) * 100)]
    : [
        win("cursor-plan", label, total),
        ...(auto != null ? [win("cursor-auto", tr("Auto 和 Composer", "Auto + Composer"), auto)] : []),
        ...(api != null ? [win("cursor-api", tr("指定模型", "API models"), api)] : []),
      ];

  // 按需花费：自己的上限优先；自己没上限而团队有，就看团队的
  const own = iu.onDemand ?? {};
  const team = j?.teamUsage?.onDemand ?? {};
  const useTeam = !(num(own.limit)! > 0) && num(team.limit)! > 0;
  const od = useTeam ? team : own;
  const usedC = num(od.used) ?? 0;
  const limitC = num(od.limit) ?? 0;
  const onDemand = usedC > 0 || limitC > 0 ? { usedUSD: usedC / 100, limitUSD: limitC / 100 } : undefined;

  const membershipType = typeof j?.membershipType === "string" ? j.membershipType : undefined;
  const unified = !!membershipType?.toLowerCase().startsWith("unified_") && String(j?.limitType ?? "").toLowerCase() === "user";
  const name = cursorPlanName(membershipType);
  return { windows, ...(name ? { plan: name } : {}), ...(membershipType ? { membershipType } : {}), unified, ...(start && end ? { cycle: { start, end } } : {}), ...(onDemand ? { onDemand } : {}), ...(requests ? { requests } : {}) };
}

/**
 * Grok Bot（接口里叫 Sand）的每周额度（CursorSandUsage.swift extraRateWindow）。
 * 统一账号（isUnified）且是一周窗口、重置在以后、又没有请求制额度时，它就是共享的每周额度：
 * 只留这一条“本周”，月度那几条是旧周期的数，不要了（toUsageSnapshot sharedWeeklyPool）。
 */
export function applySand(windows: QuotaWindow[], sand: any, now: number, hasRequests = false): QuotaWindow[] {
  if (!sand || typeof sand !== "object") return windows;
  const pct = num(sand.usagePercent);
  const hasLimit = typeof sand.includedLimitZero === "boolean" ? !sand.includedLimitZero : sand.hasNonZeroIncludedLimit;
  const trialEnd = Date.parse(String(sand.sandTrialExpiresAt ?? ""));
  const hasTrial = hasLimit !== true && trialEnd > now;
  if ((hasLimit !== true && !hasTrial) || pct == null) return windows;
  const resetsAt = hasTrial ? null : iso(sand.nextResetTimestampUtc);
  const w: QuotaWindow = { id: "cursor-grok-bot", label: "Grok Bot", usedPercent: clamp(pct), resetsAt, windowMinutes: resetsAt ? 10080 : null };
  if (!hasRequests && sand.isUnified === true && resetsAt && Date.parse(resetsAt) > now) return [{ ...w, id: "cursor-weekly", label: windowLabel.weekly() }];
  return hasRequests ? windows : [...windows, w];
}

/** 用量明细 → 记录：tokenUsage 的四种 token，timestamp 是毫秒字符串，totalCents 是按标价算好的钱 */
export function eventsToRecs(events: any[]): Rec[] {
  const out: Rec[] = [];
  for (const e of events ?? []) {
    const u = e?.tokenUsage;
    const t = num(e?.timestamp);
    if (!u || typeof u !== "object" || !t || t <= 0) continue;
    const i = num(u.inputTokens) ?? 0;
    const o = num(u.outputTokens) ?? 0;
    const cr = num(u.cacheReadTokens) ?? 0;
    const cw = num(u.cacheWriteTokens) ?? 0;
    const m = typeof e.model === "string" && e.model.trim() ? e.model.trim() : "cursor";
    const cents = num(u.totalCents);
    out.push({ k: `cursor:${t}:${m}:${i}:${o}:${cr}:${cw}`, t, m, i, o, cr, cw, cw1: 0, ctx: i + cr + cw, ...(cents != null && cents >= 0 ? { usd: cents / 100 } : {}) });
  }
  return out;
}

let lastRecs: Rec[] = [];
/** 上次拉到的用量明细（给按项目、按工具统计用） */
export const cursorRecsCached = () => lastRecs;

interface EventsCache {
  last: number;
  recs: Rec[];
}
function loadCache(path: string): EventsCache {
  try {
    const j = JSON.parse(readFileSync(path, "utf8"));
    if (typeof j?.last === "number" && Array.isArray(j.recs)) return j;
  } catch {}
  return { last: 0, recs: [] };
}

export interface CursorDeps {
  fetch?: typeof fetch;
  now?: () => number;
  token?: () => CursorToken | null;
  eventsPath?: string;
  log?: (msg: string) => void;
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

export async function cursorSnapshot(cfg: Config, deps: CursorDeps = {}): Promise<ProviderSnapshot> {
  const now = (deps.now ?? Date.now)();
  const log = deps.log ?? ((m: string) => console.log(`[cursor] ${m}`));
  const base: ProviderSnapshot = { id: "cursor", name: "Cursor", kind: "subscription", status: "notConfigured", windows: [], monthlyPriceUSD: cfg.monthlyPriceUSD.cursor, updatedAt: new Date(now).toISOString() };
  if (!deps.token && cfg.cursorKeychain && process.platform === "darwin") await unlockCursorKeychain();
  const token = (deps.token ?? (() => readCursorToken({ keychain: !!cfg.cursorKeychain })))();
  if (!token) return base;

  const f = deps.fetch ?? fetch;
  const cookie = cookieFor(token);
  // 报错信息里万一带了令牌，换掉再进日志
  const scrub = (e: any) => String(e?.message ?? e).split(token.jwt).join("***").split(token.userId).join("***");
  const call = async (path: string, ms: number, method: "GET" | "POST" = "GET", body?: unknown): Promise<any> => {
    const headers: Record<string, string> = { accept: "application/json", cookie };
    if (method === "POST") Object.assign(headers, { "content-type": "application/json", origin: BASE });
    const r = await f(`${BASE}${path}`, { method, headers, ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}), signal: AbortSignal.timeout(ms) });
    if (!r.ok) throw new HttpError(r.status);
    return r.json();
  };
  const optional = (p: Promise<any>, what: string) =>
    p.catch((e) => {
      log(`${what}没读到：${scrub(e)}`); // i18n-ok 只进日志
      return null;
    });

  const eventsP = fetchEvents(call, now, deps.eventsPath ?? join(CACHE_DIR, "cursor-events.json"), (e) => log(`用量明细没读到：${scrub(e)}`)); // i18n-ok 只进日志
  const sandP = optional(call("/api/dashboard/get-sand-usage-status", OPTIONAL_MS, "POST", {}), "Grok Bot 额度"); // i18n-ok
  let summaryJ: any;
  try {
    summaryJ = await call("/api/usage-summary", MAIN_MS);
  } catch (e: any) {
    const recs = await eventsP;
    const usage = recs.length ? { usage: summarize(recs, "auto") } : {};
    if (e instanceof HttpError && (e.status === 401 || e.status === 403)) {
      log("cursor.com 不认这个登录（过期或换了账号），等 Cursor 重新登录"); // i18n-ok 只进日志
      return { ...base, ...usage, status: "error" };
    }
    log(`没读到额度：${scrub(e)}`); // i18n-ok 只进日志
    return { ...base, ...usage, status: "error", error: tr("Cursor 的额度暂时读不到", "Couldn’t read Cursor usage right now") };
  }
  // 统一账号：老的写法是 membershipType 带 unified_ 前缀；2026-12 起的新套餐（plus/premium/super）不带，
  // 要看 Grok Bot 接口的 isUnified（真账号核对过）。所以先等 sand 回来再决定问哪个可选接口
  const sand = await sandP;
  const unified = parseUsageSummary(summaryJ).unified || sand?.isUnified === true;
  const [extra, recs] = await Promise.all([
    unified ? optional(call("/api/dashboard/v2/usage-status?scope=user", OPTIONAL_MS), "统一账号的按需花费") : optional(call(`/api/usage?user=${encodeURIComponent(token.userId)}`, OPTIONAL_MS), "请求数"), // i18n-ok
    eventsP,
  ]);
  const s = parseUsageSummary(summaryJ, unified ? undefined : extra);
  const windows = applySand(s.windows, sand, now, !!s.requests);

  // 按需花费：统一账号优先用 v2 的本月数（usage-summary 那边可能是假的 0）
  let od = s.onDemand ? { used: s.onDemand.usedUSD * 100, limit: s.onDemand.limitUSD * 100, resetsAt: s.cycle?.end ?? null } : null;
  const m = unified && extra?.availability === "available" ? extra.monthlyUsage : null;
  if (m && num(m.usedCents)! >= 0 && num(m.limitCents)! >= 0 && Date.parse(m.periodStart) <= now && now < Date.parse(m.resetsAt)) {
    od = { used: num(m.usedCents)!, limit: num(m.limitCents)!, resetsAt: iso(m.resetsAt) };
  }
  if (od && od.limit > 0) {
    const money = (c: number) => `$${(c / 100).toFixed(2)}`;
    windows.push({ id: "cursor-ondemand", label: tr(`按需 ${money(od.used)} / ${money(od.limit)}`, `On-demand ${money(od.used)} / ${money(od.limit)}`), usedPercent: round2(clamp((od.used / od.limit) * 100)), resetsAt: od.resetsAt, windowMinutes: null });
  }

  const price = cfg.monthlyPriceUSD.cursor ?? (s.membershipType && !unified ? PLAN_PRICE[s.membershipType.toLowerCase()] : undefined);
  // 套餐名：Grok Bot 接口直接给了 cursorPlanName（新套餐用它），没有再按 membershipType 认
  const plan = (typeof sand?.cursorPlanName === "string" && sand.cursorPlanName.trim()) || s.plan;
  return {
    ...base,
    status: "ok",
    windows,
    ...(plan ? { plan } : {}),
    ...(price != null ? { monthlyPriceUSD: price } : {}),
    ...(recs.length ? { usage: summarize(recs, "auto") } : {}),
    source: tr("Cursor 应用的登录 · cursor.com 用量接口", "Cursor app sign-in · cursor.com usage API"),
  };
}

/** 增量拉用量明细：只拉缓存里最后一条之后的，30 天外的丢掉。拉失败就用缓存里的 */
async function fetchEvents(call: (path: string, ms: number, method: "POST", body: unknown) => Promise<any>, now: number, path: string, onErr: (e: unknown) => void): Promise<Rec[]> {
  const cutoff = now - KEEP_DAYS * 86400e3;
  const cache = loadCache(path);
  const byKey = new Map(cache.recs.filter((r) => r.t >= cutoff).map((r) => [r.k, r]));
  const since = Math.max(cache.last, cutoff);
  try {
    for (let page = 1; page <= MAX_PAGES; page++) {
      const j = await call("/api/dashboard/get-filtered-usage-events", MAIN_MS, "POST", { page, pageSize: PAGE_SIZE, startDate: String(since), endDate: String(now) });
      const list: any[] = Array.isArray(j?.usageEventsDisplay) ? j.usageEventsDisplay : [];
      for (const r of eventsToRecs(list)) if (r.t >= cutoff) byKey.set(r.k, r);
      if (list.length < PAGE_SIZE) break;
    }
    const recs = [...byKey.values()].sort((a, b) => a.t - b.t);
    const last = recs.length ? recs[recs.length - 1]!.t : cache.last;
    try {
      writeFileSync(path, JSON.stringify({ last, recs }));
    } catch {}
    lastRecs = recs;
    return recs;
  } catch (e) {
    onErr(e);
    lastRecs = [...byKey.values()];
    return lastRecs;
  }
}

export const _cursorEventsCacheExists = (path = join(CACHE_DIR, "cursor-events.json")) => existsSync(path);
