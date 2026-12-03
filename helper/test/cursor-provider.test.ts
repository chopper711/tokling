// Cursor 额度：照 CodexBar（CursorStatusProbe+UsageSummary.swift、CursorStatusProbe.swift toUsageSnapshot、
// CursorSandUsage.swift、CursorUnifiedUsageStatus.swift），样例字段取自它的测试
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applySand, cursorPlanName, cursorSnapshot, eventsToRecs, parseUsageSummary } from "../src/providers/cursor";
import { showOnPhone } from "../src/snapshot";
import { withLang } from "../src/i18n";
import type { Config } from "../src/config";

const NOW = Date.parse("2026-10-18T00:00:00Z");
const cfg = { monthlyPriceUSD: {}, plans: {}, enabled: {}, apiKeys: {} } as unknown as Config;
const TOKEN = { jwt: "SECRET.JWT.VALUE", userId: "user_1" };

const PRO = {
  billingCycleStart: "2026-10-01T00:00:00.000Z",
  billingCycleEnd: "2026-11-01T00:00:00.000Z",
  membershipType: "pro",
  limitType: "user",
  individualUsage: {
    plan: { enabled: true, used: 600, limit: 2000, remaining: 1400, autoPercentUsed: 10, apiPercentUsed: 50, totalPercentUsed: 30 },
    onDemand: { enabled: true, used: 447, limit: 2000 },
  },
};
const UNIFIED = {
  billingCycleStart: "2026-10-01T00:00:00Z",
  billingCycleEnd: "2026-10-25T00:00:00Z",
  membershipType: "unified_ultra",
  limitType: "user",
  individualUsage: { plan: { used: 0, limit: 0, totalPercentUsed: 0 }, onDemand: { enabled: true, used: 0, limit: null } },
};
const SAND = (o: any = {}) => ({
  currentPeriodStart: "2026-10-15T10:27:36.178Z",
  nextResetTimestampUtc: "2026-10-22T10:27:36.178Z",
  usagePercent: 10.205850487540628,
  hasAvailableUsage: true,
  hasNonZeroIncludedLimit: true,
  ...o,
});

test("普通 Pro：主条是 totalPercentUsed，另有 Auto、API 两条，周期取账单起止，套餐 Pro", () => {
  const r = withLang("zh", () => parseUsageSummary(PRO));
  expect(r.unified).toBe(false);
  expect(r.plan).toBe("Pro");
  expect(r.cycle).toEqual({ start: "2026-10-01T00:00:00.000Z", end: "2026-11-01T00:00:00.000Z" });
  expect(r.windows.map((w) => [w.id, w.usedPercent])).toEqual([["cursor-plan", 30], ["cursor-auto", 10], ["cursor-api", 50]]);
  expect(r.windows[0]).toMatchObject({ resetsAt: "2026-11-01T00:00:00.000Z", windowMinutes: 31 * 1440, label: "本月" });
  expect(r.onDemand).toEqual({ usedUSD: 4.47, limitUSD: 20 });
});

test("没有 totalPercentUsed：先 auto/api 平均，再 used/limit", () => {
  const p = (plan: any) => parseUsageSummary({ ...PRO, individualUsage: { plan } }).windows[0]!.usedPercent;
  expect(p({ autoPercentUsed: 10, apiPercentUsed: 30 })).toBe(20);
  expect(p({ apiPercentUsed: 40 })).toBe(40);
  expect(p({ used: 500, limit: 2000 })).toBe(25);
  expect(p({ used: 5000, limit: 2000 })).toBe(100);
});

test("套餐名", () => {
  expect(cursorPlanName("pro_plus")).toBe("Pro+");
  expect(cursorPlanName("free_trial")).toBe("Pro Trial");
  expect(cursorPlanName("unified_ultra")).toBe("Ultra");
  expect(cursorPlanName("weird")).toBe("weird");
  expect(cursorPlanName(undefined)).toBeUndefined();
});

test("Grok Bot：有额度时多一条，周期一周", () => {
  const w = withLang("zh", () => applySand(parseUsageSummary(PRO).windows, SAND(), NOW));
  expect(w.map((x) => x.id)).toEqual(["cursor-plan", "cursor-auto", "cursor-api", "cursor-grok-bot"]);
  expect(w[3]).toMatchObject({ label: "Grok Bot", windowMinutes: 10080, resetsAt: "2026-10-22T10:27:36.178Z" });
  expect(w[3]!.usedPercent).toBeCloseTo(10.2, 1);
  // 没有额度（limit 是 0）也没试用：不加
  expect(applySand(parseUsageSummary(PRO).windows, SAND({ hasNonZeroIncludedLimit: false, includedLimitZero: true }), NOW)).toHaveLength(3);
});

test("统一账号：sand isUnified、一周窗口、重置在以后 → 只剩一条“本周”，月度三条不要", () => {
  const s = parseUsageSummary(UNIFIED);
  expect(s.unified).toBe(true);
  const w = withLang("zh", () => applySand(s.windows, SAND({ isUnified: true }), NOW));
  expect(w).toHaveLength(1);
  expect(w[0]).toMatchObject({ id: "cursor-weekly", label: "本周", windowMinutes: 10080 });
  // 重置时间已经过了：不当成共享池
  expect(applySand(s.windows, SAND({ isUnified: true, nextResetTimestampUtc: "2026-10-01T00:00:00Z" }), NOW).map((x) => x.id)).not.toContain("cursor-weekly");
  // 有请求制额度时保持请求额度
  expect(applySand(s.windows, SAND({ isUnified: true }), NOW, true).map((x) => x.id)).not.toContain("cursor-weekly");
});

test("老的按请求计：/api/usage 有 maxRequestUsage 时主条换成请求数，Auto/API 不要", () => {
  const r = withLang("zh", () => parseUsageSummary(PRO, { "gpt-4": { numRequests: 120, numRequestsTotal: 125, maxRequestUsage: 500 } }));
  expect(r.windows).toHaveLength(1);
  expect(r.windows[0]).toMatchObject({ id: "cursor-plan", usedPercent: 25 });
  expect(r.requests).toEqual({ used: 125, limit: 500 });
});

test("eventsToRecs：tokenUsage 映射到 i/o/cr/cw，时间是 timestamp，模型是 model，钱用 totalCents", () => {
  const recs = eventsToRecs([
    { timestamp: "1760745600000", model: "claude-4.5-sonnet-thinking", tokenUsage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 40, totalCents: 12.5 } },
    { timestamp: "1760745601000", model: "auto", tokenUsage: { inputTokens: "5", outputTokens: 1 } },
    { timestamp: "1760745602000", model: "x" },
    { timestamp: "bad", model: "x", tokenUsage: { inputTokens: 1 } },
  ]);
  expect(recs).toHaveLength(2);
  expect(recs[0]).toMatchObject({ t: 1760745600000, m: "claude-4.5-sonnet-thinking", i: 100, o: 20, cr: 300, cw: 40, cw1: 0, usd: 0.125 });
  expect(recs[1]).toMatchObject({ m: "auto", i: 5, o: 1, cr: 0, cw: 0 });
  expect(recs[1]!.usd).toBeUndefined();
  expect(new Set(recs.map((r) => r.k)).size).toBe(2);
});

function fakeFetch(routes: Record<string, (init: any) => { status?: number; body?: any } | Error>) {
  const calls: { url: string; init: any }[] = [];
  const f = (async (url: string, init: any) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    const h = routes[path];
    const r = h ? h(init) : { status: 404 };
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}
const deps = (f: typeof fetch, logs: string[] = [], now = NOW) => ({ fetch: f, now: () => now, token: () => TOKEN, eventsPath: join(mkdtempSync(join(tmpdir(), "cursor-ev-")), "e.json"), log: (m: string) => logs.push(m) });

test("快照：普通 Pro，可选接口全挂了主数据照常；POST 带 Origin、JSON 头和 {}；Cookie 不进日志", async () => {
  const logs: string[] = [];
  const { f, calls } = fakeFetch({
    "/api/usage-summary": () => ({ body: PRO }),
    "/api/dashboard/get-sand-usage-status": () => new Error("boom"),
    "/api/usage": () => ({ status: 500 }),
    "/api/dashboard/get-filtered-usage-events": () => new Error("boom " + TOKEN.jwt),
  });
  const s = await withLang("zh", () => cursorSnapshot(cfg, deps(f, logs)));
  expect(s).toMatchObject({ id: "cursor", name: "Cursor", status: "ok", plan: "Pro", monthlyPriceUSD: 20 });
  expect(s.windows.map((w) => w.id)).toEqual(["cursor-plan", "cursor-auto", "cursor-api", "cursor-ondemand"]);
  expect(s.windows[3]).toMatchObject({ usedPercent: 22.35 });
  expect(s.windows[3]!.label).toContain("$4.47");
  const summary = calls.find((c) => c.url.endsWith("/api/usage-summary"))!;
  expect(summary.init.headers.cookie).toBe("WorkosCursorSessionToken=user_1%3A%3ASECRET.JWT.VALUE");
  const sand = calls.find((c) => c.url.endsWith("/get-sand-usage-status"))!;
  expect(sand.init).toMatchObject({ method: "POST", body: "{}" });
  expect(sand.init.headers).toMatchObject({ origin: "https://cursor.com", "content-type": "application/json" });
  expect(calls.find((c) => c.url.includes("/api/usage?"))!.url).toBe("https://cursor.com/api/usage?user=user_1");
  expect(logs.join("\n")).not.toContain("SECRET");
  expect(logs.join("\n")).not.toContain("WorkosCursorSessionToken");
});

test("快照：统一账号只剩“本周”，按需花费取 v2 monthlyUsage，不问 /api/usage", async () => {
  const { f, calls } = fakeFetch({
    "/api/usage-summary": () => ({ body: UNIFIED }),
    "/api/dashboard/get-sand-usage-status": () => ({ body: SAND({ isUnified: true }) }),
    "/api/dashboard/v2/usage-status": () => ({ body: { availability: "available", monthlyUsage: { usedCents: 725, limitCents: 1000, periodStart: "2026-10-01T00:00:00Z", resetsAt: "2026-11-01T00:00:00Z" } } }),
    "/api/dashboard/get-filtered-usage-events": () => ({ body: {} }),
  });
  const s = await withLang("zh", () => cursorSnapshot(cfg, deps(f)));
  expect(s.status).toBe("ok");
  expect(s.plan).toBe("Ultra");
  expect(s.windows.map((w) => w.id)).toEqual(["cursor-weekly", "cursor-ondemand"]);
  expect(s.windows[1]!.usedPercent).toBe(72.5);
  expect(calls.find((c) => c.url.includes("/api/dashboard/v2/usage-status"))!.url).toContain("scope=user");
  expect(calls.some((c) => c.url.includes("/api/usage?"))).toBe(false);
});

test("快照：401/403 算没登录，不带报错文字，经 showOnPhone 后不发", async () => {
  for (const status of [401, 403]) {
    const { f } = fakeFetch({ "/api/usage-summary": () => ({ status }) });
    const s = await cursorSnapshot(cfg, deps(f));
    expect(s.status).toBe("error");
    expect(s.error).toBeUndefined();
    expect(showOnPhone(s)).toBeNull();
  }
});

test("快照：没有登录信息是 notConfigured，不发请求", async () => {
  const { f, calls } = fakeFetch({});
  const s = await cursorSnapshot(cfg, { ...deps(f), token: () => null });
  expect(s.status).toBe("notConfigured");
  expect(calls).toHaveLength(0);
  expect(showOnPhone(s)).toBeNull();
});

test("快照：用量明细增量拉，第二次只拉上次之后的", async () => {
  // 30 天用量按真实的现在算，这里用真实时间
  const NOW = Date.now();
  const bodies: any[] = [];
  const ev = (ts: number) => ({ timestamp: String(ts), model: "gpt-5", tokenUsage: { inputTokens: 10, outputTokens: 1 } });
  let page = 0;
  const { f } = fakeFetch({
    "/api/usage-summary": () => ({ body: PRO }),
    "/api/dashboard/get-filtered-usage-events": (init) => {
      bodies.push(JSON.parse(init.body));
      page++;
      return { body: page === 1 ? { totalUsageEventsCount: 2, usageEventsDisplay: [ev(NOW - 7200e3), ev(NOW - 3600e3)] } : { totalUsageEventsCount: 0 } };
    },
  });
  const d = deps(f, [], NOW);
  const s1 = await cursorSnapshot(cfg, d);
  expect(s1.usage?.last30d.tokens).toBe(22);
  expect(Number(bodies[0].startDate)).toBeLessThanOrEqual(NOW - 29 * 86400e3);
  expect(bodies[0]).toMatchObject({ page: 1, pageSize: 1000 });
  const s2 = await cursorSnapshot(cfg, d);
  expect(Number(bodies.at(-1).startDate)).toBe(NOW - 3600e3);
  expect(s2.usage?.last30d.tokens).toBe(22);
});

test("真账号（2026-12-02）：新套餐 membershipType 是 premium、没有 unified_ 前缀，靠 sand 的 isUnified 认统一账号，套餐名取 cursorPlanName", async () => {
  const summary = { ...PRO, membershipType: "premium", individualUsage: { plan: { used: 0, limit: 4615, autoPercentUsed: 0, apiPercentUsed: 0, totalPercentUsed: 0 }, onDemand: { enabled: false, used: 0, limit: null } } };
  const { f, calls } = fakeFetch({
    "/api/usage-summary": () => ({ body: summary }),
    "/api/dashboard/get-sand-usage-status": () => ({ body: SAND({ isUnified: true, cursorPlanName: "Premium" }) }),
    "/api/dashboard/v2/usage-status": () => ({ body: { availability: "available", monthlyUsage: { usedCents: 0, limitCents: null, periodStart: "2026-10-01T00:00:00Z", resetsAt: "2026-11-01T00:00:00Z" } } }),
    "/api/dashboard/get-filtered-usage-events": () => ({ body: {} }),
  });
  const s = await withLang("zh", () => cursorSnapshot(cfg, deps(f)));
  expect(s.plan).toBe("Premium");
  expect(s.windows.map((w) => w.id)).toEqual(["cursor-weekly"]);
  expect(calls.some((c) => c.url.includes("/api/dashboard/v2/usage-status"))).toBe(true);
  expect(calls.some((c) => c.url.includes("/api/usage?"))).toBe(false);
  expect(cursorPlanName("super")).toBe("Super");
  expect(cursorPlanName("plus")).toBe("Plus");
});
