// Grok 额度：照 CodexBar 的解析（样例取自 CodexBar Tests/CodexBarTests/GrokCreditsProxyFetcherTests.swift）
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { grokSnapshot, normalizeGrokPlan, parseGrokCredits, readGrokAuth } from "../src/providers/grok";
import { showOnPhone } from "../src/snapshot";
import { withLang } from "../src/i18n";
import type { Config } from "../src/config";

const NOW = Date.parse("2026-08-12T00:00:00Z");
const credits = (config: any, extra: any = {}) => ({ config, ...extra });
const WEEK = {
  creditUsagePercent: 12.5,
  currentPeriod: { type: "USAGE_PERIOD_TYPE_WEEKLY", start: "2026-08-06T00:00:00Z", end: "2026-08-13T00:00:00Z" },
  billingPeriodEnd: "2026-08-13T00:00:00Z",
  onDemandCap: { val: 1000 },
  onDemandUsed: { val: 250 },
};
const cfg = { monthlyPriceUSD: {}, plans: {}, enabled: {}, apiKeys: {} } as unknown as Config;

test("每周额度：12.5%、周期一周、重置时间是周期结束", () => {
  const r = withLang("zh", () => parseGrokCredits(credits(WEEK), NOW))!;
  expect(r.windows).toHaveLength(1);
  expect(r.windows[0]).toMatchObject({ id: "grok-weekly", label: "本周", usedPercent: 12.5, windowMinutes: 10080, resetsAt: "2026-08-13T00:00:00.000Z" });
});

test("百分比钳到 0–100；没有 creditUsagePercent 用按需用量兜底，且不出产品明细", () => {
  expect(parseGrokCredits(credits({ ...WEEK, creditUsagePercent: 130 }), NOW)!.windows[0]!.usedPercent).toBe(100);
  const { creditUsagePercent: _, ...noPct } = WEEK;
  const r = parseGrokCredits(credits({ ...noPct, productUsage: [{ product: "GrokBuild", usagePercent: 25 }] }), NOW)!;
  expect(r.windows.map((w) => w.usedPercent)).toEqual([25]);
});

test("周期起止取同一组字段：currentPeriod 只有 end 时不拿 billingPeriodStart 拼", () => {
  const r = parseGrokCredits(credits({ creditUsagePercent: 1, currentPeriod: { end: "2026-08-13T00:00:00Z" }, billingPeriodStart: "2026-07-13T00:00:00Z", billingPeriodEnd: "2026-08-14T00:00:00Z" }), NOW)!;
  expect(r.windows[0]!.windowMinutes).toBeNull();
  const m = parseGrokCredits(credits({ creditUsagePercent: 1, currentPeriod: { start: "2026-07-13T00:00:00Z", end: "2026-08-13T00:00:00Z" } }), NOW)!;
  expect(m.windows[0]!.windowMinutes).toBe(44640);
});

test("产品明细：相加和总数差 1 以内才用；有坏数据整组丢弃", () => {
  const ok = withLang("zh", () => parseGrokCredits(credits({ ...WEEK, productUsage: [{ product: "GrokBuild", usagePercent: 10 }, { product: "GrokChat", usagePercent: 2.5 }] }), NOW))!;
  expect(ok.windows.map((w) => w.id)).toEqual(["grok-weekly", "grok-product-GrokBuild", "grok-product-GrokChat"]);
  expect(ok.windows[1]!.label).toBe("Grok Build 占比");
  expect(ok.windows[1]!.usedPercent).toBe(10);
  const off = parseGrokCredits(credits({ ...WEEK, productUsage: [{ product: "GrokBuild", usagePercent: 5 }] }), NOW)!;
  expect(off.windows).toHaveLength(1);
  const bad = parseGrokCredits(credits({ ...WEEK, productUsage: [{ product: "GrokBuild", usagePercent: 12.5 }, { product: "", usagePercent: -1 }] }), NOW)!;
  expect(bad.windows).toHaveLength(1);
});

test("预付余额是美分；套餐名从 config 或顶层取", () => {
  const r = parseGrokCredits(credits({ ...WEEK, prepaidBalance: { val: 1250 }, subscriptionTier: "supergrok_heavy" }), NOW)!;
  expect(r.prepaidUSD).toBe(12.5);
  expect(r.plan).toBe("SuperGrok Heavy");
  expect(parseGrokCredits(credits(WEEK, { subscriptionTier: "SuperGrok" }), NOW)!.plan).toBe("SuperGrok");
  expect(parseGrokCredits(credits({ ...WEEK, prepaidBalance: {} }), NOW)!.prepaidUSD).toBe(0);
});

test("什么都没有就算解析失败", () => {
  expect(parseGrokCredits({ config: {} }, NOW)).toBeNull();
  expect(parseGrokCredits({}, NOW)).toBeNull();
});

test("套餐名归一化", () => {
  expect(normalizeGrokPlan("supergrok_heavy")).toBe("SuperGrok Heavy");
  expect(normalizeGrokPlan("Heavy")).toBe("SuperGrok Heavy");
  expect(normalizeGrokPlan("SuperGrok")).toBe("SuperGrok");
  expect(normalizeGrokPlan(undefined, "oidc")).toBe("SuperGrok");
  expect(normalizeGrokPlan("  ")).toBeUndefined();
  expect(normalizeGrokPlan("Team Plus")).toBe("Team Plus");
});

function authFile(obj: any) {
  const d = mkdtempSync(join(tmpdir(), "grok-auth-"));
  const p = join(d, "auth.json");
  writeFileSync(p, JSON.stringify(obj));
  return p;
}

test("auth.json：优先 https://auth.x.ai:: 的项，key 为空的跳过，过期标出来", () => {
  const p = authFile({
    "https://accounts.x.ai/sign-in": { key: "old" },
    "https://auth.x.ai::client1": { key: "new", auth_mode: "oidc", expires_at: "2026-08-20T00:00:00Z" },
  });
  expect(readGrokAuth(p, NOW)).toMatchObject({ key: "new", authMode: "oidc", expired: false });
  const q = authFile({ "https://auth.x.ai::c": { key: "" }, "https://accounts.x.ai/sign-in": { key: "fallback", expires_at: "2026-08-01T00:00:00Z" } });
  expect(readGrokAuth(q, NOW)).toMatchObject({ key: "fallback", expired: true });
  expect(readGrokAuth(join(tmpdir(), "nope-auth.json"), NOW)).toBeNull();
});

test("令牌过期：不发请求，不带报错，手机上不出卡片", async () => {
  let calls = 0;
  const p = authFile({ "https://auth.x.ai::c": { key: "k", expires_at: "2026-08-01T00:00:00Z" } });
  const s = await grokSnapshot(cfg, { authPath: p, bin: () => null, fetch: (async () => { calls++; return new Response("{}"); }) as any, now: () => NOW });
  expect(calls).toBe(0);
  expect(s.error).toBeUndefined();
  expect(showOnPhone(s)).toBeNull();
});

test("没装 grok、没有登录：notConfigured", async () => {
  const s = await grokSnapshot(cfg, { authPath: join(tmpdir(), "nope.json"), bin: () => null, now: () => NOW });
  expect(s.status).toBe("notConfigured");
});

test("代理接口：带对请求头，读到额度和套餐；令牌不进日志", async () => {
  const seen: Request[] = [];
  const logs: string[] = [];
  const p = authFile({ "https://auth.x.ai::c": { key: "secret-token", expires_at: "2026-08-20T00:00:00Z" } });
  const fetchFn = async (input: any, init?: any) => {
    const req = new Request(input, init);
    seen.push(req);
    if (req.url.includes("/v1/settings")) return Response.json({ subscription_tier_display: "SuperGrok" });
    return Response.json(credits(WEEK));
  };
  const s = await grokSnapshot(cfg, { authPath: p, bin: () => null, fetch: fetchFn as any, now: () => NOW, log: (m) => logs.push(m) });
  expect(s.status).toBe("ok");
  expect(s.plan).toBe("SuperGrok");
  expect(s.windows[0]!.usedPercent).toBe(12.5);
  const billing = seen.find((r) => r.url === "https://cli-chat-proxy.grok.com/v1/billing?format=credits")!;
  expect(billing.headers.get("authorization")).toBe("Bearer secret-token");
  expect(billing.headers.get("x-xai-token-auth")).toBe("xai-grok-cli");
  expect(billing.headers.get("accept")).toBe("application/json");
  expect(logs.join("\n")).not.toContain("secret-token");
});

test("命令行 _x.ai/billing 先试，读到就不调代理接口", async () => {
  let fetched = 0;
  const s = await grokSnapshot(cfg, {
    authPath: join(tmpdir(), "nope.json"),
    bin: () => "/bin/grok",
    rpc: async () => ({ ...credits(WEEK), subscription_tier: "SuperGrok" }),
    fetch: (async () => { fetched++; return new Response("{}"); }) as any,
    now: () => NOW,
  });
  expect(s.status).toBe("ok");
  expect(s.plan).toBe("SuperGrok");
  expect(fetched).toBe(0);
});

test("命令行旧版结构：billingCycle + monthlyLimit + usage.totalUsed", async () => {
  const s = await grokSnapshot(cfg, {
    authPath: join(tmpdir(), "nope.json"),
    bin: () => "/bin/grok",
    rpc: async () => ({ billingCycle: { billingPeriodStart: "2026-08-01T00:00:00Z", billingPeriodEnd: "2026-09-01T00:00:00Z" }, monthlyLimit: { val: 2000 }, usage: { totalUsed: { val: 500 } } }),
    now: () => NOW,
  });
  expect(s.windows[0]!.usedPercent).toBe(25);
  expect(s.windows[0]!.resetsAt).toBe("2026-09-01T00:00:00.000Z");
});

test("真账号（2026-12-02）：产品 GrokBot 显示成 Grok Bot", () => {
  const r = withLang("zh", () => parseGrokCredits(credits({ ...WEEK, creditUsagePercent: 1, productUsage: [{ product: "GrokBot", usagePercent: 1 }] }), NOW))!;
  expect(r.windows[1]!.label).toBe("Grok Bot 占比");
});
